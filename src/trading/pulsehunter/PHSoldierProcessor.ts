import { PHEvaluator } from './PHEvaluator';
import { PHSoldierState, DEFAULT_PH_STATE } from './PHState';
import { PH_PROFILES, PHDataQualityFlag, PHDecisionPacket, PHReasonCode } from './PHTypes';
import { calculateATR } from './PHIndicators';
import { getCandleFallbackService, FallbackResult } from '../CandleFallbackService';
import { Logger } from '../../utils/Logger';
import { PHPaperExecution, PHPaperTrade, PHPaperExitReason } from './PHPaperExecution';
import { PHExecutionOutcome, PHRunnerPool } from './PHRunnerPool';

type HeatInputs = {
  gainerRank: number | null;
  volumeRatio: number;
  attentionEventCount: number;
};

export class PHSoldierProcessor {
  private evaluator = new PHEvaluator();
  private logger = Logger.getInstance();
  private candleFallbackService = getCandleFallbackService();
  private readonly CHECKPOINT_INTERVAL_MS = 15 * 60 * 1000;
  private readonly CANDLE_LIMIT = 250;
  private readonly PAPER_FEE_BPS = Number(process.env.PH_PAPER_FEE_BPS || 4);
  private readonly PAPER_SLIPPAGE_BPS = Number(process.env.PH_PAPER_SLIPPAGE_BPS || 0);
  private readonly PAPER_EXEC_DELAY_MS = Number(process.env.PH_PAPER_EXEC_DELAY_MS || 0);
  private readonly DEFAULT_LEVERAGE = Number(process.env.PH_DEFAULT_LEVERAGE || 3);
  private readonly DEFAULT_MARKET_TYPE = process.env.PH_MARKET_TYPE || 'Futures USD-M';
  private readonly RUNNER_COUNT = Number(process.env.PH_RUNNER_COUNT || 20);
  private readonly RUNNER_MAX_GAP_PCT = Number(process.env.PH_RUNNER_MAX_GAP_PCT || 0.5);
  private readonly EXIT_GATE_MIN_PERSIST = Number(process.env.PH_EXIT_GATE_MIN_PERSIST || 2);
  private readonly HARD_SL_PCT = Number(process.env.PH_HARD_SL_PCT || -5);
  private readonly HARD_TP_PCT = Number(process.env.PH_HARD_TP_PCT || 10);
  private readonly EXIT_INTENT_PERSIST_THRESHOLD = Number(process.env.PH_EXIT_INTENT_PERSIST_THRESHOLD || 3);
  private readonly MIN_REQUIRED_BARS = 60;

  private paperExecution?: PHPaperExecution;
  private runnerPool?: PHRunnerPool;

