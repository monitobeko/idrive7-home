'use strict';
// HOME (called MENU in the upstream app) reaches BMW on key-down.
// Remember where the press began before dispatching
// anything. Never retry a Home command: a second tap would reverse the first.
const { W, H } = require('./hand');
const { createKeyReset } = require('./keyreset');
const CARPLAY = 21238; // G30's projected context, measured by shakhid in NAV Probe
const NAMES = { 1: 'menu', 4: 'com', 5: 'media', 6: 'nav', 7: 'map' };
const GRACE = 300; // match the upstream allowance for an early screen notification
const BMW_DELAY = 500, RESTORE_WAIT = 700, RESTORE_WINDOW = 1600;
const DOWN = 'TASTE_KURZ_GEDRUECKT', HELD = 'TASTE_LANG_GEDRUECKT';
const pressed = (s) => s === DOWN || s === HELD || s === 1 || s === 2;
// FrontOperationButtonX: 4 means finger near/on the key, without pressing.
// Only a transition FROM a pressed state counts. Never treat 3 or 7 as up.
function released(s) {
    if (s === 0 || s === 'KEINE_BETAETIGUNG') return 'up';
    if (s === 4 || /^TASTE_BERUEHRT_/.test(s)) return 'touch';
    return null;
}
const label = (key) => key === 'menu' ? 'HOME' : key.toUpperCase();
const failed = (c) => c !== undefined && [0, 'NO_ERROR', 'OK'].indexOf(c) < 0;
const valid = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

