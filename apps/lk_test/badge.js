'use strict';
/**
 * The car's name over the phone's map on the instrument cluster: an image layer on cluster-render's
 * "map" target (the central area under the gauges), drawn only while another app's video layer
 * there (Maps on cluster) is shown, so it never takes the area by itself.
 */
const fs = require('fs');
const { Canvas } = require('./kit/canvas');

const CLIENT = '/var/opt/cluster-render/current/cluster_render_client.js';
const APP = 'pulse-badge';
const W = 260, H = 96, MAP_W = 1088;
const STRIPES = ['#3fa9f5', '#1c3f9c', '#e4262a'];      // M light blue, dark blue, red

/** The badge as straight-alpha RGBA on a clear ground. */
function draw(text) {
    const cv = new Canvas(W, H).clear([0, 0, 0, 0]);
    const cx = W / 2, size = 60;
    for (const [dx, dy, a] of [[0, 3, 0.55], [2, 2, 0.35], [-2, 2, 0.35]])
        cv.text(text, cx + dx, 64 + dy, size, [0, 0, 0, Math.round(a * 255)], { align: 'center', font: 'bold', literal: true, spacing: 2 });
    cv.text(text, cx, 64, size, '#ffffff', { align: 'center', font: 'bold', literal: true, spacing: 2 });
    // three slanted stripes under the name
    const sw = 34, sh = 7, gap = 5, total = 3 * sw + 2 * gap, slant = 5, y = 76;
    STRIPES.forEach((c, i) => {
        const x = cx - total / 2 + i * (sw + gap);
        cv.convex([[x + slant, y], [x + sw + slant, y], [x + sw, y + sh], [x, y + sh]], c);
    });
    return cv;
}

/** Starts the badge; on() says whether it is wanted (the app's setting). Never throws. */
function start(log, on, text) {
    if (!fs.existsSync(CLIENT)) { log.info('badge: cluster-render not installed'); return; }
    let ClusterRender;
    try { ClusterRender = require(CLIENT).ClusterRender; } catch (e) { log.warn('badge: ' + e); return; }
    const cr = new ClusterRender(APP);
    const px = Buffer.from(draw(text).d.buffer);
    let ref = 0, shown = false, mapUp = false;
    cr.on('ready', () => {
        if (ref) return;                         // the client makes it again by itself after a reconnect
        ref = cr.image({ target: 'map', klass: 'overlay', z: 900, x: Math.round((MAP_W - W) / 2), y: 8, w: W, h: H,
            iw: W, ih: H, fps: 1, visible: 0 });
        if (ref) cr.pixels(ref, null, px); else log.warn('badge: layer refused');
    });
    cr.on('refused', (op, r, reason) => log.warn('badge: ' + op + ' refused: ' + reason));
    cr.on('status', (txt) => {
        mapUp = String(txt).split('\n').some((l) => / video of /.test(l) && / on map,/.test(l)
            && !l.includes(' of ' + APP + ' ') && /: shown\b/.test(l));
    });
    cr.on('disconnected', () => { mapUp = false; shown = false; });
    setInterval(() => {
        try {
            if (!cr.ready) return;
            cr.status();
            const want = !!on() && mapUp;
            if (ref && want !== shown) { cr.set(ref, { visible: want ? 1 : 0 }); shown = want; }
        } catch (e) { log.warn('badge: ' + e); }
    }, 2000);
    try { cr.connect(); } catch (e) { log.warn('badge: ' + e); }
}

module.exports = { start, draw, W, H };
