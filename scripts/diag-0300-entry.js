const Database = require('better-sqlite3');
const db = new Database('data/main.db');

const soldier = db.prepare("SELECT * FROM soldiers WHERE symbol LIKE '%LINK%'").get();
if (!soldier) { console.log('No LINKUSDT soldier found'); process.exit(1); }
console.log('Soldier ID:', soldier.id);
console.log('Created at:', soldier.createdAt);

// 1. Get ALL signal log entries — no date filter
console.log('\n═══════════════════════════════════════════════════');
console.log('ALL SIGNAL LOG ENTRIES (chronological, no filter)');
console.log('═══════════════════════════════════════════════════');
const allSignals = db.prepare(`
  SELECT id, soldierId, timestamp, candleTimestamp, action, logJson
  FROM signal_logs 
  WHERE soldierId = ?
  ORDER BY candleTimestamp ASC
`).all(soldier.id);

console.log(`Total entries: ${allSignals.length}`);
for (const s of allSignals) {
  const ts = s.candleTimestamp ? new Date(s.candleTimestamp).toISOString() : 'null';
  console.log(`  #${s.id} | candleTs=${ts} | sysTs=${s.timestamp} | action=${s.action}`);
}

// 2. Specifically check for entries around Feb 9 03:00
console.log('\n═══════════════════════════════════════════════════');
console.log('ENTRIES NEAR 2026-02-09 03:00 (±24h)');
console.log('═══════════════════════════════════════════════════');
const feb9_03 = new Date('2026-02-09T03:00:00Z').getTime();
const nearEntries = db.prepare(`
  SELECT id, candleTimestamp, action, logJson
  FROM signal_logs 
  WHERE soldierId = ?
  AND candleTimestamp BETWEEN ? AND ?
  ORDER BY candleTimestamp ASC
`).all(soldier.id, feb9_03 - 86400000, feb9_03 + 86400000);

console.log(`Found ${nearEntries.length} entries near 03:00:`);
for (const s of nearEntries) {
  const ts = new Date(s.candleTimestamp).toISOString();
  const log = JSON.parse(s.logJson);
  console.log(`  ${ts} | ${s.action} | candleClose=${log.candleClose} | reason=${log.reason || log.decisionReason || '-'}`);
  if (log.data) {
    console.log(`    ltfOhlcv: ${log.data.ltfOhlcv ? JSON.stringify(log.data.ltfOhlcv) : 'null'}`);
    console.log(`    ha1h: ${log.data.ha1h ? JSON.stringify(log.data.ha1h) : 'null'}`);
    console.log(`    decision: ${log.data.decision || '-'}`);
  }
}

// 3. Check the very FIRST entry
console.log('\n═══════════════════════════════════════════════════');
console.log('FIRST SIGNAL LOG ENTRY (full JSON)');
console.log('═══════════════════════════════════════════════════');
if (allSignals.length > 0) {
  const first = allSignals[0];
  const log = JSON.parse(first.logJson);
  console.log(JSON.stringify(log, null, 2));
}

// 4. Check confluenceState for isNewSoldier, guardActivatedAt, hasSeenFirstReversal
console.log('\n═══════════════════════════════════════════════════');
console.log('CONFLUENCE STATE (guard fields)');
console.log('═══════════════════════════════════════════════════');
if (soldier.confluenceStateJson) {
  const cs = JSON.parse(soldier.confluenceStateJson);
  console.log('guardActivatedAt:', cs.guardActivatedAt ? new Date(cs.guardActivatedAt).toISOString() : 'undefined');
  console.log('hasSeenFirstReversal:', cs.hasSeenFirstReversal);
  console.log('isNewSoldier:', cs.isNewSoldier);
  console.log('lastCheckTimestamp:', cs.lastCheckTimestamp ? new Date(cs.lastCheckTimestamp).toISOString() : 'undefined');
}

// 5. Check the soldier's createdAt vs first signal
console.log('\n═══════════════════════════════════════════════════');
console.log('TIMING ANALYSIS');
console.log('═══════════════════════════════════════════════════');
console.log('Soldier createdAt:', soldier.createdAt);
console.log('Soldier updatedAt:', soldier.updatedAt);
if (allSignals.length > 0) {
  const firstCandle = new Date(allSignals[0].candleTimestamp).toISOString();
  const firstSysTs = allSignals[0].timestamp || allSignals[0].createdAt;
  console.log('First signal candleTimestamp:', firstCandle);
  console.log('First signal system timestamp:', firstSysTs);
}

// 6. Check the processConfluenceSoldier flow - what generates the first signal
// Look at addSignalLogEntry to understand the flow
console.log('\n═══════════════════════════════════════════════════');
console.log('ENTRY_LONG SIGNALS ONLY');
console.log('═══════════════════════════════════════════════════');
const entryLongs = db.prepare(`
  SELECT id, candleTimestamp, timestamp, action, logJson
  FROM signal_logs 
  WHERE soldierId = ? AND action = 'ENTRY_LONG'
  ORDER BY candleTimestamp ASC
`).all(soldier.id);
for (const s of entryLongs) {
  const ts = new Date(s.candleTimestamp).toISOString();
  const log = JSON.parse(s.logJson);
  console.log(`\n  ${ts} | sysTs=${s.timestamp}`);
  console.log(`    candleClose: ${log.candleClose}`);
  console.log(`    reason: ${log.reason || log.decisionReason || '-'}`);
  console.log(`    source: ${log.source || '-'}`);
  console.log(`    signalPrice: ${log.signalPrice || '-'}`);
  console.log(`    hasData: ${!!log.data}`);
  if (log.data) {
    console.log(`    data.ltfOhlcv: ${log.data.ltfOhlcv ? JSON.stringify(log.data.ltfOhlcv) : 'null'}`);
    console.log(`    data.ha1h: ${log.data.ha1h ? JSON.stringify(log.data.ha1h) : 'null'}`);
    console.log(`    data.decision: ${log.data.decision || '-'}`);
    console.log(`    data.decisionReason: ${log.data.decisionReason || '-'}`);
  }
  if (log.limitOrderId) {
    console.log(`    limitOrderId: ${log.limitOrderId}`);
  }
}

db.close();
