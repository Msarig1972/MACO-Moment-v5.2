// @ts-nocheck
/* eslint-disable no-console */

import path from 'path';
import fs from 'fs-extra';
import { ConfigManager } from '../src/config/ConfigManager';
import { CandleCache } from '../src/CandleCache';
import { SoldierMonitor } from '../src/trading/SoldierMonitor';
import { db } from '../src/database/Database';
import { ForensicInspector } from '../src/inspector/ForensicInspector';

const REQUESTED_SOLDIER_ID = 'MSFB_FUT_3X_BO_170226_02_PP';
const TARGET_SYMBOL = 'ETHUSDT';
const DISCOVERY_START_ISO = '2026-02-14T00:00:00.000Z';
const LOCKED_START_ISO = '2026-02-17T00:00:00.000Z';
const SIMULATION_END_ISO = '2026-02-17T23:59:59.999Z';

const DISCOVERY_DAYS = 3;
const LOCKED_STEP_HOURS = 1;
const LOCKED_MANUAL_INSPECTOR_INTERVAL_HOURS = 12;

const OUTPUT_PATH = path.join(
  process.cwd(),
  'results',
  'simulation_ETHUSDT_2026-02-14_6d_discovery_lock.json'
);

type SimulationPhase = 'discovery' | 'locked_execution';

