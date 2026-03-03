/**
 * Fix corrupt XRP trade record
 * 
 * Problem: Trade ID 937267 has entry price $0.12 when actual XRP price was ~$1.92
 * Root cause: Wrong symbol price was used (BTR price instead of XRP)
 */
const Database = require('better-sqlite3');
const db = new Database('./data/main.db');

const CORRUPT_TRADE_ID = 937273;
const SOLDIER_ID = 'MSFB_FUT_3X_BO_260126_01_PP';

console.log('=== FIXING CORRUPT XRP TRADE ===\n');

// 1. Get the corrupt trade record
const corruptTrade = db.prepare('SELECT * FROM trade_logs WHERE id = ?').get(CORRUPT_TRADE_ID);
console.log('Corrupt trade:', JSON.stringify(corruptTrade, null, 2));

// 2. Get actual XRP candles around entry time
const entryTime = corruptTrade.entryTimestamp;
const exitTime = corruptTrade.exitTimestamp;

console.log('\n--- Actual XRP prices around entry/exit time ---');
const xrpCandles = db.prepare(`
  SELECT timestamp, timeframe, open, high, low, close 
  FROM candles 
  WHERE symbol = 'XRPUSDT' 
  AND timestamp BETWEEN ? AND ?
  ORDER BY timestamp
`).all(entryTime - 7200000, exitTime + 3600000);

xrpCandles.forEach(c => {
  console.log(`${new Date(c.timestamp).toISOString()} (${c.timeframe}) - O:${c.open} H:${c.high} L:${c.low} C:${c.close}`);
});

// 3. Find the actual entry candle (closest to entry timestamp)
const entryCandle = db.prepare(`
  SELECT timestamp, open, high, low, close 
  FROM candles 
  WHERE symbol = 'XRPUSDT' 
  AND timestamp <= ?
  ORDER BY timestamp DESC
  LIMIT 1
`).get(entryTime);

console.log('\n--- Entry candle ---');
console.log('Entry time:', new Date(entryTime).toISOString());
console.log('Closest candle:', entryCandle ? JSON.stringify(entryCandle) : 'NOT FOUND');

// Use entry candle close as actual entry price
const actualEntryPrice = entryCandle ? entryCandle.close : 1.92; // Fallback to known price

console.log('\nActual entry price should be:', actualEntryPrice);
console.log('Corrupt entry price was:', corruptTrade.entryPrice);

// 4. Get soldier config to determine SL settings
const soldier = db.prepare('SELECT * FROM soldiers WHERE id = ?').get(SOLDIER_ID);
let confluenceState = {};
try {
  confluenceState = soldier.confluenceStateJson ? JSON.parse(soldier.confluenceStateJson) : {};
} catch (e) {
  console.log('Could not parse confluence state');
}

const hardSlPercent = confluenceState.hardSlPercent || 3.0;
console.log('\nSL Settings: hardSlPercent =', hardSlPercent, '%');

// 5. Calculate what should have happened with correct SL logic
const slPrice = actualEntryPrice * (1 - hardSlPercent / 100);
console.log('SL price would be:', slPrice.toFixed(4));

// 6. Check if SL would have been triggered
console.log('\n--- Checking SL trigger with candle LOW/HIGH ---');

let slTriggered = false;
let slTriggerTime = null;
let slTriggerCandle = null;

// Get all candles between entry and exit
const candlesDuringTrade = db.prepare(`
  SELECT timestamp, open, high, low, close 
  FROM candles 
  WHERE symbol = 'XRPUSDT' 
  AND timestamp > ? AND timestamp <= ?
  ORDER BY timestamp
`).all(entryTime, exitTime);

for (const candle of candlesDuringTrade) {
  // For LONG: SL triggers if candle LOW <= slPrice
  if (candle.low <= slPrice) {
    slTriggered = true;
    slTriggerTime = candle.timestamp;
    slTriggerCandle = candle;
    console.log(`SL TRIGGERED at ${new Date(candle.timestamp).toISOString()}`);
    console.log(`  Candle LOW: ${candle.low} <= SL: ${slPrice.toFixed(4)}`);
    break;
  }
}

