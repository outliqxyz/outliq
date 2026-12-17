// Outliq volatility oracle maths: how rough is this market right now, and what leverage holds from this hour.
// Input: closed hourly candles from core.readCandles, oldest first. No dependencies.
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.OutliqRisk = make();
})(typeof self !== 'undefined' ? self : this, function () {
  const HOLD = 24, WINDOW = 720, WARM = 72, HALF = [6, 48];

  // Hourly variance from the candle range plus the gap from the previous close.
  const hourVar = (k, p) => Math.log(k.h / k.l) ** 2 / (4 * Math.LN2) + (p ? Math.log(k.o / p.c) ** 2 : 0);

  // sigma[i]: expected daily move known when candle i opens (uses candles before i only).
  function sigmas(c) {
    const a = HALF.map(h => 1 - 0.5 ** (1 / h)), out = new Array(c.length + 1).fill(0);
    let fast = 0, slow = 0;
    for (let i = 0; i < c.length; i++) {
      const v = hourVar(c[i], c[i - 1]);
      fast = i ? fast + a[0] * (v - fast) : v;
      slow = i ? slow + a[1] * (v - slow) : v;
      if (i + 1 >= WARM) out[i + 1] = Math.sqrt((fast + slow) / 2 * 24);
    }
    return out;
  }

  // Worst move against a position opened at candle i and held for HOLD hours.
  function adverse(c, i, side) {
    let w = 0;
    for (let j = i; j < i + HOLD; j++) w = Math.max(w, side < 0 ? c[j].h / c[i].o - 1 : 1 - c[j].l / c[i].o);
    return w;
  }
  const quantile = (list, q) => list.sort((x, y) => x - y)[Math.ceil(list.length * q) - 1];

  // Reading at index i (i = c.length means now). Only finished entries are used.
  // The move is the larger of two 95% moves: the plain one from the last 30 days, and the one rescaled
  // to current volatility. So the oracle tightens when the market gets rough and never loosens below the 30 day limit.
  function read(c, i, s) {
    s = s || sigmas(c);
    const raw = { 1: [], '-1': [] }, scaled = { 1: [], '-1': [] };
    for (let k = Math.max(WARM, i - HOLD - WINDOW); k <= i - HOLD; k++) for (const d of [1, -1]) {
      const w = adverse(c, k, d); raw[d].push(w); scaled[d].push(w / s[k]);
    }
    const past = s.slice(Math.max(WARM, i - WINDOW), i);
    if (raw[1].length < 240 || !(s[i] > 0)) return null;
    const move = d => Math.max(quantile(raw[d], 0.95), quantile(scaled[d], 0.95) * s[i]);
    return { n: raw[1].length, sigma: s[i], usual: quantile(past.slice(), 0.5),
      score: Math.round(100 * past.filter(x => x < s[i]).length / past.length), moveLong: move(1), moveShort: move(-1) };
  }
  const BANDS = ['Calm', 'Normal', 'Rough', 'Extreme'];
  const band = score => (score >= 95 ? 3 : score >= 75 ? 2 : score >= 25 ? 1 : 0);
  return { HOLD, WINDOW, WARM, sigmas, adverse, read, band, BANDS };
});
