'use strict';
/**
 * Dyno sheet of this car (July 2026, no correction), [rpm, Nm] read off the printed curves to about
 * 3 Nm; the maxima are the sheet's own. Power follows from torque: ch = Nm x rpm / 7023.5.
 */
const STAGE1 = [[2000, 150], [2250, 203], [2500, 237], [2750, 254], [3000, 260.5], [3106, 260.9], [3250, 260.5], [3500, 259],
    [3750, 257.5], [4000, 255.5], [4250, 253], [4500, 249.5], [4750, 245], [5000, 239], [5250, 231], [5500, 222], [5750, 214],
    [6000, 206], [6130, 202.4], [6250, 197.5], [6400, 186], [6454, 165]];
const STOCK = [[2000, 167], [2250, 197], [2500, 214], [2807, 219.2], [3000, 217.5], [3250, 216], [3500, 216], [3750, 214], [4000, 211],
    [4250, 206], [4500, 200], [4750, 192], [4909, 186.9], [5000, 183], [5250, 173], [5500, 165], [5800, 158], [6000, 150], [6076, 140]];
const MAX = { stage1: { ch: 177, chAt: 6130, nm: 261, nmAt: 3106 }, stock: { ch: 131, nm: 219 } };

const toCh = (nm, rpm) => nm * rpm / 7023.5;
/** Torque of a curve at rpm, null outside what was measured. */
function at(curve, rpm) {
    if (!(rpm >= curve[0][0] && rpm <= curve[curve.length - 1][0])) return null;
    const i = Math.max(1, curve.findIndex((p) => p[0] >= rpm)), a = curve[i - 1], b = curve[i];
    return a[1] + (b[1] - a[1]) * (rpm - a[0]) / (b[0] - a[0]);
}
/** The curve as power points, finely enough to look round. */
function power(curve) {
    const out = [];
    for (let r = curve[0][0]; r <= curve[curve.length - 1][0]; r += 50) out.push([r, toCh(at(curve, r), r)]);
    return out;
}
module.exports = { STAGE1, STOCK, MAX, toCh, at, power };
