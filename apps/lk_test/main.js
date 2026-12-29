'use strict';
/**
 * Pulse - sport dashboard. Read only: it listens to what the car already broadcasts and sends
 * nothing to any control unit.
 *   Sport   : shift lights, rpm / speed / gear, turbo, power, oil and coolant rings
 *   Temp.   : oil and coolant with their last 10 minutes, the rev limit while the oil is cold
 *   Records : g circle, highest values of this session and of all time (data/records.json)
 * Power is torque x rpm, both from the car: an estimate by the engine unit, not a dyno figure.
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const Car = require('./kit/car');
const { withAlpha } = require('./kit/canvas');
const B = require('./bench');
const badge = require('./badge');

const W = 1600, H = 520;
const TABS = ['Sport', 'Temp.', 'Records'];
const FES = 'de.bmw.infotainment.drivingexcitement.FES', TPMS = 'de.bmw.infotainment.vehicle.TPMS', DSC = 'de.bmw.chassis.VehicleStabilizationManagement';
const WHEELS = ['FLH', 'FRH', 'RLH', 'RRH'];       // front left, front right, rear left, rear right
const WATER_WARN = 118, OIL_READY = 80;
const SWEEP_MS = 1500, HIST_MS = 5000, HIST_N = 121;
const MAXI = { boost: 2, power: 200, torque: 350 };
const GREEN = '#2fd27a';
// highest values kept: [key, name, unit, decimals, believable up to]
const RECORDS = [
    ['boost', 'Turbo', 'bar', 2, 3], ['power', 'Puissance', 'ch', 0, 500], ['torque', 'Couple', 'Nm', 0, 700],
    ['rpm', 'Regime', 'tr/min', 0, 9000], ['oil', 'Huile', '\u00b0C', 0, 170], ['coolant', 'Eau', '\u00b0C', 0, 150],
];
const isNum = G.isNum;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Rev limit for the oil temperature (a rule of thumb); the redline once warm or with no reading. */
function revLimit(oil, redline) {
    if (!isNum(oil) || oil >= OIL_READY) return redline;
    return Math.min(redline, oil < 30 ? 3000 : oil < 50 ? 3500 : oil < 70 ? 4500 : 5500);
}

