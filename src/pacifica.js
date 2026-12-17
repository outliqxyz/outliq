// Pacifica (perps on Solana) -> the plain shapes core.js works with. Public data only. Shared by the site, the bot and the hourly job.
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.Pacifica = make();
})(typeof self !== 'undefined' ? self : this, function () {
  const API = 'https://api.pacifica.fi/api/v1/', WSS = 'wss://ws.pacifica.fi/ws';
  const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // Pacifica gives 1000 credits a minute per IP and says in a header how many are left.
  function client(base, opt) {
    base = base || API; opt = opt || {}; let until = 0;
    return async function get(path) {
      for (let i = 0; ; i++) {
        if (until > Date.now()) await sleep(until - Date.now());
        const r = await fetch(base + path, opt.timeout && typeof AbortSignal !== 'undefined' ? { signal: AbortSignal.timeout(opt.timeout) } : undefined);
        const h = r.headers.get('ratelimit') || '', left = /r=(\d+)/.exec(h), wait = /t=(\d+)/.exec(h);
        if (left && num(left[1]) < (opt.reserve || 120)) until = Date.now() + (wait ? num(wait[1]) + 1 : 10) * 1000;
        if (r.status === 429 && i < 5) { until = Math.max(until, Date.now() + 5000); continue; }
        const j = await r.json().catch(() => null);
        if (!j) throw new Error('Pacifica answered ' + r.status);
        if (!j.success) { const e = new Error(j.error || 'Pacifica error'); e.code = j.code || r.status; throw e; }
        return opt.raw ? j : j.data;
      }
    };
  }

  // Maintenance margin is half of the initial margin at the largest leverage of the market.
  function readMarkets(info, prices) {
    const p = {}, out = {}; for (const x of prices || []) p[x.symbol] = x;
    (info || []).forEach((m, i) => {
      const q = p[m.symbol], lev = num(m.max_leverage);
      if (m.instrument_type !== 'perpetual' || lev < 2 || !q || !num(q.mark)) return;
      out[i + 1] = { id: i + 1, sym: String(m.symbol), mark: num(q.mark), mm: 1 / (2 * lev), maxLev: lev, vol: num(q.volume_24h) };
    });
    return out;
  }
  const candlePath = (sym, days, now) => `kline?symbol=${encodeURIComponent(sym)}&interval=1h&start_time=${now - days * 864e5}&end_time=${now}`;

  const isWallet = s => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s), short = a => a.slice(0, 4) + '...' + a.slice(-4);
  function readAccount(addr, account, positions, markets) {
    const bySym = {}; for (const m of Object.values(markets)) bySym[m.sym] = m;
    const cross = { kind: 'cross', equity: num(account.cross_account_equity), pos: [] }, pools = [], unknown = [];
    for (const p of positions || []) {
      const q = Math.abs(num(p.amount)), m = bySym[p.symbol]; if (!q) continue;
      if (!m) { unknown.push(String(p.symbol)); continue; }
      const s = p.side === 'ask' ? -1 : 1, pos = { id: m.id, sym: m.sym, s, q, mark: m.mark, mm: m.mm, entry: num(p.entry_price) };
      if (p.isolated) pools.push({ kind: 'isolated', equity: num(p.margin) + s * q * (m.mark - pos.entry), pos: [pos] });
      else cross.pos.push(pos);
    }
    if (cross.pos.length) pools.unshift(cross);
    return { index: addr, pools, unknown };
  }
  async function loadAccount(get, addr, markets) {
    const [a, p] = await Promise.all([get('account?account=' + addr), get('positions?account=' + addr)]);
    return readAccount(addr, a, p, markets);
  }

  // A trade from the stream or from history -> a liquidation, or null for anything else.
  function readLiq(t) {
    const cause = t.tc || t.cause, d = t.d || t.side;
    if (!/liquidation/.test(cause) || (t.event_type && t.event_type !== 'fulfill_taker') || !/^close_/.test(d)) return null;
    const price = num(t.p || t.price);
    return { id: String(t.h || t.history_id), t: num(t.t || t.created_at), sym: String(t.s || t.symbol), side: d === 'close_long' ? 1 : -1, price, usd: num(t.a || t.amount) * price };
  }
  const subscribe = (ws, syms) => { const s = p => ws.readyState === 1 && ws.send(JSON.stringify({ method: 'subscribe', params: p })); s({ source: 'prices' }); syms.forEach((x, i) => setTimeout(s, i * 15, { source: 'trades', symbol: x })); };
  return { API, WSS, client, readMarkets, candlePath, isWallet, short, readAccount, loadAccount, readLiq, subscribe };
});
