// @ts-nocheck
/* eslint-disable no-console */

import ccxt from 'ccxt';
import { db } from '../src/database/Database';
import { PHSoldierProcessor } from '../src/trading/pulsehunter/PHSoldierProcessor';
import { DEFAULT_PH_STATE } from '../src/trading/pulsehunter/PHState';
import { watchlistService } from '../src/trading/WatchlistService';

const CHECKPOINT_MS = 15 * 60 * 1000;
const RUN_MINUTES = Number(process.env.PH_HARNESS_DURATION_MINUTES || 60);
const LOOP_SLEEP_MS = Number(process.env.PH_HARNESS_POLL_MS || 5000);
const UNIVERSE_LIMIT = Number(process.env.PH_HARNESS_TOPN || 10);
const DEFAULT_CAPITAL = Number(process.env.PH_HARNESS_CAPITAL || 1000);

const FALLBACK_SYMBOLS = (process.env.PH_HARNESS_SYMBOLS || 'BTCUSDT,ETHUSDT')
  .split(',')
  .map((s: string) => s.trim().toUpperCase())
  .filter(Boolean);

function harnessSoldierId(symbol: string): string {
  return `PH_HARNESS_${symbol.toUpperCase()}`;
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
      return Array.from(new Set(states));
    }
  } catch (err: any) {
    console.warn(`[PH-HARNESS] watchlist unavailable, using fallback symbols: ${err?.message || err}`);
  }

  return Array.from(new Set(FALLBACK_SYMBOLS)).slice(0, topN);
}

function createHarnessSoldier(symbol: string, capital: number): any {
  const soldierId = harnessSoldierId(symbol);

  return {
    id: soldierId,
    name: `PH Harness ${symbol}`,
    symbol,
    accountId: 'default',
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

  const existingLegacyHarnessSoldier = db.getActiveSoldiers().find((s: any) =>
    String(s.id || '').startsWith('PH_HARNESS_') &&
    s.strategyType === 'pulsehunter' &&
    String(s.symbol).toUpperCase() === normalizedSymbol &&
    s.mode === 'paper'
  );

  if (existingLegacyHarnessSoldier) {
    if (!existingLegacyHarnessSoldier.phState) {
      existingLegacyHarnessSoldier.phState = { ...DEFAULT_PH_STATE, profileId: 'volatile' };
      db.saveSoldier(existingLegacyHarnessSoldier);
    }
    return existingLegacyHarnessSoldier;
  }

  const soldier = createHarnessSoldier(normalizedSymbol, capital);
  db.saveSoldier(soldier);
  return soldier;
}

async function main(): Promise<void> {
  await db.initialize();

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

    console.log(`[PH-HARNESS] Starting run for ${RUN_MINUTES} minutes`);
    console.log(`[PH-HARNESS] Universe (${symbols.length}): ${symbols.join(', ')}`);

    let lastAnnouncedCheckpoint = 0;

    while (Date.now() < runUntil) {
      const currentCheckpoint = checkpointTs();

      if (currentCheckpoint !== lastAnnouncedCheckpoint) {
        console.log(`\n[PH-HARNESS] checkpoint=${new Date(currentCheckpoint).toISOString()} evaluating ${soldiers.length} symbols`);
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
          console.error(`[PH-HARNESS] Soldier ${liveSoldier.id} process error: ${err?.message || err}`);
        }

        soldiers[i] = db.getSoldier(liveSoldier.id) || liveSoldier;
      }

      await sleep(LOOP_SLEEP_MS);
    }

    console.log('[PH-HARNESS] Completed run window');
  } finally {
    await futuresExchange.close();
    await spotExchange.close();
  }
}

main().catch((err: any) => {
  console.error('[PH-HARNESS] Fatal error:', err?.message || err);
  process.exit(1);
});