  async process(
    soldier: any,
    exchangeClient: any,
    db: any,
    options: {
      spotExchangeClient?: any;
      marketType?: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC';
    } = {}
  ): Promise<void> {
    // Validate symbol format early
    if (!soldier.symbol || typeof soldier.symbol !== 'string') {
      this.logger.error(`[PH-V2] Invalid symbol for soldier ${soldier.id}: ${soldier.symbol}`);
      return;
    }

    // Detect malformed symbols (double slashes, invalid characters)
    if (soldier.symbol.includes('//') || soldier.symbol.includes(':::')) {
      this.logger.error(`[PH-V2] Malformed symbol detected for soldier ${soldier.id}: "${soldier.symbol}" - SKIPPING`);
      // Log a decision packet with INVALID_SYMBOL_FORMAT reason
      const checkpointTs = this.getCurrentCheckpointTs();
      const errorPacket: any = {
        soldierId: soldier.id,
        symbol: soldier.symbol,
        timestamp: Date.now(),
        checkpointTs,
        candleClose: 0,
        decision: 'SKIP',
        reasonCodes: ['INVALID_SYMBOL_FORMAT'],
        decisionNoteShort: `Malformed symbol: ${soldier.symbol}`,
        dataQualityFlags: [],
        execution: { taken: false, queued: false, runnerId: null, queueDepth: 0 }
      };
      db.savePHDecisionPacket(errorPacket);
      return;
    }

    const state: PHSoldierState = {
      ...DEFAULT_PH_STATE,
      ...(soldier.phState || {})
    };
    state.exitIntent = this.normalizeExitIntent(state.exitIntent);
    state.openTrade = this.normalizeOpenTrade(state.openTrade);

    const checkpointTs = this.getCurrentCheckpointTs();

    if (state.lastCheckpointTs !== null && state.lastCheckpointTs >= checkpointTs) {
      return;
    }

    if (db.hasPHDecisionPacketForCheckpoint(soldier.id, soldier.symbol, checkpointTs)) {
      state.lastCheckpointTs = checkpointTs;
      state.lastEvaluationTime = Date.now();
      soldier.phState = state;
      db.saveSoldier(soldier);
      this.logger.warn(`[PH-V2] duplicate prevented by DB pre-check ${soldier.symbol} checkpoint=${checkpointTs}`);
      return;
    }

    const spotExchangeClient = options.spotExchangeClient || exchangeClient;
    const marketType = this.normalizeMarketType(options.marketType || this.DEFAULT_MARKET_TYPE);

    if (!this.paperExecution) {
      this.paperExecution = new PHPaperExecution({
        feeBps: this.PAPER_FEE_BPS,
        slippageBps: this.PAPER_SLIPPAGE_BPS,
        delayMs: this.PAPER_EXEC_DELAY_MS,
        defaultLeverage: this.DEFAULT_LEVERAGE,
        defaultMarketType: marketType
      });
    }

    if (!this.runnerPool) {
      this.runnerPool = PHRunnerPool.getInstance({
        runnerCount: this.RUNNER_COUNT,
        maxGapPct: this.RUNNER_MAX_GAP_PCT
      });
    }

    const [ltfResult, h1Result, h4Result, d1Result] = await Promise.all([
      this.candleFallbackService.fetchCandlesWithFallback(
        soldier.symbol,
        '15m',
        this.CANDLE_LIMIT,
        exchangeClient,
        spotExchangeClient,
        marketType,
        false
      ),
      this.candleFallbackService.fetchCandlesWithFallback(
        soldier.symbol,
        '1h',
        this.CANDLE_LIMIT,
        exchangeClient,
        spotExchangeClient,
        marketType,
        false
      ),
      this.candleFallbackService.fetchCandlesWithFallback(
        soldier.symbol,
        '4h',
        this.CANDLE_LIMIT,
        exchangeClient,
        spotExchangeClient,
        marketType,
        false
      ),
      this.candleFallbackService.fetchCandlesWithFallback(
        soldier.symbol,
        '1d',
        this.CANDLE_LIMIT,
        exchangeClient,
        spotExchangeClient,
        marketType,
        false
      )
    ]);

    const candlesLtf = this.toClosedTupleCandles(ltfResult.candles);
    const candles1h = this.toClosedTupleCandles(h1Result.candles);
    const candles4h = this.toClosedTupleCandles(h4Result.candles);
    const candles1d = this.toClosedTupleCandles(d1Result.candles);

    // Eligibility check: verify sufficient history before full evaluation
    const eligibilityResult = this.checkEligibility(
      soldier,
      checkpointTs,
      candlesLtf,
      candles1h,
      candles4h,
      candles1d,
      [ltfResult, h1Result, h4Result, d1Result]
    );

    if (!eligibilityResult.eligible) {
      const inserted = db.savePHDecisionPacket(eligibilityResult.skipPacket);
      if (!inserted) {
        state.lastCheckpointTs = checkpointTs;
        state.lastEvaluationTime = Date.now();
        soldier.phState = state;
        db.saveSoldier(soldier);
      } else {
        state.lastDecisionPacket = eligibilityResult.skipPacket;
        state.lastEvaluationTime = Date.now();
        state.lastCheckpointTs = checkpointTs;
        state.totalEvaluations = (state.totalEvaluations || 0) + 1;
        soldier.phState = state;
        db.saveSoldier(soldier);
      }
      return;
    }

    if (!candlesLtf.length || !candles4h.length || !candles1d.length) {
      return;
    }

    const latestLtfCheckpointTs = this.toCheckpointTs(candlesLtf[candlesLtf.length - 1][0]);
    if (latestLtfCheckpointTs < checkpointTs) {
      this.logger.debug(
        `[PH-V2] waiting for closed 15m checkpoint candle ${soldier.symbol} latest=${latestLtfCheckpointTs} expected=${checkpointTs}`
      );
      return;
    }

    const heatInputs = this.resolveHeatInputs(db, soldier.symbol);
    const packet = this.evaluator.evaluate(
      soldier.id,
      soldier.symbol,
      state,
      candles1d,
      candles4h,
      candles1h,
      candlesLtf,
      heatInputs
    );
    state.last4hColor = packet.htf?.ha4hForming?.color ?? state.last4hColor;
    packet.checkpointTs = checkpointTs;
    packet.dataQualityFlags = this.collectDataQualityFlags([ltfResult, h1Result, h4Result, d1Result]);

    this.applyExecutionFlow(soldier, state, packet, candlesLtf, db, marketType);

    const inserted = db.savePHDecisionPacket(packet);
    if (!inserted) {
      state.lastCheckpointTs = checkpointTs;
      state.lastEvaluationTime = Date.now();
      soldier.phState = state;
      db.saveSoldier(soldier);
      return;
    }

    state.lastDecisionPacket = packet;
    state.lastEvaluationTime = Date.now();
    state.lastCheckpointTs = checkpointTs;
    state.totalEvaluations = (state.totalEvaluations || 0) + 1;
    soldier.phState = state;
    db.saveSoldier(soldier);
  }

