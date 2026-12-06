/* Trade Journal UI. Depends on pnl.js and db.js. */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const pad = n => String(n).padStart(2, '0');
const todayStr = () => fmtDate(new Date());
const nowTime = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = { trades: [], days: {}, currency: '€', date: todayStr(), editingId: null, cal: { y: 0, m: 0, sel: null }, gran: 'day', from: '', to: '' };

/* ---------- formatting ---------- */
const nf = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qf = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 });
const money = (n, sign = false) => {
  const s = (sign && n > 0.005 ? '+' : n < -0.005 ? '−' : '') + state.currency + nf.format(Math.abs(n) < 0.005 ? 0 : Math.abs(n));
  return s;
};
const compact = n => {
  const a = Math.abs(n);
  if (a < 0.005) return '0';
  const v = a >= 1000 ? (a / 1000).toFixed(a >= 10000 ? 0 : 1) + 'k' : a.toFixed(a >= 100 ? 0 : 2);
  return (n < 0 ? '−' : '+') + v;
};
const cls = n => (n > 0.005 ? 'pos' : n < -0.005 ? 'neg' : '');
const longDate = s => parseDate(s).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

/* ---------- data ---------- */
async function reload() {
  state.trades = await DB.allTrades();
  state.days = buildDays(state.trades);
  const dl = $('#symbols');
  dl.innerHTML = [...new Set(state.trades.map(t => t.symbol))].sort().map(s => `<option value="${esc(s)}">`).join('');
}

