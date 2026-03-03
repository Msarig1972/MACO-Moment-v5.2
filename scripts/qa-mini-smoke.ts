/**
 * QA Mini-Smoke Test (10-15 minutes)
 * Quick validation that harness is working before full 2-hour run
 */

import path from 'path';
import fs from 'fs';
import ccxt from 'ccxt';
import { db } from '../src/database/Database';
import { PHSoldierProcessor } from '../src/trading/pulsehunter/PHSoldierProcessor';
import { DEFAULT_PH_STATE } from '../src/trading/pulsehunter/PHState';
import { Logger } from '../src/utils/Logger';

const logger = Logger.getInstance();
const QA_DB_PATH = path.join(process.cwd(), 'data', 'main-qa.db');
const CHECKPOINT_MS = 15 * 60 * 1000;

function checkpointTs(now: number = Date.now()): number {
  return Math.floor(now / CHECKPOINT_MS) * CHECKPOINT_MS;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function createTestSoldier(symbol: string, capital: number = 1000): any {
  return {
    id: `PH_QA_${symbol}`,
    name: `PH QA ${symbol}`,
    symbol,
    accountId: 'qa-test',
    mode: 'paper',
    status: 'active',
    strategyType: 'pulsehunter',
    strategy: { maType: 'EMA', fast: 20, slow: 20 },
    phState: { ...DEFAULT_PH_STATE, profileId: 'volatile' },
    direction: 'both',
    capital,
    leverage: 1,
    timeframe: '15m',
    marketType: 'Futures USD-M',
    lastProcessedCandleTimestamp: null,
    position: 'flat',
    entryPrice: null,
    entryTime: null,
    equity: capital,
    totalTrades: 0,
    winningTrades: 0,
    tradeLog: [],
    signalLog: [],
    reinvestmentRate: 0.5,
    initialCapital: capital,
    autoOptimize: false,
    autoOptimizeBacktestDays: 2
  };
}

async function main() {
  logger.info(`[Mini-Smoke] Starting 15-minute validation`);
  logger.info(`[Mini-Smoke] QA DB: ${QA_DB_PATH}`);

  // Remove existing QA DB
  if (fs.existsSync(QA_DB_PATH)) {
    fs.unlinkSync(QA_DB_PATH);
    logger.info(`[Mini-Smoke] Removed existing QA database`);
  }

  // Override DB path
  (db as any).dbPath = QA_DB_PATH;
  await db.initialize();
  logger.info(`[Mini-Smoke] Fresh QA database created`);

  // Initialize exchanges
  const futuresExchange = new ccxt.binanceusdm({
    enableRateLimit: true,
    options: { defaultType: 'future' }
  });
  const spotExchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'spot' }
  });

  const processor = new PHSoldierProcessor();
  const startTime = Date.now();

  try {
    // Create test soldiers for 2 symbols
    const testSymbols = ['BTCUSDT', 'ETHUSDT'];
    const soldiers = testSymbols.map(sym => createTestSoldier(sym));
    soldiers.forEach(s => db.saveSoldier(s));
    
    logger.info(`[Mini-Smoke] Created ${soldiers.length} test soldiers`);

    // Run 2 evaluation cycles (wait between them)
    for (let i = 0; i < 2; i++) {
      const currentCheckpoint = checkpointTs();
      logger.info(`\n[Mini-Smoke] 🔍 Cycle ${i + 1}/2 - checkpoint=${new Date(currentCheckpoint).toISOString()}`);

      for (const soldier of soldiers) {
        try {
          const liveSoldier = db.getSoldier(soldier.id) || soldier;
          await processor.process(liveSoldier, futuresExchange, db, {
            spotExchangeClient: spotExchange,
            marketType: liveSoldier.marketType || 'Futures USD-M'
          });
          logger.info(`[Mini-Smoke]   ✓ Processed ${liveSoldier.symbol}`);
        } catch (error: any) {
          logger.error(`[Mini-Smoke]   ✗ Error processing ${soldier.symbol}:`, error);
        }
      }

      if (i < 1) {
        logger.info(`[Mini-Smoke]   Waiting 5 seconds before next cycle...`);
        await sleep(5000);
      }
    }

    await futuresExchange.close();
    await spotExchange.close();

    // Validation checks
    logger.info(`\n[Mini-Smoke] 🔬 Running validation checks...\n`);

    const database = db.getDatabase();

    // Check 1: Packets exist
    const packetCount = database.prepare(`SELECT COUNT(*) as count FROM ph_decision_packets`).get() as any;
    logger.info(`✓ Decision packets written: ${packetCount.count}`);
    
    if (packetCount.count === 0) {
      throw new Error('❌ No packets written - harness failed');
    }

    // Check 2: checkpointTs is populated
    const nullCheckpoints = database.prepare(`SELECT COUNT(*) as count FROM ph_decision_packets WHERE checkpointTs IS NULL`).get() as any;
    logger.info(`✓ Packets with null checkpointTs: ${nullCheckpoints.count}`);
    
    if (nullCheckpoints.count > 0) {
      logger.warn(`⚠️  Warning: ${nullCheckpoints.count} packets have null checkpointTs`);
    }

    // Check 3: No duplicates
    const duplicates = database.prepare(`
      SELECT soldierId, symbol, checkpointTs, COUNT(*) as count
      FROM ph_decision_packets
      GROUP BY soldierId, symbol, checkpointTs
      HAVING count > 1
    `).all() as any[];

    if (duplicates.length > 0) {
      logger.error(`❌ Found ${duplicates.length} duplicate checkpoints`);
      duplicates.forEach(d => logger.error(`  - ${d.soldierId} | ${d.symbol} | count=${d.count}`));
      throw new Error('Duplicate checkpoint constraint violated');
    } else {
      logger.info(`✓ No duplicate checkpoints`);
    }

    // Check 4: Symbol formatting
    const malformedSymbols = database.prepare(`
      SELECT DISTINCT symbol FROM ph_decision_packets WHERE symbol LIKE '%//%' OR symbol LIKE '%:::%'
    `).all() as any[];

    if (malformedSymbols.length > 0) {
      logger.error(`❌ Found ${malformedSymbols.length} malformed symbols:`);
      malformedSymbols.forEach(s => logger.error(`  - ${s.symbol}`));
      throw new Error('Symbol normalization bug detected');
    } else {
      logger.info(`✓ No malformed symbols (no // or :::)`);
    }

    // Show sample packet
    const sample = database.prepare(`SELECT * FROM ph_decision_packets ORDER BY checkpointTs DESC LIMIT 1`).get() as any;
    if (sample) {
      logger.info(`\n✓ Sample packet:`);
      logger.info(`  - soldierId: ${sample.soldierId}`);
      logger.info(`  - symbol: ${sample.symbol}`);
      logger.info(`  - checkpointTs: ${new Date(sample.checkpointTs).toISOString()}`);
      logger.info(`  - decision: ${sample.decision}`);
      
      const packet = JSON.parse(sample.packetJson);
      logger.info(`  - Has HTF fields: ${!!packet.htf}`);
      logger.info(`  - Has LTF fields: ${!!packet.ltf}`);
      logger.info(`  - Has D1 fields: ${!!packet.d1}`);
      logger.info(`  - Has heatScore: ${packet.heatScore !== undefined}`);
    }

    const duration = Math.floor((Date.now() - startTime) / 1000);
    logger.info(`\n[Mini-Smoke] ✅ Mini-smoke test PASSED in ${duration}s`);
    logger.info(`[Mini-Smoke] 📊 ${packetCount.count} packets | 2 cycles`);
    logger.info(`[Mini-Smoke] Ready for full 2-hour smoke test`);
  } catch (error: any) {
    logger.error('[Mini-Smoke] ❌ Test failed:', error);
    throw error;
  }
}

main().catch(error => {
  logger.error('[Mini-Smoke] ❌ FAILED:', error);
  process.exit(1);
});