  private applyExecutionFlow(
    soldier: any,
    state: PHSoldierState,
    packet: PHDecisionPacket,
    candlesLtf: any[],
    db: any,
    marketType: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC'
  ): void {
    const profile = PH_PROFILES[state.profileId] || PH_PROFILES.volatile;
    const currentPrice = packet.candleClose;

    packet.execution = {
      taken: false,
      queued: false,
      runnerId: state.assignedRunnerId || null,
      queueDepth: this.runnerPool?.getQueueDepth() || 0
    };

    if (state.openTrade && this.paperExecution) {
      state.openTrade = this.paperExecution.markExtremes(state.openTrade, currentPrice);
    }

    if (soldier.position !== 'flat' && this.runnerPool) {
      state.assignedRunnerId = this.runnerPool.ensureRunnerForOpenPosition(soldier.id) || state.assignedRunnerId || null;
      packet.execution.runnerId = state.assignedRunnerId || null;
    }

    if (soldier.position !== 'flat' && soldier.entryPrice) {
      const signedMovePct = soldier.position === 'long'
        ? ((currentPrice - soldier.entryPrice) / soldier.entryPrice) * 100
        : ((soldier.entryPrice - currentPrice) / soldier.entryPrice) * 100;

      if (signedMovePct <= -Math.abs(this.HARD_SL_PCT)) {
        if (!packet.reasonCodes.includes('HARD_SL_HIT')) packet.reasonCodes.push('HARD_SL_HIT');
        packet.execution.taken = true;
        this.executePaperExit(soldier, state, packet, 'SL_HIT', db);
        return;
      }

      if (signedMovePct >= Math.abs(this.HARD_TP_PCT)) {
        if (!packet.reasonCodes.includes('HARD_TP_HIT')) packet.reasonCodes.push('HARD_TP_HIT');
        packet.execution.taken = true;
        this.executePaperExit(soldier, state, packet, 'TP_HIT', db);
        return;
      }

      const atr = calculateATR(candlesLtf, 14);
      const stopDistance = atr * profile.emergencyStopATRMultiple;
      const shouldEmergencyExit = (soldier.position === 'long' && currentPrice < soldier.entryPrice - stopDistance) ||
                                   (soldier.position === 'short' && currentPrice > soldier.entryPrice + stopDistance);

      if (shouldEmergencyExit) {
        if (!packet.reasonCodes.includes('EMERGENCY_STOP')) packet.reasonCodes.push('EMERGENCY_STOP');
        packet.execution.taken = true;
        this.executePaperExit(soldier, state, packet, 'SL_HIT', db);
        return;
      }
    }

    if (packet.decision === 'EXIT_INTENT_LONG' || packet.decision === 'EXIT_INTENT_SHORT') {
      const expectedSide = packet.decision === 'EXIT_INTENT_LONG' ? 'long' : 'short';
      if (soldier.position === expectedSide) {
        this.handleExitIntent(soldier, state, packet);
      }
      return;
    }

    if (packet.decision === 'ENTER_LONG' || packet.decision === 'ENTER_SHORT') {
      if (soldier.position === 'flat') {
        this.handleEntryWithRunnerPool(soldier, state, packet, db, marketType);
      }
    } else if (packet.decision === 'EXIT' && soldier.position !== 'flat') {
      this.executePaperExit(soldier, state, packet, 'MANUAL', db);
    }
  }

