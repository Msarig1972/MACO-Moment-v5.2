// @ts-nocheck
/* eslint-disable no-console */

/**
 * QA Harness Runner - Uses dedicated QA database (main-qa.db)
 * Based on ph-harness-run.ts but with QA DB override
 */

import path from 'path';
import fs from 'fs';
import ccxt from 'ccxt';
import { db } from '../src/database/Database';
import { PHSoldierProcessor } from '../src/trading/pulsehunter/PHSoldierProcessor';
import { DEFAULT_PH_STATE } from '../src/trading/pulsehunter/PHState';
import { watchlistService } from '../src/trading/WatchlistService';

const CHECKPOINT_MS = 15 * 60 * 1000;
const RUN_MINUTES = Number(process.env.PH_HARNESS_DURATION_MINUTES || 60);
const LOOP_SLEEP_MS = Number(process.env.PH_HARNESS_POLL_MS || 5000);
const UNIVERSE_LIMIT = Number(process.env.PH_HARNESS_TOPN || 2);
const DEFAULT_CAPITAL = Number(process.env.PH_HARNESS_CAPITAL || 1000);

const FALLBACK_SYMBOLS = (process.env.PH_HARNESS_SYMBOLS || 'BTCUSDT,ETHUSDT')
  .split(',')
  .map((s: string) => s.trim().toUpperCase())
  .filter(Boolean);

// QA DB path override - use timestamp to avoid lock issues
const QA_TIMESTAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const QA_DB_PATH = path.join(process.cwd(), 'data', `main-qa-${QA_TIMESTAMP}.db`);

function harnessSoldierId(symbol: string): string {
  return `PH_QA_${symbol.toUpperCase()}`;
}

