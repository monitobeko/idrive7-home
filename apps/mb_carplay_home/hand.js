'use strict';
// Adapted from shakhid's MIT iDrive Touchpad hand.js. Only a single tap is needed.
// Always lift the finger, including when a screen change cancels a tap.
const dgram = require('dgram');
const PORT = 30567, W = 1920, H = 720;
const DOWN = 1, MOVE = 2, UP = 3;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** One frame of the display. fingers = [{ x, y, ev, id }] in screen px, [] = none. 16 bytes of header, 96 of payload. */
function pdu(fingers) {
    const d = Buffer.alloc(48), b = Buffer.alloc(112);
    d[4] = 0x80; d[17] = fingers.length;
    fingers.forEach((f, i) => {
        const o = 18 + 6 * i;
        d.writeUInt16BE(clamp(Math.round(f.x), 0, W - 1), o); d.writeUInt16BE(clamp(Math.round(f.y), 0, H - 1), o + 2);
        d[o + 4] = 50; d[o + 5] = f.ev << 4 | (f.id || 0);
    });
    b.writeUInt32BE(0xB0048002, 0); b.writeUInt32BE(96, 4);
    for (let w = 0; w < 12; w++) d.copy(b, 20 + 8 * w, 4 * w, 4 * w + 4);
    return b;
}

/** The sender: a UDP socket to the HMI on this unit, made at the first touch. */
function sender(log) {
    let s = null;
    return {
        send(buf) {
            try {
                if (!s) {
                    const sock = dgram.createSocket('udp4');
                    sock.on('error', (e) => {
                        if (s === sock) s = null;
                        try { sock.close(); } catch (_) { /* already closed */ }
                        log('Socket error ' + e.message);
                    });
                    if (sock.unref) sock.unref();
                    s = sock;
                }
                s.send(buf, 0, buf.length, PORT, '127.0.0.1', (e) => { if (e) log('Send error ' + e.message); });
                return true;
            } catch (e) { log('Socket failed ' + e.message); return false; }
        },
        close() { if (s) { try { s.close(); } catch (e) { /* closed */ } s = null; } },
    };
}

function createTap(send, later, cancel) {
    let point, timer;
    function frame(ev) {
        return send(pdu([{ x: point.x, y: point.y, ev, id: 0 }]));
    }
    function lift() {
        if (!point) return;
        cancel(timer);
        try { frame(UP); } finally { point = null; send(pdu([])); }
    }
    function tap(p) {
        if (point) return false;
        point = p;
        let count = 0;
        function step() {
            if (++count === 4) return lift();
            timer = later(step, 20);
            frame(MOVE);
        }
        if (frame(DOWN) === false) { point = null; return false; }
        timer = later(step, 20);
        return true;
    }
    return { tap, lift };
}

module.exports = { createTap, sender, W, H };