function controller(o) {
    const { get, now, later, cancel, note } = o;
    const state = { screen: 0, owner: null, phone: null, gear: '?', speed: null, siri: false, call: false };
    const seen = {}, recent = [];
    let screenRevision = 0;
    let lastExit = -Infinity, active = null, job = null, generation = 0, tilt = null, rotary, pushed;
    const foreground = () => state.screen === CARPLAY && state.owner !== 'NATIVE';
    const parked = () => state.gear === 'P' && state.speed === 0;
    const ready = () => parked() && state.phone > 0 && !state.siri && !state.call && o.available();
    const reset = createKeyReset({ setTimeout: later, clearTimeout: cancel, reset: o.disable });
    const trace = () => get('method') === 'trace';

    function record(h, outcome) {
        if (!h) return;
        if (recent[0] !== h) {
            recent.unshift(h);
            recent.length = Math.min(2, recent.length);
        }
        const request = h.asks ? ' open' + h.asks : '';
        h.line = label(h.key) + ' ' + h.origin + ' ' + h.edge + request + ' | ' + outcome;
    }

    function clearTimers(h) {
        cancel(h.timer);
        if (h.probe) cancel(h.probe);
    }

    function stop(why) {
        const busy = active || job;
        const h = active || (job && job.gesture);
        generation++;
        if (active) clearTimers(active);
        active = null;
        job = null;
        o.lift();
        if (busy && why) { record(h, why); note('Cancelled: ' + why); }
    }

    function update(k, v) {
        if (state[k] === v) return;
        const before = foreground();
        state[k] = v;
        if (k === 'screen' || k === 'owner') screenRevision++;
        if (before && !foreground()) {
            // A transition already attributed to a press is not evidence that
            // the NEXT press started in CarPlay.
            lastExit = active || job ? -Infinity : now();
        }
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
    async function run(action, source, gesture) {
        if (!ready()) { record(gesture, reason()); return note(reason()); }
        if (trace()) { record(gesture, 'observe ' + action); return note('Observed ' + source + ' -> ' + action); }
        const buttonHome = gesture && action === 'home' && source !== 'left';
        const start = now();
        const j = job = { id: ++generation, arrived: false, deadline: start + 4800, gesture };
        const current = () => job === j && j.id === generation;
        const live = () => current() && ready() && now() <= j.deadline;
        const done = (message) => {
            if (current()) { job = null; record(gesture, message); note(message); }
        };
        // A notification may still describe the screen from before BMW handled
        // the key. An older asynchronous reply must not undo a newer event.
        async function refresh() {
            if (!o.readScreen || !live()) return;
            const rev = screenRevision;
            const id = await o.readScreen();
            if (live() && rev === screenRevision && Number.isInteger(id) && id > 0) update('screen', id);
        }
        async function project() {
            if (gesture) { gesture.asks++; record(gesture, 'opening'); }
            const r = await o.project();
            if (failed(r && r.RequestProjectedScreenError)) throw new Error('CarPlay refused to open');
        }
        // Wait for BMW's native page to finish opening. Even if COM leaves
        // CarPlay in front, Phone can still be animating over the old page.
        // Retry only projection, only within the original transition window.
        // The finger down/up pair below is deliberately outside this loop.
        async function restoreForButton() {
            const settle = get('settle');
            await sleep(Math.max(0, gesture.start + BMW_DELAY - now(), start + 120 - now()));
            await refresh();
            let stableAt = start;
            while (live()) {
                if (!foreground()) {
                    if (gesture.asks >= 2 || now() - start > RESTORE_WINDOW) return false;
                    const sent = now();
                    await project();
                    while (live() && !foreground() && now() - sent < RESTORE_WAIT) await sleep(50);
                    if (live() && !foreground()) await refresh();
                    stableAt = now();
                    continue;
                }
                const rev = screenRevision;
                while (live() && rev === screenRevision && now() < stableAt + settle) {
                    await sleep(Math.min(50, stableAt + settle - now()));
                }
                if (!live()) return false;
                await refresh();
                if (live() && foreground() && rev === screenRevision) return true;
                stableAt = now();
            }
            return false;
        }
        try {
            if (action === 'native') {
                if (!foreground()) return done('HOME returned to iDrive');
                await o.native();
                return done('Requested iDrive');
            }
            if (source === 'left' && !foreground()) return done('Left CarPlay');
            if (buttonHome) {
                if (!await restoreForButton()) return done('CarPlay did not settle');
            } else {
                // Leave the one-shot test, tilt and HOME toggle independent of
                // the physical button recovery policy.
                const reopen = !foreground();
                if (reopen) {
                    await project();
                    while (live() && !foreground()) await sleep(50);
                }
                if (!live() || !foreground()) return done('CarPlay did not appear');
                if (action === 'open') return done('CarPlay opened');
                j.arrived = true;
                if (reopen) await sleep(get('settle'));
            }
            j.arrived = true;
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

    function begin(key, field) {
        stop('new input');
        const start = now(), front = foreground();
        const cp = front || start - lastExit < GRACE;
        lastExit = -Infinity;
        const comHold = key === 'com' && get('key') === 'comHold';
        const toggle = key === 'menu' && get('toggle');
        if (!get('enabled') || !(key === get('key') || toggle || comHold)) return;
        const h = { key, cp, start, comHold, origin: front ? 'CP' : cp ? 'CP*' : 'BMW',
            hold: key === 'left' ? 2200 : comHold ? 1000 : get('hold'), edge: 'down', asks: 0 };
        if (!ready()) { record(h, reason()); return note(reason()); }
        active = h;
        record(h, 'waiting');
        if (trace()) note('Down: ' + key + (cp ? ' in CarPlay' : ' in iDrive'));
        h.timer = later(() => { if (active === h) hold(h); }, h.hold);
        // If a release notification was missed, consult the same
        // FrontCCU field once before deciding whether this is a long hold.
        if (field && o.readButton) {
            h.probe = later(async () => {
                if (active !== h || !ready()) return;
                try {
                    const v = await o.readButton(field);
                    if (active !== h || now() >= h.start + h.hold) return;
                    if (released(v)) {
                        seen[key] = false;
                        if (key === 'menu') reset.onButtons({frontOperationButton1: v});
                        release(key, 'read');
                    } else if (v !== undefined && !pressed(v)) stop('invalid button read');
                } catch (_) { /* wait for the real notification */ }
            }, Math.min(320, h.hold - 100));
        }
    }

    function hold(h) {
        active = null;
        clearTimers(h);
        h.edge = 'hold ' + Math.round(now() - h.start) + 'ms';
        record(h, 'stock');
        if (!get('enabled') || !ready()) return;
        if (h.comHold) run('home', 'hold COM', h);
        else if (h.key === 'left' && h.cp && foreground()) run('home', 'left', h);
        else if (h.key === 'menu' && get('toggle')) run(h.cp ? 'native' : 'open', 'hold HOME', h);
    }

    function release(key, edge) {
        if (!active || active.key !== key) return;
        const h = active;
        if (now() - h.start >= h.hold) return hold(h);
        clearTimers(h);
        active = null;
        h.edge = (edge || 'up') + ' ' + Math.round(now() - h.start) + 'ms';
        if (h.cp && key !== 'left' && get('enabled') && key === get('key')) {
            record(h, 'waiting');
            run('home', key, h);
        } else {
            record(h, 'stock');
            if (trace()) note('Stock ' + key);
        }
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
            const edge = released(v[b]);
            if (is) downs.push({key, field:b});
            else if (edge) ups.push({key, edge});
            else if (active && active.key === key) stop('invalid ' + String(v[b]).slice(0,20));
        });
        if (downs.length && Object.keys(seen).filter((k) => seen[k]).length > 1) return stop('multiple keys');
        if (downs.length) begin(downs[0].key, downs[0].field);
        else ups.forEach((v) => release(v.key, v.edge));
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
        history: () => recent.map((h) => h.line),
        test(openOnly) { stop(); return run(openOnly ? 'open' : 'home', 'test'); },
        status() { return ready() ? 'Parked | iPhone ready | ' + (get('enabled') ? 'shortcuts on' : 'shortcuts off') : reason(); }
    };
}

module.exports = { controller, CARPLAY };
