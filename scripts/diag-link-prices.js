const Database = require('better-sqlite3');
const db = new Database('data/main.db');

const soldier = db.prepare("SELECT * FROM soldiers WHERE symbol LIKE '%LINK%'").get();
if (!soldier) { console.log('No LINKUSDT soldier found'); process.exit(1); }

// 1. Check recentBacktestEntries — this is where $8.878 comes from
console.log('═══════════════════════════════════════════════════');
console.log('RECENT BACKTEST ENTRIES (source of limit price)');
console.log('═══════════════════════════════════════════════════');

// Check all possible JSON blobs for recentBacktestEntries
const soldierJson = soldier.soldierJson ? JSON.parse(soldier.soldierJson) : null;
const configJson = soldier.configJson ? JSON.parse(soldier.configJson) : null;

// Try to find recentBacktestEntries in the soldier record
const allCols = db.prepare("PRAGMA table_info('soldiers')").all();
console.log('Soldier table columns:', allCols.map(c => c.name).join(', '));

// Check for recentBacktestEntries in various JSON fields
for (const col of allCols) {
  if (col.name.endsWith('Json') || col.name === 'configJson' || col.name === 'soldierJson') {
    const val = soldier[col.name];
    if (val) {
      try {
        const parsed = JSON.parse(val);
        if (parsed.recentBacktestEntries) {
          console.log(`\nFound recentBacktestEntries in ${col.name}:`);
          for (const entry of parsed.recentBacktestEntries) {
            console.log(`  ${new Date(entry.timestamp).toISOString()} | ${entry.direction} @ $${entry.price} | source: ${entry.source} | pnl: ${entry.netPnlPercent}%`);
          }
        }
      } catch(e) {}
    }
  }
}

// Also check the raw soldier blob
const rawSoldier = soldier.rawJson ? JSON.parse(soldier.rawJson) : null;
if (rawSoldier && rawSoldier.recentBacktestEntries) {
  console.log('\nFound recentBacktestEntries in rawJson:');
  for (const entry of rawSoldier.recentBacktestEntries) {
    console.log(`  ${new Date(entry.timestamp).toISOString()} | ${entry.direction} @ $${entry.price} | source: ${entry.source}`);
  }
}

// 2. Check how saveSoldier works - look for the full JSON blob
console.log('\n═══════════════════════════════════════════════════');
console.log('SOLDIER JSON BLOB STRUCTURE');
console.log('═══════════════════════════════════════════════════');
for (const col of allCols) {
  const val = soldier[col.name];
  if (val && typeof val === 'string' && val.startsWith('{')) {
    try {
      const parsed = JSON.parse(val);
      console.log(`\n${col.name} top-level keys:`, Object.keys(parsed).join(', '));
      if (parsed.recentBacktestEntries) {
        console.log(`  → HAS recentBacktestEntries (${parsed.recentBacktestEntries.length} entries)`);
      }
      if (parsed.tradeLog) {
        console.log(`  → HAS tradeLog (${parsed.tradeLog.length} entries)`);
        for (const t of parsed.tradeLog) {
          console.log(`    Trade #${t.id} | ${t.direction} | entry=$${t.entryPrice} @ ${t.entryTime} | exit=$${t.exitPrice} @ ${t.exitTime} | pnl=${t.pnlPercent}% | status=${t.status}`);
        }
      }
      if (parsed.pendingLimitOrder) {
        console.log(`  → HAS pendingLimitOrder:`, JSON.stringify(parsed.pendingLimitOrder));
      }
    } catch(e) {}
  }
}

// 3. Check if the price $8.878 matches any candle close
console.log('\n═══════════════════════════════════════════════════');
console.log('CHECK: Does $8.878 match any stored candle?');
console.log('═══════════════════════════════════════════════════');
try {
  const candles = db.prepare(`
    SELECT timestamp, open, high, low, close, timeframe 
    FROM candles 
    WHERE symbol = 'LINKUSDT' 
    AND close BETWEEN 8.87 AND 8.89
    ORDER BY timestamp DESC
    LIMIT 10
  `).all();
  console.log(`Found ${candles.length} candles with close near $8.878:`);
  for (const c of candles) {
    console.log(`  ${new Date(c.timestamp).toISOString()} | ${c.timeframe} | O=${c.open} H=${c.high} L=${c.low} C=${c.close}`);
  }
} catch(e) {
  console.log('Candle query failed:', e.message);
}

// 4. Check candles around Feb 9 03:00 specifically  
console.log('\n═══════════════════════════════════════════════════');
console.log('CANDLES AROUND FEB 9 03:00 (the "original signal" time)');
console.log('═══════════════════════════════════════════════════');
try {
  // Feb 9 03:00 UTC = 1770562800000
  const feb9_03 = new Date('2026-02-09T03:00:00Z').getTime();
  const candles = db.prepare(`
    SELECT timestamp, open, high, low, close, timeframe 
    FROM candles 
    WHERE symbol = 'LINKUSDT' 
    AND timestamp BETWEEN ? AND ?
    ORDER BY timestamp ASC, timeframe ASC
  `).all(feb9_03 - 3600000, feb9_03 + 3600000);
  console.log(`Found ${candles.length} candles around 03:00:`);
  for (const c of candles) {
    console.log(`  ${new Date(c.timestamp).toISOString()} | ${c.timeframe} | O=${c.open} H=${c.high} L=${c.low} C=${c.close}`);
  }
} catch(e) {
  console.log('Candle query failed:', e.message);
}

// 5. Check the EXACT signal log entries for ENTRY_LONG and EARLY_ENTRY  
console.log('\n═══════════════════════════════════════════════════');
console.log('FULL SIGNAL LOG JSON for key entries');
console.log('═══════════════════════════════════════════════════');
const keySignals = db.prepare(`
  SELECT * FROM signal_logs 
  WHERE soldierId = ? 
  AND (action LIKE '%ENTRY%' OR action LIKE '%EARLY%' OR action LIKE '%EXIT%')
  ORDER BY timestamp ASC
`).all(soldier.id);
for (const s of keySignals) {
  console.log(`\n--- ${s.timestamp} | ${s.action} ---`);
  if (s.logJson) {
    console.log(JSON.stringify(JSON.parse(s.logJson), null, 2));
  }
}

// 6. What is the currentPrice used in live entries?
// The signal log should store signalPrice which is currentPrice = latestClosedCandle.close
console.log('\n═══════════════════════════════════════════════════');
console.log('SIGNAL PRICES vs CANDLE CLOSES');
console.log('═══════════════════════════════════════════════════');
const allSigs = db.prepare(`
  SELECT timestamp, action, logJson FROM signal_logs 
  WHERE soldierId = ? ORDER BY timestamp ASC
`).all(soldier.id);
for (const s of allSigs) {
  if (s.logJson) {
    const lj = JSON.parse(s.logJson);
    if (lj.signalPrice) {
      console.log(`${s.timestamp} | ${s.action} | signalPrice=$${lj.signalPrice}`);
    }
  }
}

db.close();
