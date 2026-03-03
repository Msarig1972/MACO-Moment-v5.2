// @ts-nocheck
/* eslint-disable no-console */

import path from 'path';
import fs from 'fs-extra';
import { ConfigManager } from '../src/config/ConfigManager';
import { CandleCache } from '../src/CandleCache';
import { SoldierMonitor } from '../src/trading/SoldierMonitor';
import { db } from '../src/database/Database';
import { ForensicInspector } from '../src/inspector/ForensicInspector';

const REQUESTED_SOLDIER_ID = 'MSFB_FUT_3X_BO_160226_02_PP';
const TARGET_SYMBOL = 'ETHUSDT';
const START_ISO = '2026-02-13T00:00:00.000Z';
const DURATION_DAYS = 3;
const REBACKTEST_INTERVAL_HOURS = 8;
const OUTPUT_PATH = path.join(process.cwd(), 'results', 'simulation_ETHUSDT_2026-02-13_3d_v2.json');

const EXPANDED_SEARCH_SPACE = {
  testPeriods: [1, 3],
  testTfCombinations: ['4h+1d'],
  testCheckIntervals: ['15m', '1h'],
  testSlTypes: ['atr1x', 'atr2x', 'atr3x', 'none'],
  testTpTypes: ['none', '2x', '3x', '4x', '5x'],
  testSmoothingLengths: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  testMacdOptions: [true, false],
} as const;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function timeframeToMs(tf: string): number {
  const map: Record<string, number> = {
    '1m': 60 * 1000,
    '3m': 3 * 60 * 1000,
    '5m': 5 * 60 * 1000,
    '15m': 15 * 60 * 1000,
    '30m': 30 * 60 * 1000,
    '1h': 60 * 60 * 1000,
    '4h': 4 * 60 * 60 * 1000,
    '1d': 24 * 60 * 60 * 1000,
  };
  return map[tf] || map['1h'];
}

function toTimestamp(value: any): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value && value !== 'Pending Exit Signal') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function safeNumber(value: any, fallback: number = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

async function sleep(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms));
}

function collectFindingsForRun(inspector: ForensicInspector, runId: string, soldierId: string): any[] {
  const findings: any[] = [];
  const limit = 500;
  let offset = 0;

  while (true) {
    const page = inspector.getFindings({
      runId,
      soldierId,
      limit,
      offset,
    });

    findings.push(...page);
    if (page.length < limit) break;
    offset += limit;
  }

  return findings;
}

async function runInspectorWithRetry(
  inspector: ForensicInspector,
  options: { soldierId: string; trigger: 'manual' | 'post_trade'; referenceTimestamp?: number },
  maxAttempts: number = 6
): Promise<any> {
  let attempt = 1;

  while (attempt <= maxAttempts) {
    try {
      return await inspector.run(options);
    } catch (err: any) {
      const message = err?.message || String(err);
      const isBusy = message.includes('already running');

      if (!isBusy || attempt === maxAttempts) {
        throw err;
      }

      const delayMs = 250 * attempt;
      console.warn(`[SIM] Inspector busy (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms...`);
      await sleep(delayMs);
      attempt += 1;
    }
  }

  throw new Error('Inspector retry loop exhausted');
}

function resetSoldierForSimulation(soldier: any, startTimestamp: number, checkTfMs: number): void {
  soldier.tradeLog = [];
  soldier.signalLog = [];
  soldier.position = 'flat';
  soldier.entryPrice = null;
  soldier.entryTime = null;
  soldier.totalTrades = 0;
  soldier.winningTrades = 0;
  soldier.pendingReconfigure = null;
  soldier.pendingLimitOrder = undefined;
  soldier.pendingReassign = undefined;
  soldier.recentBacktestEntries = [];

  // Start simulation from clean capital baseline.
  soldier.equity = safeNumber(soldier.capital, safeNumber(soldier.initialCapital, 0));

  // Replay starts at simulation window start.
  soldier.lastProcessedCandleTimestamp = startTimestamp - checkTfMs;

  // Ensure scheduled ReBackTest path is available for simulation.
  soldier.autoOptimize = true;
  if (!soldier.optimizationFrequency || soldier.optimizationFrequency === 'never') {
    soldier.optimizationFrequency = 'every_8h';
  }

  // Clear safety pause / stall pause carryover state.
  soldier.safetyPausedAt = undefined;
  soldier.safetyPauseNextRecheckAt = undefined;
  soldier.stallDetectedAt = undefined;
  soldier.stallError = undefined;
  soldier.stallRetryCount = undefined;
  soldier.stallNextRetryAt = undefined;
  soldier.stallRetryPhase = undefined;
  soldier.stallRecoveryBacktestDone = undefined;

  const confluenceState = soldier.confluenceState;
  if (confluenceState) {
    confluenceState.tf1h = null;
    confluenceState.tf4h = null;
    confluenceState.tf1d = null;
    confluenceState.lastCheckTimestamp = null;

    if (confluenceState.autoBacktest) {
      confluenceState.autoBacktest.inProgress = false;
      confluenceState.autoBacktest.pendingApply = false;
      confluenceState.autoBacktest.pendingSettings = null;
      confluenceState.autoBacktest.startedAt = null;
      confluenceState.autoBacktest.completedAt = null;
      confluenceState.autoBacktest.lastError = null;
    }
  }

  if (soldier.status !== 'active' && soldier.status !== 'exit_only') {
    soldier.status = 'active';
  }
}