/* ---------- tabs ---------- */
function showTab(name) {
  $$('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach(t => (t.hidden = t.id !== 'tab-' + name));
  if (name === 'trades') renderTrades();
  if (name === 'calendar') renderCalendar();
  if (name === 'reports') renderReports();
}
const currentTab = () => $('#tabs button.active').dataset.tab;

/* ---------- trades tab ---------- */
function formValues() {
  return {
    side: $('input[name=side]:checked').value,
    symbol: $('#f-symbol').value.trim().toUpperCase(),
    qty: parseFloat($('#f-qty').value),
    price: parseFloat($('#f-price').value),
    fee: parseFloat($('#f-fee').value || '0'),
    date: $('#f-date').value,
    time: $('#f-time').value.length === 5 ? $('#f-time').value + ':00' : $('#f-time').value,
  };
}

function updatePreview() {
  const v = formValues();
  if (!(v.qty > 0) || !(v.price > 0)) { $('#preview').textContent = ''; return; }
  const fee = v.fee > 0 ? v.fee : 0;
  const gross = v.qty * v.price;
  let html = `${qf.format(v.qty)} × ${nf.format(v.price)} = ${money(gross)}<br>` + (v.side === 'BUY'
    ? `Total paid incl. broker cost: <strong>${money(gross + fee)}</strong>`
    : `Net received after broker cost: <strong>${money(gross - fee)}</strong>`);
  // sanity check: price is per share; compare with the latest earlier trade of the same stock
  const prev = state.trades.filter(t => t.symbol === v.symbol && t.id !== state.editingId).sort((a, b) => (a.date + a.time < b.date + b.time ? 1 : -1))[0];
  if (prev && Math.abs(v.price / prev.price - 1) > 0.25) {
    html += `<br><span class="warn">&#9888; Price is ${Math.round((v.price / prev.price - 1) * 100)}% away from your last ${esc(v.symbol)} trade (${nf.format(prev.price)}). The price field is per share, not the total.</span>`;
  }
  $('#preview').innerHTML = html;
}

function resetForm(keep = true) {
  state.editingId = null;
  $('#form-title').textContent = 'Add trade';
  $('#f-submit').textContent = 'Save trade';
  $('#f-cancel').hidden = true;
  $('#f-qty').value = '';
  $('#f-price').value = '';
  if (!keep) { $('#f-symbol').value = ''; $('#f-fee').value = '0'; $('input[name=side][value=BUY]').checked = true; }
  $('#f-date').value = state.date;
  $('#f-time').value = nowTime();
  $('#f-error').textContent = '';
  updatePreview();
}

async function submitTrade(e) {
  e.preventDefault();
  const v = formValues();
  const err = $('#f-error');
  if (!v.symbol) return (err.textContent = 'Enter the stock name.');
  if (!(v.qty > 0)) return (err.textContent = 'Quantity must be more than 0.');
  if (!(v.price > 0)) return (err.textContent = 'Price must be more than 0.');
  if (!(v.fee >= 0)) return (err.textContent = 'Broker cost cannot be negative.');
  if (!v.date || !v.time) return (err.textContent = 'Enter date and time.');
  if (state.editingId != null) { v.id = state.editingId; await DB.putTrade(v); }
  else await DB.addTrade(v);
  state.date = v.date;
  await reload();
  resetForm(true);
  renderTrades();
}

function editTrade(id) {
  const t = state.trades.find(x => x.id === id);
  if (!t) return;
  showTab('trades');
  state.editingId = id;
  state.date = t.date;
  $(`input[name=side][value=${t.side}]`).checked = true;
  $('#f-symbol').value = t.symbol; $('#f-qty').value = t.qty; $('#f-price').value = t.price; $('#f-fee').value = t.fee;
  $('#f-date').value = t.date; $('#f-time').value = t.time;
  $('#form-title').textContent = 'Edit trade';
  $('#f-submit').textContent = 'Update trade';
  $('#f-cancel').hidden = false;
  updatePreview();
  renderTrades();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function deleteTrade(id) {
  const t = state.trades.find(x => x.id === id);
  if (!t || !confirm(`Delete ${t.side} ${t.qty} ${t.symbol} @ ${t.price}?`)) return;
  await DB.deleteTrade(id);
  if (state.editingId === id) resetForm(true);
  await reload();
  rerender();
}

function tradeRows(list, actions, day) {
  return list.map(t => {
    const total = t.side === 'BUY' ? t.qty * t.price + t.fee : t.qty * t.price - t.fee;
    const info = day && day.tradeInfo[t.id];
    const pl = t.side === 'SELL' && info ? `<span class="${cls(info.pnl)}">${money(info.pnl, true)}</span>` : '<span class="muted">–</span>';
    return `<tr><td>${esc(t.time.slice(0, 8))}</td><td><span class="badge ${t.side === 'BUY' ? 'buy' : 'sell'}">${t.side}</span></td>
      <td><strong>${esc(t.symbol)}</strong></td><td>${qf.format(t.qty)}</td><td>${nf.format(t.price)}</td><td>${nf.format(t.fee)}</td>
      <td>${t.side === 'BUY' ? '−' : '+'}${money(total)}</td><td>${pl}</td>
      ${actions ? `<td><button class="mini" data-edit="${t.id}">Edit</button> <button class="mini danger" data-del="${t.id}">Del</button></td>` : ''}</tr>`;
  }).join('');
}

const tradeHead = actions => `<thead><tr><th>Time</th><th>Side</th><th>Stock</th><th>Qty</th><th>Price / share</th><th>Cost</th><th>Money out (−) / in (+)</th><th>Profit on this sell</th>${actions ? '<th></th>' : ''}</tr></thead>`;

/* Step-by-step explanation of how the day's P/L was reached. */
function explainDay(day, list) {
  if (!day) return '';
  let html = '<details class="explain"><summary>How was this calculated?</summary>';
  html += '<p class="hint">Each sell is matched with the earliest unsold buy (FIFO). Profit = (sell price − buy price) × shares − the share of broker cost on both sides.</p>';
  list.filter(t => t.side === 'SELL').forEach(t => {
    const info = day.tradeInfo[t.id];
    if (!info) return;
    html += `<div class="ex"><strong>Sell ${qf.format(t.qty)} ${esc(t.symbol)} @ ${nf.format(t.price)}</strong>`;
    info.matches.forEach(m => {
      html += `<div>${qf.format(m.qty)} sh. bought @ ${nf.format(m.buyPrice)}: (${nf.format(m.sellPrice)} − ${nf.format(m.buyPrice)}) × ${qf.format(m.qty)} = ${money(m.spread, true)}; costs −${money(m.buyFee + m.sellFee)} (buy ${nf.format(m.buyFee)} + sell ${nf.format(m.sellFee)}) → <strong class="${cls(m.pnl)}">${money(m.pnl, true)}</strong></div>`;
    });
    if (info.unmatched > 1e-9) html += `<div class="warn">${qf.format(info.unmatched)} sh. had no earlier buy that day: not counted.</div>`;
    html += `<div>Profit on this sell: <strong class="${cls(info.pnl)}">${money(info.pnl, true)}</strong></div></div>`;
  });
  html += `<div class="ex"><strong>Day total</strong><div>Total sold (after costs) ${money(day.sold)} − total bought (incl. costs) ${money(day.bought)}`;
  const open = Object.values(day.symbols).some(s => s.openQty > 1e-9 || s.unmatchedSell > 1e-9);
  html += open ? ' only matches when every share bought is also sold.' : ` = <strong class="${cls(day.pnl)}">${money(day.pnl, true)}</strong>`;
  html += `</div><div>Net P/L: <strong class="${cls(day.pnl)}">${money(day.pnl, true)}</strong></div></div></details>`;
  return html;
}

function symbolNotes(day) {
  if (!day) return '';
  const notes = [];
  for (const sym in day.symbols) {
    const s = day.symbols[sym];
    if (s.openQty > 1e-9) notes.push(`&#9888; ${esc(sym)}: ${qf.format(s.openQty)} bought but not sold yet (not in P/L)`);
    if (s.unmatchedSell > 1e-9) notes.push(`&#9888; ${esc(sym)}: ${qf.format(s.unmatchedSell)} sold without a buy earlier that day (not in P/L)`);
  }
  return notes.map(n => `<div class="warn hint">${n}</div>`).join('');
}

function renderTrades() {
  $('#f-date').value = $('#f-date').value || state.date;
  const list = state.trades.filter(t => t.date === state.date).sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : a.id - b.id));
  const day = state.days[state.date];
  $('#list-title').textContent = state.date === todayStr() ? 'Today · ' + longDate(state.date) : longDate(state.date);
  $('#day-summary').innerHTML = day
    ? `<div class="cards" style="margin:0 0 8px">
        <div class="stat"><div class="k">Net P/L</div><div class="v ${cls(day.pnl)}">${money(day.pnl, true)}</div></div>
        <div class="stat"><div class="k">Broker costs</div><div class="v">${money(day.fees)}</div></div>
        <div class="stat"><div class="k">Total bought</div><div class="v">${money(day.bought)}</div><div class="s">incl. costs</div></div>
        <div class="stat"><div class="k">Total sold</div><div class="v">${money(day.sold)}</div><div class="s">after costs</div></div>
      </div>${symbolNotes(day)}`
    : '';
  $('#trade-table').innerHTML = list.length ? tradeHead(true) + '<tbody>' + tradeRows(list, true, day) + '</tbody>' : '';
  $('#day-explain').innerHTML = explainDay(day, list);
  if (!list.length) $('#trade-table').innerHTML = '<tbody><tr><td class="empty-msg">No trades on this day.</td></tr></tbody>';
}

