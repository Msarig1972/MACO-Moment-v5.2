const Database = require('better-sqlite3');
const db = new Database('data/main.db');

const soldier = db.prepare("SELECT * FROM soldiers WHERE symbol LIKE '%LINK%'").get();
if (!soldier) { console.log('No LINKUSDT soldier found'); process.exit(1); }

// 1. Get the full strategyJson to understand the in-memory tradeLog
console.log('═══════════════════════════════════════════════════');
console.log('SOLDIER KEY FIELDS');
console.log('═══════════════════════════════════════════════════');
console.log('Position:', soldier.position);
console.log('EntryPrice:', soldier.entryPrice);
console.log('EntryTime:', soldier.entryTime, '→', soldier.entryTime ? new Date(Number(soldier.entryTime)).toISOString() : 'null');
console.log('TotalTrades:', soldier.totalTrades);
console.log('WinningTrades:', soldier.winningTrades);
console.log('Equity:', soldier.equity);
console.log('Capital:', soldier.capital);
console.log('InitialCapital:', soldier.initialCapital);

// 2. Parse strategyJson for tradeLog stored in soldier JSON blob
const stratJson = soldier.strategyJson ? JSON.parse(soldier.strategyJson) : {};
console.log('\nStrategyJSON keys:', Object.keys(stratJson));

// 3. Get the full logJson from trade_logs to see detailed fields
console.log('\n═══════════════════════════════════════════════════');
console.log('TRADE LOG DETAILS (from logJson)');
console.log('═══════════════════════════════════════════════════');
const trades = db.prepare("SELECT * FROM trade_logs WHERE soldierId = ? ORDER BY id ASC").all(soldier.id);
for (const t of trades) {
  console.log(`\n--- Trade DB ID: ${t.id} (tradeId: ${t.tradeId}) ---`);
  console.log(`Direction: ${t.direction}`);
  console.log(`Entry: $${t.entryPrice} @ ${t.entryTime} (ts: ${t.entryTimestamp})`);
  console.log(`Exit: $${t.exitPrice} @ ${t.exitTime} (ts: ${t.exitTimestamp})`);
  console.log(`P&L: ${t.pnlPercent}% ($${t.pnlDollar})`);
  console.log(`Status: ${t.status}`);
  console.log(`Source: ${t.source}`);
  
  if (t.logJson) {
    const log = JSON.parse(t.logJson);
    console.log(`\nFull logJson:`);
    console.log(JSON.stringify(log, null, 2));
  }
}

// 4. Look at ALL signal logs chronologically  
console.log('\n═══════════════════════════════════════════════════');
console.log('COMPLETE SIGNAL LOG TIMELINE');
console.log('═══════════════════════════════════════════════════');
const allSignals = db.prepare(`
  SELECT * FROM signal_logs 
  WHERE soldierId = ?
  ORDER BY timestamp ASC
`).all(soldier.id);
console.log(`Total signal log entries: ${allSignals.length}\n`);
for (const s of allSignals) {
  let detail = '';
  if (s.logJson) {
    try {
      const lj = JSON.parse(s.logJson);
      if (lj.price) detail += ` price=${lj.price}`;
      if (lj.entryPrice) detail += ` entry=${lj.entryPrice}`;
      if (lj.exitPrice) detail += ` exit=${lj.exitPrice}`;
      if (lj.pnlPercent !== undefined) detail += ` pnl=${lj.pnlPercent}%`;
      if (lj.reason) detail += ` reason=${lj.reason}`;
      if (lj.triggerTf) detail += ` tf=${lj.triggerTf}`;
      if (lj.limitPrice) detail += ` limitPrice=${lj.limitPrice}`;
      if (lj.limitOrderId) detail += ` orderId=${lj.limitOrderId}`;
      if (lj.signalPrice) detail += ` signalPrice=${lj.signalPrice}`;
      if (lj.fillPrice) detail += ` fillPrice=${lj.fillPrice}`;
      if (lj.position) detail += ` pos=${lj.position}`;
    } catch(e) {}
  }
  console.log(`${s.timestamp} | ${s.action || s.signal} |${detail}`);
}

// 5. Check pendingLimitOrderJson in soldier
console.log('\n═══════════════════════════════════════════════════');
console.log('PENDING LIMIT ORDER STATE');
console.log('═══════════════════════════════════════════════════');
if (soldier.pendingLimitOrderJson) {
  console.log(JSON.stringify(JSON.parse(soldier.pendingLimitOrderJson), null, 2));
} else {
  console.log('No pending limit order (field is null/empty)');
}

// 6. Check confluenceStateJson for full state
console.log('\n═══════════════════════════════════════════════════');
console.log('CONFLUENCE STATE (relevant fields)');
console.log('═══════════════════════════════════════════════════');
if (soldier.confluenceStateJson) {
  const cs = JSON.parse(soldier.confluenceStateJson);
  console.log('actualEntryFillPrice:', cs.actualEntryFillPrice);
  console.log('actualEntryFillTime:', cs.actualEntryFillTime);
  console.log('actualExitFillPrice:', cs.actualExitFillPrice);
  console.log('actualExitFillTime:', cs.actualExitFillTime);
  console.log('pendingSlOrderId:', cs.pendingSlOrderId);
  console.log('pendingTpOrderId:', cs.pendingTpOrderId);
  console.log('hasSeenFirstReversal:', cs.hasSeenFirstReversal);
  console.log('guardActivatedAt:', cs.guardActivatedAt);
  if (cs.autoBacktest) {
    console.log('autoBacktest.inProgress:', cs.autoBacktest.inProgress);
    console.log('autoBacktest.pendingApply:', cs.autoBacktest.pendingApply);
    if (cs.autoBacktest.pendingSettings) {
      console.log('autoBacktest.pendingSettings:', JSON.stringify(cs.autoBacktest.pendingSettings));
    }
  }
}

// 7. P&L VERIFICATION
console.log('\n═══════════════════════════════════════════════════');
console.log('P&L MANUAL VERIFICATION');
console.log('═══════════════════════════════════════════════════');
const closedTrade = trades.find(t => t.status === 'closed');
if (closedTrade) {
  const log = JSON.parse(closedTrade.logJson);
  const entry = log.entryPrice;
  const exit = log.exitPrice;
  const lev = log.leverage || 1;
  const cap = log.capitalAtEntry || 10;
  const dir = log.direction;
  
  console.log(`Entry: $${entry}`);
  console.log(`Exit: $${exit}`);
  console.log(`Direction: ${dir}`);
  console.log(`Leverage: ${lev}x`);
  console.log(`Capital: $${cap}`);
  
  const grossPnl = dir === 'long' 
    ? ((exit - entry) / entry) * 100 * lev
    : ((entry - exit) / entry) * 100 * lev;
  console.log(`Gross P&L: ${grossPnl.toFixed(4)}%`);
  
  // Fee calculation
  const posValue = cap * lev;
  const feeRate = 0.04 / 100; // 0.04% per side
  const totalFees = posValue * feeRate * 2;
  const feePercent = (totalFees / cap) * 100;
  console.log(`Position value: $${posValue}`);
  console.log(`Total fees: $${totalFees.toFixed(6)} (${feePercent.toFixed(4)}%)`);
  console.log(`Net P&L: ${(grossPnl - feePercent).toFixed(4)}%`);
  console.log(`Recorded P&L: ${closedTrade.pnlPercent}%`);
}

db.close();