  private executePaperEntry(
    soldier: any,
    state: PHSoldierState,
    packet: any,
    db?: any,
    marketType?: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC',
    sideOverride?: 'LONG' | 'SHORT'
  ): void {
    if (!this.paperExecution) return;
    
    const side = sideOverride || (packet.decision === 'ENTER_LONG' ? 'LONG' : 'SHORT');
    const trade = this.paperExecution.openTrade({
      id: Number(packet.checkpointTs || packet.timestamp || Date.now()),
      traceId: String(packet.traceId || ''),
      soldierId: String(soldier.id || ''),
      symbol: String(soldier.symbol || ''),
      side,
      signalPrice: Number(packet.candleClose || 0),
      capital: Number(soldier.capital ?? soldier.equity ?? 0),
      leverage: Number(soldier.leverage || this.DEFAULT_LEVERAGE),
      marketType: this.normalizeMarketType(marketType || this.DEFAULT_MARKET_TYPE),
      timestamp: Number(packet.timestamp || Date.now())
    });

    state.openTrade = trade;
    state.position = trade.direction;
    state.entryPrice = trade.entryPrice;
    state.entryTime = trade.entryTimestamp;
    state.entryTraceId = trade.traceId;
    state.exitIntent = { state: 'NONE', createdTs: null, confirmedTs: null, gatesMet: [], persistCount: 0 };

    soldier.position = trade.direction;
    soldier.entryPrice = trade.entryPrice;
    soldier.entryTime = trade.entryTimestamp;
    
    if (db) db.addTradeLog(soldier.id, trade);
  }

  private executePaperExit(
    soldier: any,
    state: PHSoldierState,
    packet: any,
    reason: PHPaperExitReason | string,
    db?: any
  ): void {
    if (!this.paperExecution || !state.openTrade) return;
    
    const closedTrade = this.paperExecution.closeTrade({
      trade: state.openTrade,
      signalPrice: Number(packet.candleClose || 0),
      reason: reason as PHPaperExitReason,
      timestamp: Number(packet.timestamp || Date.now())
    });

    soldier.position = 'flat';
    soldier.entryPrice = null;
    soldier.entryTime = null;
    
    state.position = 'flat';
    state.entryPrice = null;
    state.entryTime = null;
    state.entryTraceId = null;
    state.openTrade = null;
    state.exitIntent = { state: 'NONE', createdTs: null, confirmedTs: null, gatesMet: [], persistCount: 0 };
    
    if (state.assignedRunnerId && this.runnerPool) {
      this.runnerPool.releaseRunner(state.assignedRunnerId);
      state.assignedRunnerId = null;
    }
    
    if (db) db.updateTradeLog(soldier.id, closedTrade);
  }

