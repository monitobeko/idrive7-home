'use strict';
const assert = require('assert');
const { controller, CARPLAY } = require('../apps/mb_carplay_home/controller');
const { createTap } = require('../apps/mb_carplay_home/hand');
const spec = require('../apps/mb_carplay_home/app.json');
const tests = [];
const test = (label, fn) => tests.push({label, fn});

function rig(options) {
    let ms = 10000;
    let queue = [];
    const cfg = { enabled: true };
    spec.settings.forEach((s) => { cfg[s.key] = s.default; });
    Object.assign(cfg, {enabled: true}, options || {});
    const ev = [], log = [], touches = [];
    const later = (fn, delay) => { const task = { fn, at: ms + delay }; queue.push(task); return task; };
    const cancel = (t) => { if (t) t.cancelled = true; };
    async function advance(d) {
        const to = ms + d;
        for (;;) {
            await new Promise((resolve) => setImmediate(resolve));
            queue = queue.filter((x) => !x.cancelled).sort((a,b) => a.at - b.at);
            if (!queue.length || queue[0].at > to) break;
            const t = queue.shift();
            ms = t.at;
            t.fn();
        }
        ms = to;
    }
    const hand = createTap((buf) => {
        const raw = Buffer.concat(Array.from({length: 12}, (_,i) => buf.slice(20 + i*8, 24 + i*8)));
        assert.strictEqual(buf.length, 112);
        if (!raw[17]) { touches.push('clear'); return; }
        const type = raw[23] >> 4;
        touches.push(type);
        if (type === 1) ev.push('tap ' + raw.readUInt16BE(18) + '/' + raw.readUInt16BE(20));
    }, later, cancel);
    const ops = {
        get: (k) => cfg[k], later, cancel, now: () => ms, note: (s) => log.push(s),
        tap: hand.tap, lift: hand.lift, available: () => true,
        verify: async () => true, root: async () => { ev.push('root'); return {EntError:'OK'}; },
        project: async () => { ev.push('project'); later(() => setScreen(true), 100); return {RequestProjectedScreenError:'NO_ERROR'}; },
        native: async () => { ev.push('native'); setScreen(false); },
        disable: () => { cfg.enabled = false; ctl.stop(); },
    };
    const ctl = controller(ops);
    function setScreen(cp) { ctl.update('screen', cp ? CARPLAY : 20000); ctl.update('owner', cp ? 'PROJECTED' : 'NATIVE'); }
    const key = (n, v) => ctl.buttons({['frontOperationButton'+n]: v});
    const tilt = (d) => ctl.knob({frontRotaryEncoderDeflection:d, frontRotaryEncoderOperation:1, frontRotaryEncoderPushButton:0});
    ctl.update('phone',15); ctl.update('gear','P'); ctl.update('speed',0);
    setScreen(true);
    [1,2,3,4,5,6,7].forEach((n) => key(n,0));
    tilt(0);
    async function press(n, duration) { key(n,1); await advance(duration || 100); key(n,0); }
    return { cfg, ops, log, touches, ev, advance, key, tilt, ctl, setScreen, press };
}
test('A tap in BMW stays BMW', async () => {
    const r = rig(); r.setScreen(false); await r.advance(500);
    await r.press(1); await r.advance(5000); assert.deepStrictEqual(r.ev,[]);
});
test('MENU from CarPlay restores once and sends exactly one down/up', async () => {
    const r = rig(); r.key(1,1); r.setScreen(false); r.key(1,1);
    await r.advance(110); r.key(1,0); r.key(1,0); await r.advance(5000);
    assert.deepStrictEqual(r.ev,['project','tap 70/660']);
    assert.deepStrictEqual(r.touches,[1,2,2,2,3,'clear']);
});
test('Screen change arriving before button notification', async () => {
    const r = rig(); r.setScreen(false); await r.advance(60); await r.press(1); await r.advance(3000);
    assert.deepStrictEqual(r.ev,['project','tap 70/660']);
});
test('HOME and COM release to finger contact, then idle, run only once', async () => {
    for (const [k,n,up] of [['menu',1,'TASTE_BERUEHRT__S__ANGENAEHERT__VORHALT'],['com',4,4]]) {
        const r = rig({key:k});
        r.key(n,4); r.key(n,1); r.setScreen(false); await r.advance(130);
        r.key(n,up); await r.advance(60); r.key(n,0); await r.advance(4000);
        assert.deepStrictEqual(r.ev,['project','tap 70/660']);
        assert.ok(r.ctl.history()[0].includes('touch'));
    }
});
test('Invalid and unfilled button reports never trigger Home', async () => {
    for (const up of [3,7,'SIGNAL_UNGUELTIG','SIGNAL_UNBEFUELLT']) {
        const r = rig(); r.key(1,1); await r.advance(100); r.key(1,up); r.key(1,0);
        await r.advance(2000); assert.deepStrictEqual(r.ev,[]);
    }
});
test('A missed release can be recovered by a fresh controller read', async () => {
    const r = rig();
    r.ops.readButton = async (field) => { assert.strictEqual(field,'frontOperationButton1'); return 0; };
    r.key(1,1); r.setScreen(false); await r.advance(2000); r.key(1,0);
    assert.deepStrictEqual(r.ev,['project','tap 70/660']);
    assert.ok(r.ctl.history()[0].includes('read'));
    await r.press(1); await r.advance(2000);
    assert.deepStrictEqual(r.ev,['project','tap 70/660','tap 70/660']);
});
test('No fallback tap from an old button read or a real hold', async () => {
    for (const value of [1,2]) {
        const r = rig(); r.ops.readButton = async () => value;
        await r.press(1,700); await r.advance(2000); assert.deepStrictEqual(r.ev,['native']);
    }
    const r = rig(); r.ops.readButton = () => new Promise(resolve => r.ops.later(()=>resolve(0),100));
    r.key(1,1); await r.advance(350); r.key(2,1); await r.advance(3000); assert.deepStrictEqual(r.ev,[]);
});
test('Late BMW HOME screen is restored before dispatching the one tap', async () => {
    const r = rig(); await r.press(1); await r.advance(310);
    assert.deepStrictEqual(r.ev,[]); r.setScreen(false); await r.advance(4000);
    assert.deepStrictEqual(r.ev,['project','tap 70/660']);
});
test('Read the real display when BMW has not sent a screen notification', async () => {
    const r = rig(); let stale = true;
    r.ops.readScreen = async () => stale ? 20000 : r.ctl.state.screen;
    r.ops.later(() => { stale=false; },550);
    await r.press(1); await r.advance(3000);
    assert.deepStrictEqual(r.ev,['project','tap 70/660']);
});
test('A lost restore request or late BMW takeover gets just one more restore, never two taps', async () => {
    for (const lost of [true,false]) {
        const r = rig(); const project = r.ops.project;
        r.ops.project = async () => {
            if (lost && !r.ev.length) { r.ev.push('project'); return {}; }
            return project();
        };
        r.key(1,1); r.setScreen(false); await r.advance(100); r.key(1,0);
        await r.advance(700); if (!lost) r.setScreen(false); await r.advance(5000);
        assert.deepStrictEqual(r.ev,['project','project','tap 70/660']);
    }
});
test('COM waits for the Phone page even if the CarPlay context never changes', async () => {
    const r = rig({key:'com'}); await r.press(4); await r.advance(650);
    assert.deepStrictEqual(r.ev,[]); await r.advance(1200); assert.deepStrictEqual(r.ev,['tap 70/660']);
});
test('Optional COM hold runs from either screen without changing a short BMW HOME', async () => {
    for (const cp of [true,false]) {
        const r = rig({key:'comHold'}); r.setScreen(cp); await r.advance(800);
        await r.press(4); await r.advance(1600); assert.deepStrictEqual(r.ev,[]);
        await r.press(4,1100); await r.advance(3000); r.setScreen(false); await r.advance(500);
        await r.press(1); await r.advance(2000);
        assert.deepStrictEqual(r.ev,cp ? ['tap 70/660'] : ['project','tap 70/660']);
        assert.ok(r.ctl.history()[1].includes('COM'));
    }
});
test('Cancel before a retry when a new input, call, or shift intervenes', async () => {
    for (const interrupt of [r=>r.tilt(4),r=>r.key(2,1),r=>r.ctl.update('call',true),r=>r.ctl.update('gear','R')]) {
        const r = rig(); r.ops.project = async () => {r.ev.push('project'); return {};};
        r.key(1,1); r.setScreen(false); await r.advance(100); r.key(1,0);
        await r.advance(600); interrupt(r); await r.advance(5000); assert.deepStrictEqual(r.ev,['project']);
    }
});
test('Hold from BMW opens CarPlay only once, long reports ignored', async () => {
    const r = rig(); r.setScreen(false); await r.advance(600);
    r.key(1,1); await r.advance(499); assert.deepStrictEqual(r.ev,[]);
    await r.advance(1600); r.key(1,2); r.key(1,2); r.key(1,0); await r.advance(3000);
    assert.deepStrictEqual(r.ev,['project']);
});
test('Hold from CarPlay leaves BMW visible after a native MENU transition', async () => {
    const r = rig(); r.key(1,1); r.setScreen(false); await r.advance(750);
    r.key(1,0); await r.advance(3000); assert.deepStrictEqual(r.ev,[]);
    assert.strictEqual(r.ctl.state.screen,20000);
});
test('Hold can request BMW if CarPlay kept the screen', async () => {
    const r = rig(); await r.press(1,550); await r.advance(2000); assert.deepStrictEqual(r.ev,['native']);
});
test('A quick BMW HOME after a recognized hold stays in BMW', async () => {
    const r = rig(); await r.press(1,520); await r.press(1,120); await r.advance(2000);
    assert.deepStrictEqual(r.ev,['native']);
    assert.ok(r.ctl.history()[0].includes('HOME BMW up'));
});
test('An older display read cannot supersede a newer event or cancellation', async () => {
    for (const cancel of [true,false]) {
        const r = rig(); let once = true;
        r.ops.readScreen = async () => {
            if (!once) return r.ctl.state.screen;
            once = false;
            return new Promise(resolve=>r.ops.later(()=>resolve(CARPLAY),120));
        };
        await r.press(1); await r.advance(450); r.setScreen(false);
        if (cancel) r.ctl.stop('disabled');
        await r.advance(4000);
        assert.deepStrictEqual(r.ev,cancel ? [] : ['project','tap 70/660']);
    }
});
test('Refusal, absent projection and an invalid key read fail without a tap', async () => {
    for (const kind of ['refused','missing','invalid']) {
        const r = rig();
        r.ops.project = async () => {r.ev.push('project'); return kind === 'refused' ? {RequestProjectedScreenError:'INVALID_ARGUMENT'} : {};};
        r.ops.readButton = async () => 7;
        r.key(1,1); r.setScreen(false); await r.advance(100);
        if (kind !== 'invalid') r.key(1,0);
        await r.advance(6000);
        assert.deepStrictEqual(r.ev,kind === 'refused' ? ['project'] : kind === 'invalid' ? [] : ['project','project']);
    }
});
test('Taps on the four alternate keys, MENU still available', async () => {
    for (const [k,n] of [['com',4],['media',5],['nav',6],['map',7]]) {
        const r = rig({key:k}); await r.press(1); await r.advance(500);
        await r.press(n); await r.advance(2000);
        assert.deepStrictEqual(r.ev,['tap 70/660']);
    }
});
test('Left tilt waits for a deliberate hold and stops at one tap', async () => {
    const r = rig({key:'left'}); r.tilt(10); await r.advance(200); r.tilt(0);
    r.tilt('WEST_KURZ_GEDRUECKT'); await r.advance(2010); r.tilt('WEST_LANG_GEDRUECKT');
    assert.deepStrictEqual(r.ev,[]); await r.advance(250); r.tilt(0); await r.advance(3000);
    assert.deepStrictEqual(r.ev,['tap 70/660']);
});
test('One-shot calibration with shortcuts disabled and right sidebar', async () => {
    const r = rig({enabled:false, side:'right',inset:50,bottom:100});
    await r.press(1); await r.advance(400); r.setScreen(false); r.ctl.test(false); await r.advance(2500);
    assert.deepStrictEqual(r.ev,['project','tap 1870/620']);
});
test('Do not press on refusal, timeout, fresh check failure or interrupted screen', async () => {
    for (const kind of ['refused','missing','read','interrupted','stale','disabled']) {
        const r = rig(); r.setScreen(false);
        if (kind === 'refused') r.ops.project = async () => ({RequestProjectedScreenError:'INVALID_ARGUMENT'});
        if (kind === 'missing') r.ops.project = async () => ({});
        if (kind === 'read') r.ops.verify = async () => false;
        if (kind === 'stale') r.ops.verify = () => new Promise(resolve => r.ops.later(() => resolve(true),4900));
        r.ctl.test(false); await r.advance(300);
        if (kind === 'interrupted') r.setScreen(false);
        if (kind === 'disabled') r.ctl.stop();
        await r.advance(8000);
        assert.deepStrictEqual(r.touches,[],kind);
    }
});
test('Reject during motion, no data, no phone, call or Siri, including mid-request', async () => {
    for (const [k,v] of [['speed',0.1],['gear','D'],['gear','?'],['speed',null],['phone',null],['phone',0],['siri',true],['call',true]]) {
        const r = rig(); await r.press(1); r.ctl.update(k,v); await r.advance(2000);
        await r.press(1,700); r.ctl.test(false); await r.advance(2000); assert.deepStrictEqual(r.ev,[],k);
    }
});
test('Other buttons, knob changes or a chord cancel pending input', async () => {
    for (const other of [(r) => r.key(2,1), (r) => r.tilt(4), (r) => r.ctl.knob({frontRotaryEncoderOperation:3,frontRotaryEncoderDeflection:0})]) {
        const r = rig(); await r.press(1); other(r); await r.advance(500); assert.deepStrictEqual(r.ev,[]);
    }
    const r = rig(); r.key(1,1); r.key(4,1); r.key(1,0); await r.advance(1200); assert.deepStrictEqual(r.ev,[]);
});
test('Always send touch-up on an interruption', async () => {
    const r = rig(); await r.press(1); await r.advance(720); r.ctl.update('gear','D'); await r.advance(1000);
    assert.deepStrictEqual(r.touches,[1,2,3,'clear']);
});
test('ROOT is opt-in and does not fall back to a tap', async () => {
    const r = rig({method:'root'}); await r.press(1); await r.advance(1000); assert.deepStrictEqual(r.ev,['root']);
    r.ops.root = async () => ({EntError:'NOT_SUPPORTED'}); await r.press(1); await r.advance(1000);
    assert.deepStrictEqual(r.touches,[]); assert.ok(r.log.pop().includes('NOT_SUPPORTED'));
});
test('Observe mode never sends anything', async () => {
    const r = rig({method:'trace'}); await r.press(1); await r.press(1,1000); r.ctl.test(false);
    assert.deepStrictEqual(r.ev,[]); assert.ok(r.log.includes('Observed menu -> home'));
});
test('Missing services or out-of-range coordinates cannot generate taps', async () => {
    const r = rig({inset:1200}); r.ctl.test(false); await r.advance(500); r.cfg.inset=70;
    r.ops.available = () => false; await r.press(1); await r.advance(800); assert.deepStrictEqual(r.ev,[]);
});
test('25 second MENU reset disables the shortcut', async () => {
    const r = rig(); r.key(1,'TASTE_KURZ_GEDRUECKT'); await r.advance(25100);
    assert.strictEqual(r.cfg.enabled,false);
});
(async () => { for (const t of tests) { await t.fn(); console.log('ok', t.label); } console.log(tests.length + ' controller tests passed'); })()
    .catch((e) => { console.error(e); process.exitCode = 1; });