/** 270 degree dial: g = { value, max, ticks, div, decimals, red, peak, big(text), unit, label, size }. */
function dial(cv, t, cx, cy, r, g) {
    const A0 = -135, SPAN = 270, th = r * 0.13, at = (v) => A0 + clamp(v / g.max, 0, 1) * SPAN;
    const pt = (v, d) => { const a = at(v) * Math.PI / 180; return [cx + Math.sin(a) * d, cy - Math.cos(a) * d]; };
    cv.circle(cx, cy, r + 8, withAlpha('#ffffff', 0.03));
    cv.arc(cx, cy, r - th, r, A0, A0 + SPAN, t.track, { round: true });
    if (g.red < g.max) cv.arc(cx, cy, r + 5, r + 10, at(g.red), A0 + SPAN, t.crit);
    for (let i = 0; i <= g.ticks; i++) {
        const v = g.max * i / g.ticks, a = pt(v, r - th - 6), b = pt(v, r - th - 18), n = pt(v, r - th - 38);
        cv.line(a[0], a[1], b[0], b[1], 3, v >= g.red ? t.crit : t.tick);
        cv.text((v / (g.div || 1)).toFixed(g.tickDecimals || 0), n[0], n[1] + 8, 22, v >= g.red ? t.crit : t.dim, { align: 'center', font: 'label' });
    }
    const v = G.smooth('dial' + cx, g.value);
    if (isNum(v) && v > g.max * 0.004) {
        cv.arc(cx, cy, r - th - 8, r + 8, A0, at(v), withAlpha(t.hotRamp[2], 0.13));
        cv.arc(cx, cy, r - th, r, A0, at(v), t.hotRamp[2], { round: true, ramp: t.hotRamp, rampFrom: A0, rampTo: at(Math.min(g.red, g.max)) });
        const p = pt(v, r - th / 2);
        cv.circle(p[0], p[1], th * 0.5 + 5, withAlpha('#ffffff', 0.25));
        cv.circle(p[0], p[1], th * 0.5, '#ffffff');
    }
    if (isNum(g.peak) && g.peak > 0) { const a = pt(g.peak, r - th), b = pt(g.peak, r + 12); cv.line(a[0], a[1], b[0], b[1], 4, t.accent2); }
    cv.text(g.big, cx, cy + g.size * 0.3, g.size, t.text, { align: 'center', font: 'num' });
    cv.text(g.unit, cx, cy + g.size * 0.3 + 34, 24, t.dim, { align: 'center', font: 'label' });
}

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        let boost = null, boostLow = null, boostMoved = false;
        const tyre = { p: {}, t: {}, target: {} };
        let dscFdr = null, dscAsc = null;                  // raw, meaning unchecked: shown as numbers to learn them
        let launchSince = 0;        // bar, deg C, bar; per wheel
        const car = new Car(ctx, ['rpm', 'speed', 'temps', 'accel', 'gear', 'torque'], {
            [DSC]: {
                StabilizationManagement: (v) => {
                    if (!v) return;
                    if (v.qualifierFunctionFDR !== undefined) dscFdr = v.qualifierFunctionFDR;
                    if (v.qualifierFunctionASC !== undefined) dscAsc = v.qualifierFunctionASC;
                },
            },
            [TPMS]: {
                // 0.1 bar a step (the car's pressure unit set to bar), 0xFFFC and up = no reading
                statusTyrePressure: (v) => WHEELS.forEach((w) => { const r = v && v['actualValuePressureTyre' + w]; tyre.p[w] = isNum(r) && r < 65532 ? r * 0.1 : null; }),
                statusTargetTyrePressure: (v) => WHEELS.forEach((w) => { const r = v && v['targetPressureTyre' + w]; tyre.target[w] = isNum(r) && r < 65532 ? r * 0.1 : null; }),
                statusTyreTemperature: (v) => WHEELS.forEach((w) => { const r = v && v['actualValueTemperatureTyre' + w]; tyre.t[w] = isNum(r) && r !== 65535 && r - 40 <= 150 ? r - 40 : null; }),
            },
            [FES]: {
                statusSwitchDriveDynamicSport2: (v) => {
                    const raw = v && v.displayBoostPressure;
                    if (!isNum(raw) || raw === 255) return;
                    boost = raw * 0.01;
                    // a car that does not fill this field sends one fixed number: shown only once it has moved
                    if (boostLow === null) boostLow = boost;
                    if (!boostMoved && Math.abs(boost - boostLow) >= 0.03) { boostMoved = true; log.info('turbo: ok, raw ' + raw); }
                },
            },
        });
        car.setRedline(settings.get('redline'));
        badge.start(log, () => settings.get('badge'), '118i', () => settings.get('badgePos'));

        const FILE = path.join(ctx.dataDir, 'records.json');
        let best = {}, session = {}, dirty = false, page = 0, shownAt = Date.now(), demoWas = false;
        try { best = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch (e) { /* first start */ }
        delete best.pedLo; delete best.pedHi; delete best.curve;
        const save = () => {
            if (!dirty) return;
            dirty = false;
            try { fs.writeFileSync(FILE + '.tmp', JSON.stringify(best)); fs.renameSync(FILE + '.tmp', FILE); } catch (e) { log.warn('records: ' + e); }
        };
        setInterval(save, 10000);

        /** The car's values with boost and power added. */
        function read() {
            const d = Object.assign({}, car.data());
            if (d.demo) d.boost = d.throttle > 0.9 ? clamp((d.rpm - 1200) / 1500, 0, 1) * 1.35 : 0;
            else d.boost = boostMoved ? boost : null;
            if (d.demo) { const nm = B.at(B.STAGE1, d.rpm); d.torque = nm === null ? 20 : d.throttle > 0.9 ? nm * 0.95 : 40; }
            d.dsc = d.demo ? [32, 32] : [dscFdr, dscAsc];
            // launch: standing still, a drive gear in, the engine held up at 1700+ (brake and throttle together)
            const inGear = d.stage ? !/^[PNR]$/.test(String(d.stage)) : isNum(d.gear) && d.gear > 0;
            const held = isNum(d.speed) && d.speed < 1 && isNum(d.rpm) && d.rpm >= 1700 && inGear;
            if (!held) launchSince = 0; else if (!launchSince) launchSince = Date.now();
            d.launch = held && Date.now() - launchSince > 400;
            d.tyres = d.demo ? { p: { FLH: 2.3, FRH: 2.3, RLH: 2.4, RRH: 2.1 }, t: { FLH: 24, FRH: 25, RLH: 22, RRH: 23 }, target: { FLH: 2.3, FRH: 2.3, RLH: 2.5, RRH: 2.5 } } : tyre;
            d.power = isNum(d.torque) && isNum(d.rpm) ? B.toCh(d.torque, d.rpm) : null;
            return d;
        }

        const hist = { oil: [], coolant: [] }, trail = [], gMax = { accel: 0, brake: 0, lat: 0 };
        const clearSession = () => { session = {}; trail.length = 0; gMax.accel = gMax.brake = gMax.lat = 0; };
        setInterval(() => {
            const d = read();
            if (!!d.demo !== demoWas) { demoWas = !!d.demo; clearSession(); hist.oil = []; hist.coolant = []; }
            RECORDS.forEach(([k, , , , top]) => {
                const v = d[k];
                if (!isNum(v) || v > top) return;
                if (!(session[k] >= v)) session[k] = v;
                if (!d.demo && !(best[k] >= v)) { best[k] = v; dirty = true; }
            });
            if (isNum(d.gLong) && isNum(d.gLat)) {
                trail.push([d.gLat, d.gLong]); if (trail.length > 40) trail.shift();
                gMax.accel = Math.max(gMax.accel, d.gLong); gMax.brake = Math.max(gMax.brake, -d.gLong); gMax.lat = Math.max(gMax.lat, Math.abs(d.gLat));
            }
        }, 50);
        setInterval(() => {
            const d = read();
            ['oil', 'coolant'].forEach((k) => { if (isNum(d[k])) { hist[k].push(d[k]); if (hist[k].length > HIST_N) hist[k].shift(); } });
        }, HIST_MS);

        /* ---------- pages ---------- */
        const num = (v, dec) => (isNum(v) ? v.toFixed(dec || 0) : '--');
        const tempColor = (t, v, ready, warn) => (!isNum(v) ? t.dim : v >= warn ? t.crit : v < ready ? t.cold : GREEN);

        function drawSport(cv, t, d, s) {
            const red = settings.get('redline'), limit = revLimit(d.oil, red), now = Date.now();
            const sw = (max) => max * s;                          // the opening sweep
            const v = (k, max) => (s === null ? d[k] : sw(max));
            G.shiftLights(cv, t, 40, 58, 1520, 24, { rpm: v('rpm', red), shift: limit, range: Math.min(2500, limit * 0.5), n: 16, blink: now % 160 < 80 });

            dial(cv, t, 270, 306, 168, { value: v('boost', MAXI.boost), max: MAXI.boost, ticks: 4, tickDecimals: 1, red: 1.6, peak: session.boost,
                big: num(v('boost', MAXI.boost), 2), unit: 'bar', size: 78 });
            cv.text('Turbo', 270, 452, 30, t.text, { align: 'center', font: 'bold' });
            cv.text('Max ' + num(session.boost, 2), 270, 490, 24, t.accent2, { align: 'center', font: 'label' });

            const top = Math.ceil((red + 500) / 1000) * 1000;
            dial(cv, t, 800, 306, 198, { value: v('rpm', top), max: top, ticks: top / 1000, div: 1000, red: limit,
                big: s === null ? num(d.speed) : num(sw(250)), unit: 'km/h', size: 110 });
            const gear = d.stage === 'P' || d.stage === 'R' || d.stage === 'N' ? d.stage : isNum(d.gear) && d.gear > 0 ? String(d.gear) : d.stage || '';
            if (gear) cv.text(gear, 800, 470, 64, t.sel, { align: 'center', font: 'bold' });
            cv.text(num(d.rpm) + ' tr/min', 800, 504, 22, t.dim, { align: 'center', font: 'label' });

            dial(cv, t, 1330, 306, 168, { value: v('power', MAXI.power), max: MAXI.power, ticks: 4, red: 999, peak: session.power,
                big: num(v('power', MAXI.power)), unit: 'ch', size: 78 });
            cv.text(num(d.torque) + ' Nm', 1330, 452, 30, t.text, { align: 'center', font: 'bold' });
            cv.text('Max ' + num(session.power) + ' ch', 1330, 490, 24, t.accent2, { align: 'center', font: 'label' });

            // tyres at the screen's edges, each on its own side: front on top, rear below
            [['FLH', 52, 112], ['RLH', 52, 300], ['FRH', 1548, 112], ['RRH', 1548, 300]].forEach(([w, x, y]) => {
                const p = d.tyres.p[w], tg = d.tyres.target[w], tp = d.tyres.t[w];
                const low = isNum(p) && isNum(tg) ? tg - p : 0;
                const c = !isNum(p) ? t.track : low >= 0.4 ? t.crit : low >= 0.2 ? '#ff8a1a' : GREEN;
                cv.roundRect(x - 13, y, 26, 58, 9, c);
                cv.roundRect(x - 7, y + 6, 14, 46, 5, withAlpha('#000000', 0.35));
                cv.text(num(p, 1), x, y + 100, 38, isNum(p) ? t.text : t.dim, { align: 'center', font: 'bold' });
                cv.text(isNum(tp) ? Math.round(tp) + '\u00b0C' : 'bar', x, y + 130, 22, t.dim, { align: 'center', font: 'label' });
            });
            // DSC mode from qualifierFunctionFDR, values read on this car: 32 on, 2080 M Dynamic, 224 off
            const raw = d.dsc[0] !== null && d.dsc[0] !== undefined ? d.dsc[0] : d.dsc[1];
            const mode = { 32: ['ON', GREEN], 2080: ['MDM', '#ff8a1a'], 224: ['OFF', t.crit] }[Number(raw)];
            const dc = mode ? mode[1] : t.tick;
            cv.circle(522, 262, 48, mode ? withAlpha(dc, 0.2) : t.track);
            cv.arc(522, 262, 44, 50, 0, 360, dc);
            cv.text(mode ? mode[0] : raw === null || raw === undefined ? '--' : String(raw), 522, 274, mode ? 32 : 22, mode ? t.text : t.dim, { align: 'center', font: 'bold' });
            cv.text('DSC', 522, 340, 24, t.dim, { align: 'center', font: 'label' });
            [[522, 'Huile', d.oil, OIL_READY, settings.get('oilWarn')], [1078, 'Eau', d.coolant, 70, WATER_WARN]].forEach(([x, name, val, ready, warn]) => {
                G.ring(cv, t, x, 415, 52, { value: s === null ? val : sw(140), min: 0, max: 140, color: tempColor(t, val, ready, warn), size: 36, thick: 8 });
                cv.text(name, x, 498, 24, t.dim, { align: 'center', font: 'label' });
            });
        }

        function drawTemps(cv, t, d) {
            const warn = settings.get('oilWarn'), red = settings.get('redline');
            [['Huile', 'oil', OIL_READY, warn, 20], ['Eau', 'coolant', 70, WATER_WARN, 810]].forEach(([name, k, ready, hi, x]) => {
                const v = d[k], c = tempColor(t, v, ready, hi), w = 770;
                G.panel(cv, t, x, 56, w, 366, name);
                cv.text(num(v), x + 130, 200, 100, isNum(v) ? t.text : t.dim, { align: 'center', font: 'num' });
                cv.text('\u00b0C', x + 130, 240, 28, t.dim, { align: 'center', font: 'label' });
                cv.text(!isNum(v) ? 'Pas de donnees' : v >= hi ? 'Trop chaud' : v < ready ? 'En chauffe' : 'Pret', x + 130, 300, 34, c, { align: 'center', font: 'bold' });
                cv.text('Max ' + num(session[k]), x + 130, 344, 24, t.accent2, { align: 'center', font: 'label' });
                // thermometer bar, 0-140
                cv.roundRect(x + 24, 384, w - 48, 14, 7, t.track);
                if (isNum(v)) cv.roundRect(x + 24, 384, Math.max(14, (w - 48) * clamp(v / 140, 0, 1)), 14, 7, c);
                cv.fillRect(x + 24 + (w - 48) * ready / 140, 378, 3, 26, GREEN);
                cv.fillRect(x + 24 + (w - 48) * hi / 140, 378, 3, 26, t.crit);
                const a = hist[k], n = a.length;
                G.chart(cv, t, x + 250, 100, w - 270, 270, { xMin: -10, xMax: 0, xStep: 5, yMin: 0, yMax: 150, yStep: 50, xUnit: 'min',
                    marks: [{ y: hi, color: 'crit' }],
                    series: [{ pts: a.map((y, i) => [(i - n + 1) * HIST_MS / 60000, y]), color: c, width: 4, fill: true }] });
            });
            const lim = revLimit(d.oil, red), cold = lim < red, c = cold ? t.cold : GREEN;
            G.panel(cv, t, 20, 432, 1560, 76);
            cv.text(!isNum(d.oil) ? 'En attente de la temperature d\'huile' : cold ? 'Mollo, huile froide : reste sous ' + lim + ' tr/min' : 'Moteur chaud, pret a envoyer', 800, 486, 36,
                isNum(d.oil) ? c : t.dim, { align: 'center', font: 'bold' });
        }

        function drawRecords(cv, t, d) {
            const cx = 250, cy = 282, r = 165, max = 1.2;
            G.panel(cv, t, 20, 56, 460, 452, 'Force G');
            [0.4, 0.8, 1.2].forEach((g) => cv.arc(cx, cy, r * g / max - 1.5, r * g / max + 1.5, 0, 360, withAlpha(t.tick, g > 1 ? 1 : 0.5)));
            cv.line(cx - r, cy, cx + r, cy, 2, withAlpha(t.tick, 0.5)); cv.line(cx, cy - r, cx, cy + r, 2, withAlpha(t.tick, 0.5));
            const P = (lat, lon) => { const m = Math.max(1, Math.hypot(lat, lon) / max); return [cx + lat / max / m * r, cy - lon / max / m * r]; };
            trail.forEach((q, i) => { const [x, y] = P(q[0], q[1]); cv.circle(x, y, 5, withAlpha(t.sel, 0.5 * i / trail.length)); });
            if (isNum(d.gLat) && isNum(d.gLong)) {
                const [x, y] = P(G.smooth('gx', d.gLat), G.smooth('gy', d.gLong));
                cv.circle(x, y, 18, withAlpha(t.sel, 0.3)); cv.circle(x, y, 11, t.sel); cv.circle(x, y, 4, '#ffffff');
            }
            cv.text('Accel ' + gMax.accel.toFixed(2) + '   Frein ' + gMax.brake.toFixed(2) + '   Virage ' + gMax.lat.toFixed(2), cx, 490, 22, t.text, { align: 'center', font: 'label' });
            RECORDS.forEach(([k, name, unit, dec], i) => {
                const x = 490 + (i % 3) * 365, y = 56 + Math.floor(i / 3) * 228, w = 355;
                const fresh = !d.demo && isNum(session[k]) && session[k] >= best[k];
                G.panel(cv, t, x, y, w, 220, name);
                cv.text(num(session[k], dec), x + w / 2, y + 128, 78, isNum(session[k]) ? t.text : t.dim, { align: 'center', font: 'num' });
                cv.text(unit, x + w / 2, y + 160, 24, t.dim, { align: 'center', font: 'label' });
                cv.text(fresh ? 'Record !' : 'Record ' + num(best[k], dec), x + w / 2, y + 198, 24, fresh ? GREEN : t.accent2, { align: 'center', font: 'bold' });
            });
        }

        /* ---------- screen ---------- */
        const render = () => {
            const t = ctx.theme(), d = read(), now = Date.now(), red = settings.get('redline');
            const hotOil = isNum(d.oil) && d.oil >= settings.get('oilWarn'), hotWater = isNum(d.coolant) && d.coolant >= WATER_WARN;
            const cv = ctx.canvas(W, H).clear(t.bg);
            G.frame(cv, t, TABS, page, [d.demo && { text: 'DEMO' },
                hotOil ? { text: 'Huile trop chaude', color: t.crit } : hotWater ? { text: 'Eau trop chaude', color: t.crit }
                    : revLimit(d.oil, red) < red && { text: 'Huile froide', color: t.cold }]);
            const p = (now - shownAt) / SWEEP_MS;
            const s = settings.get('sweep') && p >= 0 && p < 1 ? Math.sin(p * Math.PI) : null;
            if (page === 0) {
                drawSport(cv, t, d, s);
                if (d.launch) {
                    cv.roundRect(380, 214, 840, 120, 18, '#0b0d12');
                    cv.roundRect(388, 222, 824, 104, 14, withAlpha(t.crit, 0.75 + 0.25 * Math.abs(Math.sin(now / 180))));
                    cv.text('LAUNCH CONTROL', 800, 300, 78, '#ffffff', { align: 'center', font: 'bold' });
                }
            } else if (page === 1) drawTemps(cv, t, d); else drawRecords(cv, t, d);
            if (hotOil || hotWater) cv.strokeRoundRect(6, 46, W - 12, H - 52, 12, 8, withAlpha(t.crit, 0.35 + 0.6 * Math.abs(Math.sin(now / 250))));
            return ui.image('MAIN_GFX', cv);
        };
        if (ui.onVisible) ui.onVisible((name, on) => { if (name === 'MAIN') { if (on) shownAt = Date.now(); else save(); } });
        ctx.onTab((i) => { if (TABS[i]) page = i; return render(); });
        ui.onClick('BTN_PAGE', () => { page = (page + 1) % TABS.length; return render(); });
        ui.onClick('BTN_RESET', () => { clearSession(); return render(); });
        settings.onChange((k) => { if (k === 'redline') car.setRedline(settings.get('redline')); });
        ctx.loop('MAIN', 20, render);
    },
});
