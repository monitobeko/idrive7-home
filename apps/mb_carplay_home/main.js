'use strict';
// Dedicated, unprivileged OAP app. Uses the same interfaces as shakhid's
// iDrive Buttons and iDrive Touchpad, without their native companion services.
process.env.MGU_RENDERER = 'software';
const mgu = require('./kit/mgu');
const Car = require('./kit/car');
const { controller, CARPLAY } = require('./controller');
const { createTap, sender } = require('./hand');
const CCU = 'de.bmw.infotainment.controlelements.FrontCCU';
const CP = 'de.bmw.infotainment.a4a.carplay.CarPlayManager';
const HMC = 'de.bmw.infotainment.hmi.hmicontext.HMIContext';
const PLAYER = 'de.bmw.infotainment.entertainment.mediaplayer.MediaPlayer';
const GEAR = 'de.bmw.infrastructure.VehicleInformation';
const SPEED = 'de.bmw.infotainment.vehicle.Vehicle2';

function value(v, field) {
    return v && typeof v === 'object' ? (v[field] !== undefined ? v[field] : v.value) : v;
}
function phone(v) {
    const x = value(v, 'entryButtonSetup');
    return (typeof x === 'number' || typeof x === 'string') && Number.isFinite(+x) ? +x : 0;
}
function speed(v) {
    const x = v && v.speedVehicleCentreOfGravity;
    return typeof x === 'number' && x >= 0 && x < 65535 ? x / 64 : null;
}
function clock() { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; }
function available(s) {
    try { return !!(s && s.proxy && !s.error && (s.proxy.isAvailable ? s.proxy.isAvailable() : s.available)); }
    catch (e) { return false; }
}

