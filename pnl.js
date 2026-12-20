/* P/L engine: intraday FIFO per stock, no short selling.
   Buys and sells are matched within the same day. Unsold buys are "open",
   sells without a prior buy that day are "unmatched" (both flagged, not counted as P/L). */

function computeDay(trades) {
  const EPS = 1e-9;
  const bySym = {};
  trades
    .slice()
    .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : (a.created || 0) - (b.created || 0) || String(a.id).localeCompare(String(b.id), undefined, { numeric: true })))
    .forEach(t => (bySym[t.symbol] = bySym[t.symbol] || []).push(t));

  const out = { pnl: 0, fees: 0, bought: 0, sold: 0, count: trades.length, symbols: {}, tradeInfo: {}, flagged: false };

  for (const sym in bySym) {
    const lots = [];
    const s = { symbol: sym, pnl: 0, fees: 0, buyQty: 0, sellQty: 0, bought: 0, sold: 0, openQty: 0, unmatchedSell: 0, trades: 0 };
    for (const t of bySym[sym]) {
      s.trades++;
      s.fees += t.fee;
      const gross = t.qty * t.price;
      if (t.side === 'BUY') {
        s.buyQty += t.qty;
        s.bought += gross + t.fee; // total paid including broker cost
        lots.push({ qty: t.qty, price: t.price, feePerShare: t.fee / t.qty });
      } else {
        s.sellQty += t.qty;
        s.sold += gross - t.fee; // net proceeds after broker cost
        const sellFeePerShare = t.fee / t.qty;
        let rem = t.qty;
        const info = { pnl: 0, matches: [], unmatched: 0 };
        while (rem > EPS && lots.length) {
          const lot = lots[0];
          const m = Math.min(rem, lot.qty);
          const spread = m * (t.price - lot.price);
          const buyFee = m * lot.feePerShare;
          const sellFee = m * sellFeePerShare;
          const p = spread - buyFee - sellFee;
          s.pnl += p;
          info.pnl += p;
          info.matches.push({ qty: m, buyPrice: lot.price, sellPrice: t.price, spread, buyFee, sellFee, pnl: p });
          lot.qty -= m;
          rem -= m;
          if (lot.qty <= EPS) lots.shift();
        }
        if (rem > EPS) { s.unmatchedSell += rem; info.unmatched = rem; }
        out.tradeInfo[t.id] = info;
      }
    }
    s.openQty = lots.reduce((a, l) => a + l.qty, 0);
    out.symbols[sym] = s;
    out.pnl += s.pnl;
    out.fees += s.fees;
    out.bought += s.bought;
    out.sold += s.sold;
    if (s.openQty > EPS || s.unmatchedSell > EPS) out.flagged = true;
  }
  return out;
}

function buildDays(trades) {
  const byDate = {};
  trades.forEach(t => (byDate[t.date] = byDate[t.date] || []).push(t));
  const days = {};
  for (const d in byDate) days[d] = computeDay(byDate[d]);
  return days;
}

function parseDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function fmtDate(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function mondayOf(s) {
  const d = parseDate(s);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return fmtDate(d);
}
function periodKey(date, gran) {
  if (gran === 'day') return date;
  if (gran === 'week') return mondayOf(date);
  if (gran === 'month') return date.slice(0, 7);
  return date.slice(0, 4);
}

/* Group day stats into periods inside [from, to] (inclusive, 'YYYY-MM-DD'). */
function aggregate(days, gran, from, to) {
  const map = {};
  Object.keys(days).sort().forEach(date => {
    if ((from && date < from) || (to && date > to)) return;
    const d = days[date];
    const key = periodKey(date, gran);
    const r = (map[key] = map[key] || { key, pnl: 0, fees: 0, trades: 0, bought: 0, sold: 0, days: 0, winDays: 0, lossDays: 0, best: null, worst: null });
    r.pnl += d.pnl; r.fees += d.fees; r.trades += d.count; r.bought += d.bought; r.sold += d.sold; r.days++;
    if (d.pnl > 0.005) r.winDays++;
    else if (d.pnl < -0.005) r.lossDays++;
    if (!r.best || d.pnl > r.best.pnl) r.best = { date, pnl: d.pnl };
    if (!r.worst || d.pnl < r.worst.pnl) r.worst = { date, pnl: d.pnl };
  });
  return Object.values(map).sort((a, b) => (a.key < b.key ? -1 : 1));
}

function totals(rows) {
  const t = { pnl: 0, fees: 0, trades: 0, bought: 0, sold: 0, days: 0, winDays: 0, lossDays: 0, best: null, worst: null };
  rows.forEach(r => {
    t.pnl += r.pnl; t.fees += r.fees; t.trades += r.trades; t.bought += r.bought; t.sold += r.sold;
    t.days += r.days; t.winDays += r.winDays; t.lossDays += r.lossDays;
    if (r.best && (!t.best || r.best.pnl > t.best.pnl)) t.best = r.best;
    if (r.worst && (!t.worst || r.worst.pnl < t.worst.pnl)) t.worst = r.worst;
  });
  return t;
}

/* Per-stock totals across days in range. */
function bySymbol(days, from, to) {
  const m = {};
  Object.keys(days).forEach(date => {
    if ((from && date < from) || (to && date > to)) return;
    const d = days[date];
    for (const sym in d.symbols) {
      const s = d.symbols[sym];
      const r = (m[sym] = m[sym] || { symbol: sym, pnl: 0, fees: 0, trades: 0, wins: 0, losses: 0 });
      r.pnl += s.pnl; r.fees += s.fees; r.trades += s.trades;
      if (s.pnl > 0.005) r.wins++; else if (s.pnl < -0.005) r.losses++;
    }
  });
  return Object.values(m).sort((a, b) => b.pnl - a.pnl);
}

if (typeof module !== 'undefined') module.exports = { computeDay, buildDays, aggregate, totals, bySymbol, mondayOf, periodKey };