function checkpointTs(now: number = Date.now()): number {
  return Math.floor(now / CHECKPOINT_MS) * CHECKPOINT_MS;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function resolveUniverse(topN: number): string[] {
  try {
    const states = watchlistService
      .getAllWatchStates('pulsehunter')
      .filter((s: any) => s.state === 'ACTIVE')
      .sort((a: any, b: any) => Number(b.setupScore || 0) - Number(a.setupScore || 0))
      .slice(0, topN)
      .map((s: any) => String(s.symbol).toUpperCase());

    if (states.length > 0) {
      console.log(`[QA-HARNESS] Using ${states.length} symbols from watchlist`);
      return Array.from(new Set(states));
    }
  } catch (err: any) {
    console.warn(`[QA-HARNESS] Watchlist unavailable, using fallback: ${err?.message || err}`);
  }

  console.log(`[QA-HARNESS] Using ${topN} fallback symbols: ${FALLBACK_SYMBOLS.slice(0, topN).join(', ')}`);
  return Array.from(new Set(FALLBACK_SYMBOLS)).slice(0, topN);
}

function createHarnessSoldier(symbol: string, capital: number): any {
  const soldierId = harnessSoldierId(symbol);

  return {
    id: soldierId,
    name: `PH QA ${symbol}`,
    symbol,
    accountId: 'qa-default',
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

function ensureHarnessSoldier(symbol: string, capital: number): any {
  const normalizedSymbol = symbol.toUpperCase();
  const existingById = db.getSoldier(harnessSoldierId(normalizedSymbol));
  
  if (existingById) {
    if (!existingById.phState) {
      existingById.phState = { ...DEFAULT_PH_STATE, profileId: 'volatile' };
      db.saveSoldier(existingById);
    }
    return existingById;
  }

  const soldier = createHarnessSoldier(normalizedSymbol, capital);
  db.saveSoldier(soldier);
  return soldier;
}

async function main(): Promise<void> {
  console.log('='.repeat(80));
  console.log('QA HARNESS RUN - Fresh Database');
  console.log('='.repeat(80));
  console.log(`\nQA Database: ${QA_DB_PATH}`);
  console.log(`Duration: ${RUN_MINUTES} minutes`);
  console.log(`Universe size: ${UNIVERSE_LIMIT} symbols\n`);

  // Override DB path to fresh timestamped QA database
  (db as any).dbPath = QA_DB_PATH;
  
  // Initialize fresh DB
  await db.initialize();
  console.log('✅ Fresh QA database initialized\n');

  const futuresExchange = new ccxt.binanceusdm({
    enableRateLimit: true,
    options: { defaultType: 'future' }
  });

  const spotExchange = new ccxt.binance({
    enableRateLimit: true,
    options: { defaultType: 'spot' }
  });

  const processor = new PHSoldierProcessor();

  try {
    const symbols = resolveUniverse(UNIVERSE_LIMIT);
    if (symbols.length === 0) {
      throw new Error('No symbols resolved for harness run');
    }

    const soldiers = symbols.map((symbol: string) => ensureHarnessSoldier(symbol, DEFAULT_CAPITAL));
    const runUntil = Date.now() + RUN_MINUTES * 60 * 1000;

    console.log(`[QA-HARNESS] Starting ${RUN_MINUTES}-minute run`);
    console.log(`[QA-HARNESS] Monitoring ${soldiers.length} symbols: ${symbols.join(', ')}\n`);

    let lastAnnouncedCheckpoint = 0;
    let checkpointCount = 0;

    while (Date.now() < runUntil) {
      const currentCheckpoint = checkpointTs();

      if (currentCheckpoint !== lastAnnouncedCheckpoint) {
        checkpointCount++;
        const remaining = Math.floor((runUntil - Date.now()) / 60000);
        console.log(`\n[QA-HARNESS] 🔍 Checkpoint ${checkpointCount} at ${new Date(currentCheckpoint).toISOString()}`);
        console.log(`[QA-HARNESS]    Remaining: ${remaining} minutes | Evaluating ${soldiers.length} symbols`);
        lastAnnouncedCheckpoint = currentCheckpoint;
      }

      for (let i = 0; i < soldiers.length; i++) {
        const liveSoldier = db.getSoldier(soldiers[i].id) || soldiers[i];

        try {
          await processor.process(liveSoldier, futuresExchange, db, {
            spotExchangeClient: spotExchange,
            marketType: liveSoldier.marketType || 'Futures USD-M'
          });
        } catch (err: any) {
          console.error(`[QA-HARNESS] ❌ Soldier ${liveSoldier.id} error: ${err?.message || err}`);
          if (err?.stack) {
            console.error(`[QA-HARNESS] Stack trace:\n${err.stack}`);
          }
          // Stop after first detailed error to debug
          if (checkpointCount === 1) {
            throw err;
          }
        }

        soldiers[i] = db.getSoldier(liveSoldier.id) || liveSoldier;
      }

      await sleep(LOOP_SLEEP_MS);
    }

    // Show final stats
    const database = db.getDatabase();
    const packetCount = database.prepare('SELECT COUNT(*) as count FROM ph_decision_packets').get() as any;
    const tradeCount = database.prepare('SELECT COUNT(*) as count FROM ph_paper_trades WHERE status = "closed"').get() as any;

    console.log('\n' + '='.repeat(80));
    console.log('QA HARNESS RUN COMPLETE');
    console.log('='.repeat(80));
    console.log(`\n📊 Final Stats:`);
    console.log(`  - Checkpoints processed: ${checkpointCount}`);
    console.log(`  - Decision packets: ${packetCount?.count || 0}`);
    console.log(`  - Closed trades: ${tradeCount?.count || 0}`);
    console.log(`\n✅ QA database ready: ${QA_DB_PATH}\n`);
  } finally {
    await futuresExchange.close();
    await spotExchange.close();
  }
}

main().catch((err: any) => {
  console.error('[QA-HARNESS] Fatal error:', err?.message || err);
  console.error(err?.stack);
  process.exit(1);
});