function background(bg) {
    const { signals, settings, log } = bg;
    let ccu, cp, hmc, velocity, gear, player, sending = false;
    let result = 'Test in Park before enabling', projectedId = 0;
    const note = (s) => { result = s; log.info(s); };
    const udp = sender((s) => note('Touch error: ' + s));
    const hand = createTap(udp.send, setTimeout, clearTimeout);
    const up = () => [cp, hmc, velocity, gear].every(available);
    const call = (device, method, params) => {
        if (!available(device)) return Promise.reject(new Error('Service unavailable'));
        return signals.call(device.proxy, method, params, 1200);
    };
    const disable = () => {
        bg.spec.settings.forEach((s) => { if (settings.get(s.key) !== s.default) settings.set(s.key, s.default); });
        note('Shortcuts off - defaults restored');
    };
    // Read the car again immediately before dispatch. No coordinate is sent
    // on a stale screen, missing signal, moving car, active call or Siri.
    async function verify() {
        const get = (s, field) => s.proxy.getValue(field, 500);
        const quiet = (v, f) => [false, 0, 'false'].indexOf(value(v, f)) >= 0;
        if (!up() || speed(await get(velocity, 'statusCarSpeed2')) !== 0) return false;
        if (!(phone(await get(cp, 'entryButtonSetup')) > 0)) return false;
        for (const f of ['projectedSpeechActive', 'projectedTelephonyActive']) {
            if (!quiet(await get(cp, f), f)) return false;
        }
        const c = await get(hmc, 'currentGraphicalContext');
        return c && Number(c.visibleContext) === CARPLAY;
    }
    async function root() {
        if (sending || !available(player)) throw new Error('CarPlayMedia unavailable');
        sending = true;
        const send = (action) => call(player, 'sendButtonEvent', { button: 'ROOT', action });
        try {
            const down = await send('PRESS');
            await new Promise((resolve) => setTimeout(resolve, 120));
            return down;
        } finally {
            try { await send('RELEASE'); } finally { sending = false; }
        }
    }
    const ctl = controller({
        get: (k) => settings.get(k), now: clock, later: setTimeout, cancel: clearTimeout,
        note, available: up, disable, verify, tap: hand.tap, lift: hand.lift, root,
        readScreen: async () => {
            const v = await hmc.proxy.getValue('currentGraphicalContext', 500);
            return Number(v && v.visibleContext);
        },
        readButton: async (field) => {
            if (!available(ccu)) return;
            const v = await ccu.proxy.getValue('statusPushButtonsState', 150);
            return v && v[field];
        },
        project: () => call(cp, 'requestProjectedScreen', { url: '' }),
        native: () => call(cp, 'requestNativeScreen', { screenType: 'MAIN' }),
    });
    const set = ctl.update;
    const flag = (field, k) => (v) => set(k, [true, 1, 'true'].indexOf(value(v, field)) >= 0);
    settings.onChange(() => ctl.stop('setting changed'));
    if (bg.app && bg.app.on) bg.app.on('shutdown', () => { ctl.stop(); udp.close(); });
    async function start() {
        ccu = await signals.watch(CCU, '1', { statusPushButtonsState: ctl.buttons, statusRotaryEncoderState: ctl.knob }, log);
        hmc = await signals.watch(HMC, 'HMI_CID', {
            currentGraphicalContext: (v) => {
                const id = Number(v && v.visibleContext) || 0;
                if (id === CARPLAY) projectedId = id;
                set('screen', id);
            },
        }, log);
        gear = await signals.watch(GEAR, '1', {
            statusGearboxDrive: (v) => {
                const x = v && v.statusActualStageDrive;
                set('gear', ({ 1: 'P', 2: 'R', 3: 'N', 4: 'D' })[x] || x || '?');
            },
            DataPowerTrain2: (v) => {
                const g = Car.selectionOf(v && v.statusGearSelectionDrive);
                if (g && g.stage) set('gear', g.stage);
            },
        }, log);
        velocity = await signals.watch(SPEED, '1', { statusCarSpeed2: (v) => set('speed', speed(v)) }, log);
        cp = await signals.watch(CP, 'CarPlayManagerInst1', {
            entryButtonSetup: (v) => set('phone', phone(v)),
            projectedSpeechActive: flag('projectedSpeechActive', 'siri'),
            projectedTelephonyActive: flag('projectedTelephonyActive', 'call'),
        }, log);
        if (cp && cp.proxy) {
            await signals.on(cp.proxy, 'onScreenChange', (v) => {
                const x = value(v, 'screenOwner');
                if (x === 0 || x === 'PROJECTED') set('owner', 'PROJECTED');
                else if (x === 1 || x === 'NATIVE') set('owner', 'NATIVE');
            }, log).catch((e) => log.warn('Screen owner: ' + e));
        }
        player = await signals.watch(PLAYER, 'CarPlayMedia', {}, log);
    }
    const started = start().catch((e) => note('Startup: ' + String(e).slice(0, 60)));
    function info() {
        const s = ctl.state;
        return 'Gear ' + s.gear + ' | ' + (s.speed === null ? '?' : s.speed.toFixed(1)) + ' km/h | CP ' +
            (s.phone === null ? '?' : s.phone) + ' | display ' + (projectedId || 'unseen');
    }
    return { ctl, started, disable, info, result: () => result };
}

mgu.run({
    background,
    async start(ctx) {
        const { ui, background: b } = ctx;
        if (!b) return ui.text('STATUS', 'Background service unavailable');
        ui.onClick('BTN_TRY', () => b.ctl.test(false));
        ui.onClick('BTN_OPEN', () => b.ctl.test(true));
        ui.onClick('BTN_RESET', b.disable);
        let last = '';
        async function render() {
            const status = b.ctl.status(), result = b.result(), info = b.info();
            const rows = b.ctl.history();
            const view = JSON.stringify([status, result, info, rows]);
            if (last === view) return;
            await ui.text('STATUS', status);
            await ui.text('RESULT', result);
            await ui.text('INFO', info);
            await ui.text('LAST', rows[0] || 'No shortcut presses yet');
            await ui.text('PREVIOUS', rows[1] || 'Previous press will appear here');
            last = view;
        }
        ctx.loop('MAIN', 2, render);
        await render();
    },
});