function shiftDay(delta) {
  const d = parseDate(state.date); d.setDate(d.getDate() + delta);
  state.date = fmtDate(d);
  if (state.editingId == null) $('#f-date').value = state.date;
  renderTrades();
}

/* ---------- calendar ---------- */
function renderCalendar() {
  const { y, m } = state.cal;
  const first = new Date(y, m, 1);
  const lead = (first.getDay() + 6) % 7;
  const dim = new Date(y, m + 1, 0).getDate();
  $('#cal-title').textContent = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  let html = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Week'].map(d => `<div class="dow">${d}</div>`).join('');
  const total = Math.ceil((lead + dim) / 7) * 7;
  let weekSum = 0, weekHas = false;
  for (let i = 0; i < total; i++) {
    const dnum = i - lead + 1;
    if (dnum < 1 || dnum > dim) html += '<div class="cell empty"></div>';
    else {
      const key = `${y}-${pad(m + 1)}-${pad(dnum)}`;
      const d = state.days[key];
      if (d) { weekSum += d.pnl; weekHas = true; }
      const c = ['cell', d ? (d.pnl > 0.005 ? 'win' : d.pnl < -0.005 ? 'loss' : '') : '', key === todayStr() ? 'today' : '', key === state.cal.sel ? 'sel' : ''].join(' ');
      html += `<button type="button" class="${c}" data-day="${key}"><span class="n">${dnum}${d && d.flagged ? ' <span class="warn">&#9888;</span>' : ''}</span>${d ? `<span class="p ${cls(d.pnl)}">${compact(d.pnl)}</span>` : '<span></span>'}</button>`;
    }
    if (i % 7 === 6) {
      html += `<div class="cell wk"><span class="p ${weekHas ? cls(weekSum) : ''}">${weekHas ? compact(weekSum) : ''}</span></div>`;
      weekSum = 0; weekHas = false;
    }
  }
  $('#cal-grid').innerHTML = html;

  const from = `${y}-${pad(m + 1)}-01`, to = `${y}-${pad(m + 1)}-${pad(dim)}`;
  const t = totals(aggregate(state.days, 'month', from, to));
  $('#cal-month').innerHTML = statCards(t);
  renderDayDetail();
}

