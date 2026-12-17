// Outliq risk maths. Shared by the site and the Telegram bot. No dependencies.
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.Outliq = make();
})(typeof self !== 'undefined' ? self : this, function () {
  const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

  // Move every position to the latest mark price and carry the profit or loss into equity.
  function remark(pools, markets) {
    return pools.map(pool => {
      let equity = pool.equity;
      const pos = pool.pos.map(p => {
        const mark = (markets[p.id] && markets[p.id].mark) || p.mark;
        equity += p.s * p.q * (mark - p.mark);
        return Object.assign({}, p, { mark });
      });
      return Object.assign({}, pool, { equity, pos });
    });
  }

  const notional = p => p.q * p.mark;
  const slack = pool => pool.equity - pool.pos.reduce((t, p) => t + notional(p) * p.mm, 0);

  // Price paths we test: each position moving against you alone, then everything falling or rising together.
  function paths(pool) {
    const list = pool.pos.map((p, i) => ({ name: p.sym, dir: -p.s, d: pool.pos.map((_, k) => (k === i ? -p.s : 0)) }));
    if (pool.pos.length > 1) {
      list.push({ name: 'all markets', dir: -1, d: pool.pos.map(() => -1) });
      list.push({ name: 'all markets', dir: 1, d: pool.pos.map(() => 1) });
    }
    return list;
  }
  const drain = (pool, d) => -pool.pos.reduce((t, p, i) => t + d[i] * notional(p) * (p.s - p.mm), 0);

  // Fraction the price can travel along a path before equity meets maintenance margin.
  function room(pool, path) {
    const s = slack(pool);
    if (s <= 0) return 0;
    const k = drain(pool, path.d);
    if (k <= 0) return Infinity;
    const x = s / k;
    return path.dir < 0 && x >= 1 ? Infinity : x;
  }

  const LEVELS = ['Clear', 'Thin', 'Tight', 'Critical'];
  // Worst of two readings: plain distance, and distance in typical daily moves of that market.
  function level(x, sigma) {
    if (!Number.isFinite(x)) return 0;
    const byDist = x < 0.03 ? 3 : x < 0.06 ? 2 : x < 0.12 ? 1 : 0;
    const r = sigma ? x / sigma : Infinity;
    const byVol = r < 0.6 ? 3 : r < 1.5 ? 2 : r < 3 ? 1 : 0;
    return Math.max(byDist, byVol);
  }

  function pathSigma(pool, path, sigmas) {
    let w = 0, t = 0;
    pool.pos.forEach((p, i) => { const s = sigmas[p.id]; if (path.d[i] && s) { w += notional(p); t += notional(p) * s; } });
    return w ? t / w : 0;
  }

  function assess(pool, sigmas) {
    sigmas = sigmas || {};
    const rows = paths(pool).map(path => {
      const x = room(pool, path), sigma = pathSigma(pool, path, sigmas);
      return { path, x, sigma, level: level(x, sigma) };
    });
    const worst = rows.reduce((a, b) => (b.level > a.level || (b.level === a.level && b.x < a.x) ? b : a));
    const pos = pool.pos.map((p, i) => Object.assign({}, p, { notional: notional(p), x: rows[i].x, level: rows[i].level,
      liq: Number.isFinite(rows[i].x) ? p.mark * (1 - p.s * rows[i].x) : null }));
    const gross = pos.reduce((t, p) => t + p.notional, 0);
    return { kind: pool.kind, equity: pool.equity, slack: slack(pool), gross, lev: pool.equity > 0 ? gross / pool.equity : Infinity, rows, worst, pos };
  }

  // Two ways to reach `target` room on every path: add margin, or cut positions where a dollar cut helps most.
  function plan(pool, target) {
    const list = paths(pool);
    const short = (pl, path) => drain(pl, path.d) * target - slack(pl);
    const margin = Math.max(0, ...list.map(p => short(pool, p)));
    const work = Object.assign({}, pool, { pos: pool.pos.map(p => Object.assign({}, p)) });
    for (let n = 0; n < 60; n++) {
      let worst = null, need = 1e-6;
      for (const p of list) { const s = short(work, p); if (s > need) { need = s; worst = p; } }
      if (!worst) break;
      let best = -1, gain = 0;
      work.pos.forEach((p, i) => {
        const g = p.mm - target * worst.d[i] * (p.s - p.mm);
        if (p.q > 0 && g > gain) { gain = g; best = i; }
      });
      if (best < 0) break;
      const p = work.pos[best];
      p.q = Math.max(0, p.q - need / gain / p.mark);
    }
    const cuts = pool.pos.map((p, i) => ({ sym: p.sym, s: p.s, usd: (p.q - work.pos[i].q) * p.mark, share: 1 - work.pos[i].q / p.q }))
      .filter(c => c.share > 1e-4);
    return { target, margin, cuts, solved: list.every(p => short(work, p) <= 1e-3) };
  }

  // One isolated position at leverage L: the move that liquidates it.
  function liqMove(L, mm, side) {
    return Math.max(0, side < 0 ? (1 + 1 / L) / (1 + mm) - 1 : 1 - (1 - 1 / L) / (1 - mm));
  }
  function levFor(move, mm, side) {
    const inv = side < 0 ? (1 + move) * (1 + mm) - 1 : 1 - (1 - move) * (1 - mm);
    return inv > 0 ? 1 / inv : Infinity;
  }

  function readCandles(json) {
    return ((json && json.c) || []).map(k => ({ t: num(k.t), o: num(k.o), h: num(k.h), l: num(k.l), c: num(k.c) }))
      .filter(k => k.o > 0 && k.l > 0 && k.h > 0).sort((a, b) => a.t - b.t).filter((k, i, a) => !i || k.t !== a[i - 1].t);
  }

  // Typical daily move from hourly closes.
  function dailySigma(c) {
    if (c.length < 24) return 0;
    let s = 0;
    for (let i = 1; i < c.length; i++) s += Math.log(c[i].c / c[i - 1].c) ** 2;
    return Math.sqrt((s / (c.length - 1)) * 24);
  }

  // Treat every hour as an entry held for `hold` hours.
  function replay(c, side, L, mm, maxLev, hold) {
    hold = hold || 24;
    const span = hold * 3600e3, end = c.length ? c[c.length - 1].t + 3600e3 : 0, line = liqMove(L, mm, side), entries = [];
    for (let i = 0; i < c.length && c[i].t + span <= end; i++) {
      let worst = 0, at = 0, hit = 0;
      for (let j = i; j < c.length && c[j].t < c[i].t + span; j++) {
        const a = side < 0 ? c[j].h / c[i].o - 1 : 1 - c[j].l / c[i].o;
        if (a > worst) { worst = a; at = c[j].t; }
        if (!hit && a >= line) hit = (c[j].t - c[i].t) / 3600e3 + 1;
      }
      entries.push({ t: c[i].t, worst, at, dead: worst >= line, hit });
    }
    const n = entries.length;
    if (!n) return { n, line, entries };
    const sorted = entries.map(e => e.worst).sort((a, b) => a - b);
    const q95 = sorted[Math.ceil(n * 0.95) - 1];
    const lev = Math.min(maxLev, Math.floor((levFor(q95, mm, side) - 1e-9) * 10) / 10);
    const hits = entries.filter(e => e.dead).map(e => e.hit).sort((a, b) => a - b), dead = hits.length;
    return { n, line, entries, half: hits[(dead - 1) >> 1] || 0, dead, rate: dead / n, deepest: sorted[n - 1], median: sorted[n >> 1], q95, safeLev: Math.max(lev, 0) };
  }

  return { num, remark, paths, room, slack, level, LEVELS, assess, plan, liqMove, levFor, readCandles, dailySigma, replay };
});
