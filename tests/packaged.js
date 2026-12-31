'use strict';
// Run the staged entry point with stubbed signal proxies and an in-memory
// touchscreen. Production code cannot access the network in this harness.
const assert = require('assert');
const path = require('path');
const dgram = require('dgram');
const root = path.resolve(__dirname, '../dist/mb_carplay_home/source');
const spec = require(root + '/javascript/kit/app-spec.json');
const manifest = require(root + '/manifest.json');
const mgu = require.resolve(root + '/javascript/kit/mgu');
const frames = [], calls = [], handlers = {}, changes = [], cfg = {}, rows = {}, buttons = {};
let app, whenShutdown;
dgram.createSocket = () => ({
    send(b, start, n, port, ip, cb) {
        assert.strictEqual(ip, '127.0.0.1');
        assert.strictEqual(n, 112);
        assert.strictEqual(port, 30567);
        frames.push(Buffer.from(b)); cb(null);
    },
    on() {}, close() {},
});
require.cache[mgu] = { loaded:true, exports:{run(a) { app = a; }} };
require(root + '/javascript/app.js');
spec.settings.forEach((s) => { cfg[s.key] = s.default; });
cfg.settle = 300;
const settings = {get:(k) => cfg[k], set:(k,v) => {cfg[k]=v; changes.forEach((fn) => fn(k,v));}, onChange:(fn) => changes.push(fn)};
const values = {
    projectedSpeechActive:false, projectedTelephonyActive:false, entryButtonSetup: {entryButtonSetup:'15'},
    currentGraphicalContext:{visibleContext:20000}, statusCarSpeed2:{speedVehicleCentreOfGravity:0},
};
function update(f,v) { values[f] = v; handlers[f](v); }
function screen(cp) {
    update('currentGraphicalContext',{visibleContext:cp ? 21238 : 20000});
    update('onScreenChange',{screenOwner:cp ? 'PROJECTED':'NATIVE'});
}
let refuse = false;
const signals = {
    async watch(i, inst, h) {
        const p = manifest.proxies[i];
        assert.strictEqual(p.instances, inst);
        Object.keys(h).forEach((f) => {
            assert.ok(p.attributes[f].includes('s'));
            handlers[f] = h[f];
            if (f in values) h[f](values[f]);
        });
        return {available:true, proxy:{inst, p, isAvailable:() => true, getValue: async (f) => {
            assert.ok(p.attributes[f].includes('r')); return values[f];
        }}};
    },
    async on(p, f, fn) { assert.ok(p.p.broadcasts.includes(f)); handlers[f] = fn; },
    async call(p, m, args) {
        assert.ok(p.p.methods.includes(m)); calls.push([p.inst,m,args]);
        if (m === 'requestProjectedScreen') {
            assert.deepStrictEqual(args,{url:''}); screen(true); return {RequestProjectedScreenError:0};
        }
        if (m === 'requestNativeScreen') { screen(false); return {}; }
        assert.strictEqual(m,'sendButtonEvent'); assert.strictEqual(p.inst,'CarPlayMedia');
        if (refuse && args.action === 'PRESS') throw new Error('test refusal');
        return {EntError:'OK'};
    },
};
const wait = (ms) => new Promise(resolve => setTimeout(resolve,ms));
(async () => {
    const b = app.background({app:{on:(name, fn) => {if (name === 'shutdown') whenShutdown=fn;}},
        settings, signals, spec, log:{info() {},warn() {}}});
    await b.started;
    let render;
    await app.start({background:b, loop:(name, fps, fn) => {render=fn;}, ui:{
        text:(name, s) => { rows[name] = s; }, onClick:(k, fn) => { buttons[k] = fn; },
    }});
    assert.ok(rows.STATUS.includes('Park'));
    update('DataPowerTrain2',{statusGearSelectionDrive:3});
    update('statusPushButtonsState',{frontOperationButton1:0});
    await render();
    assert.ok(rows.STATUS.includes('ready'));
    await buttons.BTN_TRY(); await wait(140);
    assert.deepStrictEqual(calls.map(x=>x[1]),['requestProjectedScreen']);
    assert.strictEqual(frames.length,6);
    assert.strictEqual(frames[0][63] >> 4,1);
    assert.strictEqual(frames[4][63] >> 4,3);
    await render(); assert.ok(rows.RESULT.includes('Tap sent'));
    console.log('ok packaged UI, real manifest subscriptions and one-shot test');
    screen(false);
    await buttons.BTN_OPEN();
    assert.strictEqual(frames.length,6);
    settings.set('enabled',true);
    settings.set('method','root');
    update('statusPushButtonsState',{frontOperationButton1:'TASTE_KURZ_GEDRUECKT'});
    update('statusPushButtonsState',{frontOperationButton1:'KEINE_BETAETIGUNG'});
    await wait(750);
    assert.deepStrictEqual(calls.slice(-2).map(x=>x[2]),[{button:'ROOT',action:'PRESS'},{button:'ROOT',action:'RELEASE'}]);
    refuse = true;
    await buttons.BTN_TRY(); await render();
    assert.ok(rows.RESULT.includes('refusal'));
    assert.strictEqual(calls[calls.length-1][2].action,'RELEASE');
    console.log('ok experimental ROOT release on success and exception');
    const before = calls.length;
    settings.set('method','tap');
    for (const [k,v] of [['projectedSpeechActive',true],['projectedTelephonyActive',true],
        ['entryButtonSetup',0],['currentGraphicalContext',{visibleContext:20000}],['statusCarSpeed2',{speedVehicleCentreOfGravity:2}]]) {
        const old = values[k];
        values[k] = v; // missed notification, must still be caught by fresh getter
        await buttons.BTN_TRY();
        values[k] = old;
    }
    update('statusGearboxDrive',{statusActualStageDrive:'D'});
    await buttons.BTN_TRY();
    update('statusGearboxDrive',{statusActualStageDrive:1});
    update('statusCarSpeed2',{speedVehicleCentreOfGravity:65535});
    await buttons.BTN_TRY();
    assert.strictEqual(frames.length,6);
    assert.strictEqual(calls.length,before);
    update('statusCarSpeed2',{speedVehicleCentreOfGravity:0});
    screen(true);
    update('statusPushButtonsState',{frontOperationButton1:1,frontOperationButton4:0});
    screen(false);
    update('statusPushButtonsState',{frontOperationButton1:4,frontOperationButton4:0});
    update('statusPushButtonsState',{frontOperationButton1:0,frontOperationButton4:0});
    await wait(1100); await render();
    assert.strictEqual(frames.length,12);
    assert.ok(rows.LAST.includes('HOME CP touch') && rows.LAST.includes('open1') && rows.LAST.includes('Tap sent'),rows.LAST);
    assert.strictEqual(calls.length,before+1);
    assert.strictEqual(calls[before][1],'requestProjectedScreen');
    settings.set('key','com');
    update('statusPushButtonsState',{frontOperationButton1:0,frontOperationButton4:1});
    values.statusPushButtonsState={frontOperationButton1:0,frontOperationButton4:0}; // getter only
    await wait(980); await render();
    assert.strictEqual(frames.length,18);
    assert.ok(rows.PREVIOUS.includes('HOME CP touch'));
    assert.ok(rows.LAST.includes('COM CP read') && rows.LAST.includes('Tap sent'),rows.LAST);
    settings.set('key','comHold');
    screen(false);
    await wait(350);
    update('statusPushButtonsState',{frontOperationButton1:0,frontOperationButton4:1});
    await wait(1650);
    update('statusPushButtonsState',{frontOperationButton1:0,frontOperationButton4:0});
    await render();
    assert.strictEqual(frames.length,24);
    assert.ok(rows.LAST.includes('COM BMW hold') && rows.LAST.includes('Tap sent'),rows.LAST);
    assert.strictEqual(calls.length,before+2);
    console.log('ok packaged HOME restore, COM release recovery, COM hold and both history rows');
    buttons.BTN_RESET();
    assert.strictEqual(cfg.enabled,false);
    whenShutdown();
    console.log('ok fresh reads, parking safeguards, reset and shutdown');
})().catch((e) => { console.error(e); process.exitCode = 1; });
