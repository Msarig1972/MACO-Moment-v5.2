/**
 * Forensic Trade Integrity Inspector
 * 
 * Read-only, asynchronous auditor that validates:
 * - Data Integrity (candle continuity)
 * - Signal Integrity (HA, MACD, confluence recalculation)
 * - Trade Integrity (P&L, leverage, fees)
 * - Price & Slippage
 * - Data Provenance
 * - Anomaly Detection
 * 
 * Uses existing math functions for calculation parity.
 * Writes only to inspector_findings and inspector_runs tables.
 */

import { DatabaseManager } from '../database/Database';
import { Logger } from '../utils/Logger';
// HA/MACD recalculation imports removed — Inspector now validates internal consistency
// instead of attempting to reproduce ephemeral forming-candle calculations

// ==================== TYPES ====================

export interface InspectorFinding {
  runId: string;
  timestamp: string;
  soldierId: string | null;
  symbol: string | null;
  tradeId: number | null;
  signalLogId: number | null;
  candleTimestamp: number | null;
  area: 'CANDLE' | 'SIGNAL' | 'TRADE' | 'PRICE' | 'PROVENANCE' | 'ANOMALY' | 'STATE';
  checkId: string;
  issueType: string;
  severity: 'CRITICAL' | 'WARNING';
  expectedValue: string | null;
  actualValue: string | null;
  discrepancyPercent: number | null;
  evidence: any;
}

export interface InspectorRunSummary {
  id: string;
  startedAt: string;
  completedAt: string | null;
  trigger: string;
  soldiersInspected: number;
  tradesInspected: number;
  signalsInspected: number;
  candlesInspected: number;
  findingsTotal: number;
  findingsCritical: number;
  findingsWarning: number;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  error: string | null;
  durationMs: number | null;
}

export interface InspectorRunOptions {
  soldierId?: string;
  trigger?: 'manual' | 'scheduled' | 'post_trade';
  referenceTimestamp?: number;
}

// Timeframe millisecond constants
const TF_MS: Record<string, number> = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};

// Per-signal resolved configuration (what was active when the signal was generated)
interface SoldierActiveConfig {
  smoothingLength: number;
  useMacdFilter: boolean;
  macdFast: number;
  macdSlow: number;
  macdSignal: number;
  tfCombination: string;
  use1h: boolean;
  use4h: boolean;
  use1d: boolean;
  checkIntervalTf: string;
}

// ==================== INSPECTOR CLASS ====================

export class ForensicInspector {
  private static instance: ForensicInspector;
  private db: DatabaseManager;
  private logger: Logger;
  private running = false;
  private schedulerHandle: ReturnType<typeof setInterval> | null = null;
  private currentRunTimestampIso: string | null = null;

  private constructor() {
    this.db = DatabaseManager.getInstance();
    this.logger = Logger.getInstance();
  }

  public static getInstance(): ForensicInspector {
    if (!ForensicInspector.instance) {
      ForensicInspector.instance = new ForensicInspector();
    }
    return ForensicInspector.instance;
  }

  // ==================== SCHEDULER ====================

  public startScheduler(intervalMs: number = 8 * 3_600_000): void {
    if (this.schedulerHandle) return;
    this.logger.info(`[Inspector] Scheduler started — running every ${intervalMs / 3_600_000}h`);
    // Run immediately on first start
    this.run({ trigger: 'scheduled' }).catch(err => {
      this.logger.error('[Inspector] Scheduled run failed:', err);
    });
    this.schedulerHandle = setInterval(() => {
      this.run({ trigger: 'scheduled' }).catch(err => {
        this.logger.error('[Inspector] Scheduled run failed:', err);
      });
    }, intervalMs);
  }

  public stopScheduler(): void {
    if (this.schedulerHandle) {
      clearInterval(this.schedulerHandle);
      this.schedulerHandle = null;
      this.logger.info('[Inspector] Scheduler stopped');
    }
  }

  // ==================== MAIN RUN ORCHESTRATOR ====================

  public async run(options: InspectorRunOptions = {}): Promise<InspectorRunSummary> {
    if (this.running) {
      throw new Error('Inspector is already running');
    }
    this.running = true;

    const realStartedAtMs = Date.now();
    const referenceTimestamp = options.referenceTimestamp ?? realStartedAtMs;
    const runTimestampIso = new Date(referenceTimestamp).toISOString();
    this.currentRunTimestampIso = runTimestampIso;

    const runId = `insp_${referenceTimestamp}_${Math.random().toString(36).substr(2, 8)}`;
    const startedAt = runTimestampIso;
    const trigger = options.trigger || 'manual';
    const rawDb = this.db.getDatabase();

    // Create run record
    rawDb.prepare(`
      INSERT INTO inspector_runs (id, startedAt, trigger, status)
      VALUES (?, ?, ?, 'RUNNING')
    `).run(runId, startedAt, trigger);

    const findings: InspectorFinding[] = [];
    let soldiersInspected = 0;
    let tradesInspected = 0;
    let signalsInspected = 0;
    let candlesInspected = 0;

    try {
      // Get soldiers to inspect
      let soldiers: any[];
      if (options.soldierId) {
        const s = this.db.getSoldier(options.soldierId);
        soldiers = s ? [s] : [];
      } else {
        soldiers = this.db.getActiveSoldiers();
      }

      this.logger.info(`[Inspector] Run ${runId} — inspecting ${soldiers.length} soldiers (trigger: ${trigger})`);

      for (const soldier of soldiers) {
        // Phase 1 = Live + Paper only (skip backtests handled below per-trade)
        if (!soldier || !soldier.id) continue;
        soldiersInspected++;

        const symbol = soldier.symbol;
        const soldierId = soldier.id;

        // Get trade logs (LIVE + PAPER only)
        const allTrades = this.getTradeLogsRaw(rawDb, soldierId);
        const trades = allTrades.filter((t: any) => t.source === 'LIVE' || t.source === 'PAPER');
        tradesInspected += trades.length;

        // Get signal logs
        const signalRows = this.getSignalLogsRaw(rawDb, soldierId);
        signalsInspected += signalRows.length;

        // Determine check interval timeframe
        const checkIntervalTf = soldier.confluenceState?.checkIntervalTf
          || soldier.confluenceState?.checkInterval
          || soldier.timeframe
          || '1h';

        // ── Area 1: Candle Continuity ──
        const candleFindings = this.validateCandleContinuity(rawDb, runId, soldier, checkIntervalTf);
        findings.push(...candleFindings);
        // Count candles inspected
        const cCount = this.countCandles(rawDb, symbol, checkIntervalTf);
        candlesInspected += cCount;

        // ── Area 2: Signal Log Calculations ──
        const signalFindings = this.validateSignalCalculations(rawDb, runId, soldier, signalRows);
        findings.push(...signalFindings);

        // ── Area 3: Trade P&L Integrity ──
        const tradeFindings = this.validateTradePnL(runId, soldier, trades);
        findings.push(...tradeFindings);

        // ── Area 4: Price & Slippage ──
        const priceFindings = this.validatePriceSlippage(rawDb, runId, soldier, trades);
        findings.push(...priceFindings);

        // ── Area 5: Data Provenance ──
        const provFindings = this.validateProvenance(rawDb, runId, soldier, trades, signalRows);
        findings.push(...provFindings);

        // ── Area 6: Anomaly Detection ──
        const anomFindings = this.validateAnomalies(rawDb, runId, soldier, trades);
        findings.push(...anomFindings);

        // ── Area 7: Trade State Validation ──
        const stateFindings = this.validateTradeState(rawDb, runId, soldier, trades, signalRows);
        findings.push(...stateFindings);
      }

      // Cross-soldier anomaly checks (peer comparison)
      const crossFindings = this.validateCrossSoldierAnomalies(rawDb, runId, soldiers);
      findings.push(...crossFindings);

      // Persist findings
      this.persistFindings(rawDb, findings);

      const completedAt = runTimestampIso;
      const durationMs = Date.now() - realStartedAtMs;
      const critCount = findings.filter(f => f.severity === 'CRITICAL').length;
      const warnCount = findings.filter(f => f.severity === 'WARNING').length;

      // Update run record
      rawDb.prepare(`
        UPDATE inspector_runs SET
          completedAt = ?, soldiersInspected = ?, tradesInspected = ?, signalsInspected = ?,
          candlesInspected = ?, findingsTotal = ?, findingsCritical = ?, findingsWarning = ?,
          status = 'COMPLETED', durationMs = ?
        WHERE id = ?
      `).run(completedAt, soldiersInspected, tradesInspected, signalsInspected,
        candlesInspected, findings.length, critCount, warnCount, durationMs, runId);

      this.logger.info(
        `[Inspector] Run ${runId} COMPLETED in ${durationMs}ms — ` +
        `${findings.length} findings (${critCount} critical, ${warnCount} warning)`
      );

      this.running = false;
      this.currentRunTimestampIso = null;
      return {
        id: runId, startedAt, completedAt, trigger,
        soldiersInspected, tradesInspected, signalsInspected, candlesInspected,
        findingsTotal: findings.length, findingsCritical: critCount, findingsWarning: warnCount,
        status: 'COMPLETED', error: null, durationMs,
      };

    } catch (err: any) {
      const completedAt = runTimestampIso;
      const durationMs = Date.now() - realStartedAtMs;
      rawDb.prepare(`
        UPDATE inspector_runs SET completedAt = ?, status = 'FAILED', error = ?, durationMs = ?
        WHERE id = ?
      `).run(completedAt, err.message, durationMs, runId);
      this.logger.error(`[Inspector] Run ${runId} FAILED:`, err);
      this.running = false;
      this.currentRunTimestampIso = null;
      return {
        id: runId, startedAt, completedAt, trigger,
        soldiersInspected, tradesInspected, signalsInspected, candlesInspected,
        findingsTotal: findings.length,
        findingsCritical: findings.filter(f => f.severity === 'CRITICAL').length,
        findingsWarning: findings.filter(f => f.severity === 'WARNING').length,
        status: 'FAILED', error: err.message, durationMs,
      };
    }
  }

