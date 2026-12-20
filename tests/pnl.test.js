const assert = require('assert');
const { computeDay, buildDays, aggregate, totals, mondayOf } = require('../pnl.js');
const T = (id, side, symbol, qty, price, fee, date, time) => ({ id, side, symbol, qty, price, fee, date, time });
const close = (a, b) => assert(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

// simple round trip: buy 100@10 fee 1, sell 100@11 fee 1 => 100 - 2 = 98
let d = computeDay([T(1,'BUY','A',100,10,1,'2026-12-01','09:00:00'), T(2,'SELL','A',100,11,1,'2026-12-01','10:00:00')]);
close(d.pnl, 98); close(d.fees, 2); close(d.bought, 1001); close(d.sold, 1099); assert(!d.flagged);

// partial: buy 100@10 fee 2, sell 40@12 fee 1 => 40*2 - 0.8 - 1 = 78.2 ; 60 open
d = computeDay([T(1,'BUY','A',100,10,2,'d','09:00:00'), T(2,'SELL','A',40,12,1,'d','10:00:00')]);
close(d.pnl, 78.2); close(d.symbols.A.openQty, 60); assert(d.flagged);

// FIFO across two lots: buy 10@10, buy 10@20, sell 15@30 no fees => 10*20 + 5*10 = 250
d = computeDay([T(1,'BUY','A',10,10,0,'d','09:00:00'), T(2,'BUY','A',10,20,0,'d','09:30:00'), T(3,'SELL','A',15,30,0,'d','10:00:00')]);
close(d.pnl, 250); close(d.symbols.A.openQty, 5);

// sell before buy same day => unmatched, not P/L; order by time not id
d = computeDay([T(1,'SELL','A',10,30,0,'d','08:00:00'), T(2,'BUY','A',10,20,0,'d','09:00:00')]);
close(d.pnl, 0); close(d.symbols.A.unmatchedSell, 10); close(d.symbols.A.openQty, 10);

// loss + multiple symbols
d = computeDay([T(1,'BUY','A',10,10,1,'d','09:00:00'), T(2,'SELL','A',10,9,1,'d','10:00:00'), T(3,'BUY','B',5,100,0,'d','09:00:00'), T(4,'SELL','B',5,101,0,'d','09:10:00')]);
close(d.symbols.A.pnl, -12); close(d.symbols.B.pnl, 5); close(d.pnl, -7);

// aggregation: week/month/year
assert.strictEqual(mondayOf('2026-12-06'), '2026-11-30'); // Sunday -> previous Monday
assert.strictEqual(mondayOf('2026-12-07'), '2026-12-07');
const days = buildDays([
  T(1,'BUY','A',1,10,0,'2026-12-01','09:00:00'), T(2,'SELL','A',1,15,0,'2026-12-01','10:00:00'),   // +5
  T(3,'BUY','A',1,10,0,'2026-12-03','09:00:00'), T(4,'SELL','A',1,8,0,'2026-12-03','10:00:00'),    // -2
  T(5,'BUY','A',1,10,0,'2026-12-07','09:00:00'), T(6,'SELL','A',1,13,0,'2026-12-07','10:00:00'),   // +3
  T(7,'BUY','A',1,10,0,'2027-01-04','09:00:00'), T(8,'SELL','A',1,11,0,'2027-01-04','10:00:00'),   // +1
]);
let r = aggregate(days, 'week', '', '');
assert.deepStrictEqual(r.map(x => [x.key, x.pnl]), [['2026-11-30', 3], ['2026-12-07', 3], ['2027-01-04', 1]]);
r = aggregate(days, 'month', '', ''); assert.deepStrictEqual(r.map(x => [x.key, x.pnl]), [['2026-12', 6], ['2027-01', 1]]);
r = aggregate(days, 'year', '', ''); assert.deepStrictEqual(r.map(x => [x.key, x.pnl]), [['2026', 6], ['2027', 1]]);
r = aggregate(days, 'day', '2026-12-02', '2026-12-31'); assert.strictEqual(r.length, 2);
const t = totals(aggregate(days, 'day', '', '')); close(t.pnl, 7); assert.strictEqual(t.winDays, 3); assert.strictEqual(t.lossDays, 1);
console.log('all pnl tests passed');