function buildTradeLogForReport(trades: any[]): any[] {
  return trades.map((trade: any) => ({
    id: trade.id ?? trade.tradeId ?? null,
    direction: trade.direction,
    status: trade.status,
    source: trade.source || null,
    entryTimestamp: toTimestamp(trade.entryTimestamp) ?? toTimestamp(trade.entryTime),
    exitTimestamp: toTimestamp(trade.exitTimestamp) ?? toTimestamp(trade.exitTime),
    entryTime: trade.entryTime || null,
    exitTime: trade.exitTime || null,
    entryPrice: safeNumber(trade.entryPrice, 0),
    exitPrice: trade.exitPrice == null ? null : safeNumber(trade.exitPrice, 0),
    pnlPercent: safeNumber(trade.pnlPercent ?? trade.netPnlPercent, 0),
    pnlDollar: safeNumber(trade.pnlDollar ?? trade.netPnl, 0),
    totalFees: trade.totalFees == null ? null : safeNumber(trade.totalFees, 0),
    entryFees: trade.entryFees == null ? null : safeNumber(trade.entryFees, 0),
    exitFees: trade.exitFees == null ? null : safeNumber(trade.exitFees, 0),
    entrySlippagePercent: trade.entrySlippagePercent == null ? null : safeNumber(trade.entrySlippagePercent, 0),
    exitSlippagePercent: trade.exitSlippagePercent == null ? null : safeNumber(trade.exitSlippagePercent, 0),
    entrySignalPrice: trade.entrySignalPrice == null ? null : safeNumber(trade.entrySignalPrice, 0),
    exitSignalPrice: trade.exitSignalPrice == null ? null : safeNumber(trade.exitSignalPrice, 0),
    exitReason: trade.exitReason || null,
  }));
}

function computePerformanceSummary(
  normalizedTrades: any[],
  startingEquity: number,
  endingEquity: number,
  durationDays: number
): {
  roiPercent: number;
  winRatePercent: number;
  maxDrawdownPercent: number;
  tradesPerDay: number;
  totalClosedTrades: number;
  winningTrades: number;
  losingTrades: number;
  startingEquity: number;
  endingEquity: number;
  netPnlDollar: number;
} {
  const closedTrades = normalizedTrades
    .filter(t => t.status === 'closed' && t.exitTimestamp != null)
    .sort((a, b) => safeNumber(a.exitTimestamp, 0) - safeNumber(b.exitTimestamp, 0));

  const totalClosedTrades = closedTrades.length;
  const winningTrades = closedTrades.filter(t => safeNumber(t.pnlPercent, 0) > 0).length;
  const losingTrades = closedTrades.filter(t => safeNumber(t.pnlPercent, 0) <= 0).length;
  const winRatePercent = totalClosedTrades > 0 ? (winningTrades / totalClosedTrades) * 100 : 0;

  const roiPercent = startingEquity > 0
    ? ((endingEquity - startingEquity) / startingEquity) * 100
    : 0;

  let runningEquity = startingEquity;
  let peakEquity = startingEquity;
  let maxDrawdownPercent = 0;

  for (const trade of closedTrades) {
    runningEquity += safeNumber(trade.pnlDollar, 0);
    if (runningEquity > peakEquity) {
      peakEquity = runningEquity;
    }

    if (peakEquity > 0) {
      const dd = ((peakEquity - runningEquity) / peakEquity) * 100;
      if (dd > maxDrawdownPercent) {
        maxDrawdownPercent = dd;
      }
    }
  }

  return {
    roiPercent,
    winRatePercent,
    maxDrawdownPercent,
    tradesPerDay: totalClosedTrades / durationDays,
    totalClosedTrades,
    winningTrades,
    losingTrades,
    startingEquity,
    endingEquity,
    netPnlDollar: endingEquity - startingEquity,
  };
}

