/**
 * Script to find and analyze corrupt trade records
 */
const Database = require('better-sqlite3');
const db = new Database('./data/main.db');

console.log('=== CORRUPT TRADES (entry < $1 OR pnl > 1000%) ===\n');

const corruptTrades = db.prepare(`
  SELECT t.id, t.soldierId, t.direction, t.entryPrice, t.exitPrice, t.pnlPercent, 
         t.entryTimestamp, t.exitTimestamp, t.status, t.logJson,
         s.symbol, s.mode, s.strategyType
  FROM trade_logs t
  LEFT JOIN soldiers s ON t.soldierId = s.id
  WHERE t.entryPrice < 1 OR t.pnlPercent > 1000 OR t.pnlPercent < -500
  ORDER BY t.pnlPercent DESC
`).all();

corruptTrades.forEach(t => {
  console.log(`Trade ID: ${t.id}`);
  console.log(`  Soldier: ${t.soldierId} (${t.symbol})`);
  console.log(`  Mode: ${t.mode}, Strategy: ${t.strategyType}`);
  console.log(`  Direction: ${t.direction}`);
  console.log(`  Entry: $${t.entryPrice} @ ${new Date(t.entryTimestamp).toISOString()}`);
  console.log(`  Exit: $${t.exitPrice} @ ${new Date(t.exitTimestamp).toISOString()}`);
  console.log(`  P&L: ${t.pnlPercent.toFixed(2)}%`);
  console.log(`  Status: ${t.status}`);
  console.log('');
});

console.log(`\nTotal corrupt trades found: ${corruptTrades.length}`);

// Check actual candle data around those timestamps
console.log('\n=== CHECKING ACTUAL CANDLE DATA ===\n');

corruptTrades.forEach(t => {
  if (!t.symbol) return;
  
  const candles = db.prepare(`
    SELECT timestamp, open, high, low, close 
    FROM candles 
    WHERE symbol = ? 
    AND timestamp BETWEEN ? AND ?
    ORDER BY timestamp
    LIMIT 5
  `).all(t.symbol, t.entryTimestamp - 3600000, t.entryTimestamp + 3600000);
  
  console.log(`Candles for ${t.symbol} around entry time ${new Date(t.entryTimestamp).toISOString()}:`);
  candles.forEach(c => {
    console.log(`  ${new Date(c.timestamp).toISOString()} - O:${c.open} H:${c.high} L:${c.low} C:${c.close}`);
  });
  console.log('');
});

// List all soldiers with corrupt prices
console.log('\n=== SOLDIERS WITH CORRUPT TRADES ===\n');

const affectedSoldiers = db.prepare(`
  SELECT DISTINCT s.id, s.symbol, s.mode, s.strategyType, s.capital, s.leverage
  FROM soldiers s
  INNER JOIN trade_logs t ON s.id = t.soldierId
  WHERE t.entryPrice < 1 OR t.pnlPercent > 1000 OR t.pnlPercent < -500
`).all();

affectedSoldiers.forEach(s => {
  console.log(`${s.id}: ${s.symbol} (${s.mode}, ${s.strategyType}), Capital: $${s.capital}, Leverage: ${s.leverage}x`);
});

db.close();