  private handleExitIntent(soldier: any, state: PHSoldierState, packet: any): void {
    if (!state.exitIntent) state.exitIntent = { state: 'NONE', createdTs: null, confirmedTs: null, gatesMet: [], persistCount: 0 };
    const now = packet.timestamp || Date.now();
    if (state.exitIntent.state === 'NONE') {
      state.exitIntent.state = 'CREATED';
      state.exitIntent.createdTs = now;
      state.exitIntent.persistCount = 1;
      packet.reasonCodes.push('EXIT_INTENT_CREATED');
    } else if (state.exitIntent.state === 'CREATED') {
      state.exitIntent.persistCount += 1;
      if (state.exitIntent.persistCount >= this.EXIT_INTENT_PERSIST_THRESHOLD) {
        state.exitIntent.state = 'CONFIRMED';
        state.exitIntent.confirmedTs = now;
        packet.reasonCodes.push('EXIT_INTENT_CONFIRMED');
      } else {
        packet.reasonCodes.push('EXIT_INTENT_PERSISTING');
      }
    }
  }

  private handleEntryWithRunnerPool(soldier: any, state: PHSoldierState, packet: any, db?: any, marketType?: any): void {
    if (!this.runnerPool) {
      this.executePaperEntry(soldier, state, packet, db, marketType);
      packet.execution.taken = true;
      return;
    }
    const outcome = this.runnerPool.requestEntry({
      soldierId: soldier.id,
      symbol: packet.symbol,
      side: packet.decision === 'ENTER_LONG' ? 'LONG' : 'SHORT',
      checkpointTs: packet.checkpointTs || packet.timestamp || Date.now(),
      signalPrice: packet.candleClose,
      currentPrice: packet.candleClose,
      signalStrength: 1
    });
    if (outcome.taken) {
      state.assignedRunnerId = outcome.runnerId || null;
      packet.execution.runnerId = outcome.runnerId || null;
      packet.execution.taken = true;
      this.executePaperEntry(soldier, state, packet, db, marketType);
      packet.reasonCodes.push('RUNNER_ASSIGNED');
    } else if (outcome.queued) {
      packet.execution.queued = true;
      packet.execution.queueDepth = outcome.queueDepth || 0;
      packet.reasonCodes.push('ENTRY_QUEUED');
    } else {
      packet.execution.taken = false;
      packet.execution.queued = false;
      if (outcome.skipReason) packet.reasonCodes.push(outcome.skipReason);
    }
  }