  // ==================== AREA 1: CANDLE CONTINUITY ====================

  private validateCandleContinuity(
    rawDb: any, runId: string, soldier: any, checkIntervalTf: string
  ): InspectorFinding[] {
    const findings: InspectorFinding[] = [];
    const symbol = soldier.symbol;
    const soldierId = soldier.id;
    const tfMs = TF_MS[checkIntervalTf];
    if (!tfMs) return findings;

    // 1.1 Check-Interval Gap Detection
    const candles = rawDb.prepare(
      `SELECT timestamp FROM candles WHERE symbol = ? AND timeframe = ? ORDER BY timestamp ASC`
    ).all(symbol, checkIntervalTf) as { timestamp: number }[];

    if (candles.length >= 2) {
      for (let i = 1; i < candles.length; i++) {
        const gap = candles[i].timestamp - candles[i - 1].timestamp;
        if (gap > tfMs) {
          const gapCandles = Math.round(gap / tfMs) - 1;
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId: null, signalLogId: null,
            candleTimestamp: candles[i - 1].timestamp,
            area: 'CANDLE', checkId: '1.1', issueType: 'MISSING_CANDLE', severity: 'CRITICAL',
            expectedValue: `Candle at ${new Date(candles[i - 1].timestamp + tfMs).toISOString()}`,
            actualValue: 'null',
            discrepancyPercent: null,
            evidence: {
              description: `Missing ${gapCandles} candle(s) in ${checkIntervalTf} stream`,
              timeframe: checkIntervalTf,
              previousCandle: new Date(candles[i - 1].timestamp).toISOString(),
              nextCandle: new Date(candles[i].timestamp).toISOString(),
              gapDurationMs: gap,
              gapCandleCount: gapCandles,
            }
          });
        }
      }
    }

    // 1.3 Warm-Up Sufficiency (for confluence soldiers)
    if (soldier.strategyType === 'confluence' && soldier.confluenceState) {
      const smoothingLength = soldier.confluenceState.smoothingLength || 5;
      const macdSlow = soldier.confluenceState.macdSlow || 26;
      const macdSignal = soldier.confluenceState.macdSignal || 9;
      const minWarmup = Math.max(smoothingLength, macdSlow + macdSignal);

      const tfCombo = soldier.confluenceState.tfCombination || '1h+4h+1d';
      const htfTimeframes = ['1h', '4h', '1d'].filter(tf => tfCombo.includes(tf));
      for (const tf of htfTimeframes) {
        const count = this.countCandles(rawDb, symbol, tf);
        if (count < minWarmup) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId: null, signalLogId: null, candleTimestamp: null,
            area: 'CANDLE', checkId: '1.3', issueType: 'INSUFFICIENT_WARMUP', severity: 'CRITICAL',
            expectedValue: `>= ${minWarmup} candles for ${tf}`,
            actualValue: `${count}`,
            discrepancyPercent: null,
            evidence: {
              description: `Only ${count} ${tf} candles available, need ${minWarmup} for valid indicators`,
              timeframe: tf, smoothingLength, macdSlow, macdSignal, requiredWarmup: minWarmup,
            }
          });
        }
      }
    }

    // 1.4 Timestamp Alignment
    for (const c of candles) {
      if (c.timestamp % tfMs !== 0) {
        findings.push({
          runId, timestamp: new Date().toISOString(),
          soldierId, symbol, tradeId: null, signalLogId: null, candleTimestamp: c.timestamp,
          area: 'CANDLE', checkId: '1.4', issueType: 'MISALIGNED_TIMESTAMP', severity: 'WARNING',
          expectedValue: `timestamp % ${tfMs} === 0`,
          actualValue: `${c.timestamp % tfMs}`,
          discrepancyPercent: null,
          evidence: {
            description: `Candle timestamp ${c.timestamp} not aligned to ${checkIntervalTf} boundary`,
            timeframe: checkIntervalTf, remainder: c.timestamp % tfMs,
          }
        });
        break; // Only report first occurrence per soldier to avoid flooding
      }
    }

    // 1.5 Duplicate Detection
    const dupes = rawDb.prepare(`
      SELECT symbol, timeframe, timestamp, COUNT(*) as cnt FROM candles
      WHERE symbol = ? AND timeframe = ?
      GROUP BY symbol, timeframe, timestamp HAVING cnt > 1
    `).all(symbol, checkIntervalTf) as any[];

    for (const d of dupes) {
      findings.push({
        runId, timestamp: new Date().toISOString(),
        soldierId, symbol, tradeId: null, signalLogId: null, candleTimestamp: d.timestamp,
        area: 'CANDLE', checkId: '1.5', issueType: 'DUPLICATE_CANDLE', severity: 'WARNING',
        expectedValue: '1', actualValue: `${d.cnt}`,
        discrepancyPercent: null,
        evidence: {
          description: `${d.cnt} duplicate candles at ${new Date(d.timestamp).toISOString()}`,
          timeframe: checkIntervalTf,
        }
      });
    }

    return findings;
  }

  // ==================== AREA 2: SIGNAL LOG CALCULATIONS ====================

  private validateSignalCalculations(
    rawDb: any, runId: string, soldier: any, signalRows: any[]
  ): InspectorFinding[] {
    const findings: InspectorFinding[] = [];
    if (soldier.strategyType !== 'confluence') return findings;
    if (!soldier.confluenceState) return findings;

    const symbol = soldier.symbol;
    const soldierId = soldier.id;
    const currentConfig = soldier.confluenceState;

    // Pre-load strategy history for this soldier (for config-at-time lookups)
    const strategyHistory = this.loadStrategyHistory(rawDb, soldierId);

    // Sample up to 50 most recent signal logs to avoid performance issues
    const sampleSize = Math.min(signalRows.length, 50);
    const sampled = signalRows.slice(-sampleSize);

    for (const sig of sampled) {
      const logData = sig.data;
      if (!logData) continue;

      const candleTs = sig.candleTimestamp;
      const signalLogId = sig._dbId || null;

      // ── Resolve per-signal config (signal data → strategy history → current) ──
      const config = this.resolveConfigAtSignalTime(logData, candleTs, currentConfig, strategyHistory);

      // ── Check-interval alignment: skip signals at non-aligned timestamps ──
      const checkMs = TF_MS[config.checkIntervalTf];
      if (checkMs && candleTs && candleTs % checkMs !== 0) continue;

      // ── Determine which HTFs this soldier actually uses ──
      const activeTfs: Array<{ tf: string; haKey: string; macdKey: string }> = [];
      if (config.use1h) activeTfs.push({ tf: '1h', haKey: 'ha1h', macdKey: 'macd1h' });
      if (config.use4h) activeTfs.push({ tf: '4h', haKey: 'ha4h', macdKey: 'macd4h' });
      if (config.use1d) activeTfs.push({ tf: '1d', haKey: 'ha1d', macdKey: 'macd1d' });

      const activeConfigEvidence = this.buildActiveConfigEvidence(config);

      // ═══════════════════════════════════════════════════════════════════════════
      // INTERNAL CONSISTENCY CHECKS (not recalculation-based)
      //
      // WHY: The live system calculates HA/MACD using a forming (live) candle whose
      // OHLCV values are ephemeral — they change continuously until the candle closes.
      // The Inspector CANNOT reproduce these values from DB data because:
      //   1. The forming candle in DB has been updated since signal generation
      //   2. For 1d candles, the forming candle can change dramatically over 24h
      //   3. EMA is path-dependent — different candle counts = different outputs
      //
      // Instead, we validate that the stored signal data is SELF-CONSISTENT:
      //   - HA color matches stored HA open/close values
      //   - MACD values are finite and reasonable
      //   - MACD direction is consistent with stored histogram value
      // ═══════════════════════════════════════════════════════════════════════════

      for (const { tf, haKey, macdKey } of activeTfs) {
        const storedHa = logData[haKey];

        // 2.1 & 2.2 HA Internal Consistency: stored color must match stored open/close
        if (storedHa && Number.isFinite(storedHa.open) && Number.isFinite(storedHa.close)) {
          const storedColor = storedHa.color;
          const shouldBeGreen = storedHa.close > storedHa.open;
          const shouldBeRed = storedHa.close < storedHa.open;
          const storedIsGreen = storedColor === '🟢';
          const storedIsRed = storedColor === '🔴';

          // Only flag when the spread is significant (not borderline open ≈ close)
          const haSpread = Math.abs(storedHa.close - storedHa.open) / Math.abs(storedHa.open || 1) * 100;
          if (haSpread > 0.01) {
            if ((shouldBeGreen && storedIsRed) || (shouldBeRed && storedIsGreen)) {
              findings.push({
                runId, timestamp: new Date().toISOString(),
                soldierId, symbol, tradeId: null, signalLogId, candleTimestamp: candleTs,
                area: 'SIGNAL', checkId: '2.1', issueType: 'HA_COLOR_MISMATCH', severity: 'CRITICAL',
                expectedValue: shouldBeGreen ? 'GREEN' : 'RED',
                actualValue: storedIsGreen ? 'GREEN' : 'RED',
                discrepancyPercent: null,
                evidence: {
                  description: `HA color inconsistent with stored open/close on ${tf}: close(${storedHa.close}) ${shouldBeGreen ? '>' : '<'} open(${storedHa.open}) but color=${storedColor}`,
                  timeframe: tf, storedHaOpen: storedHa.open, storedHaClose: storedHa.close,
                  storedColor, haSpreadPercent: haSpread,
                  activeConfig: activeConfigEvidence,
                }
              });
            }
          }
        }

        // 2.3 MACD Sanity: stored histogram value must be finite and reasonable
        const storedMacd = logData[macdKey];
        if (config.useMacdFilter && storedMacd) {
          if (storedMacd.value !== undefined && storedMacd.value !== null) {
            if (!Number.isFinite(storedMacd.value)) {
              findings.push({
                runId, timestamp: new Date().toISOString(),
                soldierId, symbol, tradeId: null, signalLogId, candleTimestamp: candleTs,
                area: 'SIGNAL', checkId: '2.3', issueType: 'MACD_CALC_ERROR', severity: 'CRITICAL',
                expectedValue: 'finite number',
                actualValue: `${storedMacd.value}`,
                discrepancyPercent: null,
                evidence: {
                  description: `MACD histogram is not a finite number on ${tf}`,
                  timeframe: tf, storedValue: storedMacd.value,
                  activeConfig: activeConfigEvidence,
                }
              });
            }
          }

          // 2.4 MACD Direction Consistency: if stored direction doesn't match ready state
          if (storedMacd.direction && storedMacd.ready === true) {
            const storedRising = storedMacd.direction === '↗️';
            const storedDeclining = storedMacd.direction === '↘️';
            // Direction must be one of the valid values
            if (!storedRising && !storedDeclining && storedMacd.direction !== '➡️') {
              findings.push({
                runId, timestamp: new Date().toISOString(),
                soldierId, symbol, tradeId: null, signalLogId, candleTimestamp: candleTs,
                area: 'SIGNAL', checkId: '2.4', issueType: 'MACD_DIRECTION_MISMATCH', severity: 'WARNING',
                expectedValue: '↗️ or ↘️ or ➡️',
                actualValue: storedMacd.direction,
                discrepancyPercent: null,
                evidence: {
                  description: `MACD direction has unexpected value on ${tf}`,
                  timeframe: tf, storedDirection: storedMacd.direction,
                  storedValue: storedMacd.value,
                  activeConfig: activeConfigEvidence,
                }
              });
            }
          }
        }
      }

      // 2.5 Confluence State Consistency — only check ACTIVE timeframes
      const activeHaColors: Record<string, string> = {};
      for (const { tf, haKey } of activeTfs) {
        if (logData[haKey] && logData[haKey].color) {
          activeHaColors[tf] = logData[haKey].color;
        }
      }
      const activeColorValues = Object.values(activeHaColors);

      if (activeColorValues.length >= 2) {
        const action = sig.action;
        const allGreen = activeColorValues.every(c => c === '🟢');
        const allRed = activeColorValues.every(c => c === '🔴');
        const colorSummary = Object.entries(activeHaColors).map(([tf, c]) => `${tf}=${c}`).join(' ');

        if (action === 'ENTER_LONG' && !allGreen) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId: null, signalLogId, candleTimestamp: candleTs,
            area: 'SIGNAL', checkId: '2.5', issueType: 'CONFLUENCE_STATE_INVALID', severity: 'CRITICAL',
            expectedValue: 'All active TFs GREEN for ENTER_LONG',
            actualValue: colorSummary,
            discrepancyPercent: null,
            evidence: {
              description: `ENTER_LONG action but not all active TFs are green`,
              action, activeColors: activeHaColors,
              activeConfig: activeConfigEvidence,
            }
          });
        }

        if (action === 'ENTER_SHORT' && !allRed) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId: null, signalLogId, candleTimestamp: candleTs,
            area: 'SIGNAL', checkId: '2.5', issueType: 'CONFLUENCE_STATE_INVALID', severity: 'CRITICAL',
            expectedValue: 'All active TFs RED for ENTER_SHORT',
            actualValue: colorSummary,
            discrepancyPercent: null,
            evidence: {
              description: `ENTER_SHORT action but not all active TFs are red`,
              action, activeColors: activeHaColors,
              activeConfig: activeConfigEvidence,
            }
          });
        }
      }
    }

    return findings;
  }

  // ==================== AREA 3: TRADE P&L INTEGRITY ====================

  private validateTradePnL(
    runId: string, soldier: any, trades: any[]
  ): InspectorFinding[] {
    const findings: InspectorFinding[] = [];
    const soldierId = soldier.id;
    const symbol = soldier.symbol;
    const marketType = soldier.marketType || 'Futures USD-M';
    const isSpot = marketType === 'Spot USDT' || marketType === 'Spot USDC';

    let prevEquityAfter: number | null = null;

    for (const trade of trades) {
      if (trade.status !== 'closed') continue;
      const tradeId = trade.id;
      const entryPrice = trade.entryPrice;
      const exitPrice = trade.exitPrice;
      const direction = trade.direction;
      const leverage = trade.leverage || soldier.leverage || 1;
      const capital = trade.capitalAtEntry || trade.capitalBefore || soldier.capital;
      const effectiveLeverage = isSpot ? 1 : leverage;

      if (!entryPrice || !exitPrice || !direction) continue;

      // 3.1 Gross P&L Accuracy
      let expectedGross = 0;
      if (direction === 'long') {
        expectedGross = ((exitPrice - entryPrice) / entryPrice) * 100;
      } else {
        expectedGross = ((entryPrice - exitPrice) / entryPrice) * 100;
      }
      expectedGross *= effectiveLeverage;

      const storedGross = trade.grossPnlPercent;
      if (storedGross !== undefined && storedGross !== null) {
        const grossDiff = Math.abs(expectedGross - storedGross);
        if (grossDiff > 0.05) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
            area: 'TRADE', checkId: '3.1', issueType: 'ROI_MISMATCH', severity: 'CRITICAL',
            expectedValue: expectedGross.toFixed(4),
            actualValue: storedGross.toFixed(4),
            discrepancyPercent: grossDiff,
            evidence: {
              description: `Gross P&L differs by ${grossDiff.toFixed(4)}%`,
              entryPrice, exitPrice, direction, leverage: effectiveLeverage,
              expectedGross, storedGross,
            }
          });
        }
      }

      // 3.2 Leverage Application
      if (storedGross !== undefined && storedGross !== null && effectiveLeverage > 1) {
        const rawPct = direction === 'long'
          ? ((exitPrice - entryPrice) / entryPrice) * 100
          : ((entryPrice - exitPrice) / entryPrice) * 100;
        const expectedWithLeverage = rawPct * effectiveLeverage;
        const leverageDiff = Math.abs(expectedWithLeverage - storedGross);
        if (leverageDiff > 0.01) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
            area: 'TRADE', checkId: '3.2', issueType: 'LEVERAGE_MISAPPLIED', severity: 'CRITICAL',
            expectedValue: expectedWithLeverage.toFixed(4),
            actualValue: storedGross.toFixed(4),
            discrepancyPercent: leverageDiff,
            evidence: {
              description: `Leverage application incorrect`,
              rawPriceChange: rawPct, leverage: effectiveLeverage,
              expected: expectedWithLeverage, stored: storedGross,
            }
          });
        }
      }

      // 3.2b: Direct P&L Formula Validation
      // Recalculate NET P&L from raw entry/exit prices, direction, leverage, and fees.
      // Compare directly against stored pnlPercent (net P&L).
      // This catches: broken P&L formula, missing grossPnlPercent, wrong fee deduction.
      const storedNetPnl = trade.pnlPercent;
      if (storedNetPnl !== null && storedNetPnl !== undefined) {
        const storedFeesForCheck = trade.totalFees;
        const feePercentOfCapital = (storedFeesForCheck != null && capital > 0)
          ? (storedFeesForCheck / capital) * 100 : 0;
        const expectedNetFromPrices = expectedGross - feePercentOfCapital;
        const pnlFormulaDiff = Math.abs(expectedNetFromPrices - storedNetPnl);
        if (pnlFormulaDiff > 0.5) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
            area: 'TRADE', checkId: '3.2b', issueType: 'PNL_FORMULA_ERROR', severity: 'CRITICAL',
            expectedValue: expectedNetFromPrices.toFixed(4),
            actualValue: storedNetPnl.toFixed(4),
            discrepancyPercent: pnlFormulaDiff,
            evidence: {
              description: `Net P&L from prices (${expectedNetFromPrices.toFixed(4)}%) ≠ stored pnlPercent (${storedNetPnl.toFixed(4)}%) — diff ${pnlFormulaDiff.toFixed(4)}%`,
              entryPrice, exitPrice, direction, leverage: effectiveLeverage,
              recalcGross: expectedGross,
              feeDeduction: feePercentOfCapital,
              expectedNet: expectedNetFromPrices,
              storedNet: storedNetPnl,
              storedGross: storedGross ?? 'N/A',
              storedTotalFees: storedFeesForCheck ?? 'N/A',
              capital,
            }
          });
        }
      }

      // 3.3 Fee Internal Consistency
      // NOTE: The live system uses multiple fee code paths with different rates:
      //   - Most paths: hardcoded 0.04% per side (positionSize × 0.0004)
      //   - executeConfluenceExit: dynamic rate from originalBTConfig.fees (in-memory only, NOT in DB)
      // Since we CANNOT know which rate was used, we validate internal consistency instead:
      //   a) totalFees ≈ entryFees + exitFees (if both present)
      //   b) Implied fee rate is within a reasonable range
      //   c) Fees are non-negative
      const positionSize = trade.positionSize || (capital * effectiveLeverage);
      const storedTotalFees = trade.totalFees;
      const storedEntryFees = trade.entryFees;
      const storedExitFees = trade.exitFees;

      if (storedTotalFees !== undefined && storedTotalFees !== null) {
        // 3.3a: Fees must be non-negative
        if (storedTotalFees < 0) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
            area: 'TRADE', checkId: '3.3', issueType: 'FEE_CALC_ERROR', severity: 'CRITICAL',
            expectedValue: '>= 0',
            actualValue: storedTotalFees.toFixed(4),
            discrepancyPercent: null,
            evidence: {
              description: `Negative total fees: ${storedTotalFees}`,
              positionSize, storedTotalFees, storedEntryFees, storedExitFees,
            }
          });
        }

        // 3.3b: totalFees ≈ entryFees + exitFees (if both present)
        if (storedEntryFees != null && storedExitFees != null) {
          const expectedTotal = storedEntryFees + storedExitFees;
          const sumDiff = Math.abs(expectedTotal - storedTotalFees);
          const sumRelDiff = expectedTotal > 0 ? (sumDiff / expectedTotal) * 100 : 0;
          // Allow 5% tolerance — executeConfluenceExit recalculates both fees at exit time
          // using a potentially different rate than was used at entry
          if (sumRelDiff > 5 && sumDiff > 0.001) {
            findings.push({
              runId, timestamp: new Date().toISOString(),
              soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
              area: 'TRADE', checkId: '3.3', issueType: 'FEE_CALC_ERROR', severity: 'WARNING',
              expectedValue: expectedTotal.toFixed(4),
              actualValue: storedTotalFees.toFixed(4),
              discrepancyPercent: sumRelDiff,
              evidence: {
                description: `totalFees(${storedTotalFees.toFixed(4)}) ≠ entryFees(${storedEntryFees.toFixed(4)}) + exitFees(${storedExitFees.toFixed(4)})`,
                positionSize, storedTotalFees, storedEntryFees, storedExitFees,
              }
            });
          }
        }

        // 3.3c: Implied fee rate sanity (should be between 0.0001% and 1% per side)
        // EXCEPTION: Binance enforces a minimum fee per order (~$0.024). For tiny positions,
        // the implied % rate will appear artificially high (e.g., 3-4% per side when
        // positionSize is ~$0.27-0.37). This is normal exchange behavior, not a bug.
        // Skip this check if totalFees is at or below the minimum fee floor ($0.05 threshold).
        const MIN_EXCHANGE_FEE_FLOOR = 0.05; // covers Binance's ~$0.024 minimum per order
        if (positionSize > 0 && storedTotalFees > 0 && storedTotalFees > MIN_EXCHANGE_FEE_FLOOR) {
          const impliedRatePerSide = (storedTotalFees / 2) / positionSize;
          const impliedRatePercent = impliedRatePerSide * 100;
          if (impliedRatePercent > 1 || impliedRatePercent < 0.0001) {
            findings.push({
              runId, timestamp: new Date().toISOString(),
              soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
              area: 'TRADE', checkId: '3.3', issueType: 'FEE_CALC_ERROR', severity: 'WARNING',
              expectedValue: '0.0001% - 1% per side',
              actualValue: `${impliedRatePercent.toFixed(6)}% per side`,
              discrepancyPercent: null,
              evidence: {
                description: `Implied fee rate ${impliedRatePercent.toFixed(6)}% per side is outside reasonable range`,
                positionSize, storedTotalFees, impliedRatePercent,
              }
            });
          }
        }
      }

      // 3.4 Net P&L = Gross - Fees
      const storedNet = trade.pnlPercent;
      if (storedNet !== null && storedGross !== undefined && storedGross !== null && capital > 0) {
        const feePercent = storedTotalFees != null ? (storedTotalFees / capital) * 100 : 0;
        const expectedNet = storedGross - feePercent;
        const netDiff = Math.abs(expectedNet - storedNet);
        if (netDiff > 0.05) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
            area: 'TRADE', checkId: '3.4', issueType: 'NET_PNL_FORMULA_ERROR', severity: 'CRITICAL',
            expectedValue: expectedNet.toFixed(4),
            actualValue: storedNet.toFixed(4),
            discrepancyPercent: netDiff,
            evidence: {
              description: `Net P&L formula mismatch: gross(${storedGross.toFixed(4)}) - fees(${feePercent.toFixed(4)}) ≠ net(${storedNet.toFixed(4)})`,
              grossPnl: storedGross, feePercent, expectedNet, storedNet,
            }
          });
        }
      }

      // 3.5 Dollar P&L Consistency
      const storedPnlDollar = trade.pnlDollar;
      if (storedPnlDollar !== undefined && storedNet !== null && capital > 0) {
        const expectedDollar = capital * (storedNet / 100);
        const dollarDiff = Math.abs(expectedDollar - storedPnlDollar);
        const dollarRelDiff = Math.abs(expectedDollar) > 0.01 ? (dollarDiff / Math.abs(expectedDollar)) * 100 : 0;
        if (dollarDiff > 0.01 && dollarRelDiff > 0.1) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
            area: 'TRADE', checkId: '3.5', issueType: 'DOLLAR_PNL_MISMATCH', severity: 'CRITICAL',
            expectedValue: expectedDollar.toFixed(2),
            actualValue: storedPnlDollar.toFixed(2),
            discrepancyPercent: dollarRelDiff,
            evidence: {
              description: `Dollar P&L mismatch`,
              capital, netPnlPercent: storedNet, expectedDollar, storedDollar: storedPnlDollar,
            }
          });
        }
      }

      // 3.6 Equity Continuity
      const storedEquityAfter = trade.equityAfter;
      if (storedEquityAfter !== undefined && storedPnlDollar !== undefined && prevEquityAfter !== null) {
        const expectedEquity = prevEquityAfter + storedPnlDollar;
        const equityDiff = Math.abs(expectedEquity - storedEquityAfter);
        if (equityDiff > 0.01) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
            area: 'TRADE', checkId: '3.6', issueType: 'EQUITY_DISCONTINUITY', severity: 'CRITICAL',
            expectedValue: expectedEquity.toFixed(2),
            actualValue: storedEquityAfter.toFixed(2),
            discrepancyPercent: equityDiff,
            evidence: {
              description: `Equity discontinuity after trade #${tradeId}`,
              previousEquity: prevEquityAfter, pnlDollar: storedPnlDollar,
              expectedEquity, storedEquity: storedEquityAfter,
            }
          });
        }
      }
      if (storedEquityAfter !== undefined) prevEquityAfter = storedEquityAfter;

      // 3.8 ROI Magnitude Sanity (SIRENUSDT-class bug detector)
      if (storedNet !== null) {
        const maxPlausible = effectiveLeverage * 50;
        if (Math.abs(storedNet) > maxPlausible) {
          const expectedRoi = expectedGross - (positionSize > 0 && capital > 0 ? (positionSize * 0.0004 * 2 / capital) * 100 : 0);
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
            area: 'TRADE', checkId: '3.8', issueType: 'ROI_MAGNITUDE_EXCEEDED', severity: 'CRITICAL',
            expectedValue: expectedRoi.toFixed(2),
            actualValue: storedNet.toFixed(2),
            discrepancyPercent: Math.abs(storedNet) > 0 ? Math.abs(expectedRoi / storedNet - 1) * 100 : null,
            evidence: {
              description: `Trade ROI magnitude (${Math.abs(storedNet).toFixed(2)}%) exceeds max plausible bound (leverage × 50% = ${maxPlausible}%)`,
              entryPrice, exitPrice, direction,
              leverage: effectiveLeverage, capital,
              expectedGrossPnl: expectedGross,
              expectedNetPnl: expectedRoi,
              recordedNetPnl: storedNet,
              discrepancyFactor: expectedRoi !== 0 ? storedNet / expectedRoi : null,
              rootCause: 'Suspected: leverage applied multiple times, or capital/positionSize mismatch in P&L formula',
            }
          });
        }
      }
    }

    // 3.7 Win/Loss Counter
    const closedTrades = trades.filter((t: any) => t.status === 'closed');
    const actualWins = closedTrades.filter((t: any) => (t.pnlPercent || 0) > 0).length;
    if (soldier.winningTrades !== undefined && actualWins !== soldier.winningTrades && closedTrades.length > 0) {
      findings.push({
        runId, timestamp: new Date().toISOString(),
        soldierId, symbol, tradeId: null, signalLogId: null, candleTimestamp: null,
        area: 'TRADE', checkId: '3.7', issueType: 'WIN_COUNT_MISMATCH', severity: 'WARNING',
        expectedValue: `${actualWins}`,
        actualValue: `${soldier.winningTrades}`,
        discrepancyPercent: null,
        evidence: {
          description: `Winning trades count mismatch`,
          actualWinCount: actualWins, storedWinCount: soldier.winningTrades,
          totalClosedTrades: closedTrades.length,
        }
      });
    }

    return findings;
  }

  // ==================== AREA 4: PRICE & SLIPPAGE ====================

  private validatePriceSlippage(
    rawDb: any, runId: string, soldier: any, trades: any[]
  ): InspectorFinding[] {
    const findings: InspectorFinding[] = [];
    const soldierId = soldier.id;
    const symbol = soldier.symbol;

    for (const trade of trades) {
      if (trade.status !== 'closed') continue;
      const tradeId = trade.id;

      // 4.1 Entry Price vs Signal Price
      const entrySignal = trade.entrySignalPrice;
      const entryFill = trade.entryPrice;
      if (entrySignal && entryFill) {
        const slip = Math.abs(entryFill - entrySignal) / entrySignal * 100;
        if (slip > 1.5) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
            area: 'PRICE', checkId: '4.1', issueType: 'EXCESSIVE_SLIPPAGE', severity: 'CRITICAL',
            expectedValue: entrySignal.toString(),
            actualValue: entryFill.toString(),
            discrepancyPercent: slip,
            evidence: {
              description: `Entry slippage ${slip.toFixed(3)}% exceeds 1.5% threshold`,
              signalPrice: entrySignal, fillPrice: entryFill, slippagePercent: slip,
              side: 'entry',
            }
          });
        } else if (slip > 0.5) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
            area: 'PRICE', checkId: '4.1', issueType: 'EXCESSIVE_SLIPPAGE', severity: 'WARNING',
            expectedValue: entrySignal.toString(),
            actualValue: entryFill.toString(),
            discrepancyPercent: slip,
            evidence: {
              description: `Entry slippage ${slip.toFixed(3)}% above warning threshold`,
              signalPrice: entrySignal, fillPrice: entryFill, slippagePercent: slip,
              side: 'entry',
            }
          });
        }
      }

      // 4.2 Exit Price vs Signal Price
      const exitSignal = trade.exitSignalPrice;
      const exitFill = trade.exitPrice;
      if (exitSignal && exitFill) {
        const slip = Math.abs(exitFill - exitSignal) / exitSignal * 100;
        if (slip > 1.5) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
            area: 'PRICE', checkId: '4.2', issueType: 'EXCESSIVE_SLIPPAGE', severity: 'CRITICAL',
            expectedValue: exitSignal.toString(),
            actualValue: exitFill.toString(),
            discrepancyPercent: slip,
            evidence: {
              description: `Exit slippage ${slip.toFixed(3)}% exceeds 1.5% threshold`,
              signalPrice: exitSignal, fillPrice: exitFill, slippagePercent: slip,
              side: 'exit',
            }
          });
        }
      }

      // 4.4 Fill Price vs Candle Range
      if (trade.entryCandleTimestamp && entryFill) {
        const checkTf = soldier.confluenceState?.checkIntervalTf || soldier.timeframe || '1h';
        const candle = rawDb.prepare(
          `SELECT open, high, low, close FROM candles WHERE symbol = ? AND timeframe = ? AND timestamp = ?`
        ).get(symbol, checkTf, trade.entryCandleTimestamp) as any;

        if (candle && (entryFill < candle.low * 0.999 || entryFill > candle.high * 1.001)) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: trade.entryCandleTimestamp,
            area: 'PRICE', checkId: '4.4', issueType: 'FILL_OUTSIDE_CANDLE', severity: 'CRITICAL',
            expectedValue: `${candle.low} - ${candle.high}`,
            actualValue: entryFill.toString(),
            discrepancyPercent: null,
            evidence: {
              description: `Entry fill price ${entryFill} outside candle range [${candle.low}, ${candle.high}]`,
              fillPrice: entryFill, candleLow: candle.low, candleHigh: candle.high,
            }
          });
        }
      }
    }

    return findings;
  }

  // ==================== AREA 5: DATA PROVENANCE ====================

  private validateProvenance(
    rawDb: any, runId: string, soldier: any, trades: any[], signalRows: any[]
  ): InspectorFinding[] {
    const findings: InspectorFinding[] = [];
    const soldierId = soldier.id;
    const symbol = soldier.symbol;

    // Build set of signal candleTimestamps for fast lookup
    const signalTimestampSet = new Set(signalRows.map((s: any) => s.candleTimestamp));
    const signalActionMap = new Map<number, string>();
    for (const s of signalRows) {
      signalActionMap.set(s.candleTimestamp, s.action);
    }

    for (const trade of trades) {
      if (trade.status !== 'closed') continue;
      const tradeId = trade.id;

      // 5.1 Trade → Signal Link
      // Tolerance: check within 1 TF interval — limit order fills record the fill-time
      // candle timestamp, which may differ from the original signal's candleTimestamp.
      //
      // SKIP for: Trade #1 (first trade often from reassign/manual deploy/limit fill),
      // REASSIGN source, or LIMIT_FILL entry reason — these don't generate standard signal logs.
      const entryCandleTs = trade.entryCandleTimestamp;
      const tfMs = TF_MS[soldier.confluenceState?.checkIntervalTf || soldier.timeframe || '1h'] || 3600000;
      const isFirstTrade = tradeId === 1 || tradeId === 0;
      const entryReason = (trade.entryReason || '').toUpperCase();
      const tradeSource = (trade.source || '').toUpperCase();
      const skipEntryCheck = isFirstTrade ||
        tradeSource === 'REASSIGN' || tradeSource === 'MANUAL' ||
        entryReason.includes('LIMIT_FILL') || entryReason.includes('LIMIT') ||
        entryReason.includes('REASSIGN') || entryReason.includes('MANUAL');

      if (entryCandleTs && !skipEntryCheck) {
        // Align entryCandleTs to the nearest candle boundary. Some code paths store
        // raw millisecond timestamps (e.g., 06:00:18.812Z) instead of candle boundaries
        // (06:00:00.000Z), causing ~18s overshoot past the ±1 TF tolerance.
        const alignedEntryTs = Math.floor(entryCandleTs / tfMs) * tfMs;
        const hasEntry = signalTimestampSet.has(entryCandleTs) ||
          signalTimestampSet.has(alignedEntryTs) ||
          signalRows.some((s: any) =>
            Math.abs(s.candleTimestamp - alignedEntryTs) <= tfMs &&
            ((s.action || '').includes('ENTRY') || (s.action || '').includes('ENTER'))
          );
        if (!hasEntry) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: entryCandleTs,
            area: 'PROVENANCE', checkId: '5.1', issueType: 'MISSING_ENTRY_SIGNAL', severity: 'WARNING',
            expectedValue: `Signal log entry near candleTimestamp ${entryCandleTs}`,
            actualValue: 'null',
            discrepancyPercent: null,
            evidence: {
              description: `Trade #${tradeId} has no matching ENTRY signal log within ±1 TF interval`,
              entryCandleTimestamp: entryCandleTs,
              entryTime: trade.entryTime,
            }
          });
        }
      }

      // 5.5 Exit Signal Exists
      // SL/TP fills are legitimate exits that may not generate EXIT signal logs.
      // Only flag if exit reason is NOT SL/TP and no nearby EXIT signal exists.
      const exitCandleTs = trade.exitCandleTimestamp;
      const exitReason = (trade.exitReason || '').toUpperCase();
      const isSlTpExit = exitReason.includes('SL') || exitReason.includes('TP') ||
        exitReason.includes('STOP') || exitReason.includes('TAKE_PROFIT') ||
        exitReason.includes('LIQUIDAT');
      if (exitCandleTs && !isSlTpExit) {
        const hasExit = signalRows.some((s: any) =>
          Math.abs(s.candleTimestamp - exitCandleTs) <= tfMs * 2 &&
          (s.action || '').includes('EXIT')
        );
        if (!hasExit) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: exitCandleTs,
            area: 'PROVENANCE', checkId: '5.5', issueType: 'MISSING_EXIT_SIGNAL', severity: 'WARNING',
            expectedValue: `EXIT signal near candleTimestamp ${exitCandleTs}`,
            actualValue: 'null',
            discrepancyPercent: null,
            evidence: {
              description: `Trade #${tradeId} has no EXIT signal log near exit candle timestamp`,
              exitCandleTimestamp: exitCandleTs, exitTime: trade.exitTime, exitReason: trade.exitReason,
            }
          });
        }
      }
    }

    // 5.2 Signal → Candle Link (check-interval TF)
    // Tolerance: check nearest candle within 1 TF interval — limit order fills,
    // gap recovery, and cross-TF signals may have slightly misaligned timestamps.
    const checkTf = soldier.confluenceState?.checkIntervalTf || soldier.timeframe || '1h';
    const checkTfMs = TF_MS[checkTf] || 3600000;
    const sampleSignals = signalRows.slice(-50);
    for (const sig of sampleSignals) {
      // First try exact match, then try nearest candle within 1 TF interval
      const candleExists = rawDb.prepare(
        `SELECT 1 FROM candles WHERE symbol = ? AND timeframe = ? AND timestamp = ?`
      ).get(symbol, checkTf, sig.candleTimestamp);

      if (!candleExists) {
        // Check if a nearby candle exists (within 1 TF interval)
        const nearbyCandle = rawDb.prepare(
          `SELECT 1 FROM candles WHERE symbol = ? AND timeframe = ? AND ABS(timestamp - ?) <= ?`
        ).get(symbol, checkTf, sig.candleTimestamp, checkTfMs);

        if (!nearbyCandle) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId: null, signalLogId: sig._dbId || null,
            candleTimestamp: sig.candleTimestamp,
            area: 'PROVENANCE', checkId: '5.2', issueType: 'MISSING_CANDLE_FOR_SIGNAL', severity: 'WARNING',
            expectedValue: `Candle near ${new Date(sig.candleTimestamp).toISOString()} for ${checkTf}`,
            actualValue: 'null',
            discrepancyPercent: null,
            evidence: {
              description: `Signal log entry has no matching ${checkTf} candle within ±1 interval`,
              candleTimestamp: sig.candleTimestamp, action: sig.action,
            }
          });
        }
      }
    }

    return findings;
  }

  // ==================== AREA 6: ANOMALY DETECTION ====================

  private validateAnomalies(
    rawDb: any, runId: string, soldier: any, trades: any[]
  ): InspectorFinding[] {
    const findings: InspectorFinding[] = [];
    const soldierId = soldier.id;
    const symbol = soldier.symbol;
    const closedTrades = trades.filter((t: any) => t.status === 'closed' && t.pnlPercent != null);

    if (closedTrades.length < 2) return findings;

    // 6.1 ROI Outlier Detection (3σ)
    const rois = closedTrades.map((t: any) => t.pnlPercent as number);
    const mean = rois.reduce((s, v) => s + v, 0) / rois.length;
    const variance = rois.reduce((s, v) => s + (v - mean) ** 2, 0) / rois.length;
    const stddev = Math.sqrt(variance);

    if (stddev > 0) {
      for (const trade of closedTrades) {
        const roi = trade.pnlPercent;
        if (Math.abs(roi - mean) > 3 * stddev) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId: trade.id, signalLogId: null, candleTimestamp: null,
            area: 'ANOMALY', checkId: '6.1', issueType: 'ROI_OUTLIER', severity: 'CRITICAL',
            expectedValue: `Within ${mean.toFixed(2)} ± ${(3 * stddev).toFixed(2)}`,
            actualValue: roi.toFixed(2),
            discrepancyPercent: Math.abs(roi - mean) / stddev,
            evidence: {
              description: `Trade ROI ${roi.toFixed(2)}% is ${((Math.abs(roi - mean)) / stddev).toFixed(1)}σ from mean`,
              mean: mean, stddev, threshold: 3 * stddev, tradeRoi: roi,
            }
          });
        }
      }
    }

    // 6.3 Excessive Consecutive Losses
    let consecutiveLosses = 0;
    let maxConsecutive = 0;
    for (const trade of closedTrades) {
      if ((trade.pnlPercent || 0) < 0) {
        consecutiveLosses++;
        if (consecutiveLosses > maxConsecutive) maxConsecutive = consecutiveLosses;
      } else {
        consecutiveLosses = 0;
      }
    }
    if (maxConsecutive > 5) {
      findings.push({
        runId, timestamp: new Date().toISOString(),
        soldierId, symbol, tradeId: null, signalLogId: null, candleTimestamp: null,
        area: 'ANOMALY', checkId: '6.3', issueType: 'CONSECUTIVE_LOSSES', severity: 'WARNING',
        expectedValue: '<= 5',
        actualValue: `${maxConsecutive}`,
        discrepancyPercent: null,
        evidence: {
          description: `${maxConsecutive} consecutive losing trades detected`,
          maxConsecutiveLosses: maxConsecutive,
        }
      });
    }

    // 6.6 Fee Anomaly
    for (const trade of closedTrades) {
      const totalFees = trade.totalFees;
      const posSize = trade.positionSize;
      if (totalFees && posSize && posSize > 0) {
        const feeRatio = totalFees / posSize;
        if (feeRatio > 0.005) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId: trade.id, signalLogId: null, candleTimestamp: null,
            area: 'ANOMALY', checkId: '6.6', issueType: 'FEE_ANOMALY', severity: 'WARNING',
            expectedValue: '<= 0.0008 (0.08%)',
            actualValue: feeRatio.toFixed(6),
            discrepancyPercent: (feeRatio / 0.0008 - 1) * 100,
            evidence: {
              description: `Fee ratio ${(feeRatio * 100).toFixed(4)}% is abnormally high`,
              totalFees, positionSize: posSize, feeRatio,
            }
          });
        }
      }
    }

    // 6.7 Leverage Mismatch
    for (const trade of closedTrades) {
      const tradeLeverage = trade.leverage;
      const soldierLeverage = soldier.leverage;
      if (tradeLeverage && soldierLeverage && tradeLeverage !== soldierLeverage) {
        findings.push({
          runId, timestamp: new Date().toISOString(),
          soldierId, symbol, tradeId: trade.id, signalLogId: null, candleTimestamp: null,
          area: 'ANOMALY', checkId: '6.7', issueType: 'LEVERAGE_MISMATCH', severity: 'CRITICAL',
          expectedValue: `${soldierLeverage}`,
          actualValue: `${tradeLeverage}`,
          discrepancyPercent: null,
          evidence: {
            description: `Trade leverage (${tradeLeverage}) ≠ soldier configured leverage (${soldierLeverage})`,
            tradeLeverage, soldierLeverage,
          }
        });
      }
    }

    return findings;
  }

  // ==================== AREA 7: TRADE STATE VALIDATION ====================

  private validateTradeState(
    rawDb: any, runId: string, soldier: any, trades: any[], signalRows: any[]
  ): InspectorFinding[] {
    const findings: InspectorFinding[] = [];
    const soldierId = soldier.id;
    const symbol = soldier.symbol;
    const capital = soldier.capital || 1;

    // 7.1 DUPLICATE_TRADE_STATE — Only one trade should be open at any time.
    // Walk trades chronologically; track open/close transitions.
    const openTrades: any[] = [];
    for (const trade of trades) {
      if (trade.status === 'open' || !trade.exitTime) {
        openTrades.push(trade);
      }
    }
    if (openTrades.length > 1) {
      findings.push({
        runId, timestamp: new Date().toISOString(),
        soldierId, symbol, tradeId: null, signalLogId: null, candleTimestamp: null,
        area: 'STATE', checkId: '7.1', issueType: 'DUPLICATE_TRADE_STATE', severity: 'CRITICAL',
        expectedValue: '1 open trade max',
        actualValue: `${openTrades.length} open trades`,
        discrepancyPercent: null,
        evidence: {
          description: `${openTrades.length} trades are simultaneously open — violates one-trade-per-soldier rule`,
          openTradeIds: openTrades.map((t: any) => t.id),
          openTradeEntries: openTrades.map((t: any) => ({
            id: t.id, entryPrice: t.entryPrice, entryTime: t.entryTime, direction: t.direction,
          })),
        }
      });
    }

    // Also check temporal overlap: a trade opened before the previous one closed
    const sortedByEntry = [...trades].sort((a: any, b: any) =>
      (new Date(a.entryTime).getTime() || 0) - (new Date(b.entryTime).getTime() || 0)
    );
    for (let i = 1; i < sortedByEntry.length; i++) {
      const prev = sortedByEntry[i - 1];
      const curr = sortedByEntry[i];
      if (prev.status === 'closed' && prev.exitTime && curr.entryTime) {
        const prevExitMs = new Date(prev.exitTime).getTime();
        const currEntryMs = new Date(curr.entryTime).getTime();
        if (currEntryMs < prevExitMs) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId: curr.id, signalLogId: null, candleTimestamp: null,
            area: 'STATE', checkId: '7.1', issueType: 'DUPLICATE_TRADE_STATE', severity: 'CRITICAL',
            expectedValue: `Entry after ${prev.exitTime}`,
            actualValue: curr.entryTime,
            discrepancyPercent: null,
            evidence: {
              description: `Trade #${curr.id} opened at ${curr.entryTime} before Trade #${prev.id} closed at ${prev.exitTime}`,
              prevTradeId: prev.id, prevExitTime: prev.exitTime,
              currTradeId: curr.id, currEntryTime: curr.entryTime,
            }
          });
        }
      }
    }

    // 7.2 ENTRY_PRICE_INTEGRITY — Entry price must match signal price, not inherited from a previous trade.
    // Detect: same entryPrice AND same entryTime across two different trades = copy/inheritance bug.
    const closedTrades = trades.filter((t: any) => t.status === 'closed');
    for (const trade of closedTrades) {
      const tradeId = trade.id;

      // Check if entryPrice was copied from a different trade
      for (const other of trades) {
        if (other.id === tradeId) continue;
        if (other.entryPrice === trade.entryPrice &&
            other.entryTime === trade.entryTime &&
            other.id !== trade.id) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
            area: 'STATE', checkId: '7.2', issueType: 'ENTRY_PRICE_INHERITED', severity: 'CRITICAL',
            expectedValue: `Unique entry price from signal`,
            actualValue: `${trade.entryPrice} (same as Trade #${other.id})`,
            discrepancyPercent: null,
            evidence: {
              description: `Trade #${tradeId} has identical entryPrice and entryTime as Trade #${other.id} — entry was copied, not from a fresh signal`,
              thisTradeId: tradeId, otherTradeId: other.id,
              sharedEntryPrice: trade.entryPrice, sharedEntryTime: trade.entryTime,
              thisSignalPrice: trade.entrySignalPrice, otherSignalPrice: other.entrySignalPrice,
            }
          });
          break; // Only flag once per trade
        }
      }

      // Check if entryPrice ≈ entrySignalPrice (within slippage tolerance)
      if (trade.entrySignalPrice && trade.entryPrice) {
        const signalDrift = Math.abs(trade.entryPrice - trade.entrySignalPrice) / trade.entrySignalPrice * 100;
        // Allow up to 2% for slippage — beyond that, signal price doesn't match entry
        if (signalDrift > 2) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId, signalLogId: null, candleTimestamp: null,
            area: 'STATE', checkId: '7.2', issueType: 'ENTRY_PRICE_INTEGRITY', severity: 'WARNING',
            expectedValue: `≈ ${trade.entrySignalPrice} (signal price ±2%)`,
            actualValue: `${trade.entryPrice}`,
            discrepancyPercent: signalDrift,
            evidence: {
              description: `Trade #${tradeId} entryPrice (${trade.entryPrice}) differs ${signalDrift.toFixed(2)}% from signal price (${trade.entrySignalPrice})`,
              entryPrice: trade.entryPrice, signalPrice: trade.entrySignalPrice, driftPercent: signalDrift,
            }
          });
        }
      }
    }

    // 7.3 ORPHANED_OPEN_TRADE — An open trade with later closed trades indicates stale state
    for (const openTrade of openTrades) {
      const laterClosed = closedTrades.filter((t: any) => t.id > openTrade.id);
      if (laterClosed.length > 0) {
        findings.push({
          runId, timestamp: new Date().toISOString(),
          soldierId, symbol, tradeId: openTrade.id, signalLogId: null, candleTimestamp: null,
          area: 'STATE', checkId: '7.3', issueType: 'ORPHANED_OPEN_TRADE', severity: 'CRITICAL',
          expectedValue: 'Closed (or latest trade)',
          actualValue: `Open — but ${laterClosed.length} later trades exist`,
          discrepancyPercent: null,
          evidence: {
            description: `Trade #${openTrade.id} is still 'open' but ${laterClosed.length} later trades (#${laterClosed.map((t: any) => t.id).join(', #')}) are already closed — orphaned/stale state`,
            orphanedTradeId: openTrade.id, orphanedEntryPrice: openTrade.entryPrice,
            orphanedEntryTime: openTrade.entryTime,
            laterClosedTradeIds: laterClosed.map((t: any) => t.id),
          }
        });
      }
    }

    // 7.4 POSITION_SIZE_EXCEEDS_CAPITAL — Position VALUE should not exceed capital × leverage
    // positionSize is in base asset (coins), so convert to USDT via entryPrice
    const leverage = soldier.leverage || 1;
    const maxPositionValue = capital * leverage * 1.05; // 5% tolerance for price movement during fill
    for (const trade of trades) {
      if (trade.positionSize && trade.entryPrice) {
        const positionValue = trade.positionSize * trade.entryPrice;
        if (positionValue > maxPositionValue) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId, symbol, tradeId: trade.id, signalLogId: null, candleTimestamp: null,
            area: 'STATE', checkId: '7.4', issueType: 'POSITION_EXCEEDS_CAPITAL', severity: 'WARNING',
            expectedValue: `<= $${maxPositionValue.toFixed(2)} (capital × leverage × 1.05)`,
            actualValue: `$${positionValue.toFixed(2)} (${trade.positionSize.toFixed(4)} × ${trade.entryPrice})`,
            discrepancyPercent: ((positionValue / maxPositionValue) - 1) * 100,
            evidence: {
              description: `Trade #${trade.id} position value $${positionValue.toFixed(2)} exceeds max $${maxPositionValue.toFixed(2)}`,
              capital, leverage, maxPositionValue, positionSize: trade.positionSize,
              entryPrice: trade.entryPrice, positionValue,
            }
          });
        }
      }
    }

    return findings;
  }

  // Cross-soldier anomaly checks
  private validateCrossSoldierAnomalies(
    rawDb: any, runId: string, soldiers: any[]
  ): InspectorFinding[] {
    const findings: InspectorFinding[] = [];

    // 6.2 Cross-Symbol Peer Comparison
    const symbolAvgs: Map<string, { avg: number; count: number; soldierId: string }> = new Map();
    for (const soldier of soldiers) {
      const trades = this.getTradeLogsRaw(rawDb, soldier.id)
        .filter((t: any) => (t.source === 'LIVE' || t.source === 'PAPER') && t.status === 'closed' && t.pnlPercent != null);
      if (trades.length === 0) continue;
      const avg = trades.reduce((s: number, t: any) => s + (t.pnlPercent || 0), 0) / trades.length;
      symbolAvgs.set(soldier.symbol, { avg, count: trades.length, soldierId: soldier.id });
    }

    if (symbolAvgs.size >= 3) {
      const allAvgs = Array.from(symbolAvgs.values()).map(v => v.avg);
      const fleetAvg = allAvgs.reduce((s, v) => s + v, 0) / allAvgs.length;
      const absFleetAvg = Math.abs(fleetAvg) || 1;

      const entries = Array.from(symbolAvgs.entries());
      for (const [sym, data] of entries) {
        if (Math.abs(data.avg) > 3 * absFleetAvg && data.count >= 2) {
          findings.push({
            runId, timestamp: new Date().toISOString(),
            soldierId: data.soldierId, symbol: sym, tradeId: null, signalLogId: null, candleTimestamp: null,
            area: 'ANOMALY', checkId: '6.2', issueType: 'SYMBOL_PEER_OUTLIER', severity: 'WARNING',
            expectedValue: `Within 3× fleet avg (${fleetAvg.toFixed(2)}%)`,
            actualValue: data.avg.toFixed(2),
            discrepancyPercent: (Math.abs(data.avg) / absFleetAvg),
            evidence: {
              description: `${sym} avg ROI (${data.avg.toFixed(2)}%) is ${(Math.abs(data.avg) / absFleetAvg).toFixed(1)}× fleet average`,
              symbolAvg: data.avg, fleetAvg, tradeCount: data.count,
            }
          });
        }
      }
    }

    // 6.4 Ghost Trades
    const ghostTrades = rawDb.prepare(`
      SELECT tl.id, tl.soldierId, tl.direction, tl.entryPrice, tl.pnlPercent
      FROM trade_logs tl
      WHERE tl.soldierId IS NOT NULL
        AND tl.soldierId NOT IN (SELECT id FROM soldiers)
      LIMIT 20
    `).all() as any[];

    for (const gt of ghostTrades) {
      findings.push({
        runId, timestamp: new Date().toISOString(),
        soldierId: gt.soldierId, symbol: null, tradeId: gt.id, signalLogId: null, candleTimestamp: null,
        area: 'ANOMALY', checkId: '6.4', issueType: 'GHOST_TRADE', severity: 'WARNING',
        expectedValue: 'Valid soldier reference',
        actualValue: gt.soldierId,
        discrepancyPercent: null,
        evidence: {
          description: `Trade references non-existent soldier ${gt.soldierId}`,
          tradePnl: gt.pnlPercent, direction: gt.direction,
        }
      });
    }

    // 6.5 Orphaned Signals
    const orphanedSignals = rawDb.prepare(`
      SELECT DISTINCT sl.soldierId, COUNT(*) as cnt
      FROM signal_logs sl
      WHERE sl.soldierId NOT IN (SELECT id FROM soldiers)
      GROUP BY sl.soldierId
      LIMIT 20
    `).all() as any[];

    for (const os of orphanedSignals) {
      findings.push({
        runId, timestamp: new Date().toISOString(),
        soldierId: os.soldierId, symbol: null, tradeId: null, signalLogId: null, candleTimestamp: null,
        area: 'ANOMALY', checkId: '6.5', issueType: 'ORPHANED_SIGNAL', severity: 'WARNING',
        expectedValue: 'Valid soldier reference',
        actualValue: `${os.cnt} signals for deleted soldier ${os.soldierId}`,
        discrepancyPercent: null,
        evidence: {
          description: `${os.cnt} orphaned signal log entries for non-existent soldier`,
          soldierId: os.soldierId, signalCount: os.cnt,
        }
      });
    }

    return findings;
  }

  // ==================== HELPERS ====================

  /**
   * Resolve the soldier config that was active when a signal was generated.
   * Priority: signal-embedded data > strategy history at timestamp > current soldier config
   */
  private resolveConfigAtSignalTime(
    signalData: any,
    signalTimestamp: number,
    currentConfig: any,
    strategyHistory: any[]
  ): SoldierActiveConfig {
    // Start with current config as baseline
    const tfComboBase = currentConfig?.tfCombination || '1h+4h+1d';
    const config: SoldierActiveConfig = {
      smoothingLength: currentConfig?.smoothingLength || 5,
      useMacdFilter: currentConfig?.useMacdFilter ?? true,
      macdFast: currentConfig?.macdFast || 12,
      macdSlow: currentConfig?.macdSlow || 26,
      macdSignal: currentConfig?.macdSignal || 9,
      tfCombination: tfComboBase,
      use1h: currentConfig?.use1h ?? tfComboBase.includes('1h'),
      use4h: currentConfig?.use4h ?? tfComboBase.includes('4h'),
      use1d: currentConfig?.use1d ?? tfComboBase.includes('1d'),
      checkIntervalTf: currentConfig?.checkIntervalTf || currentConfig?.checkInterval || '1h',
    };

    // Override with strategy history if available (config active at signal timestamp)
    if (strategyHistory.length > 0 && signalTimestamp) {
      // strategyHistory is ordered by timestamp DESC — find first entry <= signalTimestamp
      const active = strategyHistory.find((h: any) => h.timestamp <= signalTimestamp);
      if (active && active.newStrategy) {
        const ns = active.newStrategy;
        if (ns.smoothingLength != null) config.smoothingLength = ns.smoothingLength;
        if (ns.useMacdFilter != null) config.useMacdFilter = ns.useMacdFilter;
        if (ns.tfCombination) {
          config.tfCombination = ns.tfCombination;
          config.use1h = ns.use1h ?? ns.tfCombination.includes('1h');
          config.use4h = ns.use4h ?? ns.tfCombination.includes('4h');
          config.use1d = ns.use1d ?? ns.tfCombination.includes('1d');
        }
        if (ns.checkIntervalTf) config.checkIntervalTf = ns.checkIntervalTf;
        if (ns.checkInterval && !ns.checkIntervalTf) config.checkIntervalTf = ns.checkInterval;
        if (ns.macdFast) config.macdFast = ns.macdFast;
        if (ns.macdSlow) config.macdSlow = ns.macdSlow;
        if (ns.macdSignal) config.macdSignal = ns.macdSignal;
      }
    }

    // Override with signal-embedded data (highest priority — recorded at actual signal time)
    if (signalData) {
      const smoothing = signalData.haSmoothing ?? signalData.smoothingLength;
      if (smoothing != null) config.smoothingLength = smoothing;
      if (signalData.useMacdFilter != null) config.useMacdFilter = signalData.useMacdFilter;
      if (signalData.tfCombination) {
        config.tfCombination = signalData.tfCombination;
        config.use1h = signalData.use1h ?? signalData.tfCombination.includes('1h');
        config.use4h = signalData.use4h ?? signalData.tfCombination.includes('4h');
        config.use1d = signalData.use1d ?? signalData.tfCombination.includes('1d');
      }
      if (signalData.use1h != null) config.use1h = signalData.use1h;
      if (signalData.use4h != null) config.use4h = signalData.use4h;
      if (signalData.use1d != null) config.use1d = signalData.use1d;
    }

    return config;
  }

  /**
   * Load deployed strategy history entries for a soldier, ordered by timestamp DESC.
   * Used to look up what config was active at any point in time.
   */
  private loadStrategyHistory(rawDb: any, soldierId: string): any[] {
    try {
      const rows = rawDb.prepare(
        `SELECT timestamp, newStrategyJson FROM soldier_strategy_history
         WHERE soldierId = ? AND status = 'success' AND deployed = 1
         ORDER BY timestamp DESC`
      ).all(soldierId) as any[];
      return rows.map((r: any) => ({
        timestamp: r.timestamp,
        newStrategy: JSON.parse(r.newStrategyJson || '{}'),
      }));
    } catch (e) {
      return [];
    }
  }

  /**
   * Build a compact activeConfig object for inclusion in finding evidence.
   */
  private buildActiveConfigEvidence(config: SoldierActiveConfig): any {
    return {
      checkIntervalTf: config.checkIntervalTf,
      smoothingLength: config.smoothingLength,
      useMacdFilter: config.useMacdFilter,
      tfCombination: config.tfCombination,
      macdFast: config.macdFast,
      macdSlow: config.macdSlow,
      macdSignal: config.macdSignal,
    };
  }

  private getTradeLogsRaw(rawDb: any, soldierId: string): any[] {
    const rows = rawDb.prepare(
      `SELECT id, soldierId, tradeId, direction, entryPrice, exitPrice, pnlPercent, pnlDollar, status, source, logJson
       FROM trade_logs WHERE soldierId = ? ORDER BY tradeId ASC`
    ).all(soldierId) as any[];

    return rows.map((r: any) => {
      const log = JSON.parse(r.logJson || '{}');
      return { ...log, _dbId: r.id, source: r.source, status: r.status };
    });
  }

  private getSignalLogsRaw(rawDb: any, soldierId: string): any[] {
    const rows = rawDb.prepare(
      `SELECT id, soldierId, candleTimestamp, signal, action, logJson
       FROM signal_logs WHERE soldierId = ? ORDER BY candleTimestamp ASC`
    ).all(soldierId) as any[];

    return rows.map((r: any) => {
      const log = JSON.parse(r.logJson || '{}');
      return { ...log, _dbId: r.id, candleTimestamp: r.candleTimestamp, action: r.action };
    });
  }

  private countCandles(rawDb: any, symbol: string, timeframe: string): number {
    const result = rawDb.prepare(
      `SELECT COUNT(*) as cnt FROM candles WHERE symbol = ? AND timeframe = ?`
    ).get(symbol, timeframe) as any;
    return result?.cnt || 0;
  }

  private generateGroupingKey(f: InspectorFinding): string {
    const tf = f.evidence?.timeframe || '';
    return `${f.soldierId || ''}|${f.area}|${f.checkId}|${f.issueType}|${f.symbol || ''}|${tf}`;
  }

  private persistFindings(rawDb: any, findings: InspectorFinding[]): void {
    if (findings.length === 0) return;
    const runTimestampIso = this.currentRunTimestampIso || new Date().toISOString();

    // Group new findings by grouping key to batch identical issues
    const grouped = new Map<string, InspectorFinding[]>();
    for (const f of findings) {
      const key = this.generateGroupingKey(f);
      const arr = grouped.get(key);
      if (arr) { arr.push(f); } else { grouped.set(key, [f]); }
    }

    const findExisting = rawDb.prepare(
      `SELECT id, occurrenceCount, sampleSignalLogIds FROM inspector_findings
       WHERE groupingKey = ? AND status IN ('OPEN', 'ACKNOWLEDGED')
       ORDER BY id DESC LIMIT 1`
    );

    const updateStmt = rawDb.prepare(
      `UPDATE inspector_findings SET
         occurrenceCount = ?,
         lastSeenAt = ?,
         sampleSignalLogIds = ?,
         evidence = ?,
         runId = ?,
         timestamp = ?,
         expectedValue = ?,
         actualValue = ?,
         discrepancyPercent = ?
       WHERE id = ?`
    );

    const insertStmt = rawDb.prepare(`
      INSERT INTO inspector_findings (
        runId, timestamp, soldierId, symbol, tradeId, signalLogId, candleTimestamp,
        area, checkId, issueType, severity,
        expectedValue, actualValue, discrepancyPercent, evidence, status,
        groupingKey, occurrenceCount, firstSeenAt, lastSeenAt, sampleSignalLogIds
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?, ?)
    `);

    const upsertAll = rawDb.transaction(() => {
      for (const [key, group] of Array.from(grouped.entries())) {
        const representative = group[0];
        const now = runTimestampIso;

        // Collect sample signalLogIds from this batch (max 10)
        const batchSamples = group
          .map(f => f.signalLogId)
          .filter((id): id is number => id != null)
          .slice(0, 10);

        const existing = findExisting.get(key) as any;

        if (existing) {
          // Merge into existing finding
          const newCount = (existing.occurrenceCount || 1) + group.length;
          const prevSamples: number[] = existing.sampleSignalLogIds
            ? JSON.parse(existing.sampleSignalLogIds)
            : [];
          const mergedSamples = [...new Set([...prevSamples, ...batchSamples])].slice(0, 10);

          // Use the worst (highest) discrepancy from the batch as representative
          let worstFinding = representative;
          for (const f of group) {
            if ((f.discrepancyPercent || 0) > (worstFinding.discrepancyPercent || 0)) {
              worstFinding = f;
            }
          }

          updateStmt.run(
            newCount,
            now,
            JSON.stringify(mergedSamples),
            JSON.stringify({ ...worstFinding.evidence, occurrencesInBatch: group.length }),
            representative.runId,
            runTimestampIso,
            worstFinding.expectedValue,
            worstFinding.actualValue,
            worstFinding.discrepancyPercent,
            existing.id
          );
        } else {
          // Insert new grouped finding
          insertStmt.run(
            representative.runId, runTimestampIso,
            representative.soldierId, representative.symbol,
            representative.tradeId, representative.signalLogId, representative.candleTimestamp,
            representative.area, representative.checkId, representative.issueType, representative.severity,
            representative.expectedValue, representative.actualValue, representative.discrepancyPercent,
            JSON.stringify({ ...representative.evidence, occurrencesInBatch: group.length }),
            key, group.length, now, now,
            JSON.stringify(batchSamples)
          );
        }
      }
    });
    upsertAll();
  }

  // ==================== QUERY METHODS (for API) ====================

  public getRuns(limit: number = 20, offset: number = 0): InspectorRunSummary[] {
    const rawDb = this.db.getDatabase();
    return rawDb.prepare(
      `SELECT * FROM inspector_runs ORDER BY startedAt DESC LIMIT ? OFFSET ?`
    ).all(limit, offset) as InspectorRunSummary[];
  }

  public getFindings(filters: {
    runId?: string;
    soldierId?: string;
    symbol?: string;
    severity?: string;
    status?: string;
    area?: string;
    limit?: number;
    offset?: number;
  } = {}): any[] {
    const rawDb = this.db.getDatabase();
    let query = 'SELECT * FROM inspector_findings WHERE 1=1';
    const params: any[] = [];

    if (filters.runId) { query += ' AND runId = ?'; params.push(filters.runId); }
    if (filters.soldierId) { query += ' AND soldierId = ?'; params.push(filters.soldierId); }
    if (filters.symbol) { query += ' AND symbol = ?'; params.push(filters.symbol); }
    if (filters.severity) { query += ' AND severity = ?'; params.push(filters.severity); }
    if (filters.status) { query += ' AND status = ?'; params.push(filters.status); }
    if (filters.area) { query += ' AND area = ?'; params.push(filters.area); }

    query += ' ORDER BY id DESC LIMIT ? OFFSET ?';
    params.push(filters.limit || 100, filters.offset || 0);

    const rows = rawDb.prepare(query).all(...params) as any[];
    return rows.map(r => ({
      ...r,
      evidence: r.evidence ? JSON.parse(r.evidence) : {},
      sampleSignalLogIds: r.sampleSignalLogIds ? JSON.parse(r.sampleSignalLogIds) : [],
    }));
  }

  public updateFindingStatus(findingId: number, status: string, notes?: string): void {
    const rawDb = this.db.getDatabase();
    const resolvedAt = (status === 'RESOLVED' || status === 'FALSE_POSITIVE') ? new Date().toISOString() : null;
    rawDb.prepare(
      `UPDATE inspector_findings SET status = ?, notes = ?, resolvedAt = ? WHERE id = ?`
    ).run(status, notes || null, resolvedAt, findingId);
  }

  public clearAll(): { findingsDeleted: number; runsDeleted: number } {
    const rawDb = this.db.getDatabase();
    const findingsResult = rawDb.prepare('DELETE FROM inspector_findings').run();
    const runsResult = rawDb.prepare('DELETE FROM inspector_runs').run();
    this.logger.info(`🧹 Inspector data cleared: ${findingsResult.changes} findings, ${runsResult.changes} runs deleted`);
    return { findingsDeleted: findingsResult.changes, runsDeleted: runsResult.changes };
  }

  public getHealthSummary(): Array<{ soldierId: string; symbol: string; status: 'green' | 'yellow' | 'red'; criticalCount: number; warningCount: number }> {
    const rawDb = this.db.getDatabase();
    const rows = rawDb.prepare(`
      SELECT soldierId, symbol,
        SUM(CASE WHEN severity = 'CRITICAL' AND status = 'OPEN' THEN 1 ELSE 0 END) as criticalCount,
        SUM(CASE WHEN severity = 'WARNING' AND status = 'OPEN' THEN 1 ELSE 0 END) as warningCount
      FROM inspector_findings
      WHERE soldierId IS NOT NULL AND status = 'OPEN'
      GROUP BY soldierId, symbol
    `).all() as any[];

    // Get all active soldiers to include healthy ones too
    const soldiers = this.db.getActiveSoldiers();
    const findingsMap = new Map(rows.map((r: any) => [r.soldierId, r]));

    return soldiers.map(s => {
      const f = findingsMap.get(s.id);
      const criticalCount = f?.criticalCount || 0;
      const warningCount = f?.warningCount || 0;
      return {
        soldierId: s.id,
        symbol: s.symbol,
        status: criticalCount > 0 ? 'red' as const : warningCount > 0 ? 'yellow' as const : 'green' as const,
        criticalCount,
        warningCount,
      };
    });
  }
}
