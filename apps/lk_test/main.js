'use strict';
/**
 * TEST - checks that an app from this repository installs, draws, reads the car and takes a tap.
 * Read only: it sends nothing to the car. A value the car has not given shows as "--".
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const Car = require('./kit/car');

const VERSION = require('./kit/app-spec.json').version;
const W = 1600, H = 520;

mgu.run({
    async start(ctx) {
        const car = new Car(ctx, ['rpm', 'speed', 'temps']);
        let taps = 0;
        ctx.ui.onClick('BTN_TEST', () => { taps += 1; });

        ctx.loop('MAIN', 10, () => {
            const t = ctx.theme(), d = car.data();
            const live = G.isNum(d.rpm) || G.isNum(d.speed) || G.isNum(d.coolant) || G.isNum(d.oil);
            const cv = ctx.canvas(W, H).clear(t.bg);
            G.frame(cv, t, ['TEST'], 0, [d.demo && { text: 'DEMO' }]);

            G.panel(cv, t, 20, 60, 500, 440, 'Appli');
            cv.text('TEST OK', 270, 210, 64, t.text, { align: 'center', font: 'bold' });
            cv.text(d.demo ? 'Valeurs de demo' : live ? 'Voiture connectee' : 'En attente de la voiture', 270, 270, 28,
                live ? t.accent2 : t.dim, { align: 'center', font: 'label' });
            cv.text('Appuis : ' + taps, 270, 380, 40, t.text, { align: 'center', font: 'bold' });
            cv.text('Version ' + VERSION, 270, 450, 24, t.dim, { align: 'center', font: 'label' });

            const cells = [
                ['Regime', d.rpm, 'tr/min'], ['Vitesse', d.speed, 'km/h'],
                ['Eau', d.coolant, '\u00b0C'], ['Huile', d.oil, '\u00b0C'],
            ];
            cells.forEach(([name, value, unit], i) => {
                const x = 540 + (i % 2) * 525, y = 60 + Math.floor(i / 2) * 225;
                G.panel(cv, t, x, y, 515, 215, name);
                cv.text(G.isNum(value) ? String(Math.round(value)) : '--', x + 257, y + 135, 80, t.text, { align: 'center', font: 'num' });
                cv.text(unit, x + 257, y + 185, 28, t.dim, { align: 'center', font: 'label' });
            });
            return ctx.ui.image('MAIN_GFX', cv);
        });
    },
});