  private resolveHeatInputs(db: any, symbol: string): HeatInputs {
    const defaults: HeatInputs = {
      gainerRank: null,
      volumeRatio: 1,
      attentionEventCount: 0
    };

    if (!db?.getDatabase) {
      return defaults;
    }

    try {
      const rawDb = db.getDatabase();
      const normalizedSymbol = String(symbol || '').toUpperCase();

      const rankedRows = rawDb.prepare(`
        SELECT symbol
        FROM watch_state
        WHERE strategyMode = 'pulsehunter' AND state = 'ACTIVE'
        ORDER BY setupScore DESC
        LIMIT 10
      `).all() as Array<{ symbol: string }>;

      const rankIndex = rankedRows.findIndex((row) => String(row.symbol).toUpperCase() === normalizedSymbol);
      const gainerRank = rankIndex >= 0 ? rankIndex + 1 : null;

      const dayStartTs = this.getUtcDayStartTs();
      const nowTs = Date.now();

      const attentionCountRow = rawDb.prepare(`
        SELECT COUNT(*) as count
        FROM attention_events
        WHERE symbol = ? AND timestamp >= ? AND timestamp <= ?
      `).get(normalizedSymbol, dayStartTs, nowTs) as { count?: number } | undefined;

      const latestVolumeRow = rawDb.prepare(`
        SELECT volumeRatio
        FROM attention_events
        WHERE symbol = ? AND timestamp >= ? AND volumeRatio IS NOT NULL
        ORDER BY timestamp DESC
        LIMIT 1
      `).get(normalizedSymbol, dayStartTs) as { volumeRatio?: number } | undefined;

      let volumeRatio = Number(latestVolumeRow?.volumeRatio ?? 1);
      if (!Number.isFinite(volumeRatio) || volumeRatio <= 0) {
        volumeRatio = 1;
      }

      return {
        gainerRank,
        volumeRatio,
        attentionEventCount: Number(attentionCountRow?.count ?? 0)
      };
    } catch (error: any) {
      this.logger.debug(`[PH-V2] heat input fallback for ${symbol}: ${error?.message || error}`);
      return defaults;
    }
  }

  private getUtcDayStartTs(now: number = Date.now()): number {
    const d = new Date(now);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }

  private normalizeMarketType(value: any): 'Futures USD-M' | 'Spot USDT' | 'Spot USDC' {
    const s = String(value || '').toLowerCase();
    if (s.includes('spot') && s.includes('usdc')) return 'Spot USDC';
    if (s.includes('spot')) return 'Spot USDT';
    return 'Futures USD-M';
  }

  private normalizeExitIntent(exitIntent: any): NonNullable<PHSoldierState['exitIntent']> {
    const d = DEFAULT_PH_STATE.exitIntent as NonNullable<PHSoldierState['exitIntent']>;
    if (!exitIntent || typeof exitIntent !== 'object') return { ...d, gatesMet: [] };
    const s = String(exitIntent.state || 'NONE');
    return {
      state: s === 'CREATED' || s === 'CONFIRMED' || s === 'IGNORED' ? s : 'NONE',
      createdTs: Number.isFinite(exitIntent.createdTs) ? Number(exitIntent.createdTs) : null,
      confirmedTs: Number.isFinite(exitIntent.confirmedTs) ? Number(exitIntent.confirmedTs) : null,
      gatesMet: Array.isArray(exitIntent.gatesMet) ? exitIntent.gatesMet.map((v: any) => String(v)) : [],
      persistCount: Number.isFinite(exitIntent.persistCount) ? Math.max(0, Number(exitIntent.persistCount)) : 0
    };
  }

  private normalizeOpenTrade(openTrade: any): PHPaperTrade | null {
    if (!openTrade || typeof openTrade !== 'object' || Array.isArray(openTrade)) {
      return null;
    }
    return openTrade as PHPaperTrade;
  }

  private toClosedTupleCandles(candles: any[]): any[] {
    if (!candles || candles.length === 0) return [];

    const tuples = candles
      .map((c: any) => {
        if (Array.isArray(c)) return c;
        return [c.timestamp, c.open, c.high, c.low, c.close, c.volume];
      })
      .filter((c: any[]) => c.length >= 6);

    if (tuples.length <= 1) return tuples;
    return tuples.slice(0, -1);
  }

  private getCurrentCheckpointTs(now: number = Date.now()): number {
    return Math.floor(now / this.CHECKPOINT_INTERVAL_MS) * this.CHECKPOINT_INTERVAL_MS;
  }

  private toCheckpointTs(candleOpenTs: number): number {
    return Math.floor((candleOpenTs + this.CHECKPOINT_INTERVAL_MS) / this.CHECKPOINT_INTERVAL_MS) * this.CHECKPOINT_INTERVAL_MS;
  }

