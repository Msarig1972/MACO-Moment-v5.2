// @ts-nocheck
/* eslint-disable no-console */

/**
 * Minimal DB initialization test to isolate parameter mismatch
 */

import path from 'path';
import { db } from '../src/database/Database';

const TEST_DB_PATH = path.join(process.cwd(), 'data', `test-${Date.now()}.db`);

async function testMinimalInit(): Promise<void> {
  console.log('Testing minimal DB initialization...\n');
  console.log(`Test DB: ${TEST_DB_PATH}\n`);

  try {
    // Override DB path
    (db as any).dbPath = TEST_DB_PATH;
    
    // Initialize
    console.log('1. Initializing database...');
    await db.initialize();
    console.log('   ✅ Database initialized\n');

    // Test soldier creation
    console.log('2. Testing soldier creation...');
    const testSoldier = {
      id: 'TEST_SOLDIER_1',
      accountId: 'test-account',
      symbol: 'BTCUSDT',
      mode: 'paper',
      status: 'active',
      direction: 'both',
      capital: 1000,
      leverage: 1,
      timeframe: '15m',
      marketType: 'Futures USD-M',
      strategyType: 'pulsehunter',
      strategy: { maType: 'EMA', fast: 20, slow: 20 },
      phState: { profileId: 'test', lastCheckpointTs: null },
      position: 'flat',
      entryPrice: null,
      entryTime: null,
      equity: 1000,
      totalTrades: 0,
      winningTrades: 0,
      reinvestmentRate: 0.5,
      initialCapital: 1000,
      autoOptimize: false,
      autoOptimizeBacktestDays: 2
    };

    db.saveSoldier(testSoldier);
    console.log('   ✅ Soldier created\n');

    // Test decision packet
    console.log('3. Testing decision packet creation...');
    const testPacket = {
      traceId: 'test_trace_001',
      timestamp: Date.now(),
      checkpointTs: Date.now(),
      soldierId: 'TEST_SOLDIER_1',
      symbol: 'BTCUSDT',
      profileId: 'test',
      triggerTF: '15m',
      barTimestamp: Date.now(),
      candleFingerprint: 'test_fingerprint',
      decision: 'NO_SIGNAL',
      reasonCodes: ['TEST'],
      regime: 'TRENDING',
      bias: 'BULLISH'
    };

    const inserted = db.savePHDecisionPacket(testPacket);
    console.log(`   ${inserted ? '✅' : '❌'} Decision packet saved: ${inserted}\n`);

    // Test trade log
    console.log('4. Testing trade log creation...');
    const testTrade = {
      id: 1,
      direction: 'long',
      entryTime: new Date().toISOString(),
      entryTimestamp: Date.now(),
      entryPrice: 50000,
      exitTime: null,
      exitTimestamp: null,
      exitPrice: null,
      pnlPercent: null,
      pnlDollar: null,
      status: 'open',
      source: 'PAPER'
    };

    db.addTradeLog('TEST_SOLDIER_1', testTrade);
    console.log('   ✅ Trade log created\n');

    // Get stats
    const database = db.getDatabase();
    const soldierCount = database.prepare('SELECT COUNT(*) as count FROM soldiers').get() as any;
    const packetCount = database.prepare('SELECT COUNT(*) as count FROM ph_decision_packets').get() as any;
    const tradeCount = database.prepare('SELECT COUNT(*) as count FROM trade_logs').get() as any;

    console.log('='.repeat(60));
    console.log('DB INITIALIZATION TEST COMPLETE');
    console.log('='.repeat(60));
    console.log(`\n✅ All operations successful!`);
    console.log(`   - Soldiers: ${soldierCount.count}`);
    console.log(`   - Decision packets: ${packetCount.count}`);
    console.log(`   - Trade logs: ${tradeCount.count}\n`);

  } catch (err: any) {
    console.error('\n❌ TEST FAILED:');
    console.error(`   Error: ${err.message}`);
    console.error(`   Stack: ${err.stack}\n`);
    process.exit(1);
  }
}

testMinimalInit().catch((err: any) => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