const EXPANDED_SEARCH_SPACE = {
  testPeriods: [1, 3],
  testTfCombinations: ['1h', '4h', '1d', '1h+4h', '4h+1d', '1h+4h+1d'],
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

  // Two-phase simulation controls optimization explicitly.
  soldier.autoOptimize = false;
  soldier.optimizationFrequency = 'never';
  soldier.simulationStrategyLock = { enabled: false };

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
    pnlPercent: (trade.pnlPercent == null && trade.netPnlPercent == null)
      ? null
      : safeNumber(trade.pnlPercent ?? trade.netPnlPercent, 0),
    pnlDollar: (trade.pnlDollar == null && trade.netPnl == null)
      ? null
      : safeNumber(trade.pnlDollar ?? trade.netPnl, 0),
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
    const pnlPercent = safeNumber(trade.pnlPercent, 0);
    const pnlDollar = trade.pnlDollar == null
      ? runningEquity * (pnlPercent / 100)
      : safeNumber(trade.pnlDollar, 0);
    runningEquity += pnlDollar;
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

function computeEndingEquityFromTrades(normalizedTrades: any[], startingEquity: number): number {
  const closedTrades = normalizedTrades
    .filter(t => t.status === 'closed' && t.exitTimestamp != null)
    .sort((a, b) => safeNumber(a.exitTimestamp, 0) - safeNumber(b.exitTimestamp, 0));

  let runningEquity = startingEquity;
  for (const trade of closedTrades) {
    const pnlPercent = safeNumber(trade.pnlPercent, 0);
    const pnlDollar = trade.pnlDollar == null
      ? runningEquity * (pnlPercent / 100)
      : safeNumber(trade.pnlDollar, 0);
    runningEquity += pnlDollar;
  }

  return runningEquity;
}

function toPercentNumber(value: any): number | null {
  if (value == null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const cleaned = value.trim().replace('%', '');
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function getPhaseForTimestamp(timestamp: number, lockedStartTs: number): SimulationPhase {
  return timestamp < lockedStartTs ? 'discovery' : 'locked_execution';
}

function buildBacktestTradeLogForReport(backtestTrades: any[]): any[] {
  return (backtestTrades || []).map((trade: any, index: number) => {
    const entryTimestamp = toTimestamp(trade.entryTimestamp) ?? toTimestamp(trade.entryTime);
    const exitTimestamp = toTimestamp(trade.exitTimestamp) ?? toTimestamp(trade.exitTime);
    return {
      id: trade.id ?? index + 1,
      direction: trade.direction || null,
      status: exitTimestamp != null ? 'closed' : 'open',
      source: trade.source || 'DISCOVERY_BACKTEST',
      entryTimestamp,
      exitTimestamp,
      entryTime: trade.entryTime || (entryTimestamp != null ? new Date(entryTimestamp).toISOString() : null),
      exitTime: trade.exitTime || (exitTimestamp != null ? new Date(exitTimestamp).toISOString() : null),
      entryPrice: safeNumber(trade.entryPrice, 0),
      exitPrice: trade.exitPrice == null ? null : safeNumber(trade.exitPrice, 0),
      pnlPercent: (trade.netPnlPercent == null && trade.pnlPercent == null)
        ? null
        : safeNumber(trade.netPnlPercent ?? trade.pnlPercent, 0),
      pnlDollar: (trade.netPnl == null && trade.pnlDollar == null)
        ? null
        : safeNumber(trade.netPnl ?? trade.pnlDollar, 0),
      totalFees: trade.totalFees == null ? null : safeNumber(trade.totalFees, 0),
      entryFees: trade.entryFees == null ? null : safeNumber(trade.entryFees, 0),
      exitFees: trade.exitFees == null ? null : safeNumber(trade.exitFees, 0),
      entrySlippagePercent: trade.entrySlippagePercent == null ? null : safeNumber(trade.entrySlippagePercent, 0),
      exitSlippagePercent: trade.exitSlippagePercent == null ? null : safeNumber(trade.exitSlippagePercent, 0),
      entrySignalPrice: trade.entrySignalPrice == null ? null : safeNumber(trade.entrySignalPrice, 0),
      exitSignalPrice: trade.exitSignalPrice == null ? null : safeNumber(trade.exitSignalPrice, 0),
      exitReason: trade.exitReason || null,
    };
  });
}

function applyDiscoveredComboToSoldier(soldier: any, best: any, referenceTimestamp: number): void {
  const state: any = soldier?.confluenceState;
  if (!state || !best) return;

  state.smoothingLength = best.smoothingLength;
  state.useMacdFilter = best.useMacdFilter;
  state.tfCombination = best.tfCombination;
  state.checkIntervalTf = best.checkInterval || state.checkIntervalTf || '1h';
  if (typeof best.slType === 'string') state.slType = best.slType;
  if (typeof best.tpType === 'string') state.tpType = best.tpType;
  if (typeof best.riskScore === 'number') state.lastRiskScore = best.riskScore;

  state.use1h = String(best.tfCombination || '').includes('1h');
  state.use4h = String(best.tfCombination || '').includes('4h');
  state.use1d = String(best.tfCombination || '').includes('1d');

  state.tf1h = null;
  state.tf4h = null;
  state.tf1d = null;
  state.lastCheckTimestamp = null;
  state.hasSeenFirstReversal = false;
  state.guardActivatedAt = referenceTimestamp;
  state.prevHAColors = undefined;
  state.prevMACDDirections = undefined;

  if (best.tradeLog?.length) {
    soldier.recentBacktestEntries = best.tradeLog.slice(-5).map((trade: any) => ({
      timestamp: toTimestamp(trade.entryTimestamp) ?? toTimestamp(trade.entryTime) ?? referenceTimestamp,
      price: safeNumber(trade.entryPrice, 0),
      direction: trade.direction,
      tfCombination: best.tfCombination,
      smoothingLength: best.smoothingLength,
      useMacd: best.useMacdFilter,
      netPnlPercent: safeNumber(trade.netPnlPercent, 0),
      exitReason: trade.exitReason,
      source: 'manual_bt',
    }));
  } else {
    soldier.recentBacktestEntries = [];
  }
}

function summarizeInspectorRuns(runs: any[]): {
  runs: any[];
  totalRuns: number;
  totalFindings: number;
  criticalFindings: number;
  warningFindings: number;
} {
  return {
    runs,
    totalRuns: runs.length,
    totalFindings: runs.reduce((sum, run) => sum + (run.findings?.length || 0), 0),
    criticalFindings: runs.reduce(
      (sum, run) => sum + ((run.findings || []).filter((f: any) => f.severity === 'CRITICAL').length),
      0
    ),
    warningFindings: runs.reduce(
      (sum, run) => sum + ((run.findings || []).filter((f: any) => f.severity === 'WARNING').length),
      0
    ),
  };
}

function summarizeOptimizationResults(topResults: any[], limit: number = 10): any[] {
  return (topResults || []).slice(0, limit).map((result: any, idx: number) => {
    const roiPercent = toPercentNumber(result.roiPercent ?? result.roi ?? result.netRoi);
    const winRatePercent = toPercentNumber(result.winRatePercent ?? result.winRate);
    const maxDrawdownPercent = toPercentNumber(
      result.maxDrawdownPercent ?? result.maxDDPercent ?? result.maxDD ?? result.maxDrawdown
    );

    return {
      rank: idx + 1,
      comboKey: result.comboKey || null,
      riskScore: result.riskScore == null ? null : safeNumber(result.riskScore, 0),
      roiPercent,
      winRatePercent,
      maxDrawdownPercent,
      smoothingLength: result.smoothingLength ?? null,
      useMacdFilter: result.useMacdFilter ?? null,
      tfCombination: result.tfCombination || null,
      checkInterval: result.checkInterval ?? result.checkIntervalTf ?? null,
      slType: result.slType ?? null,
      tpType: result.tpType ?? null,
      totalTrades: result.totalTrades ?? result.tradeLog?.length ?? null,
    };
  });
}

async function main(): Promise<void> {
  console.log('\n╔═══════════════════════════════════════════════════════════════════════╗');
  console.log('║  🧪 CONFLUENCE TWO-PHASE SIM (DISCOVERY + LOCKED EXECUTION)         ║');
  console.log('╚═══════════════════════════════════════════════════════════════════════╝\n');

  const simulationStartedAt = Date.now();
  const discoveryStartTs = Date.parse(DISCOVERY_START_ISO);
  const lockedStartTs = Date.parse(LOCKED_START_ISO);
  const simulationEndTs = Date.parse(SIMULATION_END_ISO);

  if (!Number.isFinite(discoveryStartTs) || !Number.isFinite(lockedStartTs) || !Number.isFinite(simulationEndTs)) {
    throw new Error('Invalid simulation timestamps for discovery/locked/end');
  }
  if (!(discoveryStartTs < lockedStartTs && lockedStartTs < simulationEndTs)) {
    throw new Error('Invalid phase ordering: expected discoveryStart < lockedStart < simulationEnd');
  }

  const discoveryDurationDays = (lockedStartTs - discoveryStartTs) / DAY_MS;
  const lockedDurationDays = (simulationEndTs - lockedStartTs) / DAY_MS;
  const totalDurationDays = (simulationEndTs - discoveryStartTs) / DAY_MS;
  const lockedStepMs = LOCKED_STEP_HOURS * HOUR_MS;
  const lockedManualInspectorMs = LOCKED_MANUAL_INSPECTOR_INTERVAL_HOURS * HOUR_MS;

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
  console.log(`[SIM] Discovery: ${new Date(discoveryStartTs).toISOString()} -> ${new Date(lockedStartTs).toISOString()}`);
  console.log(`[SIM] Locked:    ${new Date(lockedStartTs).toISOString()} -> ${new Date(simulationEndTs).toISOString()}`);

  // Clean simulation-related data for this soldier.
  rawDb.prepare('DELETE FROM trade_logs WHERE soldierId = ?').run(soldierId);
  rawDb.prepare('DELETE FROM signal_logs WHERE soldierId = ?').run(soldierId);
  rawDb.prepare('DELETE FROM soldier_strategy_history WHERE soldierId = ?').run(soldierId);
  rawDb.prepare('DELETE FROM confluence_backtest_history WHERE soldierId = ?').run(soldierId);
  rawDb.prepare('DELETE FROM inspector_findings WHERE soldierId = ?').run(soldierId);

  // Reset state for deterministic replay.
  resetSoldierForSimulation(soldier, discoveryStartTs, checkTfMs);
  db.saveSoldier(soldier);
  db.replaceTradeLogs(soldierId, []);
  db.replaceSignalLogs(soldierId, []);

  monitor.addSoldier(soldier);

  const eventTimeline: any[] = [];
  const inspectorRuns: any[] = [];

  let eventIndex = 0;
  let inspectorQueue: Promise<void> = Promise.resolve();

  const enqueueInspectorRun = (
    eventType: string,
    eventTimestamp: number,
    trigger: 'manual' | 'post_trade',
    phase: SimulationPhase,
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
          phase,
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
          phase,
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

  console.log('[SIM] Phase 1/2: Discovery optimization (single run, no rebacktests)...');
  const discoveryOptimization = await (monitor as any).runConfluenceAutoOptimization(
    soldier,
    soldier.symbol,
    DISCOVERY_DAYS,
    { referenceTimestamp: lockedStartTs }
  );

  const bestDiscoveryCombo = discoveryOptimization?.best || null;
  const topDiscoveryResults = discoveryOptimization?.topResults || [];
  if (!bestDiscoveryCombo) {
    throw new Error('Discovery phase produced no safe strategy combo to lock');
  }

  const discoveryTradeLog = buildBacktestTradeLogForReport(bestDiscoveryCombo.tradeLog || []).map((trade: any) => ({
    ...trade,
    phase: 'discovery' as const,
  }));

  const discoveryEndingEquity = computeEndingEquityFromTrades(discoveryTradeLog, startingEquity);
  const discoveryPerformance = computePerformanceSummary(
    discoveryTradeLog,
    startingEquity,
    discoveryEndingEquity,
    discoveryDurationDays
  );

  const lockedCombo = {
    comboKey: bestDiscoveryCombo.comboKey || null,
    smoothingLength: bestDiscoveryCombo.smoothingLength,
    useMacdFilter: bestDiscoveryCombo.useMacdFilter,
    tfCombination: bestDiscoveryCombo.tfCombination,
    checkInterval: bestDiscoveryCombo.checkInterval || null,
    slType: bestDiscoveryCombo.slType,
    tpType: bestDiscoveryCombo.tpType,
    riskScore: safeNumber(bestDiscoveryCombo.riskScore, 0),
    netRoiPercent: safeNumber(bestDiscoveryCombo.netRoi, 0),
    winRatePercent: safeNumber(bestDiscoveryCombo.winRate, 0),
    maxDrawdownPercent: safeNumber(bestDiscoveryCombo.maxDrawdown, 0),
    totalTrades: safeNumber(bestDiscoveryCombo.totalTrades, 0),
  };

  eventTimeline.push({
    index: ++eventIndex,
    type: 'discovery_backtest_complete',
    phase: 'discovery',
    timestamp: lockedStartTs,
    timeISO: new Date(lockedStartTs).toISOString(),
    success: true,
    message: `Locked combo selected: ${lockedCombo.comboKey || 'N/A'}`,
    lockedCombo,
    topResults: summarizeOptimizationResults(topDiscoveryResults, 3),
  });

  applyDiscoveredComboToSoldier(soldier, bestDiscoveryCombo, lockedStartTs);
  soldier.position = 'flat';
  soldier.entryPrice = null;
  soldier.entryTime = null;
  soldier.pendingLimitOrder = undefined;
  soldier.pendingReassign = undefined;
  soldier.pendingReconfigure = null;
  const lockedCheckTf = soldier.confluenceState?.checkIntervalTf || checkTf;
  const lockedCheckTfMs = timeframeToMs(lockedCheckTf);
  soldier.lastProcessedCandleTimestamp = lockedStartTs - lockedCheckTfMs;
  soldier.equity = discoveryEndingEquity;
  soldier.autoOptimize = false;
  soldier.optimizationFrequency = 'never';
  soldier.simulationStrategyLock = {
    enabled: true,
    lockedAt: lockedStartTs,
    reason: 'Locked execution phase: strategy reassignment and rebacktests disabled',
  };

  if (soldier.confluenceState?.autoBacktest) {
    soldier.confluenceState.autoBacktest.pendingApply = false;
    soldier.confluenceState.autoBacktest.pendingSettings = null;
    soldier.confluenceState.autoBacktest.inProgress = false;
    soldier.confluenceState.autoBacktest.nextScheduledAt = null;
  }

  db.saveSoldier(soldier);

  await enqueueInspectorRun('discovery_backtest', lockedStartTs, 'manual', 'discovery', {
    comboKey: lockedCombo.comboKey,
    riskScore: lockedCombo.riskScore,
    discoveryTrades: discoveryTradeLog.length,
  });

  let nextManualInspectorTs = lockedStartTs + lockedManualInspectorMs;

  monitor.on('confluenceEntry', (data: any) => {
    const phase = getPhaseForTimestamp(data.timestamp, lockedStartTs);
    eventTimeline.push({
      index: ++eventIndex,
      type: 'entry',
      phase,
      timestamp: data.timestamp,
      timeISO: new Date(data.timestamp).toISOString(),
      symbol: data.symbol,
      direction: data.direction,
      signalPrice: data.signalPrice ?? null,
      fillPrice: data.actualFillPrice ?? data.price,
      soldierId: data.soldierId,
    });

    void enqueueInspectorRun('entry', data.timestamp, 'post_trade', phase, {
      soldierId: data.soldierId,
      symbol: data.symbol,
      direction: data.direction,
      signalPrice: data.signalPrice ?? null,
      fillPrice: data.actualFillPrice ?? data.price,
    });
  });

  monitor.on('confluenceExit', (data: any) => {
    const phase = getPhaseForTimestamp(data.timestamp, lockedStartTs);
    eventTimeline.push({
      index: ++eventIndex,
      type: 'exit',
      phase,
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

    void enqueueInspectorRun('exit', data.timestamp, 'post_trade', phase, {
      soldierId: data.soldierId,
      symbol: data.symbol,
      direction: data.direction,
      exitPrice: data.price,
      pnlPercent: data.pnlPercent,
      reason: data.reason,
      triggerTf: data.triggerTf || null,
    });
  });

  console.log('[SIM] Phase 2/2: Locked execution replay (no strategy changes, no ReBackTests)...');
  for (let blockEnd = lockedStartTs + lockedStepMs; blockEnd <= simulationEndTs; blockEnd += lockedStepMs) {
    const blockStart = blockEnd - lockedStepMs;
    const phase = getPhaseForTimestamp(blockEnd, lockedStartTs);
    console.log(`[SIM] Locked block ${new Date(blockStart).toISOString()} -> ${new Date(blockEnd).toISOString()}`);

    try {
      const recovery = await monitor.recoverConfluenceGapsAtTimestamp(soldierId, blockEnd);
      const recoveryResult = recovery.result;

      eventTimeline.push({
        index: ++eventIndex,
        type: 'gap_recovery',
        phase,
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

      // Ensure post-trade inspector runs from this gap replay complete before periodic manual inspector.
      await inspectorQueue;

      while (nextManualInspectorTs <= blockEnd && nextManualInspectorTs <= simulationEndTs) {
        eventTimeline.push({
          index: ++eventIndex,
          type: 'manual_inspector',
          phase: 'locked_execution',
          timestamp: nextManualInspectorTs,
          timeISO: new Date(nextManualInspectorTs).toISOString(),
          trigger: 'locked_interval',
          intervalHours: LOCKED_MANUAL_INSPECTOR_INTERVAL_HOURS,
        });

        await enqueueInspectorRun('manual_inspector', nextManualInspectorTs, 'manual', 'locked_execution', {
          trigger: 'locked_interval',
          intervalHours: LOCKED_MANUAL_INSPECTOR_INTERVAL_HOURS,
          windowEndISO: new Date(blockEnd).toISOString(),
        });

        nextManualInspectorTs += lockedManualInspectorMs;
      }
    } catch (err: any) {
      eventTimeline.push({
        index: ++eventIndex,
        type: 'block_error',
        phase,
        timestamp: blockEnd,
        timeISO: new Date(blockEnd).toISOString(),
        error: err?.message || String(err),
      });
      console.error(`[SIM] Locked block failed at ${new Date(blockEnd).toISOString()}:`, err?.message || err);
    }
  }

  await inspectorQueue;

  const finalSoldier = db.getSoldier(soldierId);
  const lockedRawTrades = db.getSoldierTrades(soldierId);
  const lockedTradeLog = buildTradeLogForReport(lockedRawTrades).map((trade: any, idx: number) => {
    const phaseTimestamp =
      toTimestamp(trade.entryTimestamp) ??
      toTimestamp(trade.exitTimestamp) ??
      lockedStartTs;
    return {
      ...trade,
      phase: getPhaseForTimestamp(phaseTimestamp, lockedStartTs),
      reportTradeId: `locked-${trade.id ?? idx + 1}`,
    };
  });

  const discoveryTradeLogForReport = discoveryTradeLog.map((trade: any, idx: number) => ({
    ...trade,
    reportTradeId: `discovery-${trade.id ?? idx + 1}`,
  }));

  const combinedTradeLog = [...discoveryTradeLogForReport, ...lockedTradeLog].sort((a: any, b: any) => {
    const aTs = safeNumber(
      toTimestamp(a.entryTimestamp) ?? toTimestamp(a.exitTimestamp),
      0
    );
    const bTs = safeNumber(
      toTimestamp(b.entryTimestamp) ?? toTimestamp(b.exitTimestamp),
      0
    );
    return aTs - bTs;
  });

  const endingEquity = safeNumber(finalSoldier?.equity, discoveryEndingEquity);
  const lockedPerformance = computePerformanceSummary(
    lockedTradeLog,
    discoveryEndingEquity,
    endingEquity,
    lockedDurationDays
  );
  const combinedPerformance = computePerformanceSummary(
    combinedTradeLog,
    startingEquity,
    endingEquity,
    totalDurationDays
  );

  const strategyHistory = db.getStrategyHistory(soldierId, 1000)
    .slice()
    .sort((a, b) => safeNumber(a.timestamp, 0) - safeNumber(b.timestamp, 0));

  const backtestHistory = db.getConfluenceBacktestHistory(soldierId, 1000)
    .slice()
    .sort((a, b) => safeNumber(a.startedAt, 0) - safeNumber(b.startedAt, 0));

  const inspectorAll = summarizeInspectorRuns(inspectorRuns);
  const inspectorDiscovery = summarizeInspectorRuns(inspectorRuns.filter(run => run.phase === 'discovery'));
  const inspectorLocked = summarizeInspectorRuns(inspectorRuns.filter(run => run.phase === 'locked_execution'));

  const report = {
    simulation: {
      soldierId,
      symbol: soldier.symbol,
      startISO: new Date(discoveryStartTs).toISOString(),
      discoveryStartISO: new Date(discoveryStartTs).toISOString(),
      lockedStartISO: new Date(lockedStartTs).toISOString(),
      endISO: new Date(simulationEndTs).toISOString(),
      durationDays: totalDurationDays,
      discoveryDays: discoveryDurationDays,
      lockedExecutionDays: lockedDurationDays,
      lockedStepHours: LOCKED_STEP_HOURS,
      lockedManualInspectorIntervalHours: LOCKED_MANUAL_INSPECTOR_INTERVAL_HOURS,
      strategyLockEnabled: true,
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
      discoveryEndingEquity,
      endingEquity,
      endingStatus: finalSoldier?.status || null,
      endingPosition: finalSoldier?.position || null,
      endingCapital: safeNumber(finalSoldier?.capital, 0),
    },
    lockedCombo,
    discovery: {
      topResults: summarizeOptimizationResults(topDiscoveryResults, 10),
      performanceSummary: discoveryPerformance,
      tradeLog: discoveryTradeLogForReport,
    },
    lockedExecution: {
      performanceSummary: lockedPerformance,
      tradeLog: lockedTradeLog,
    },
    combined: {
      performanceSummary: combinedPerformance,
      tradeLog: combinedTradeLog,
    },
    eventTimeline,
    tradeLog: combinedTradeLog,
    performanceSummary: combinedPerformance,
    strategyTimeline: strategyHistory.map(entry => ({
      timestamp: entry.timestamp,
      timeISO: new Date(entry.timestamp).toISOString(),
      phase: getPhaseForTimestamp(safeNumber(entry.timestamp, lockedStartTs), lockedStartTs),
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
      phase: entry.startedAt
        ? getPhaseForTimestamp(safeNumber(entry.startedAt, lockedStartTs), lockedStartTs)
        : 'locked_execution',
      completedAt: entry.completedAt,
      completedAtISO: entry.completedAt ? new Date(entry.completedAt).toISOString() : null,
      attempts: entry.attempts,
      oldSettings: entry.oldSettings,
      newSettings: entry.newSettings,
      metrics: entry.metrics,
      error: entry.error,
    })),
    inspectorFindings: {
      all: inspectorAll,
      byPhase: {
        discovery: inspectorDiscovery,
        lockedExecution: inspectorLocked,
      },
    },
  };

  await fs.ensureDir(path.dirname(OUTPUT_PATH));
  await fs.writeJson(OUTPUT_PATH, report, { spaces: 2 });

  monitor.stop();
  await cache.close();

  console.log(`\n[SIM] Report written: ${OUTPUT_PATH}`);
  console.log(
    `[SIM] Discovery Trades: ${discoveryPerformance.totalClosedTrades}, Locked Trades: ${lockedPerformance.totalClosedTrades}`
  );
  console.log(
    `[SIM] Combined ROI: ${combinedPerformance.roiPercent.toFixed(2)}%, WinRate: ${combinedPerformance.winRatePercent.toFixed(2)}%`
  );
}

main().catch(async (err: any) => {
  console.error('[SIM] Fatal error:', err?.message || err);
  process.exit(1);
});