async function main(): Promise<void> {
  console.log('\n╔═══════════════════════════════════════════════════════════════════════╗');
  console.log('║  🧪 CONFLUENCE LIVE-LIKE SIMULATION (3 DAYS / 8H REBACKTEST)        ║');
  console.log('╚═══════════════════════════════════════════════════════════════════════╝\n');

  const simulationStartedAt = Date.now();
  const simulationStartTs = Date.parse(START_ISO);
  const simulationEndTs = simulationStartTs + (DURATION_DAYS * DAY_MS);
  const stepMs = REBACKTEST_INTERVAL_HOURS * HOUR_MS;

  await db.initialize();
  const rawDb = db.getDatabase();

  const configManager = ConfigManager.getInstance();
  const cache = new CandleCache(configManager.getCacheConfig());
  await cache.initialize();

  const monitor = new SoldierMonitor(cache, path.join(process.cwd(), 'config'));
  const inspector = ForensicInspector.getInstance();
  inspector.stopScheduler();

  let soldier = db.getSoldier(REQUESTED_SOLDIER_ID);
  if (!soldier) {
    const candidates = db
      .getActiveSoldiers()
      .filter((s: any) => s?.symbol === TARGET_SYMBOL && s?.strategyType === 'confluence');

    if (candidates.length === 1) {
      soldier = candidates[0];
      console.warn(
        `[SIM] Requested soldier ${REQUESTED_SOLDIER_ID} not found, using ${soldier.id} for ${TARGET_SYMBOL}`
      );
    } else {
      const candidateIds = candidates.map((s: any) => s.id).join(', ') || 'none';
      throw new Error(
        `Requested soldier not found: ${REQUESTED_SOLDIER_ID}. Confluence candidates for ${TARGET_SYMBOL}: ${candidateIds}`
      );
    }
  }

  const soldierId = soldier.id;
  if (soldier.strategyType !== 'confluence') {
    throw new Error(`Soldier ${soldierId} is not Confluence strategy`);
  }

  const previousBtConfig = soldier.originalBTConfig || {};
  soldier.originalBTConfig = {
    ...EXPANDED_SEARCH_SPACE,
    fees: previousBtConfig.fees ?? 0.04,
    slippage: previousBtConfig.slippage ?? 0.02,
    createdAt: Date.now(),
    source: 'manual_bt',
  };

  const checkTf = soldier.confluenceState?.checkIntervalTf || '1h';
  const checkTfMs = timeframeToMs(checkTf);
  const startingEquity = safeNumber(soldier.capital, safeNumber(soldier.equity, 0));

  console.log(`[SIM] Preparing soldier ${soldierId} (${soldier.symbol})`);
  console.log(`[SIM] Requested ID: ${REQUESTED_SOLDIER_ID}`);
  console.log(`[SIM] Window: ${new Date(simulationStartTs).toISOString()} -> ${new Date(simulationEndTs).toISOString()}`);

  // Clean simulation-related data for this soldier.
  rawDb.prepare('DELETE FROM trade_logs WHERE soldierId = ?').run(soldierId);
  rawDb.prepare('DELETE FROM signal_logs WHERE soldierId = ?').run(soldierId);
  rawDb.prepare('DELETE FROM soldier_strategy_history WHERE soldierId = ?').run(soldierId);
  rawDb.prepare('DELETE FROM confluence_backtest_history WHERE soldierId = ?').run(soldierId);
  rawDb.prepare('DELETE FROM inspector_findings WHERE soldierId = ?').run(soldierId);

  // Reset state for deterministic replay.
  resetSoldierForSimulation(soldier, simulationStartTs, checkTfMs);
  db.saveSoldier(soldier);
  db.replaceTradeLogs(soldierId, []);
  db.replaceSignalLogs(soldierId, []);

  monitor.addSoldier(soldier);

  const eventTimeline: any[] = [];
  const inspectorRuns: any[] = [];

  let eventIndex = 0;
  let inspectorQueue: Promise<void> = Promise.resolve();

  const enqueueInspectorRun = (
    eventType: 'entry' | 'exit' | 'rebacktest',
    eventTimestamp: number,
    trigger: 'manual' | 'post_trade',
    context: any
  ): Promise<void> => {
    inspectorQueue = inspectorQueue.then(async () => {
      try {
        const runSummary = await runInspectorWithRetry(inspector, {
          soldierId,
          trigger,
          referenceTimestamp: eventTimestamp,
        });

        const findings = collectFindingsForRun(inspector, runSummary.id, soldierId);

        inspectorRuns.push({
          eventType,
          trigger,
          eventTimestamp,
          eventTimeISO: new Date(eventTimestamp).toISOString(),
          context,
          runSummary,
          findings,
        });
      } catch (err: any) {
        inspectorRuns.push({
          eventType,
          trigger,
          eventTimestamp,
          eventTimeISO: new Date(eventTimestamp).toISOString(),
          context,
          error: err?.message || String(err),
          runSummary: null,
          findings: [],
        });
      }
    });

    return inspectorQueue;
  };

  monitor.on('confluenceEntry', (data: any) => {
    eventTimeline.push({
      index: ++eventIndex,
      type: 'entry',
      timestamp: data.timestamp,
      timeISO: new Date(data.timestamp).toISOString(),
      symbol: data.symbol,
      direction: data.direction,
      signalPrice: data.signalPrice ?? null,
      fillPrice: data.actualFillPrice ?? data.price,
      soldierId: data.soldierId,
    });

    void enqueueInspectorRun('entry', data.timestamp, 'post_trade', {
      soldierId: data.soldierId,
      symbol: data.symbol,
      direction: data.direction,
      signalPrice: data.signalPrice ?? null,
      fillPrice: data.actualFillPrice ?? data.price,
    });
  });

  monitor.on('confluenceExit', (data: any) => {
    eventTimeline.push({
      index: ++eventIndex,
      type: 'exit',
      timestamp: data.timestamp,
      timeISO: new Date(data.timestamp).toISOString(),
      symbol: data.symbol,
      direction: data.direction,
      exitPrice: data.price,
      pnlPercent: data.pnlPercent,
      reason: data.reason,
      triggerTf: data.triggerTf || null,
      soldierId: data.soldierId,
    });

    void enqueueInspectorRun('exit', data.timestamp, 'post_trade', {
      soldierId: data.soldierId,
      symbol: data.symbol,
      direction: data.direction,
      exitPrice: data.price,
      pnlPercent: data.pnlPercent,
      reason: data.reason,
      triggerTf: data.triggerTf || null,
    });
  });

  for (let blockEnd = simulationStartTs + stepMs; blockEnd <= simulationEndTs; blockEnd += stepMs) {
    const blockStart = blockEnd - stepMs;
    console.log(`[SIM] Block ${new Date(blockStart).toISOString()} -> ${new Date(blockEnd).toISOString()}`);

    try {
      const recovery = await monitor.recoverConfluenceGapsAtTimestamp(soldierId, blockEnd);
      const recoveryResult = recovery.result;

      eventTimeline.push({
        index: ++eventIndex,
        type: 'gap_recovery',
        timestamp: blockEnd,
        timeISO: new Date(blockEnd).toISOString(),
        windowStartISO: new Date(blockStart).toISOString(),
        windowEndISO: new Date(blockEnd).toISOString(),
        success: recovery.success,
        message: recovery.message,
        recoveredCandles: recoveryResult?.totalRecovered ?? 0,
        processedCandles: recoveryResult?.totalProcessed ?? 0,
        signalsGenerated: recoveryResult?.signalsGenerated ?? 0,
        tradesExecuted: recoveryResult?.tradesExecuted ?? 0,
      });

      // Ensure entry/exit inspector runs from this gap replay are complete before ReBackTest.
      await inspectorQueue;

      const backtest = await monitor.triggerConfluenceAutoBacktestAtTimestamp(
        soldierId,
        'every_8h',
        blockEnd
      );

      eventTimeline.push({
        index: ++eventIndex,
        type: 'rebacktest',
        timestamp: blockEnd,
        timeISO: new Date(blockEnd).toISOString(),
        trigger: 'every_8h',
        success: backtest.success,
        message: backtest.message,
      });

      await enqueueInspectorRun('rebacktest', blockEnd, 'manual', {
        trigger: 'every_8h',
        windowEndISO: new Date(blockEnd).toISOString(),
      });
    } catch (err: any) {
      eventTimeline.push({
        index: ++eventIndex,
        type: 'block_error',
        timestamp: blockEnd,
        timeISO: new Date(blockEnd).toISOString(),
        error: err?.message || String(err),
      });
      console.error(`[SIM] Block failed at ${new Date(blockEnd).toISOString()}:`, err?.message || err);
    }
  }

  await inspectorQueue;

  const finalSoldier = db.getSoldier(soldierId);
  const rawTrades = db.getSoldierTrades(soldierId);
  const normalizedTrades = buildTradeLogForReport(rawTrades);

  const performanceSummary = computePerformanceSummary(
    normalizedTrades,
    startingEquity,
    safeNumber(finalSoldier?.equity, startingEquity),
    DURATION_DAYS
  );

  const strategyHistory = db.getStrategyHistory(soldierId, 1000)
    .slice()
    .sort((a, b) => safeNumber(a.timestamp, 0) - safeNumber(b.timestamp, 0));

  const backtestHistory = db.getConfluenceBacktestHistory(soldierId, 1000)
    .slice()
    .sort((a, b) => safeNumber(a.startedAt, 0) - safeNumber(b.startedAt, 0));

  const report = {
    simulation: {
      soldierId,
      symbol: soldier.symbol,
      startISO: new Date(simulationStartTs).toISOString(),
      endISO: new Date(simulationEndTs).toISOString(),
      durationDays: DURATION_DAYS,
      rebacktestIntervalHours: REBACKTEST_INTERVAL_HOURS,
      completedAtISO: new Date().toISOString(),
      runtimeMs: Date.now() - simulationStartedAt,
      thresholds: {
        minWinRatePercent: 60,
        maxDrawdownPercent: 10,
        minRoiPercent: 0,
        maxTradesPerDay: 3,
      },
    },
    baseline: {
      startingEquity,
      endingEquity: safeNumber(finalSoldier?.equity, startingEquity),
      endingStatus: finalSoldier?.status || null,
      endingPosition: finalSoldier?.position || null,
      endingCapital: safeNumber(finalSoldier?.capital, 0),
    },
    eventTimeline,
    tradeLog: normalizedTrades,
    performanceSummary,
    strategyTimeline: strategyHistory.map(entry => ({
      timestamp: entry.timestamp,
      timeISO: new Date(entry.timestamp).toISOString(),
      triggerType: entry.triggerType,
      status: entry.status,
      deployed: entry.deployed,
      reason: entry.reason,
      previousStrategy: entry.previousStrategy,
      newStrategy: entry.newStrategy,
      topResults: entry.topResults,
    })),
    confluenceBacktestTimeline: backtestHistory.map(entry => ({
      id: entry.id,
      trigger: entry.trigger,
      status: entry.status,
      startedAt: entry.startedAt,
      startedAtISO: entry.startedAt ? new Date(entry.startedAt).toISOString() : null,
      completedAt: entry.completedAt,
      completedAtISO: entry.completedAt ? new Date(entry.completedAt).toISOString() : null,
      attempts: entry.attempts,
      oldSettings: entry.oldSettings,
      newSettings: entry.newSettings,
      metrics: entry.metrics,
      error: entry.error,
    })),
    inspectorFindings: {
      runs: inspectorRuns,
      totalRuns: inspectorRuns.length,
      totalFindings: inspectorRuns.reduce((sum, run) => sum + (run.findings?.length || 0), 0),
      criticalFindings: inspectorRuns.reduce(
        (sum, run) => sum + ((run.findings || []).filter((f: any) => f.severity === 'CRITICAL').length),
        0
      ),
      warningFindings: inspectorRuns.reduce(
        (sum, run) => sum + ((run.findings || []).filter((f: any) => f.severity === 'WARNING').length),
        0
      ),
    },
  };

  await fs.ensureDir(path.dirname(OUTPUT_PATH));
  await fs.writeJson(OUTPUT_PATH, report, { spaces: 2 });

  monitor.stop();
  await cache.close();

  console.log(`\n[SIM] Report written: ${OUTPUT_PATH}`);
  console.log(`[SIM] Trades: ${performanceSummary.totalClosedTrades}, ROI: ${performanceSummary.roiPercent.toFixed(2)}%, WinRate: ${performanceSummary.winRatePercent.toFixed(2)}%`);
}

main().catch(async (err: any) => {
  console.error('[SIM] Fatal error:', err?.message || err);
  process.exit(1);
});