function statCards(t) {
  const winRate = t.days ? Math.round((t.winDays / t.days) * 100) : 0;
  return `
    <div class="stat"><div class="k">Net P/L</div><div class="v ${cls(t.pnl)}">${money(t.pnl, true)}</div></div>
    <div class="stat"><div class="k">Broker costs</div><div class="v">${money(t.fees)}</div></div>
    <div class="stat"><div class="k">Trading days</div><div class="v">${t.days}</div><div class="s">${t.winDays} up · ${t.lossDays} down · ${winRate}% winning</div></div>
    <div class="stat"><div class="k">Trades</div><div class="v">${t.trades}</div></div>
    <div class="stat"><div class="k">Total bought</div><div class="v">${money(t.bought)}</div><div class="s">incl. costs</div></div>
    <div class="stat"><div class="k">Total sold</div><div class="v">${money(t.sold)}</div><div class="s">after costs</div></div>
    <div class="stat"><div class="k">Best day</div><div class="v ${t.best ? cls(t.best.pnl) : ''}">${t.best ? money(t.best.pnl, true) : '–'}</div><div class="s">${t.best ? t.best.date : ''}</div></div>
    <div class="stat"><div class="k">Worst day</div><div class="v ${t.worst ? cls(t.worst.pnl) : ''}">${t.worst ? money(t.worst.pnl, true) : '–'}</div><div class="s">${t.worst ? t.worst.date : ''}</div></div>
    <div class="stat"><div class="k">Avg per trading day</div><div class="v ${cls(t.days ? t.pnl / t.days : 0)}">${t.days ? money(t.pnl / t.days, true) : '–'}</div></div>`;
}

function renderDayDetail() {
  const box = $('#cal-day');
  const key = state.cal.sel;
  if (!key) { box.hidden = true; return; }
  box.hidden = false;
  const day = state.days[key];
  const list = state.trades.filter(t => t.date === key).sort((a, b) => (a.time < b.time ? -1 : 1));
  let html = `<div class="row between"><h2>${longDate(key)}</h2><button type="button" data-goto="${key}">Add / edit trades</button></div>`;
  if (!day) html += '<p class="empty-msg">No trades on this day.</p>';
  else {
    html += `<div class="cards" style="margin:0 0 8px">
      <div class="stat"><div class="k">Net P/L</div><div class="v ${cls(day.pnl)}">${money(day.pnl, true)}</div></div>
      <div class="stat"><div class="k">Broker costs</div><div class="v">${money(day.fees)}</div></div>
      <div class="stat"><div class="k">Total bought</div><div class="v">${money(day.bought)}</div></div>
      <div class="stat"><div class="k">Total sold</div><div class="v">${money(day.sold)}</div></div></div>`;
    html += '<div class="scroll"><table><thead><tr><th>Stock</th><th>Bought</th><th>Sold</th><th>Costs</th><th>P/L</th></tr></thead><tbody>';
    Object.values(day.symbols).sort((a, b) => b.pnl - a.pnl).forEach(s => {
      html += `<tr><td><strong>${esc(s.symbol)}</strong></td><td>${qf.format(s.buyQty)}</td><td>${qf.format(s.sellQty)}</td><td>${nf.format(s.fees)}</td><td class="${cls(s.pnl)}">${money(s.pnl, true)}</td></tr>`;
    });
    html += '</tbody></table></div>' + symbolNotes(day);
    html += `<h3>Trades</h3><div class="scroll"><table>${tradeHead(false)}<tbody>${tradeRows(list, false, day)}</tbody></table></div>${explainDay(day, list)}`;
  }
  box.innerHTML = html;
}

/* ---------- reports ---------- */
function setPreset(p) {
  const now = new Date();
  if (p === 'month') { state.from = fmtDate(new Date(now.getFullYear(), now.getMonth(), 1)); state.to = fmtDate(new Date(now.getFullYear(), now.getMonth() + 1, 0)); }
  if (p === 'year') { state.from = `${now.getFullYear()}-01-01`; state.to = `${now.getFullYear()}-12-31`; }
  if (p === 'all') { state.from = ''; state.to = ''; }
  $('#r-from').value = state.from; $('#r-to').value = state.to;
  renderReports();
}