if (!slTriggered) {
  console.log('SL was NOT triggered during the trade period');
}

// 7. Calculate corrected P&L
let correctedExitPrice;
let correctedExitTime;
let correctedExitReason;

if (slTriggered) {
  correctedExitPrice = slPrice;
  correctedExitTime = slTriggerTime;
  correctedExitReason = 'HARD_SL';
} else {
  // Use actual exit price from XRP candle at exit time
  const exitCandle = db.prepare(`
    SELECT close FROM candles 
    WHERE symbol = 'XRPUSDT' AND timestamp <= ?
    ORDER BY timestamp DESC LIMIT 1
  `).get(exitTime);
  correctedExitPrice = exitCandle ? exitCandle.close : corruptTrade.exitPrice;
  correctedExitTime = exitTime;
  correctedExitReason = 'CONFLUENCE_EXIT';
}

const leverage = soldier ? soldier.leverage : 3;
const grossPnlPercent = ((correctedExitPrice - actualEntryPrice) / actualEntryPrice) * 100 * leverage;
const fees = 0.08; // 0.04% entry + 0.04% exit
const netPnlPercent = grossPnlPercent - fees;

console.log('\n=== CORRECTED VALUES ===');
console.log('Entry Price:', actualEntryPrice);
console.log('Exit Price:', correctedExitPrice.toFixed(4));
console.log('Exit Reason:', correctedExitReason);
console.log('Exit Time:', new Date(correctedExitTime).toISOString());
console.log('Leverage:', leverage, 'x');
console.log('Gross P&L:', grossPnlPercent.toFixed(2), '%');
console.log('Net P&L:', netPnlPercent.toFixed(2), '%');

// 8. Parse and update the logJson
let logData = {};
try {
  logData = JSON.parse(corruptTrade.logJson);
} catch (e) {
  console.log('Could not parse logJson, creating new');
}

const updatedLogData = {
  ...logData,
  entryPrice: actualEntryPrice,
  entrySignalPrice: actualEntryPrice,
  exitPrice: correctedExitPrice,
  exitSignalPrice: correctedExitPrice,
  exitReason: correctedExitReason,
  pnlPercent: netPnlPercent,
  grossPnlPercent: grossPnlPercent,
  _correctionNote: `Fixed ${new Date().toISOString()}: Original entry $0.12 was BTR price, corrected to actual XRP price $${actualEntryPrice}`,
  _originalValues: {
    entryPrice: corruptTrade.entryPrice,
    exitPrice: corruptTrade.exitPrice,
    pnlPercent: corruptTrade.pnlPercent
  }
};

// 9. Prompt for confirmation before updating
console.log('\n=== PROPOSED UPDATE ===');
console.log('Trade ID:', CORRUPT_TRADE_ID);
console.log('Old entry price:', corruptTrade.entryPrice, '-> New:', actualEntryPrice);
console.log('Old exit price:', corruptTrade.exitPrice, '-> New:', correctedExitPrice.toFixed(4));
console.log('Old P&L:', corruptTrade.pnlPercent.toFixed(2), '% -> New:', netPnlPercent.toFixed(2), '%');

// Check if --apply flag is passed
const shouldApply = process.argv.includes('--apply');

if (shouldApply) {
  console.log('\n--- APPLYING UPDATE ---');
  
  const updateStmt = db.prepare(`
    UPDATE trade_logs 
    SET entryPrice = ?, 
        exitPrice = ?, 
        exitTimestamp = ?,
        pnlPercent = ?, 
        logJson = ?
    WHERE id = ?
  `);
  
  updateStmt.run(
    actualEntryPrice,
    correctedExitPrice,
    correctedExitTime,
    netPnlPercent,
    JSON.stringify(updatedLogData),
    CORRUPT_TRADE_ID
  );
  
  console.log('✅ Trade record updated successfully!');
  
  // Verify the update
  const verifyTrade = db.prepare('SELECT entryPrice, exitPrice, pnlPercent FROM trade_logs WHERE id = ?').get(CORRUPT_TRADE_ID);
  console.log('Verified new values:', verifyTrade);
} else {
  console.log('\n⚠️  DRY RUN - No changes made. Run with --apply to update the database.');
}

db.close();