  private collectDataQualityFlags(results: FallbackResult[]): PHDataQualityFlag[] {
    const flags = new Set<PHDataQualityFlag>();

    for (const result of results) {
      if (result.method === 'reconstruct_5m') {
        flags.add('DATA_RECOVERY_USED_5M');
      } else if (result.method === 'reconstruct_3m') {
        flags.add('DATA_RECOVERY_USED_3M');
      } else if (result.method === 'reconstruct_1m') {
        flags.add('DATA_RECOVERY_USED_1M');
      } else if (result.method === 'previous_candle') {
        flags.add('DATA_RECOVERY_FALLBACK_PREV');
      }
    }

    return Array.from(flags);
  }

  /**
   * Check if symbol has sufficient candle history for evaluation
   * Returns eligibility result with SKIP packet if insufficient
   */
  private checkEligibility(
    soldier: any,
    checkpointTs: number,
    candlesLtf: any[],
    candles1h: any[],
    candles4h: any[],
    candles1d: any[],
    fallbackResults: FallbackResult[]
  ): { eligible: boolean; skipPacket?: any } {
    const reasons: PHReasonCode[] = [];
    const availableBars = {
      '15m': candlesLtf.length,
      '1h': candles1h.length,
      '4h': candles4h.length,
      '1d': candles1d.length
    };

    const insufficientTFs: string[] = [];

    if (candlesLtf.length < this.MIN_REQUIRED_BARS) {
      reasons.push('INSUFFICIENT_HISTORY_15M');
      insufficientTFs.push(`15m=${candlesLtf.length}`);
    }
    if (candles1h.length < this.MIN_REQUIRED_BARS) {
      reasons.push('INSUFFICIENT_HISTORY_1H');
      insufficientTFs.push(`1h=${candles1h.length}`);
    }
    if (candles4h.length < this.MIN_REQUIRED_BARS) {
      reasons.push('INSUFFICIENT_HISTORY_4H');
      insufficientTFs.push(`4h=${candles4h.length}`);
    }
    if (candles1d.length < this.MIN_REQUIRED_BARS) {
      reasons.push('INSUFFICIENT_HISTORY_1D');
      insufficientTFs.push(`1d=${candles1d.length}`);
    }

    if (reasons.length === 0) {
      return { eligible: true };
    }

    const noteShort = `Insufficient history (min=${this.MIN_REQUIRED_BARS}) | ${insufficientTFs.join(', ')} | availableBars=${JSON.stringify(availableBars)}`;

    this.logger.debug(`[PH-V2] ${soldier.symbol} eligibility check failed: ${noteShort}`);

    const skipPacket: any = {
      traceId: `${soldier.id}_${checkpointTs}`,
      timestamp: Date.now(),
      checkpointTs,
      symbol: soldier.symbol,
      soldierId: soldier.id,
      profileId: soldier.profileId || 'volatile',
      triggerTF: '15m',
      confirmTF: '4h',
      regimeTF: '1d',
      barTimestamp: candlesLtf.length > 0 ? candlesLtf[candlesLtf.length - 1][0] : 0,
      candleFingerprint: '',
      candleClose: candlesLtf.length > 0 ? candlesLtf[candlesLtf.length - 1][4] : 0,
      features: { atr: 0, atrPercent: 0, volumeScore: 0, pulseScore: 0, spread: 0 },
      regime: { d1Closed: 'NEUTRAL', strictnessK: 0, inputs: {} },
      regimeClass: 'neutral',
      bias: 'neutral',
      triggerState: 'none',
      decision: 'SKIP',
      reasonCodes: reasons,
      dataQualityFlags: this.collectDataQualityFlags(fallbackResults),
      htf: null,
      supports: null,
      heat: null,
      signalStrength: 0,
      decisionNoteShort: noteShort,
      availableBars,
      execution: { taken: false, queued: false, runnerId: null, queueDepth: 0 },
      strategyVersion: 'v1.2',
      configVersion: '1.0'
    };

    return { eligible: false, skipPacket };
  }
}