function periodLabel(key, gran) {
  if (gran === 'day') return key;
  if (gran === 'week') return 'Wk of ' + key;
  if (gran === 'month') return parseDate(key + '-01').toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  return key;
}
function shortLabel(key, gran) {
  if (gran === 'day' || gran === 'week') return key.slice(5);
  if (gran === 'month') return parseDate(key + '-01').toLocaleDateString(undefined, { month: 'short', year: '2-digit' });
  return key;
}

function chartScale(vals, H, T, B) {
  const max = Math.max(0, ...vals), min = Math.min(0, ...vals);
  const span = max - min || 1;
  return { max, min, y: v => T + ((max - v) / span) * (H - T - B) };
}
function axisLabels(sc, L, W, R) {
  const ticks = [sc.max, 0, sc.min].filter((v, i, a) => a.indexOf(v) === i);
  return ticks.map(v => `<line class="axis" x1="${L}" x2="${W - R}" y1="${sc.y(v)}" y2="${sc.y(v)}"/><text x="${L - 4}" y="${sc.y(v) + 3}" text-anchor="end">${compact(v).replace('+', '')}</text>`).join('');
}
function xLabels(rows, gran, xs, H) {
  const step = Math.ceil(rows.length / 8);
  return rows.map((r, i) => (i % step === 0 ? `<text x="${xs(i)}" y="${H - 8}" text-anchor="middle">${esc(shortLabel(r.key, gran))}</text>` : '')).join('');
}

function barChart(rows, gran) {
  const W = 640, H = 220, L = 44, R = 8, T = 10, B = 26;
  const sc = chartScale(rows.map(r => r.pnl), H, T, B);
  const bw = (W - L - R) / rows.length;
  const bars = rows.map((r, i) => {
    const y0 = sc.y(0), y1 = sc.y(r.pnl);
    return `<rect class="bar ${r.pnl >= 0 ? 'pos' : 'neg'}" x="${L + i * bw + bw * 0.12}" width="${bw * 0.76}" y="${Math.min(y0, y1)}" height="${Math.max(Math.abs(y1 - y0), 1)}"><title>${esc(periodLabel(r.key, gran))}: ${money(r.pnl, true)}</title></rect>`;
  }).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Profit and loss per period">${axisLabels(sc, L, W, R)}<line class="zero" x1="${L}" x2="${W - R}" y1="${sc.y(0)}" y2="${sc.y(0)}"/>${bars}${xLabels(rows, gran, i => L + i * bw + bw / 2, H)}</svg>`;
}

function lineChart(rows, gran) {
  const W = 640, H = 220, L = 44, R = 12, T = 10, B = 26;
  let c = 0;
  const cum = rows.map(r => (c += r.pnl));
  const sc = chartScale(cum, H, T, B);
  const xs = i => (rows.length === 1 ? (L + W - R) / 2 : L + (i * (W - L - R)) / (rows.length - 1));
  const pts = cum.map((v, i) => `${xs(i)},${sc.y(v)}`).join(' ');
  const dots = rows.length <= 40 ? cum.map((v, i) => `<circle class="dot" cx="${xs(i)}" cy="${sc.y(v)}" r="3"><title>${esc(periodLabel(rows[i].key, gran))}: ${money(v, true)}</title></circle>`).join('') : '';
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Cumulative profit and loss">${axisLabels(sc, L, W, R)}<line class="zero" x1="${L}" x2="${W - R}" y1="${sc.y(0)}" y2="${sc.y(0)}"/><polyline class="line" points="${pts}"/>${dots}${xLabels(rows, gran, xs, H)}</svg>`;
}

function renderReports() {
  const rows = aggregate(state.days, state.gran, state.from, state.to);
  const t = totals(rows);
  $('#r-cards').innerHTML = rows.length ? statCards(t) : '';
  if (!rows.length) {
    $('#chart-bars').innerHTML = $('#chart-line').innerHTML = '<p class="empty-msg">No trades in this range.</p>';
    $('#r-table').innerHTML = $('#r-stocks').innerHTML = '';
    return;
  }
  $('#chart-bars').innerHTML = barChart(rows, state.gran);
  $('#chart-line').innerHTML = lineChart(rows, state.gran);

  const head = '<thead><tr><th>Period</th><th>P/L</th><th>Costs</th><th>Trades</th><th>Bought</th><th>Sold</th></tr></thead>';
  const body = rows.slice().reverse().map(r => `<tr><td>${esc(periodLabel(r.key, state.gran))}</td><td class="${cls(r.pnl)}">${money(r.pnl, true)}</td><td>${nf.format(r.fees)}</td><td>${r.trades}</td><td>${nf.format(r.bought)}</td><td>${nf.format(r.sold)}</td></tr>`).join('');
  $('#r-table').innerHTML = `${head}<tbody>${body}</tbody><tfoot><tr><td>Total</td><td class="${cls(t.pnl)}">${money(t.pnl, true)}</td><td>${nf.format(t.fees)}</td><td>${t.trades}</td><td>${nf.format(t.bought)}</td><td>${nf.format(t.sold)}</td></tr></tfoot>`;

  const stocks = bySymbol(state.days, state.from, state.to);
  $('#r-stocks').innerHTML = '<thead><tr><th>Stock</th><th>P/L</th><th>Costs</th><th>Trades</th><th>Days up/down</th></tr></thead><tbody>' +
    stocks.map(s => `<tr><td><strong>${esc(s.symbol)}</strong></td><td class="${cls(s.pnl)}">${money(s.pnl, true)}</td><td>${nf.format(s.fees)}</td><td>${s.trades}</td><td>${s.wins} / ${s.losses}</td></tr>`).join('') + '</tbody>';
}

