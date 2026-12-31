'use strict';
// Load the full vendored runtime against the actual generated layout. Only the
// car's proprietary OnlineApp and logging surface are replaced.
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const {EventEmitter} = require('events');
const Module = require('module');
const base = path.resolve(__dirname, '../dist/mb_carplay_home');
const layout = require(base + '/source/rhmiData/uiDescriptions/ID7/uiDescription.json');
const spec = require(base + '/source/javascript/kit/app-spec.json');
const components = {}, writes = {}, errors = [];
function add(c) {
    const obj = components[c.name] = new EventEmitter();
    obj.setValue = (...args) => { writes[c.name] = args; return Promise.resolve(); };
    obj.updateResources = () => Promise.resolve();
}
Object.keys(layout.containers).forEach((id) => {
    const c = layout.containers[id];
    add(c);
    Object.keys(c.components).forEach((key) => add(c.components[key]));
});
let mapped = false;
const timer = setTimeout(() => { console.error('Startup timeout', errors); process.exit(1); }, 8000);
const data = path.join(base,'data');
if (!fs.existsSync(data)) fs.mkdirSync(data);
class FakeApp extends EventEmitter {
    constructor() {
        super();
        this.rhmiApplication = Object.assign(new EventEmitter(), {
            getByName: (name) => components[name],
            mapEntryState: async (uuid, state) => { mapped = !!uuid && state === components.MAIN; },
        });
    }
    async start() {}
    async registerActive() {}
    async initialized() {
        setImmediate(() => {
            clearTimeout(timer);
            assert.ok(mapped);
            assert.deepStrictEqual(errors,[]);
            assert.ok(writes.STATUS && writes.RESULT && writes.INFO);
            assert.ok(writes.LAST && writes.PREVIOUS);
            assert.ok(spec.settings.find((s) => s.key === 'key').options.some((x) => x[0] === 'comHold'));
            spec.settings.forEach((s) => {
                const name = 'SET_' + s.key.toUpperCase();
                assert.ok(writes[name], name + ' missing initial value');
                assert.strictEqual(components[name].listenerCount('action'),1);
            });
            ['BTN_TRY','BTN_RESET','BTN_OPEN'].forEach((n) => assert.strictEqual(components[n].listenerCount('action'),1));
            console.log('ok complete menu startup, all settings and actions bound');
        });
    }
}
const original = Module._load;
Module._load = function (name, parent, main) {
    if (name === 'oap-sdk') return {
        OnlineApp:FakeApp,
        logging:{getSDKLogger:() => ({info() {},warn() {},debug() {},error(s) {errors.push(s);}})},
    };
    return original.call(this,name,parent,main);
};
require(base + '/source/javascript/app.js');
