// Hourly job: limits for the active markets and a week of liquidations, written to one small file for the site.
// Usage: node job/collect.js <old data.json or -> <new data.json>
const fs = require('node:fs'), K = require('../src/core.js'), R = require('../src/risk.js'), X = require('../src/pacifica.js');
const [, , OLD, OUT] = process.argv, WEEK = 7 * 864e5, MAX_MS = Number(process.env.MAX_MINUTES || 40) * 60e3, TOP = Number(process.env.TOP || 40), t0 = Date.now();
const get = X.client(process.env.PACIFICA_API, { timeout: 30000, reserve: 200 }), page = X.client(process.env.PACIFICA_API, { timeout: 60000, reserve: 200, raw: true });

function limits(data, m, now) {
  const closed = data.filter(k => k.t + 36e5 <= now), v = R.read(closed, closed.length), c = data.filter(k => k.t >= now - 30 * 864e5);
  const one = s => { const r = K.replay(c, s, 2, m.mm, m.maxLev); if (!(r.n >= 24)) return null; return v ? Math.min(r.safeLev, Math.floor(K.levFor(s > 0 ? v.moveLong : v.moveShort, m.mm, s) * 10 + 1e-9) / 10) : r.safeLev; };
  const l = one(1), s = one(-1); return l && s ? [v ? v.score : null, l, s, +K.dailySigma(data.slice(-168)).toFixed(5)] : null;
}

(async () => {
  let old = { liq: [], seen: {}, since: null };
  if (OLD && OLD !== '-' && fs.existsSync(OLD)) { try { old = Object.assign(old, JSON.parse(fs.readFileSync(OLD, 'utf8'))); } catch { console.error('Old file is not readable, starting over'); } }
  const markets = Object.values(X.readMarkets(await get('info'), await get('info/prices'))).sort((a, b) => b.vol - a.vol);
  if (markets.length < 5) throw new Error('Too few markets: ' + markets.length);
  const lim = {};
  for (const m of markets.slice(0, TOP)) {
    try { const x = limits(K.readCandles({ c: await get(X.candlePath(m.sym, 40, Date.now())) }), m, Date.now()); if (x) lim[m.sym] = x; }
    catch (e) { console.error('limits', m.sym, e.message); }
  }
  if (Object.keys(lim).length < 5) throw new Error('Too few limits');
  // Trades newest first, page by page, until the last trade we have seen or a week back.
  const liq = new Map(old.liq.map(x => [x[0], x])), seen = {}, floor = {}; let pages = 0;
  for (const m of markets) {
    const last = old.seen[m.sym] || 0, stop = Date.now() - WEEK; let cursor = '', top = 0, done = false, reached = Date.now();
    try {
      while (!done) {
        if (Date.now() - t0 > MAX_MS) break;
        const j = await page(`trades/history?symbol=${encodeURIComponent(m.sym)}&limit=4000${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`), d = j.data || []; pages++;
        for (const t of d) {
          const id = K.num(t.history_id); top = Math.max(top, id); reached = Math.min(reached, t.created_at);
          if (id <= last || t.created_at < stop) { done = true; break; }
          const l = X.readLiq(t); if (l) liq.set(l.id, [l.id, l.sym, l.side, +l.usd.toFixed(2), l.price, l.t]);
        }
        if (!j.has_more || !j.next_cursor || !d.length) done = true; cursor = j.next_cursor;
      }
    } catch (e) { console.error('trades', m.sym, e.message); }
    seen[m.sym] = top || last; if (!done) floor[m.sym] = reached;
  }
  const now = Date.now(), keep = [...liq.values()].filter(x => x[5] >= now - WEEK).sort((a, b) => b[5] - a[5]);
  // The history is complete only since this moment. If time ran out on a market, the gap moves it forward.
  const since = Math.max(now - WEEK, old.since || 0, ...Object.values(floor));
  fs.writeFileSync(OUT, JSON.stringify({ at: now, since, limits: lim, liq: keep.filter(x => x[5] >= since), seen }));
  console.log(`${Object.keys(lim).length} limits, ${keep.length} liquidations since ${new Date(since).toISOString()}, ${pages} pages, ${Math.round((now - t0) / 1000)} s${Object.keys(floor).length ? ', cut short: ' + Object.keys(floor).join(' ') : ''}`);
})().catch(e => { console.error(e.message); process.exit(1); });