/* ---------- misc ---------- */
function rerender() {
  const tab = currentTab();
  if (tab === 'trades') renderTrades();
  if (tab === 'calendar') renderCalendar();
  if (tab === 'reports') renderReports();
}

async function init() {
  try { await DB.open(); } catch (e) { document.body.innerHTML = '<p style="padding:20px">IndexedDB is not available in this browser mode (private window?).</p>'; return; }
  state.currency = await DB.getSetting('currency', '€');
  $('#s-currency').value = state.currency;
  const now = new Date();
  state.cal.y = now.getFullYear(); state.cal.m = now.getMonth();
  await reload();

  $$('#tabs button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
  $('#trade-form').addEventListener('submit', submitTrade);
  $$('#trade-form input').forEach(i => i.addEventListener('input', updatePreview));
  $('#f-cancel').addEventListener('click', () => { resetForm(true); renderTrades(); });
  $('#f-date').addEventListener('change', e => { if (e.target.value) { state.date = e.target.value; renderTrades(); } });
  $('#day-prev').addEventListener('click', () => shiftDay(-1));
  $('#day-next').addEventListener('click', () => shiftDay(1));
  $('#day-today').addEventListener('click', () => { state.date = todayStr(); if (state.editingId == null) $('#f-date').value = state.date; renderTrades(); });
  $('#tab-trades').addEventListener('click', e => {
    const ed = e.target.closest('[data-edit]'), dl = e.target.closest('[data-del]');
    if (ed) editTrade(+ed.dataset.edit);
    if (dl) deleteTrade(+dl.dataset.del);
  });

  $('#cal-prev').addEventListener('click', () => { state.cal.m--; if (state.cal.m < 0) { state.cal.m = 11; state.cal.y--; } state.cal.sel = null; renderCalendar(); });
  $('#cal-next').addEventListener('click', () => { state.cal.m++; if (state.cal.m > 11) { state.cal.m = 0; state.cal.y++; } state.cal.sel = null; renderCalendar(); });
  $('#cal-grid').addEventListener('click', e => {
    const c = e.target.closest('[data-day]');
    if (!c) return;
    state.cal.sel = c.dataset.day;
    renderCalendar();
    $('#cal-day').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  $('#cal-day').addEventListener('click', e => {
    const g = e.target.closest('[data-goto]');
    if (g) { state.date = g.dataset.goto; resetForm(true); showTab('trades'); }
  });

  $$('#gran button').forEach(b => b.addEventListener('click', () => {
    state.gran = b.dataset.g;
    $$('#gran button').forEach(x => x.classList.toggle('active', x === b));
    renderReports();
  }));
  $('#r-from').addEventListener('change', e => { state.from = e.target.value; renderReports(); });
  $('#r-to').addEventListener('change', e => { state.to = e.target.value; renderReports(); });
  $$('[data-preset]').forEach(b => b.addEventListener('click', () => setPreset(b.dataset.preset)));

  $('#s-currency').addEventListener('input', async e => { state.currency = e.target.value || '€'; await DB.setSetting('currency', state.currency); updatePreview(); });
  $('#s-wipe').addEventListener('click', async () => {
    if (!confirm('Delete ALL trades? This cannot be undone.')) return;
    if (!confirm('Really delete everything?')) return;
    await DB.clearTrades(); await reload(); resetForm(false); renderTrades();
  });

  setPreset('month');
  resetForm(false);
  renderTrades();

  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
}
init();
