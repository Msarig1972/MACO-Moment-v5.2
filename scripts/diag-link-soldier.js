const Database = require('better-sqlite3');
const db = new Database('data/main.db');

// 1. Get the LINKUSDT soldier
const soldier = db.prepare("SELECT * FROM soldiers WHERE symbol LIKE '%LINK%'").get();
if (!soldier) { console.log('No LINKUSDT soldier found'); process.exit(1); }

console.log('═══════════════════════════════════════════════════');
console.log('SOLDIER DETAILS');
console.log('═══════════════════════════════════════════════════');
console.log('ID:', soldier.id);
console.log('Name:', soldier.name);
console.log('Symbol:', soldier.symbol);
console.log('Mode:', soldier.mode);
console.log('Status:', soldier.status);
console.log('Direction:', soldier.direction);
console.log('Capital:', soldier.capital);
console.log('Equity:', soldier.equity);
console.log('InitialCapital:', soldier.initialCapital);
console.log('Leverage:', soldier.leverage);
console.log('MarketType:', soldier.marketType);
console.log('StrategyType:', soldier.strategyType);
console.log('Position:', soldier.position);
console.log('EntryPrice:', soldier.entryPrice);
console.log('EntryTime:', soldier.entryTime);
console.log('TotalTrades:', soldier.totalTrades);
console.log('WinningTrades:', soldier.winningTrades);
console.log('CreatedAt:', soldier.createdAt);

// Parse confluenceState
if (soldier.confluenceStateJson) {
  try {
    const cs = JSON.parse(soldier.confluenceStateJson);
    console.log('\n--- Confluence State ---');
    console.log('smoothingLength:', cs.smoothingLength);
    console.log('useMacdFilter:', cs.useMacdFilter);
    console.log('tfCombination:', cs.tfCombination);
    console.log('slType:', cs.slType);
    console.log('tpType:', cs.tpType);
    console.log('checkIntervalTf:', cs.checkIntervalTf);
    console.log('hasSeenFirstReversal:', cs.hasSeenFirstReversal);
  } catch(e) { console.log('Failed to parse confluenceState:', e.message); }
}

// Parse strategyJson for any extra info
if (soldier.strategyJson) {
  try {
    const sj = JSON.parse(soldier.strategyJson);
    console.log('\n--- Strategy JSON (keys) ---');
    console.log(Object.keys(sj).join(', '));
  } catch(e) {}
}

// 2. Get ALL trade logs for this soldier
console.log('\n═══════════════════════════════════════════════════');
console.log('TRADE LOGS');
console.log('═══════════════════════════════════════════════════');
const trades = db.prepare("SELECT * FROM trade_logs WHERE soldierId = ? ORDER BY entryTimestamp ASC").all(soldier.id);
console.log(`Found ${trades.length} trades\n`);
for (const t of trades) {
  console.log(`Trade #${t.id} | ${t.direction} | Entry: ${t.entryPrice} @ ${t.entryTime} (${t.entryTimestamp}) | Exit: ${t.exitPrice} @ ${t.exitTime} (${t.exitTimestamp}) | P&L: ${t.pnlPercent}% ($${t.pnlDollar}) | Status: ${t.status} | Source: ${t.source}`);
  if (t.logJson) {
    try {
      const log = JSON.parse(t.logJson);
      console.log(`  leverage: ${log.leverage}, positionSize: ${log.positionSize}, capitalAtEntry: ${log.capitalAtEntry}`);
      if (log.fees) console.log(`  fees: ${JSON.stringify(log.fees)}`);
      if (log.slippage) console.log(`  slippage: ${JSON.stringify(log.slippage)}`);
    } catch(e) {}
  }
  console.log('');
}

// 3. Get signal logs around the trade dates (Feb 9-10, 2026)
console.log('═══════════════════════════════════════════════════');
console.log('SIGNAL LOGS (Feb 9-11 2026)');
console.log('═══════════════════════════════════════════════════');
const signals = db.prepare(`
  SELECT * FROM signal_logs 
  WHERE soldierId = ? 
  AND timestamp >= '2026-02-09 00:00:00' 
  AND timestamp <= '2026-02-11 00:00:00'
  ORDER BY timestamp ASC
`).all(soldier.id);
console.log(`Found ${signals.length} signal logs in range\n`);

for (const s of signals) {
  let detail = '';
  if (s.logJson) {
    try {
      const lj = JSON.parse(s.logJson);
      if (lj.price) detail += ` price=${lj.price}`;
      if (lj.entryPrice) detail += ` entryPrice=${lj.entryPrice}`;
      if (lj.exitPrice) detail += ` exitPrice=${lj.exitPrice}`;
      if (lj.pnlPercent !== undefined) detail += ` pnl=${lj.pnlPercent}%`;
      if (lj.reason) detail += ` reason=${lj.reason}`;
      if (lj.triggerTf) detail += ` tf=${lj.triggerTf}`;
    } catch(e) {}
  }
  console.log(`${s.timestamp} | ${s.action || s.signal} |${detail}`);
}

// 4. Also get ALL signal logs for this soldier to see the full picture
console.log('\n═══════════════════════════════════════════════════');
console.log('ALL SIGNAL LOGS (count by action)');
console.log('═══════════════════════════════════════════════════');
const actionCounts = db.prepare(`
  SELECT action, COUNT(*) as cnt FROM signal_logs 
  WHERE soldierId = ?
  GROUP BY action ORDER BY cnt DESC
`).all(soldier.id);
for (const ac of actionCounts) {
  console.log(`  ${ac.action}: ${ac.cnt}`);
}

// 5. Get entry/exit signals specifically  
console.log('\n═══════════════════════════════════════════════════');
console.log('ALL ENTRY/EXIT SIGNALS (chronological)');
console.log('═══════════════════════════════════════════════════');
const entryExitSignals = db.prepare(`
  SELECT * FROM signal_logs 
  WHERE soldierId = ?
  AND (action LIKE '%ENTRY%' OR action LIKE '%EXIT%' OR action LIKE '%LIMIT%' OR action LIKE '%COOLDOWN%' OR action LIKE '%GUARD%')
  ORDER BY timestamp ASC
`).all(soldier.id);
console.log(`Found ${entryExitSignals.length} entry/exit signals\n`);
for (const s of entryExitSignals) {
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
    } catch(e) {}
  }
  console.log(`${s.timestamp} | ${s.action} |${detail}`);
}

db.close();
