'use strict';
// MENU reaches BMW on key-down. Remember where the press began before dispatching
// anything. Never retry a Home command: a second tap would reverse the first.
const { W, H } = require('./hand');
const { createKeyReset } = require('./keyreset');
const CARPLAY = 21238; // G30's projected context, measured by shakhid in NAV Probe
const NAMES = { 1: 'menu', 4: 'com', 5: 'media', 6: 'nav', 7: 'map' };
const GRACE = 220; // a screen notification can precede the key notification
const DOWN = 'TASTE_KURZ_GEDRUECKT', HELD = 'TASTE_LANG_GEDRUECKT';
const pressed = (s) => s === DOWN || s === HELD || s === 1 || s === 2;
const failed = (c) => c !== undefined && [0, 'NO_ERROR', 'OK'].indexOf(c) < 0;
const valid = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

function controller(o) {
    const { get, now, later, cancel, note } = o;
    const state = { screen: 0, owner: null, phone: null, gear: '?', speed: null, siri: false, call: false };
    const seen = {};
    let lastExit = -Infinity, active = null, job = null, generation = 0, tilt = null, rotary, pushed;
    const foreground = () => state.screen === CARPLAY && state.owner !== 'NATIVE';
    const parked = () => state.gear === 'P' && state.speed === 0;
    const ready = () => parked() && state.phone > 0 && !state.siri && !state.call && o.available();
    const reset = createKeyReset({ setTimeout: later, clearTimeout: cancel, reset: o.disable });
    const trace = () => get('method') === 'trace';

    function stop(why) {
        const busy = active || job;
        generation++;
        if (active) cancel(active.timer);
        active = null;
        job = null;
        o.lift();
        if (busy && why) note('Cancelled: ' + why);
    }

    function update(k, v) {
        if (state[k] === v) return;
        const before = foreground();
        state[k] = v;
        if (before && !foreground()) lastExit = now();
        if (!parked() || !(state.phone > 0) || state.call || state.siri) {
            lastExit = -Infinity;
            stop('Park, phone or call state');
        } else if (k === 'screen' || k === 'owner') {
            if (!foreground()) {
                o.lift();
                if (job && job.arrived) stop('left CarPlay');
            }
        }
    }

    function reason() {
        if (!parked()) return 'Need Park and zero speed';
        if (!(state.phone > 0)) return 'Connect an iPhone to CarPlay';
        if (state.call || state.siri) return 'Call or Siri active';
        return 'Waiting for services';
    }

    // One transaction per physical gesture. Re-check the screen and car after
    // every async operation. A new input always invalidates an older request.
    const sleep = (ms) => new Promise((resolve) => later(resolve, ms));
    async function run(action, source) {
        if (!ready()) return note(reason());
        if (trace()) return note('Observed ' + source + ' -> ' + action);
        const j = job = { id: ++generation, arrived: false, deadline: now() + 4800 };
        const current = () => job === j && j.id === generation;
        const live = () => current() && ready() && now() <= j.deadline;
        const done = (message) => { if (current()) { job = null; note(message); } };
        try {
            if (action === 'native') {
                if (!foreground()) return done('MENU returned to iDrive');
                await o.native();
                return done('Requested iDrive');
            }
            // Let BMW process the originating key before restoring projection.
            // A long tilt only works in the existing projection. Never reopen it.
            if (source === 'left' && !foreground()) return done('Left CarPlay');
            if (action === 'home' && source !== 'left' && source !== 'test') await sleep(140);
            if (!live()) return done('Cancelled before opening');
            const reopen = !foreground();
            if (reopen) {
                const r = await o.project();
                if (failed(r && r.RequestProjectedScreenError)) return done('CarPlay refused to open');
                while (live() && !foreground()) await sleep(50);
            }
            if (!live() || !foreground()) return done('CarPlay did not appear');
            if (action === 'open') return done('CarPlay opened');
            j.arrived = true;
            if (reopen) await sleep(get('settle'));
            if (!live() || !foreground()) return done('Cancelled before check');
            const check = await o.verify();
            if (!live() || !foreground() || !check) return done('Screen or Park check failed');
            if (get('method') === 'root') {
                const r = await o.root();
                return done(failed(r && r.EntError) ? 'ROOT: ' + r.EntError : 'ROOT sent - verify on screen');
            }
            if (get('method') !== 'tap') return done('Choose a Home method');
            const x = get('inset'), y = get('bottom'), side = get('side');
            if (!valid(x, 30, 150) || !valid(y, 30, 150) || !/^(left|right)$/.test(side)) return done('Bad calibration');
            const p = { x: side === 'right' ? W - x : x, y: H - y };
            done(o.tap(p) ? 'Tap sent at ' + p.x + ', ' + p.y : 'Tap unavailable');
        } catch (e) { done('Failed: ' + String(e && e.message || e).slice(0, 60)); }
    }

    function begin(key) {
        stop('new input');
        const cp = foreground() || now() - lastExit < GRACE;
        lastExit = -Infinity;
        if (!get('enabled') || !(key === get('key') || (key === 'menu' && get('toggle')))) return;
        if (!ready()) return note(reason());
        if (!cp && (key !== 'menu' || !get('toggle'))) return;
        const h = active = { key, cp, start: now(), hold: key === 'left' ? 2200 : get('hold') };
        if (trace()) note('Down: ' + key + (cp ? ' in CarPlay' : ' in iDrive'));
        h.timer = later(() => { if (active === h) hold(h); }, h.hold);
    }

    function hold(h) {
        active = null;
        cancel(h.timer);
        if (!get('enabled') || !ready()) return;
        if (h.key === 'left' && h.cp && foreground()) run('home', 'left');
        else if (h.key === 'menu' && get('toggle')) run(h.cp ? 'native' : 'open', 'hold MENU');
    }

    function release(key) {
        if (!active || active.key !== key) return;
        const h = active;
        if (now() - h.start >= h.hold) return hold(h);
        cancel(h.timer);
        active = null;
        if (h.cp && key !== 'left' && get('enabled') && key === get('key')) run('home', key);
        else if (trace()) note('Stock ' + key);
    }

    function buttons(v) {
        if (!v || typeof v !== 'object') return;
        reset.onButtons(v);
        // Ignore the initial sample for a key already held when the app started.
        const downs = [], ups = [];
        Object.keys(v).forEach((b) => {
            const m = /^frontOperationButton(\d+)$/.exec(b);
            if (!m) return;
            const key = NAMES[m[1]] || b, is = pressed(v[b]), prev = seen[key];
            seen[key] = is;
            if (prev === undefined || prev === is) return;
            if (is) downs.push(key);
            else if (v[b] === 0 || v[b] === 'KEINE_BETAETIGUNG') ups.push(key);
            else if (active && active.key === key) stop('invalid button state');
        });
        if (downs.length && Object.keys(seen).filter((k) => seen[k]).length > 1) return stop('multiple keys');
        if (downs.length) begin(downs[0]);
        else ups.forEach(release);
    }

    function knob(v) {
        if (!v) return;
        const d = v.frontRotaryEncoderDeflection;
        const next = d === 10 || d === 11 || /^WEST_(KURZ|LANG)/.test(d) ? 'left'
            : d === 0 || d === 'MITTELSTELLUNG' ? 'centre' : 'other';
        const rotated = rotary !== undefined && v.frontRotaryEncoderOperation !== rotary;
        const click = pushed !== undefined && !pressed(pushed) && pressed(v.frontRotaryEncoderPushButton);
        rotary = v.frontRotaryEncoderOperation;
        pushed = v.frontRotaryEncoderPushButton;
        if (rotated || click) stop('knob input');
        if (next === tilt) return;
        const old = tilt;
        tilt = next;
        if (!old) return;
        if (next === 'left') begin('left');
        else if (next === 'other') stop('other tilt');
        else if (old === 'left') release('left');
    }
    return {
        update, state, stop, buttons, knob,
        test(openOnly) { stop(); return run(openOnly ? 'open' : 'home', 'test'); },
        status() { return ready() ? 'Parked | iPhone ready | ' + (get('enabled') ? 'shortcuts on' : 'shortcuts off') : reason(); }
    };
}

module.exports = { controller, CARPLAY };
