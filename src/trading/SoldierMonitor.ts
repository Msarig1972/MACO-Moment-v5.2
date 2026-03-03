/**
 * SoldierMonitor - Live candle monitoring for deployed soldiers
 * 
 * This class runs in the Node.js backend and monitors candles for deployed soldiers,
 * detecting MA crossover signals and managing trade entries/exits.
 * 
 * Key features:
 * - Runs independently of browser/WebSocket connections
 * - Persists soldier state to disk
 * - Processes only NEW candles (after lastProcessedCandleTimestamp)
 * - Fetches candles directly from exchange (not just cache)
 * - Logs all signal detections for debugging
 */

import { EventEmitter } from 'events';
import { CandleCache } from '../CandleCache';
import { movingAverage } from '../backtest/MA';
import { Logger } from '../utils/Logger';
import { OHLCV } from '../types';
import * as fs from 'fs/promises';
import * as path from 'path';
import ccxt, { Exchange } from 'ccxt';
import { AutoOptimizer, OptimizedStrategy, ReoptimizationResult } from './AutoOptimizer';
import { db } from '../database/Database';
import { calculateSmoothedHA } from '../backtest/SmoothedHA';
import { calculateMACD } from '../backtest/MACD';
import {
  ComboTestResult,
  ConfluenceCandle,
} from '../backtest/ConfluenceBacktestEngine';
import { ConfluenceBacktestEngineLAF, ConfluenceBacktestConfigLAF } from '../backtest/ConfluenceBacktestEngineLAF';
import { CandleCacheService } from '../backtest/CandleCacheService';
import { RegimeFit, computeRiskScore, applyTop3Penalties, buildStrategyMeta, computeMarketContextFromCandles, passesStrategyRiskFilters } from '../backtest/RiskAdjustedScoring';
import { getCandleFallbackService, CandleFallbackService, FallbackResult } from './CandleFallbackService';
// SmartEntryService removed - replaced with simpler Trend Start Guard system
import { GapRecoveryService, RecoveryProgress, RecoveryResult, GapInfo } from './GapRecoveryService';
import { HTFBarBuilder } from '../backtest/HTFBarBuilder';
import { watchlistService, WatchState } from './WatchlistService';
import { PulseHunterConfig, PulseHunterState, DEFAULT_PULSEHUNTER_CONFIG, DEFAULT_PULSEHUNTER_STATE } from './PulseHunterState';
import { generatePulseHunterSignal, PulseHunterSignal } from './PulseHunterProcessor';
import { pulseHunterProcessor } from './PulseHunterSoldierProcessor';

// Signal Log Entry - records every candle decision (LIVE trading journal)
export interface SignalLogEntry {
  timestamp: string;           // System time when evaluated
  candleTimestamp: number;     // Candle close timestamp (use this for display)
  candleClose: number;         // Candle close price
  symbol: string;
  position: 'flat' | 'long' | 'short';
  
  // MA Values - use native Binance precision per symbol
  fastMA: number;
  slowMA: number;
  
  // ADX Indicator (optional)
  adxValue: number | null;           // Current ADX value (null if useADX=false)
  adxThreshold: number | null;       // Configured threshold (null if useADX=false)
  adxStatus: 'STRONG' | 'WEAK' | 'N/A';  // STRONG if adx >= threshold
  
  // ATR/Risk Indicator (optional)
  atrValue: number | null;           // Current ATR value (null if useATR=false)
  slMultiplier: number | null;       // Stop loss multiplier (null if useATR=false)
  tpMultiplier: number | null;       // Take profit multiplier (null if useTP=false)
  
  // Strategy Config
  exitMode: string;                  // e.g., "MA_CROSS" or "ATR_TRAIL"
  directionFilter: 'long' | 'short' | 'both';
  
  // Signal & Action
  signal: 'Long' | 'Short' | 'None';
  action: 'ENTRY_LONG' | 'ENTRY_SHORT' | 'EXIT_LONG' | 'EXIT_SHORT' | 'HOLD' | 'BLOCKED_DIRECTION' | 'BLOCKED_EXIT_ONLY' | 'BLOCKED_ADX' | 'LIMIT_ORDER_PLACED' | 'LIMIT_ORDER_CANCELLED' | 'EARLY_ENTRY_LIMIT_LONG' | 'EARLY_ENTRY_LIMIT_SHORT' | 'NEW_CLAIM' | 'HOLD_CLAIM' | 'RELEASE_TTL';
  reason: string;
  
  // Strategy Info
  activeStrategy: string;            // e.g., "HMA 75/250"
  pendingStrategy?: string;
  
  // Capital & Execution
  capitalAllocated: number;
  leverage: number;
  positionSize: number;              // capital × leverage (rounded to tradeable unit)
  signalPrice: number;
  
  // Money Management (for ENTRY signals)
  equityAtSignal: number;            // Real equity at signal time
  reinvestmentRate: number;          // Current reinvestment rate (0-1)
  
  // Order Execution
  orderSubmitted: boolean;
  orderFilled: boolean;
  fillPrice?: number;
  slippagePercent?: number;
  
  // Source tracking
  source: 'LIVE' | 'PAPER';          // Always LIVE or PAPER for signal log (never BT)
  
  // Gap-fill tracking
  isBackfilled?: boolean;            // True if this entry was created during gap-fill
  status?: 'Live' | 'Backfilled' | 'Skipped';  // Visual status for UI
  
  // Re-optimization tracking (after trade exit)
  reoptimizedAfterExit?: {
    ran: boolean;              // True if re-backtest ran after previous exit
    changed: boolean;          // True if settings changed
    oldStrategy?: string;      // e.g., "HMA 225/700"
    newStrategy?: string;      // e.g., "HMA 230/690"
  };
  
  // Smart Limit Order tracking
  limitOrderId?: string;       // ID of limit order (for LIMIT_ORDER_PLACED/CANCELLED actions)
}

// Trade Log Entry - enhanced with real Binance execution data
export interface TradeLogEntry {
  id: number;
  direction: 'long' | 'short';
  
  // Entry data
  entryTime: string;                 // From Binance fill timestamp (LIVE) or backtest
  entryTimestamp: number;
  entryPrice: number;                // Weighted average fill price (LIVE) or signal price (BT)
  entryCandleTimestamp: number;
  entrySignalPrice: number;          // Signal price before execution
  entrySlippagePercent: number;      // (avgFillPrice - signalPrice) / signalPrice
  entryFees: number;                 // Actual fees from Binance (LIVE) or estimated (BT)
  entryOrderId: string;              // Real Binance order ID (LIVE) or paper ID
  
  // MA values at entry
  fastMA: number;
  slowMA: number;
  
  // Exit data (null while open)
  exitTime: string | null;           // "Pending Exit Signal" while open, then Binance timestamp
  exitTimestamp?: number;
  exitPrice: number | null;          // Weighted average fill price (LIVE) or signal price (BT)
  exitCandleTimestamp?: number;
  exitSignalPrice?: number;          // Signal price before execution
  exitSlippagePercent?: number;      // (avgFillPrice - signalPrice) / signalPrice
  exitFees?: number;                 // Actual fees from Binance (LIVE) or estimated (BT)
  exitOrderId?: string;              // Real Binance order ID (LIVE) or paper ID
  exitReason?: string;
  
  // P&L (calculated after exit)
  pnlPercent: number | null;         // Net P&L % after fees
  pnlDollar?: number;                // Net P&L in dollars
  grossPnlPercent?: number;          // Gross P&L % before fees
  totalFees?: number;                // Entry fees + exit fees
  
  // Trade status
  status: 'open' | 'closed';
  
  // Source tracking - CRITICAL for filtering
  source: 'BT' | 'LIVE' | 'PAPER';   // BT=backtest, LIVE=real money, PAPER=simulated
  isBacktest: boolean;               // Deprecated: use source instead
  
  // Strategy snapshot at trade time
  strategySnapshot: {
    maType: string;
    fast: number;
    slow: number;
    useADX?: boolean;
    adxThreshold?: number;
    useATR?: boolean;
    slMultiplier?: number;
    useTP?: boolean;
    tpMultiplier?: number;
    exitMode?: string;
  };
  
  // Capital tracking
  capitalAtEntry: number;            // Capital when trade opened
  leverage: number;
  positionSize: number;              // Actual position size (capital × leverage, rounded)
  
  // Money Management (populated on exit)
  capitalBefore?: number;            // Capital BEFORE the trade (same as capitalAtEntry)
  capitalAfter?: number;             // Capital AFTER the trade (post-reinvestment)
  equityAfter?: number;              // Equity after trade (real P&L total)
  reinvestmentRate?: number;         // User-defined rate (0-1)
  reinvestAmount?: number;           // Actual $ reinvested (profit × rate), 0 if loss
  isProfit?: boolean;                // true if pnlDollar > 0
}

// Strategy configuration type (for MA-based strategies)
export interface StrategyConfig {
  maType: 'SMA' | 'EMA' | 'WMA' | 'HMA';
  fast: number;
  slow: number;
  useADX?: boolean;
  adxThreshold?: number;
  useATR?: boolean;
  slMultiplier?: number;
  useTP?: boolean;
  tpMultiplier?: number;
  exitMode?: string;
}

// ==================== TREND HUNTER (DBB-HA) STRATEGY ====================

// Trend Hunter state for Box Breakout + Heikin Ashi strategy
export interface TrendHunterState {
  boxTop: number | null;           // Max high of last 4 HTF candles
  boxBottom: number | null;        // Min low of last 4 HTF candles
  haOpen: number | null;           // Synthetic HA_O from HTF (trailing stop level)
  haClose: number | null;          // Last HA_C for calculating next HA_O
  lastHtfTimestamp: number | null; // Last processed HTF candle timestamp
  htfTimeframe: string;            // Higher timeframe (default: '1h')
  boxLookback: number;             // Number of HTF candles for box (default: 4)
  hardSlPercent: number;           // Hard stop-loss percentage (default: 2.0)
  pendingSlOrderId?: string;       // Binance SL order ID (for live mode)
}

// Default Trend Hunter configuration
export const DEFAULT_TREND_HUNTER_STATE: TrendHunterState = {
  boxTop: null,
  boxBottom: null,
  haOpen: null,
  haClose: null,
  lastHtfTimestamp: null,
  htfTimeframe: '1h',
  boxLookback: 4,
  hardSlPercent: 2.0
};

// ==================== CONFLUENCE (Multi-TF Smoothed HA + MACD) STRATEGY ====================

// Confluence state for Multi-Timeframe Smoothed HA + MACD strategy
export interface ConfluenceState {
  // Strategy settings
  smoothingLength: number;           // EMA period for smoothed HA (1-10, default 5)
  useMacdFilter: boolean;            // Enable MACD histogram filter
  macdFast: number;                  // MACD fast period (default 12)
  macdSlow: number;                  // MACD slow period (default 26)
  macdSignal: number;                // MACD signal period (default 9)
  checkIntervalTf: string;           // LTF for decision checks (3m, 15m, 1h - default 3m)
  hardSlPercent: number;             // Hard stop-loss percentage (default 3.0)
  slType?: 'atr1x' | 'atr2x' | 'atr3x' | 'none';
  tpType?: 'none' | '2x' | '3x' | '4x' | '5x';
  checkInterval?: string;
  
  // TF Combination - which timeframes to use for confluence
  tfCombination?: '1h+4h+1d' | '1h+4h' | '1h+1d' | '4h+1d' | '4h' | '1h' | '1d';
  use1h?: boolean;                   // Runtime flag: is 1h timeframe active
  use4h?: boolean;                   // Runtime flag: is 4h timeframe active
  use1d?: boolean;                   // Runtime flag: is 1d timeframe active
  
  // Per-timeframe cached state (updated on each check)
  tf1h?: ConfluenceTFState | null;
  tf4h?: ConfluenceTFState | null;
  tf1d?: ConfluenceTFState | null;
  
  // Processing timestamps
  lastCheckTimestamp: number | null;
  
  // Trend Start Guard - wait for first reversal before entering trades
  // This prevents entering mid-trend when soldier is first deployed or assigned a new coin
  hasSeenFirstReversal?: boolean;  // False until first trend reversal detected
  guardActivatedAt?: number;        // Timestamp when guard was activated (for 48h auto-unlock)
  lastTrackedSymbol?: string;       // Track symbol to detect coin reassignment
  prevHAColors?: {                  // Previous HA colors for reversal detection
    tf1h?: 'green' | 'red' | 'neutral';
    tf4h?: 'green' | 'red' | 'neutral';
    tf1d?: 'green' | 'red' | 'neutral';
  };
  prevMACDDirections?: {            // Previous MACD directions for reversal detection
    tf1h?: 'rising' | 'declining' | 'neutral';
    tf4h?: 'rising' | 'declining' | 'neutral';
    tf1d?: 'rising' | 'declining' | 'neutral';
  };
  
  // Live trading: Binance STOP_MARKET order tracking
  pendingSlOrderId?: string;       // Active SL order ID on exchange
  lastSlPrice?: number;            // Last SL price placed
  pendingTpOrderId?: string;       // Active TP order ID on exchange
  lastTpPrice?: number;            // Last TP trigger price placed
  
  // SL Retry State (Smart SL Order Placement)
  slRetryState?: {
    isRetrying: boolean;           // Currently in retry loop
    retryStartedAt: number;        // When retry loop started
    retryAttempts: number;         // Number of retry attempts made
    targetSlPrice: number;         // Target SL price to place
    positionSize: number;          // Position size for SL order
    direction: 'long' | 'short';   // Trade direction
    slType: string;                // SL type (atr1x, atr2x, etc.)
    emergencyExitTriggered?: boolean;  // If emergency exit was triggered
  };
  
  // Actual Fill Price Tracking (Trade Verification)
  actualEntryFillPrice?: number;   // Actual fill price from Binance
  actualEntryFillTime?: number;    // Actual fill timestamp
  actualExitFillPrice?: number;    // Actual exit fill price
  actualExitFillTime?: number;     // Actual exit fill timestamp

  reassignStatusText?: string;
  reassignTargetSymbol?: string;

  // ═══════════════════════════════════════════════════════════════════════
  // LIVE PERFORMANCE MONITORING - 3-Rule Safety System
  // Tracks real-time performance and triggers cooldown when rules are violated
  // ═══════════════════════════════════════════════════════════════════════
  perfMonitor?: {
    // Rule 1: Win Rate over last 10 trades
    last10Trades: Array<{ pnlPercent: number; timestamp: number }>;
    // Rule 2: Consecutive losses counter (reset on win)
    consecutiveLosses: number;
    // Rule 3: Daily trade counter (reset at UTC midnight)
    dailyTradeCount: number;
    dailyTradeDate: string;          // 'YYYY-MM-DD' UTC date for daily reset
    // Cooldown state
    cooldownUntil: number | null;    // Timestamp when cooldown ends (null = not in cooldown)
    cooldownTriggerRule: string | null; // Which rule triggered cooldown
    cooldownTriggerAt: number | null;  // When cooldown was triggered
    lastCooldownEndedAt: number | null; // When the last cooldown ended (for escalation)
    cooldownLevel: number;           // 0=none, 1=4h, 2=8h, 3=12h (escalation)
    // ReBackTest during cooldown
    cooldownRebacktestDone: boolean; // Whether ReBackTest was triggered during this cooldown
    cooldownNewStrategy: any | null; // New strategy found during cooldown ReBackTest
  };

  autoBacktest?: {
    inProgress?: boolean;
    startedAt?: number | null;
    completedAt?: number | null;
    lastCompletedAt?: number | null;
    lastSettingsAppliedAt?: number | null;
    nextScheduledAt?: number | null;
    trigger?: 'every_8h' | 'after_trade' | 'manual' | null;
    attempts?: number;
    lastError?: string | null;
    pendingApply?: boolean;
    pendingSettings?: any | null;
  };
}

export type ConfluenceReassignStage =
  | 'WAITING_EXIT'
  | 'FORCE_CLOSING'
  | 'BACKTESTING'
  | 'APPLYING_SETTINGS'
  | 'WAITING_TREND_START'
  | 'READY'
  | 'FAILED';

export interface PendingConfluenceReassign {
  newSymbol: string;
  reassignMode: 'wait_exit' | 'force_close';
  retestMode: 'none' | 'quick' | 'full';
  requestedAt: number;
  stage: ConfluenceReassignStage;
  stageStartedAt: number;
  closeTimeoutAt: number;
  backtestAttempts: number;
  backtestLastError?: string;
  noReversalAlertAt: number;
  noReversalAlerted?: boolean;
}

// State for a single timeframe
export interface ConfluenceTFState {
  haOpen: number;
  haClose: number;
  isGreen: boolean;            // haClose > haOpen
  isRed: boolean;              // haClose < haOpen
  macdHist: number;
  prevClosedMacdHist: number;  // Previous closed candle's histogram
  isHistRising: boolean;       // currentHist > prevClosedHist
  isHistDeclining: boolean;    // currentHist < prevClosedHist
  lastUpdated: number;
}

// Default Confluence configuration
export const DEFAULT_CONFLUENCE_STATE: ConfluenceState = {
  smoothingLength: 5,
  useMacdFilter: true,
  macdFast: 12,
  macdSlow: 26,
  macdSignal: 9,
  checkIntervalTf: '1h',
  hardSlPercent: 3.0,
  slType: 'atr2x',
  tpType: 'none',
  tfCombination: '1h+4h+1d',  // Default to all 3 TFs
  use1h: true,
  use4h: true,
  use1d: true,
  tf1h: null,
  tf4h: null,
  tf1d: null,
  lastCheckTimestamp: null
};

// Rolling buffer size for signal log
const MAX_SIGNAL_LOG_ENTRIES = 5000;

export interface SoldierConfig {
  id: string;
  name?: string;  // Custom soldier name (persisted, never auto-generated)
  symbol: string;
  accountId: string;
  mode: 'live' | 'paper';
  status: 'active' | 'paused' | 'stopped' | 'exit_only';
  // Strategy type discriminator: 'ma' for MA crossover, 'trend-hunter' for DBB-HA, 'confluence' for Multi-TF HA+MACD, 'pulsehunter' for DecisionPacket architecture (15m trigger + 4H confirm + 1D regime)
  strategyType: 'ma' | 'trend-hunter' | 'confluence' | 'pulsehunter';
  strategy: StrategyConfig;  // Used by MA soldiers
  // TREND HUNTER: State for Box Breakout + Heikin Ashi strategy
  trendHunterState?: TrendHunterState;
  // CONFLUENCE: State for Multi-TF Smoothed HA + MACD strategy
  confluenceState?: ConfluenceState;
  // PULSEHUNTER: State for event-driven EMA pullback reversal strategy
  pulseHunterState?: PulseHunterState;
  pulseHunterConfig?: PulseHunterConfig;
  // PulseHunter V2 state (DecisionPacket architecture)
  phState?: any;
  direction: 'long' | 'short' | 'both';
  capital: number;
  leverage: number;
  timeframe: string;
  // Market type: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC'
  marketType?: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC';
  // State tracking
  lastProcessedCandleTimestamp: number | null;
  prevFastMA: number | null;
  prevSlowMA: number | null;
  currentFastMA: number | null;
  currentSlowMA: number | null;
  position: 'flat' | 'long' | 'short';
  entryPrice: number | null;
  entryTime: number | null;
  equity: number;
  totalTrades: number;
  winningTrades: number;
  tradeLog: TradeLogEntry[];
  // NEW: Signal log (rolling buffer of last 5000 decisions)
  signalLog: SignalLogEntry[];
  // NEW: Pending strategy reconfiguration (applied after position exit)
  pendingReconfigure?: StrategyConfig;
  pendingReassign?: PendingConfluenceReassign;
  // NEW: Capital management
  reinvestmentRate: number; // 0.0 to 1.0 (e.g., 0.5 = reinvest 50% of profits)
  initialCapital: number;   // Original capital for tracking
  lastReconfigTimestamp?: number;
  // AUTONOMOUS MODE: Auto-optimization settings
  autoOptimize: boolean;           // Enable autonomous re-optimization after every trade exit
  autoOptimizeBacktestDays: number; // Backtest window for re-optimization (default: 2)
  optimizationFrequency?: 'never' | 'after_trade' | 'every_8h' | 'whichever_first';
  lastReoptimizeTimestamp?: number; // Timestamp of last re-optimization
  reoptimizeCount?: number;         // Total number of re-optimizations performed
  // Pending re-optimization result (attached to next signal log entry, then cleared)
  _pendingReoptResult?: {
    ran: boolean;
    changed: boolean;
    oldStrategy: string;
    newStrategy: string;
  };
  // SMART LIMIT ORDERS: Pending limit order for missed entries after re-optimization
  pendingLimitOrder?: PendingLimitOrder;
  // RE-OPTIMIZATION PARAMETERS: Configurable test parameters for auto re-backtesting
  reoptimizeConfig?: ReoptimizeConfig;
  // ORIGINAL BT CONFIG: Full parameter space from initial manual backtest for ReBackTest consistency
  originalBTConfig?: OriginalBTConfig;
  // RECENT BACKTEST ENTRIES: Last 5-10 entry signals from backtest for early entry detection
  // Used to bypass Trend Start Guard when current price is within ±1% of recent backtest entry
  recentBacktestEntries?: BacktestEntrySignal[];
  // SAFETY PAUSE: When no strategies pass risk filters, soldier is paused with 2h recheck loop
  safetyPausedAt?: number;          // Timestamp when safety pause was activated
  safetyPauseNextRecheckAt?: number; // Timestamp for next 2-hour safety recheck
  // CANDLE STALL PAUSE: When exchange fetch fails persistently, soldier is paused for safety
  stallDetectedAt?: number;           // Timestamp when stall was first detected
  stallError?: string;                // Specific error message from the failed exchange fetch
  stallRetryCount?: number;           // Number of retry attempts made so far
  stallNextRetryAt?: number;          // Timestamp for next retry attempt
  stallRetryPhase?: number;           // 1 = every 2h (3 attempts), 2 = every 4h (3 attempts)
  stallRecoveryBacktestDone?: boolean; // Whether ReBackTest was run after recovery
  // SIMULATION LOCK: Freeze strategy changes and optimization paths during locked-phase simulation runs.
  simulationStrategyLock?: {
    enabled: boolean;
    lockedAt?: number;
    reason?: string;
  };
}

// Configuration for which parameters to test during re-optimization
export interface ReoptimizeConfig {
  testSlTypes?: string[];          // e.g., ['fixed', 'atr1x', 'atr2x', 'atr3x', 'none']
  testTpTypes?: string[];          // e.g., ['none', '2x', '3x', '4x', '5x']
  testCheckIntervals?: string[];   // e.g., ['3m', '15m', '1h']
  testSmoothingLengths?: number[]; // e.g., [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  testMacdOptions?: boolean[];     // e.g., [true, false]
  testTfCombinations?: string[];   // e.g., ['1h+4h+1d', '1h+4h', '1h+1d', '4h+1d']
  testPeriods?: number[];          // e.g., [1, 3] or [1, 3, 7] - from original manual BT
}

// Original backtest configuration stored at soldier creation for ReBackTest consistency
export interface OriginalBTConfig {
  testPeriods: number[];           // Time periods tested (e.g., [1, 3])
  testTfCombinations: string[];    // TF combos tested (e.g., ['1h+4h+1d', '1h', '4h', '1d'])
  testCheckIntervals: string[];    // Check intervals tested (e.g., ['1h'] or ['3m', '15m', '1h'])
  testSlTypes: string[];           // SL types tested (e.g., ['atr1x', 'atr2x', 'atr3x', 'none'])
  testTpTypes: string[];           // TP types tested (e.g., ['none', '2x', '3x', '4x', '5x'])
  testSmoothingLengths: number[];  // Smoothing lengths tested (e.g., [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  testMacdOptions: boolean[];      // MACD options tested (e.g., [true, false])
  fees?: number;                   // Trading fees used in manual BT (e.g., 0.04 = 0.04%)
  slippage?: number;               // Slippage used in manual BT (e.g., 0.02 = 0.02%)
  createdAt: number;               // Timestamp when config was captured
  source: 'manual_bt' | 'deployment_modal' | 'legacy'; // Where config originated
}

// Recent backtest entry signal for early entry detection
export interface BacktestEntrySignal {
  timestamp: number;               // Entry timestamp from backtest
  price: number;                   // Entry price from backtest
  direction: 'long' | 'short';     // Entry direction
  tfCombination: string;           // TF combination that generated signal (e.g., '1h+4h+1d')
  smoothingLength: number;         // Smoothing length used
  useMacd: boolean;                // Whether MACD filter was used
  netPnlPercent?: number;          // PnL from this trade if completed in backtest
  exitReason?: string;             // How the trade exited (if applicable)
  source: 'manual_bt' | 'rebacktest' | 'reassignment'; // Where signal originated
}

// Smart Limit Order interface for missed entry recovery
export interface PendingLimitOrder {
  id: string;                      // Order ID (paper-generated or Binance order ID)
  type: 'limit';
  direction: 'long' | 'short';
  price: number;                   // Target entry price (original signal price ± buffer)
  originalSignalPrice: number;     // Exact price at crossover
  originalSignalTimestamp: number; // When the crossover signal occurred
  candleTimestamp: number;         // Candle timestamp of the signal
  createdAt: number;               // When order was placed
  expiresAt: number;               // Auto-cancel after 6 hours from signal time
  status: 'pending' | 'filled' | 'cancelled' | 'expired';
  reason: string;                  // Why this order was placed
  fastMA: number;                  // MA values at signal time
  slowMA: number;
  binanceOrderId?: string;         // Real Binance order ID for live mode
  positionSize: number;            // Position size for the order
  slippageBuffer: number;          // Buffer applied to price (e.g., 0.0005 = 0.05%)
}

export interface SignalEvent {
  soldierId: string;
  symbol: string;
  direction: 'long' | 'short';
  type: 'entry' | 'exit';
  price: number;
  timestamp: number;
  candleTimestamp: number;
  fastMA: number;
  slowMA: number;
  reason: string;
}

interface ConfluenceAutoOptimizationOptions {
  referenceTimestamp?: number;
}

interface ConfluenceAutoBacktestRunOptions {
  referenceTimestamp?: number;
}

interface ConfluenceGapRecoveryOptions {
  currentTimestamp?: number;
}

export class SoldierMonitor extends EventEmitter {
  private logger = Logger.getInstance();
  private candleCache: CandleCache;
  private soldiers: Map<string, SoldierConfig> = new Map();
  private monitorInterval: NodeJS.Timeout | null = null;
  private spotExchange: Exchange; // Binance Spot exchange client
  private isRunning = false;
  private configDir: string;
  private exchange: Exchange;
  private loopCount = 0;
  
  // AutoOptimizer instance for autonomous re-optimization
  private autoOptimizer: AutoOptimizer;
  
  // CandleFallbackService for robust candle fetching with retry/reconstruction
  private candleFallbackService: CandleFallbackService;
  
  // GapRecoveryService for startup gap filling
  private gapRecoveryService: GapRecoveryService;
  
  // Track soldiers currently being re-optimized (prevent concurrent re-optimizations)
  private reoptimizingSet: Set<string> = new Set();

  private reassigningSet: Set<string> = new Set();
  
  // Track which signal log entries have been saved to DB (by candleTimestamp)
  private savedSignalTimestamps: Map<string, Set<number>> = new Map();

  private confluenceAutoBacktestingSet: Set<string> = new Set();
  
  // Scheduled after-trade backtests aligned to checkIntervalTf grid
  // Key: soldierId, Value: scheduled timestamp (next checkIntervalTf boundary)
  private scheduledAfterTradeBacktests: Map<string, number> = new Map();
  
  // Monitor every 30 seconds (candles close every 3 minutes, so check twice per candle)
  private readonly MONITOR_INTERVAL_MS = 30 * 1000;

  private readonly CONFLUENCE_AUTO_BACKTEST_INTERVAL_MS = 8 * 60 * 60 * 1000;

  private setConfluenceReassignStatus(
    soldier: SoldierConfig,
    text: string,
    targetSymbol?: string
  ): void {
    if (!soldier.confluenceState) return;
    soldier.confluenceState.reassignStatusText = text;
    if (targetSymbol) soldier.confluenceState.reassignTargetSymbol = targetSymbol;
  }

  private clearConfluenceReassignStatus(soldier: SoldierConfig): void {
    if (!soldier.confluenceState) return;
    soldier.confluenceState.reassignStatusText = undefined;
    soldier.confluenceState.reassignTargetSymbol = undefined;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // BACKTEST SIGNAL EARLY ENTRY: Check if current price is near recent backtest entry
  // Allows bypassing Trend Start Guard when price is at or below backtest signal price
  // Asymmetric tolerance: unlimited downside (better price), +1.5% upside max
  // ═══════════════════════════════════════════════════════════════════════════
  private readonly EARLY_ENTRY_UPSIDE_TOLERANCE = 0.015; // +1.5% max above signal price

  /**
   * Check if current price is within tolerance of a recent backtest entry signal
   * Returns the matching signal if found, null otherwise
   */
  private checkBacktestSignalProximity(
    soldier: SoldierConfig,
    currentPrice: number,
    currentDirection: 'long' | 'short' | null
  ): BacktestEntrySignal | null {
    const entries = soldier.recentBacktestEntries;
    if (!entries || entries.length === 0) {
      return null;
    }

    const state = soldier.confluenceState;
    
    // Filter signals that match current TF alignment and price proximity
    // No age filter — backtest timestamps are historical, only price level matters
    for (const signal of entries) {
      // Skip if direction doesn't match current alignment
      // (currentDirection is what the current TF state suggests)
      if (currentDirection && signal.direction !== currentDirection) {
        continue;
      }

      // Direction-aware asymmetric price check:
      // LONG:  unlimited downside (buying cheaper = better), cap upside at +1.5%
      // SHORT: unlimited upside (selling higher = better), cap downside at -1.5%
      const priceDiffPct = (currentPrice - signal.price) / signal.price;
      const withinTolerance = signal.direction === 'long'
        ? priceDiffPct <= this.EARLY_ENTRY_UPSIDE_TOLERANCE   // LONG: current ≤ signal+1.5%
        : priceDiffPct >= -this.EARLY_ENTRY_UPSIDE_TOLERANCE; // SHORT: current ≥ signal-1.5%
      if (withinTolerance) {
        const diffStr = priceDiffPct >= 0 ? `+${(priceDiffPct * 100).toFixed(2)}%` : `${(priceDiffPct * 100).toFixed(2)}%`;
        console.log(`🎯 [EARLY ENTRY] Found matching backtest signal: ${signal.direction.toUpperCase()} @ $${signal.price.toFixed(6)} (current: $${currentPrice.toFixed(6)}, diff: ${diffStr})`);
        return signal;
      }
    }

    return null;
  }

  /**
   * Place a limit order at historical backtest signal price for early entry
   * Returns true if order was placed successfully
   */
  private async placeEarlyEntryLimitOrder(
    soldier: SoldierConfig,
    signal: BacktestEntrySignal,
    currentPrice: number
  ): Promise<boolean> {
    const { id, symbol, mode, capital, leverage = 1, marketType = 'Futures USD-M' } = soldier;
    const state = soldier.confluenceState;
    if (!state) return false;

    // Skip if already has pending order
    if (soldier.pendingLimitOrder) {
      console.log(`📊 [EARLY ENTRY] ${id.slice(-8)} skipping - already has pending order`);
      return false;
    }

    const now = Date.now();
    const orderId = `EARLY-${id.slice(-8)}-${now}`;
    
    // Calculate position size
    const positionSize = capital * leverage;
    
    // Use backtest signal price with small buffer for limit order
    const slippageBuffer = 0.0005; // 0.05% buffer
    const limitPrice = signal.direction === 'long'
      ? signal.price * (1 + slippageBuffer)  // Slightly above for long
      : signal.price * (1 - slippageBuffer); // Slightly below for short

    // Create pending limit order
    const pendingOrder: PendingLimitOrder = {
      id: orderId,
      type: 'limit',
      direction: signal.direction,
      price: limitPrice,
      originalSignalPrice: signal.price,
      originalSignalTimestamp: signal.timestamp,
      candleTimestamp: signal.timestamp,
      createdAt: now,
      expiresAt: now + (6 * 60 * 60 * 1000), // 6 hour expiry
      status: 'pending',
      reason: `Early entry from backtest signal (${signal.source})`,
      fastMA: 0, // Not applicable for confluence
      slowMA: 0,
      positionSize,
      slippageBuffer
    };

    // For live mode, place actual Binance limit order
    if (mode === 'live') {
      try {
        const binanceOrderId = await this.placeBinanceLimitOrder(soldier, pendingOrder);
        pendingOrder.binanceOrderId = binanceOrderId;
        console.log(`🎯 [EARLY ENTRY] ${id.slice(-8)} | LIVE limit order placed: ${binanceOrderId} | ${signal.direction.toUpperCase()} @ $${limitPrice.toFixed(6)}`);
      } catch (err: any) {
        console.error(`❌ [EARLY ENTRY] ${id.slice(-8)} | Failed to place Binance order:`, err.message);
        return false;
      }
    } else {
      console.log(`🎯 [EARLY ENTRY] ${id.slice(-8)} | PAPER limit order created | ${signal.direction.toUpperCase()} @ $${limitPrice.toFixed(6)}`);
    }

    // Save pending order to soldier
    soldier.pendingLimitOrder = pendingOrder;
    await this.saveSoldierState(soldier);

    // Note: Signal log entry will be added by the main processing loop via createConfluenceSignalLog

    return true;
  }

  private async runConfluenceOptimization(
    soldier: SoldierConfig,
    targetSymbol: string,
    retestMode: 'none' | 'quick' | 'full'
  ): Promise<ComboTestResult | null> {
    if (retestMode === 'none') return null;
    const state = soldier.confluenceState;
    if (!state) return null;

    const marketType = soldier.marketType || 'Futures USD-M';

    // ========================================
    // PRIORITY: Use originalBTConfig (from manual BT) > reoptimizeConfig > FULL defaults
    // This ensures Reassign uses IDENTICAL parameters to original manual backtest (same as ReBackTest)
    // ========================================
    const origConfig = soldier.originalBTConfig;
    const reoptConfig = soldier.reoptimizeConfig || {};

    // FULL DEFAULT PARAMETER SPACE: Used when originalBTConfig is missing (pre-fix soldiers)
    const DEFAULT_TF_COMBOS = ['1h+4h+1d', '1h+4h', '1h+1d', '4h+1d', '1h', '4h', '1d'];
    const DEFAULT_SMOOTHINGS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const DEFAULT_MACD_OPTIONS = [true, false];
    const DEFAULT_SL_TYPES = ['atr1x', 'atr2x', 'atr3x', 'none'];
    const DEFAULT_TP_TYPES = ['none', '2x', '3x', '4x', '5x'];

    const deployedInterval = state.checkIntervalTf || '1h';

    // PRIORITY: originalBTConfig > reoptimizeConfig > FULL defaults (NOT single deployed values)
    const testSlTypes = origConfig?.testSlTypes || reoptConfig.testSlTypes || DEFAULT_SL_TYPES;
    const testTpTypes = origConfig?.testTpTypes || reoptConfig.testTpTypes || DEFAULT_TP_TYPES;
    const testCheckIntervals = origConfig?.testCheckIntervals || reoptConfig.testCheckIntervals || [deployedInterval];
    const testSmoothingLengths = origConfig?.testSmoothingLengths || reoptConfig.testSmoothingLengths || DEFAULT_SMOOTHINGS;
    const testMacdOptions = origConfig?.testMacdOptions || reoptConfig.testMacdOptions || DEFAULT_MACD_OPTIONS;
    const testTfCombinations = origConfig?.testTfCombinations || reoptConfig.testTfCombinations || DEFAULT_TF_COMBOS;

    // Test periods: quick = [7], full = use originalBTConfig periods or [7, 14, 30]
    const testPeriods = retestMode === 'full'
      ? (origConfig?.testPeriods || reoptConfig.testPeriods || [7, 14, 30])
      : [7];

    // FEES/SLIPPAGE PARITY: Use same fees from original Manual BT (same as ReBackTest)
    const btFees = origConfig?.fees ?? 0.04;
    const btSlippage = origConfig?.slippage ?? 0.02;

    // Log configuration source for transparency
    const configSource = origConfig ? 'originalBTConfig' : (Object.keys(reoptConfig).length > 0 ? 'reoptimizeConfig' : 'deployed_values');
    console.log(`📋 [REASSIGN-LAF] Config source: ${configSource}`);
    console.log(`📋 [REASSIGN-LAF] TF Combinations: [${testTfCombinations.join(', ')}]`);
    console.log(`📋 [REASSIGN-LAF] Check Intervals: [${testCheckIntervals.join(', ')}]`);
    console.log(`📋 [REASSIGN-LAF] SL Types: [${testSlTypes.join(', ')}]`);
    console.log(`📋 [REASSIGN-LAF] TP Types: [${testTpTypes.join(', ')}]`);
    console.log(`📋 [REASSIGN-LAF] Smoothing: [${testSmoothingLengths.join(', ')}]`);
    console.log(`📋 [REASSIGN-LAF] MACD Options: [${testMacdOptions.map(v => v ? 'ON' : 'OFF').join(', ')}]`);
    console.log(`📋 [REASSIGN-LAF] Test Periods: [${testPeriods.join(', ')}] days`);
    console.log(`📋 [REASSIGN-LAF] Fees: ${btFees}%, Slippage: ${btSlippage}%`);

    const totalCombos = testSmoothingLengths.length * testMacdOptions.length * testTfCombinations.length *
                        testSlTypes.length * testTpTypes.length * testCheckIntervals.length * testPeriods.length;
    console.log(`🔁 [REASSIGN-LAF] Testing ${totalCombos} combinations for ${targetSymbol} with LAF engine`);

    // ========================================
    // USE LAF ENGINE (same as Manual BT and ReBackTest)
    // This ensures identical results across all optimization paths
    // ========================================
    const engine = new ConfluenceBacktestEngineLAF();
    const warmupDays = 60;
    const HOUR_MS = 60 * 60 * 1000;
    const DAY_MS = 24 * HOUR_MS;

    // Calculate period boundaries
    const minPeriod = Math.min(...testPeriods);
    const maxPeriod = Math.max(...testPeriods);

    // Create fetchOHLCV function for CandleCacheService
    const ccxtSymbol = targetSymbol.replace(/USDT$/, '/USDT') + (marketType === 'Futures USD-M' ? ':USDT' : '');
    const fetchOHLCV = async (sym: string, tf: string, since?: number, limit?: number) => {
      return this.exchange.fetchOHLCV(ccxtSymbol, tf, since, limit || 1000);
    };

    const cacheService = new CandleCacheService(db, fetchOHLCV);

    // Calculate BT_START and BT_END based on max period
    const maxPeriodBtStart = cacheService.calculateBTStart(maxPeriod);

    // BT_END: Use last completed LTF candle (aligned to smallest interval)
    const smallestInterval = testCheckIntervals.includes('3m') ? '3m' : testCheckIntervals.includes('15m') ? '15m' : '1h';
    const smallestMs = smallestInterval === '3m' ? 3*60*1000 : smallestInterval === '15m' ? 15*60*1000 : HOUR_MS;
    const now = Date.now();
    const btEnd = Math.floor(now / smallestMs) * smallestMs - smallestMs;

    // Warmup: extends from maxPeriod back, ending just before the most recent (shortest) period BT_START
    const latestPeriodBtStart = cacheService.calculateBTStart(minPeriod);
    const warmupEndTime = latestPeriodBtStart - 1;
    const warmupStartTime = maxPeriodBtStart - (warmupDays * DAY_MS);

    console.log(`📊 [REASSIGN-LAF] Fetching candles for ${targetSymbol}...`);
    console.log(`📊 [REASSIGN-LAF] BT_START(max): ${new Date(maxPeriodBtStart).toISOString()}, BT_START(min): ${new Date(latestPeriodBtStart).toISOString()}`);
    console.log(`📊 [REASSIGN-LAF] BT_END: ${new Date(btEnd).toISOString()} (last completed ${smallestInterval} candle)`);

    // Fetch warmup HTF candles (extended to cover all periods)
    const [warmup1hResult, warmup4hResult, warmup1dResult] = await Promise.all([
      cacheService.fetchCandles(targetSymbol, '1h', warmupStartTime, warmupEndTime),
      cacheService.fetchCandles(targetSymbol, '4h', warmupStartTime, warmupEndTime),
      cacheService.fetchCandles(targetSymbol, '1d', warmupStartTime, warmupEndTime),
    ]);

    const warmupCandles = {
      tf1h: warmup1hResult.candles.map(c => ({ timestamp: c.timestamp, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 })),
      tf4h: warmup4hResult.candles.map(c => ({ timestamp: c.timestamp, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 })),
      tf1d: warmup1dResult.candles.map(c => ({ timestamp: c.timestamp, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 })),
    };

    console.log(`📊 [REASSIGN-LAF] Warmup: 1h=${warmupCandles.tf1h.length}, 4h=${warmupCandles.tf4h.length}, 1d=${warmupCandles.tf1d.length}`);

    // Compute market context from RECENT warmup 1h candles (same as Manual BT and ReBackTest)
    const warmup1hForContext = warmupCandles.tf1h.slice(-24);
    const marketContext = warmup1hForContext.length >= 2
      ? computeMarketContextFromCandles(warmup1hForContext)
      : { volatility: 0, trendStrength: 0, regime: 'NORMAL' as const, trend: 'FLAT' as const };

    console.log(`📊 [REASSIGN-LAF] Market context: regime=${marketContext.regime}, trend=${marketContext.trend}`);

    // Helper: Slice warmup candles for a specific period's BT_START
    const sliceWarmupForPeriod = (warmup: typeof warmupCandles, periodBtStart: number) => {
      const tf1h = warmup.tf1h.filter(c => c.timestamp < periodBtStart).slice(-60);
      const tf4h = warmup.tf4h.filter(c => c.timestamp < periodBtStart).slice(-60);
      const tf1d = warmup.tf1d.filter(c => c.timestamp < periodBtStart).slice(-60);
      return { tf1h, tf4h, tf1d };
    };

    // Collect all results
    const allResults: ComboTestResult[] = [];

    // Test each check interval
    for (const checkInterval of testCheckIntervals) {
      // Fetch LTF candles for this interval (from max period BT_START to BT_END)
      const ltfResult = await cacheService.fetchCandles(targetSymbol, checkInterval, maxPeriodBtStart, btEnd);
      const ltfCandlesMapped = ltfResult.candles.map(c => ({
        timestamp: c.timestamp, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0
      }));

      console.log(`📊 [REASSIGN-LAF] LTF (${checkInterval}): ${ltfCandlesMapped.length} candles`);

      // Test each period
      for (const period of testPeriods) {
        const periodBtStart = maxPeriodBtStart + (maxPeriod - period) * DAY_MS;
        const periodWarmup = sliceWarmupForPeriod(warmupCandles, periodBtStart);
        const periodLtf = ltfCandlesMapped.filter(c => c.timestamp >= periodBtStart && c.timestamp <= btEnd);

        // Test each combination
        for (const smoothing of testSmoothingLengths) {
          for (const useMacd of testMacdOptions) {
            for (const tfCombo of testTfCombinations) {
              for (const slType of testSlTypes) {
                for (const tpType of testTpTypes) {
                  try {
                    const result = engine.runBacktestFast(periodWarmup, periodLtf, {
                      symbol: targetSymbol,
                      backtestDays: period,
                      warmupDays,
                      capital: soldier.capital,
                      leverage: soldier.leverage,
                      direction: soldier.direction,
                      smoothingLength: smoothing,
                      useMacdFilter: useMacd,
                      macdFast: state.macdFast,
                      macdSlow: state.macdSlow,
                      macdSignal: state.macdSignal,
                      tfCombination: tfCombo as any,
                      slType: slType as any,
                      hardSlPercent: state.hardSlPercent || 3,
                      tpType: tpType as any,
                      fees: btFees,
                      slippage: btSlippage,
                      checkInterval: checkInterval as any,
                      backtestStartTime: periodBtStart,
                      backtestEndTime: btEnd,
                    });

                    // Compute risk score using same logic as Manual BT and ReBackTest
                    const slEnabled = slType !== 'none';
                    const strategyMeta = buildStrategyMeta({
                      tfCombination: tfCombo,
                      checkInterval,
                      slType
                    });
                    const rawBreakdown = computeRiskScore(
                      { roi: result.netRoi, winRate: result.winRate, maxDrawdown: result.maxDrawdown, slHitRate: result.slHitRate },
                      strategyMeta,
                      marketContext
                    );
                    // CRITICAL: Apply same penalties as Manual BT and ReBackTest
                    const riskScoreBreakdown = applyTop3Penalties(rawBreakdown, strategyMeta, marketContext);

                    allResults.push({
                      smoothingLength: smoothing,
                      useMacdFilter: useMacd,
                      tfCombination: tfCombo,
                      slType,
                      tpType,
                      backtestDays: period,
                      checkInterval,
                      fees: btFees,
                      slippage: btSlippage,
                      reinvestmentRate: 0,
                      netRoi: result.netRoi,
                      winRate: result.winRate,
                      totalTrades: result.totalTrades,
                      maxDrawdown: result.maxDrawdown,
                      profitFactor: result.profitFactor,
                      avgTradePercent: result.avgTradePercent,
                      riskScore: riskScoreBreakdown.finalScore,
                      slEnabled,
                      regimeFit: riskScoreBreakdown.regimeFit,
                      slHitRate: result.slHitRate,
                      tradeLog: result.tradeLog || [],
                      comboKey: `S${smoothing}_${useMacd ? 'M' : 'N'}_${tfCombo}_${slType}_${tpType}_${period}d_${checkInterval}`,
                    });
                  } catch (err) {
                    // Skip failed combinations silently
                  }
                }
              }
            }
          }
        }
      }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // RISK FILTERS: Reject unsafe strategies before selection
    // Filters: winRate >= 60%, maxConsecLosses <= 3, tradesPerDay <= 3, ROI > 0, maxDD <= 10%
    // ═══════════════════════════════════════════════════════════════════════
    const safeResults = allResults.filter(r => {
      const filterResult = passesStrategyRiskFilters({
        winRate: r.winRate,
        netRoi: r.netRoi,
        totalTrades: r.totalTrades,
        backtestDays: r.backtestDays,
        maxDrawdown: r.maxDrawdown,
        tradeLog: r.tradeLog || [],
      });
      if (!filterResult.passed) {
        // Log first few rejections for visibility
        if (allResults.indexOf(r) < 3) {
          console.log(`🚫 [REASSIGN-LAF] Rejected ${r.comboKey}: ${filterResult.failures.join(', ')}`);
        }
      }
      return filterResult.passed;
    });

    // Sort by riskScore descending (same as Manual BT and ReBackTest)
    safeResults.sort((a, b) => b.riskScore - a.riskScore);

    console.log(`✅ [REASSIGN-LAF] Completed ${allResults.length} combinations, ${safeResults.length} passed risk filters`);
    if (safeResults.length > 0) {
      console.log(`🏆 [REASSIGN-LAF] Best safe: ${safeResults[0].comboKey} = RiskScore ${safeResults[0].riskScore.toFixed(2)} (ROI: ${safeResults[0].netRoi.toFixed(2)}%)`);
    } else {
      console.log(`⚠️ [REASSIGN-LAF] NO strategies passed risk filters out of ${allResults.length} tested`);
    }

    return safeResults[0] || null;
  }

  private async startConfluenceReassignBacktestAndApply(soldier: SoldierConfig): Promise<void> {
    const pending = soldier.pendingReassign;
    const state = soldier.confluenceState;
    if (!pending || !state) return;

    if (this.reassigningSet.has(soldier.id)) return;
    this.reassigningSet.add(soldier.id);

    (async () => {
      try {
        if (!soldier.pendingReassign || soldier.position !== 'flat') return;
        const p = soldier.pendingReassign;

        if (p.backtestAttempts >= 3) {
          p.stage = 'FAILED';
          p.stageStartedAt = Date.now();
          this.setConfluenceReassignStatus(
            soldier,
            `BACKTEST FAILED 3x — using existing settings for ${p.newSymbol}`,
            p.newSymbol
          );
          await this.saveSoldierState(soldier);
          return;
        }

        p.stage = 'BACKTESTING';
        p.stageStartedAt = Date.now();
        p.backtestAttempts += 1;
        this.setConfluenceReassignStatus(
          soldier,
          `RUNNING BACKTEST ON ${p.newSymbol}... (this may take 1-2 minutes)` ,
          p.newSymbol
        );
        await this.saveSoldierState(soldier);

        let best: ComboTestResult | null = null;
        try {
          best = await this.runConfluenceOptimization(soldier, p.newSymbol, p.retestMode);
          p.backtestLastError = undefined;
        } catch (err: any) {
          p.backtestLastError = err?.message || String(err);
          this.logger.error(`[CONFLUENCE REASSIGN] ${soldier.id} backtest attempt failed`, err);
          await this.saveSoldierState(soldier);
          return;
        }

        p.stage = 'APPLYING_SETTINGS';
        p.stageStartedAt = Date.now();
        this.setConfluenceReassignStatus(soldier, `APPLYING OPTIMAL SETTINGS FOR ${p.newSymbol}`, p.newSymbol);

        if (best) {
          state.smoothingLength = best.smoothingLength;
          state.useMacdFilter = best.useMacdFilter;
          state.tfCombination = best.tfCombination as any;
          // Deploy slType, tpType, checkIntervalTf, riskScore (same as ReBackTest)
          (state as any).slType = best.slType;
          (state as any).tpType = best.tpType;
          if (best.checkInterval) state.checkIntervalTf = best.checkInterval as any;
          (state as any).lastRiskScore = best.riskScore;
          // Update TF flags from tfCombination
          const tfCombo = best.tfCombination || '1h+4h+1d';
          state.use1h = tfCombo.includes('1h');
          state.use4h = tfCombo.includes('4h');
          state.use1d = tfCombo.includes('1d');
          
          // ═══════════════════════════════════════════════════════════════════════
          // STORE RECENT BACKTEST ENTRIES for early entry detection on new coin
          // Extract last 5 entry signals from backtest tradeLog
          // ═══════════════════════════════════════════════════════════════════════
          if (best.tradeLog && best.tradeLog.length > 0) {
            soldier.recentBacktestEntries = best.tradeLog
              .slice(-5)
              .map(trade => ({
                timestamp: new Date(trade.entryTime).getTime(),
                price: trade.entryPrice,
                direction: trade.direction as 'long' | 'short',
                tfCombination: best.tfCombination,
                smoothingLength: best.smoothingLength,
                useMacd: best.useMacdFilter,
                netPnlPercent: trade.netPnlPercent,
                exitReason: trade.exitReason,
                source: 'reassignment' as const
              }));
            console.log(`🎯 [REASSIGN] ${soldier.id.slice(-8)} | Stored ${soldier.recentBacktestEntries.length} recent backtest entries for early entry detection`);
          } else {
            soldier.recentBacktestEntries = [];
          }
        }

        const oldSymbol = soldier.symbol;
        soldier.symbol = p.newSymbol;
        state.tf1h = null;
        state.tf4h = null;
        state.tf1d = null;
        state.lastCheckTimestamp = null;
        soldier.lastProcessedCandleTimestamp = null;

        state.hasSeenFirstReversal = false;
        state.guardActivatedAt = Date.now();
        state.lastTrackedSymbol = p.newSymbol;
        state.prevHAColors = undefined;
        state.prevMACDDirections = undefined;

        p.stage = 'WAITING_TREND_START';
        p.stageStartedAt = Date.now();
        p.noReversalAlertAt = Date.now() + (48 * 60 * 60 * 1000);
        p.noReversalAlerted = false;
        this.setConfluenceReassignStatus(soldier, `WAITING FOR TREND START ON ${p.newSymbol}`, p.newSymbol);

        console.log(`🔁 [CONFLUENCE REASSIGN] ${soldier.id.slice(-8)} | ${oldSymbol} → ${p.newSymbol} | Settings applied, waiting for trend start`);
        await this.saveSoldierState(soldier);
      } finally {
        this.reassigningSet.delete(soldier.id);
      }
    })();
  }

  constructor(candleCache: CandleCache, configDir: string) {
    super();
    this.candleCache = candleCache;
    this.configDir = configDir;
    
    console.log(`🎖️ [MONITOR] Constructor called with configDir: ${configDir}`);
    
    // Initialize Binance USDM Futures exchange client for direct candle fetching
    this.exchange = new ccxt.binanceusdm({
      enableRateLimit: true,
      options: {
        defaultType: 'future',
        adjustForTimeDifference: true
      }
    });
    
    // Initialize Binance Spot exchange client for Spot USDT/USDC markets
    this.spotExchange = new ccxt.binance({
      enableRateLimit: true,
      options: {
        defaultType: 'spot',
        adjustForTimeDifference: true
      }
    });
    
    // Initialize AutoOptimizer for autonomous re-optimization
    this.autoOptimizer = new AutoOptimizer();
    console.log(`🤖 [MONITOR] AutoOptimizer initialized`);
    
    // Initialize CandleFallbackService for robust candle fetching
    this.candleFallbackService = getCandleFallbackService();
    console.log(`🛡️ [MONITOR] CandleFallbackService initialized`);
    
    // Initialize GapRecoveryService for startup gap filling
    this.gapRecoveryService = new GapRecoveryService(this.exchange, this.spotExchange);
    this.gapRecoveryService.on('progress', (progress: RecoveryProgress) => {
      this.emit('gapRecoveryProgress', progress);
    });
    console.log(`🔄 [MONITOR] GapRecoveryService initialized`);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // HELPER METHODS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Generate strategy string (e.g., "HMA 75/250")
   */
  private getStrategyString(strategy: StrategyConfig): string {
    return `${strategy.maType} ${strategy.fast}/${strategy.slow}`;
  }

  /**
   * Generate a paper order ID (simulated)
   */
  private generatePaperOrderId(): string {
    return `PAPER_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
  }

  /**
   * Simulate slippage for paper trading (0.01% to 0.05% typical for futures)
   */
  private simulateSlippage(price: number, direction: 'long' | 'short', isEntry: boolean): { fillPrice: number; slippagePercent: number } {
    // Slippage is always unfavorable: 
    // - Entry long: fill higher than signal
    // - Entry short: fill lower than signal
    // - Exit long: fill lower than signal
    // - Exit short: fill higher than signal
    const slippageBps = 1 + Math.random() * 4; // 1-5 basis points (0.01% - 0.05%)
    const slippagePercent = slippageBps / 100;
    
    let fillPrice: number;
    if (isEntry) {
      fillPrice = direction === 'long' 
        ? price * (1 + slippagePercent / 100) 
        : price * (1 - slippagePercent / 100);
    } else {
      fillPrice = direction === 'long'
        ? price * (1 - slippagePercent / 100)  // Exiting long = selling, worse fill
        : price * (1 + slippagePercent / 100); // Exiting short = buying, worse fill
    }
    
    return { fillPrice, slippagePercent };
  }

  /**
   * Add signal log entry with rolling buffer
   * Emits 'signalLogUpdate' event for real-time UI updates
   */
  private addSignalLogEntry(soldier: SoldierConfig, entry: SignalLogEntry): void {
    if (!soldier.signalLog) {
      soldier.signalLog = [];
    }
    
    soldier.signalLog.push(entry);
    
    // Enforce rolling buffer limit
    if (soldier.signalLog.length > MAX_SIGNAL_LOG_ENTRIES) {
      soldier.signalLog = soldier.signalLog.slice(-MAX_SIGNAL_LOG_ENTRIES);
    }
    
    // Emit event for real-time UI updates via WebSocket
    this.emit('signalLogUpdate', {
      soldierId: soldier.id,
      newEntry: entry
    });
  }

  /**
   * Initialize missing fields for existing soldiers (backward compatibility)
   */
  private ensureSoldierFields(soldier: SoldierConfig): void {
    if (!soldier.signalLog) soldier.signalLog = [];
    if (!soldier.tradeLog) soldier.tradeLog = [];
    if (!soldier.simulationStrategyLock) {
      soldier.simulationStrategyLock = { enabled: false };
    } else if (typeof soldier.simulationStrategyLock.enabled !== 'boolean') {
      soldier.simulationStrategyLock.enabled = false;
    }
    if (soldier.reinvestmentRate === undefined) soldier.reinvestmentRate = 0.5; // Default 50%
    if (soldier.initialCapital === undefined) soldier.initialCapital = soldier.capital;
    // AUTONOMOUS MODE: Default to disabled (existing soldiers unchanged)
    if (soldier.autoOptimize === undefined) soldier.autoOptimize = false;
    if (soldier.autoOptimizeBacktestDays === undefined) soldier.autoOptimizeBacktestDays = 2;
    if (soldier.reoptimizeCount === undefined) soldier.reoptimizeCount = 0;

    if (soldier.optimizationFrequency === undefined) soldier.optimizationFrequency = 'never';

    // Initialize PulseHunter state if strategy is pulsehunter
    if (soldier.strategyType === 'pulsehunter') {
      if (!soldier.pulseHunterConfig) {
        soldier.pulseHunterConfig = { ...DEFAULT_PULSEHUNTER_CONFIG };
      }
      if (!soldier.pulseHunterState) {
        soldier.pulseHunterState = { ...DEFAULT_PULSEHUNTER_STATE };
      }
    }

    if (soldier.strategyType === 'confluence' && soldier.confluenceState) {
      const state: any = soldier.confluenceState as any;
      if (!state.autoBacktest) state.autoBacktest = {};
      if (state.autoBacktest.inProgress === undefined) state.autoBacktest.inProgress = false;
      if (state.autoBacktest.pendingApply === undefined) state.autoBacktest.pendingApply = false;
      if (state.autoBacktest.pendingSettings === undefined) state.autoBacktest.pendingSettings = null;
      if (state.autoBacktest.lastCompletedAt === undefined) state.autoBacktest.lastCompletedAt = null;
      if (state.autoBacktest.lastSettingsAppliedAt === undefined) state.autoBacktest.lastSettingsAppliedAt = null;
      if (!state.autoBacktest.inProgress) {
        state.autoBacktest.nextScheduledAt = this.computeNextConfluenceAutoBacktestAt(soldier);
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // UNIVERSAL TRADE STATE GUARD: One open trade per soldier
  // Called from ALL exit paths and entry paths to prevent:
  //   - ORPHANED_OPEN_TRADE  (open trade left behind after exit)
  //   - ENTRY_PRICE_INHERITED (duplicate trade copies old entry data)
  //   - DUPLICATE_TRADE_STATE (two trades open simultaneously)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Close any existing open trade in tradeLog with the given exit data.
   * Returns the closed trade if one was found, or null if no open trade existed.
   *
   * Usage:
   *   - Exit paths: call BEFORE creating a new closed trade entry.
   *     If this returns a trade, skip creating a new entry (the open one was closed in-place).
   *   - Entry paths: call BEFORE pushing a new open trade entry.
   *     If this returns a trade, the orphaned open was force-closed first.
   */
  private closeExistingOpenTrade(
    soldier: SoldierConfig,
    exitData?: {
      exitTime: string;
      exitTimestamp: number;
      exitPrice: number | null;
      exitCandleTimestamp?: number;
      exitSignalPrice?: number;
      exitSlippagePercent?: number;
      exitFees?: number;
      exitOrderId?: string;
      exitReason?: string;
      pnlPercent?: number | null;
      pnlDollar?: number;
      grossPnlPercent?: number;
      totalFees?: number;
    }
  ): TradeLogEntry | null {
    if (!soldier.tradeLog || soldier.tradeLog.length === 0) return null;

    const openIdx = soldier.tradeLog.findIndex(
      (t: TradeLogEntry) => t.status === 'open'
    );
    if (openIdx < 0) return null;

    const openTrade = soldier.tradeLog[openIdx];

    if (exitData) {
      // Full close: apply exit data to the existing open trade
      openTrade.exitTime = exitData.exitTime;
      openTrade.exitTimestamp = exitData.exitTimestamp;
      openTrade.exitPrice = exitData.exitPrice;
      if (exitData.exitCandleTimestamp !== undefined) openTrade.exitCandleTimestamp = exitData.exitCandleTimestamp;
      if (exitData.exitSignalPrice !== undefined) openTrade.exitSignalPrice = exitData.exitSignalPrice;
      if (exitData.exitSlippagePercent !== undefined) openTrade.exitSlippagePercent = exitData.exitSlippagePercent;
      if (exitData.exitFees !== undefined) openTrade.exitFees = exitData.exitFees;
      if (exitData.exitOrderId !== undefined) openTrade.exitOrderId = exitData.exitOrderId;
      if (exitData.exitReason !== undefined) openTrade.exitReason = exitData.exitReason;
      if (exitData.pnlPercent !== undefined) openTrade.pnlPercent = exitData.pnlPercent;
      if (exitData.pnlDollar !== undefined) openTrade.pnlDollar = exitData.pnlDollar;
      if (exitData.grossPnlPercent !== undefined) openTrade.grossPnlPercent = exitData.grossPnlPercent;
      if (exitData.totalFees !== undefined) openTrade.totalFees = exitData.totalFees;
    } else {
      // Force-close without exit data (orphan cleanup at entry time)
      openTrade.exitTime = new Date().toISOString();
      openTrade.exitTimestamp = Date.now();
      openTrade.exitPrice = openTrade.entryPrice; // Flat close at entry price
      openTrade.exitReason = 'ORPHAN_CLEANUP';
      openTrade.pnlPercent = 0;
      openTrade.pnlDollar = 0;
      openTrade.grossPnlPercent = 0;
      openTrade.totalFees = 0;
    }

    openTrade.status = 'closed';

    console.log(
      `🔧 [TRADE STATE] ${soldier.id.slice(-8)} | Closed existing open trade #${openTrade.id} ` +
      `(entry @ ${openTrade.entryPrice}) | reason: ${openTrade.exitReason || 'exit'}`
    );

    return openTrade;
  }

  private getConfluenceAutoBacktestFields(soldier: SoldierConfig): any | null {
    const state: any = soldier.confluenceState as any;
    if (!state) return null;
    if (!state.autoBacktest) state.autoBacktest = {};
    return state.autoBacktest;
  }

  private computeNextConfluenceAutoBacktestAt(soldier: SoldierConfig): number | null {
    if (!soldier.autoOptimize) return null;
    const freq = soldier.optimizationFrequency || 'never';
    if (freq !== 'every_8h' && freq !== 'whichever_first') return null;

    const fields = this.getConfluenceAutoBacktestFields(soldier);
    const base = Math.max(fields?.lastCompletedAt || 0, Date.now());
    const nextBoundaryAt = this.computeNextUtcConfluenceBacktestBoundary(base);
    const jitterMs = Math.floor(Math.random() * (2 * 60 * 1000));
    return nextBoundaryAt + jitterMs;
  }

  private computeNextUtcConfluenceBacktestBoundary(baseTimestamp: number): number {
    const d = new Date(baseTimestamp);
    const dayStartUtc = Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate(),
      0, 0, 0, 0
    );

    const eightHoursMs = 8 * 60 * 60 * 1000;
    const candidates = [
      dayStartUtc,
      dayStartUtc + eightHoursMs,
      dayStartUtc + 2 * eightHoursMs,
      dayStartUtc + 3 * eightHoursMs,
    ];

    for (const ts of candidates) {
      if (ts > baseTimestamp) return ts;
    }

    return dayStartUtc + 3 * eightHoursMs;
  }

  private extractConfluenceSettingsSnapshot(soldier: SoldierConfig): any {
    const state = soldier.confluenceState;
    if (!state) return null;
    return {
      smoothingLength: state.smoothingLength,
      useMacdFilter: state.useMacdFilter,
      tfCombination: state.tfCombination,
      checkIntervalTf: state.checkIntervalTf,
      hardSlPercent: state.hardSlPercent
    };
  }

  private applyConfluenceSettingsSnapshot(soldier: SoldierConfig, snapshot: any): void {
    const state = soldier.confluenceState;
    if (!state || !snapshot) return;

    state.smoothingLength = snapshot.smoothingLength ?? state.smoothingLength;
    state.useMacdFilter = snapshot.useMacdFilter ?? state.useMacdFilter;
    state.tfCombination = snapshot.tfCombination ?? state.tfCombination;
    state.checkIntervalTf = snapshot.checkIntervalTf ?? state.checkIntervalTf;
    if (typeof snapshot.hardSlPercent === 'number') state.hardSlPercent = snapshot.hardSlPercent;

    state.tf1h = null;
    state.tf4h = null;
    state.tf1d = null;
    state.lastCheckTimestamp = null;

    // NOTE: Do NOT reset hasSeenFirstReversal here.
    // Guard should only reset on initial deploy or coin reassignment (not ReBackTest settings changes).
    // prevHAColors/prevMACDDirections are preserved so reversal tracking continues seamlessly.
  }

  private applyPendingConfluenceAutoBacktestSettingsIfAny(soldier: SoldierConfig): void {
    const state: any = soldier.confluenceState as any;
    if (!state?.autoBacktest?.pendingApply || !state.autoBacktest.pendingSettings) return;

    if (this.isSimulationStrategyLocked(soldier)) {
      // Locked simulation phase must never apply pending strategy updates.
      state.autoBacktest.pendingApply = false;
      state.autoBacktest.pendingSettings = null;
      return;
    }

    const pending = state.autoBacktest.pendingSettings;
    this.applyConfluenceSettingsSnapshot(soldier, pending);
    if (typeof pending.slType === 'string') state.slType = pending.slType;
    if (typeof pending.tpType === 'string') state.tpType = pending.tpType;
    if (typeof pending.riskScore === 'number') state.lastRiskScore = pending.riskScore;
    state.autoBacktest.pendingApply = false;
    state.autoBacktest.pendingSettings = null;
    state.autoBacktest.lastSettingsAppliedAt = Date.now();
  }

  private confluenceSettingsChanged(oldS: any, newS: any): boolean {
    return JSON.stringify(oldS || null) !== JSON.stringify(newS || null);
  }

  private isSimulationStrategyLocked(soldier: SoldierConfig): boolean {
    return Boolean(soldier.simulationStrategyLock?.enabled);
  }

  private async runConfluenceAutoOptimization(
    soldier: SoldierConfig,
    targetSymbol: string,
    backtestDays: number,
    options: ConfluenceAutoOptimizationOptions = {}
  ): Promise<{ best: ComboTestResult | null; topResults: ComboTestResult[] }> {
    const state = soldier.confluenceState;
    if (!state) return { best: null, topResults: [] };

    const marketType = soldier.marketType || 'Futures USD-M';
    
    // PRIORITY: Use originalBTConfig (from manual BT) > reoptimizeConfig > defaults
    // This ensures ReBackTest uses IDENTICAL parameters to original manual backtest
    const origConfig = soldier.originalBTConfig;
    const reoptConfig = soldier.reoptimizeConfig || {};
    
    // FULL DEFAULT PARAMETER SPACE: Used when originalBTConfig is missing (pre-fix soldiers)
    // Matches the same defaults as the Manual BT endpoint (/api/backtest/confluence/laf/multi)
    const DEFAULT_TF_COMBOS = ['1h+4h+1d', '1h+4h', '1h+1d', '4h+1d', '1h', '4h', '1d'];
    const DEFAULT_SMOOTHINGS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const DEFAULT_MACD_OPTIONS = [true, false];
    const DEFAULT_SL_TYPES = ['atr1x', 'atr2x', 'atr3x', 'none'];
    const DEFAULT_TP_TYPES = ['none', '2x', '3x', '4x', '5x'];

    const deployedInterval = state.checkIntervalTf || '1h';
    
    // PRIORITY: originalBTConfig > reoptimizeConfig > FULL defaults (NOT single deployed values)
    // Previously fell back to [deployedSlType] etc. (1 combo) — this was the root cause of
    // auto-ReBackTest failing to find winning strategies that manual BT easily finds.
    const testSlTypes = origConfig?.testSlTypes || reoptConfig.testSlTypes || DEFAULT_SL_TYPES;
    const testTpTypes = origConfig?.testTpTypes || reoptConfig.testTpTypes || DEFAULT_TP_TYPES;
    const testCheckIntervals = origConfig?.testCheckIntervals || reoptConfig.testCheckIntervals || [deployedInterval];
    const testSmoothingLengths = origConfig?.testSmoothingLengths || reoptConfig.testSmoothingLengths || DEFAULT_SMOOTHINGS;
    const testMacdOptions = origConfig?.testMacdOptions || reoptConfig.testMacdOptions || DEFAULT_MACD_OPTIONS;
    const testTfCombinations = origConfig?.testTfCombinations || reoptConfig.testTfCombinations || DEFAULT_TF_COMBOS;
    
    // CRITICAL: Use original test periods instead of autoOptimizeBacktestDays
    const maxDays = Math.max(1, Math.min(30, backtestDays));
    const testPeriods = origConfig?.testPeriods || reoptConfig.testPeriods || [maxDays];
    
    // FEES/SLIPPAGE PARITY: Use same fees from original Manual BT, fallback to standard defaults
    const btFees = origConfig?.fees ?? 0.04;
    const btSlippage = origConfig?.slippage ?? 0.02;
    
    // Log configuration source for transparency - DETAILED DEBUG OUTPUT
    const configSource = origConfig ? 'originalBTConfig' : (Object.keys(reoptConfig).length > 0 ? 'reoptimizeConfig' : 'deployed_values');
    console.log(`📋 [REBACKTEST-LAF] Config source: ${configSource}`);
    console.log(`📋 [REBACKTEST-LAF] TF Combinations: [${testTfCombinations.join(', ')}]`);
    console.log(`📋 [REBACKTEST-LAF] Check Intervals: [${testCheckIntervals.join(', ')}]`);
    console.log(`📋 [REBACKTEST-LAF] SL Types: [${testSlTypes.join(', ')}]`);
    console.log(`📋 [REBACKTEST-LAF] TP Types: [${testTpTypes.join(', ')}]`);
    console.log(`📋 [REBACKTEST-LAF] Smoothing: [${testSmoothingLengths.join(', ')}]`);
    console.log(`📋 [REBACKTEST-LAF] MACD Options: [${testMacdOptions.map(v => v ? 'ON' : 'OFF').join(', ')}]`);
    console.log(`📋 [REBACKTEST-LAF] Test Periods: [${testPeriods.join(', ')}] days`);
    console.log(`📋 [REBACKTEST-LAF] Fees: ${btFees}%, Slippage: ${btSlippage}%`);
    if (origConfig) {
      console.log(`📋 [REBACKTEST-LAF] originalBTConfig.source: ${origConfig.source || 'unknown'}`);
      console.log(`📋 [REBACKTEST-LAF] originalBTConfig.createdAt: ${origConfig.createdAt ? new Date(origConfig.createdAt).toISOString() : 'unknown'}`);
    }

    const totalCombos = testSmoothingLengths.length * testMacdOptions.length * testTfCombinations.length * 
                        testSlTypes.length * testTpTypes.length * testCheckIntervals.length * testPeriods.length;
    console.log(`🔄 [REBACKTEST-LAF] Testing ${totalCombos} combinations with LAF engine (same as Manual BT)`);

    // ========================================
    // USE LAF ENGINE (same as Manual BT endpoint)
    // This ensures identical results between Manual BT and ReBackTest
    // ========================================
    const engine = new ConfluenceBacktestEngineLAF();
    const warmupDays = 60;
    const HOUR_MS = 60 * 60 * 1000;
    const DAY_MS = 24 * HOUR_MS;
    
    // Calculate period boundaries
    const minPeriod = Math.min(...testPeriods);
    const maxPeriod = Math.max(...testPeriods);
    
    // Create fetchOHLCV function for CandleCacheService
    // CRITICAL: Use exchange.fetchOHLCV directly (like Manual BT) to properly pass 'since' parameter
    // Previous adapter ignored 'since', causing incomplete historical data for short-interval backtests
    const ccxtSymbol = targetSymbol.replace(/USDT$/, '/USDT') + (marketType === 'Futures USD-M' ? ':USDT' : '');
    const fetchOHLCV = async (sym: string, tf: string, since?: number, limit?: number) => {
      return this.exchange.fetchOHLCV(ccxtSymbol, tf, since, limit || 1000);
    };
    
    const cacheService = new CandleCacheService(db, fetchOHLCV);
    const referenceNow = options.referenceTimestamp ?? Date.now();
    const referenceDate = new Date(referenceNow);
    const referenceMidnightUtc = Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate(),
      0, 0, 0, 0
    );
    
    // Calculate BT_START and BT_END based on max period (for proper warmup)
    const maxPeriodBtStart = referenceMidnightUtc - (maxPeriod * DAY_MS);
    
    // ═══════════════════════════════════════════════════════════════════════
    // BT_END: Use last completed LTF candle for ALL period lengths
    // Uses smallest (most granular) check interval so BT_END aligns for all intervals
    // ═══════════════════════════════════════════════════════════════════════
    const smallestInterval = testCheckIntervals.includes('3m') ? '3m' : testCheckIntervals.includes('15m') ? '15m' : '1h';
    const smallestMs = smallestInterval === '3m' ? 3*60*1000 : smallestInterval === '15m' ? 15*60*1000 : HOUR_MS;
    const btEnd = Math.floor(referenceNow / smallestMs) * smallestMs - smallestMs;
    
    // ═══════════════════════════════════════════════════════════════════════
    // CRITICAL FIX #2: Use IDENTICAL warmup fetching as Manual BT endpoint
    // Manual BT extends warmup to cover ALL periods (from maxPeriod to minPeriod)
    // and uses candles ending at latestPeriodBtStart for market context
    // Previously: warmupEndTime = maxPeriodBtStart ← WRONG! Used old candles!
    // ═══════════════════════════════════════════════════════════════════════
    const latestPeriodBtStart = referenceMidnightUtc - (minPeriod * DAY_MS); // Most recent BT_START
    
    // Fetch warmup that covers from maxPeriod back to minPeriod (like Manual BT)
    // warmupEndTime should be at latestPeriodBtStart - 1 (just before most recent BT_START)
    const warmupEndTime = latestPeriodBtStart - 1;
    const warmupStartTime = maxPeriodBtStart - (warmupDays * DAY_MS);
    
    console.log(`📊 [REBACKTEST-LAF] Fetching candles for ${targetSymbol}...`);
    console.log(`📊 [REBACKTEST-LAF] Reference now: ${new Date(referenceNow).toISOString()}`);
    console.log(`📊 [REBACKTEST-LAF] BT_START(max): ${new Date(maxPeriodBtStart).toISOString()}, BT_START(min): ${new Date(latestPeriodBtStart).toISOString()}`);
    console.log(`📊 [REBACKTEST-LAF] BT_END: ${new Date(btEnd).toISOString()} (last completed ${smallestInterval} candle)`);
    console.log(`📊 [REBACKTEST-LAF] Warmup end: ${new Date(warmupEndTime).toISOString()} (extends to latest period for market context)`);
    
    // Fetch warmup HTF candles (extended to cover all periods like Manual BT)
    const [warmup1hResult, warmup4hResult, warmup1dResult] = await Promise.all([
      cacheService.fetchCandles(targetSymbol, '1h', warmupStartTime, warmupEndTime),
      cacheService.fetchCandles(targetSymbol, '4h', warmupStartTime, warmupEndTime),
      cacheService.fetchCandles(targetSymbol, '1d', warmupStartTime, warmupEndTime),
    ]);
    const warmup1h = warmup1hResult.candles;
    const warmup4h = warmup4hResult.candles;
    const warmup1d = warmup1dResult.candles;
    
    const warmupCandles = {
      tf1h: warmup1h.map(c => ({ timestamp: c.timestamp, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 })),
      tf4h: warmup4h.map(c => ({ timestamp: c.timestamp, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 })),
      tf1d: warmup1d.map(c => ({ timestamp: c.timestamp, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 })),
    };
    
    console.log(`📊 [REBACKTEST-LAF] Warmup: 1h=${warmupCandles.tf1h.length}, 4h=${warmupCandles.tf4h.length}, 1d=${warmupCandles.tf1d.length}`);
    
    // Compute market context from RECENT warmup 1h candles (same as Manual BT)
    // Uses candles ending just before latestPeriodBtStart for accurate market context
    const warmup1hForContext = warmupCandles.tf1h.slice(-24);
    const marketContext = warmup1hForContext.length >= 2
      ? computeMarketContextFromCandles(warmup1hForContext)
      : { volatility: 0, trendStrength: 0, regime: 'NORMAL' as const, trend: 'FLAT' as const };
    
    console.log(`📊 [REBACKTEST-LAF] Market context from ${warmup1hForContext.length} recent 1h candles: regime=${marketContext.regime}, trend=${marketContext.trend}`);
    
    // Helper: Slice warmup candles for a specific period's BT_START
    const sliceWarmupForPeriod = (warmup: typeof warmupCandles, periodBtStart: number) => {
      const tf1h = warmup.tf1h.filter(c => c.timestamp < periodBtStart).slice(-60);
      const tf4h = warmup.tf4h.filter(c => c.timestamp < periodBtStart).slice(-60);
      const tf1d = warmup.tf1d.filter(c => c.timestamp < periodBtStart).slice(-60);
      return { tf1h, tf4h, tf1d };
    };
    
    // Collect all results
    const allResults: ComboTestResult[] = [];
    
    // Test each check interval
    for (const checkInterval of testCheckIntervals) {
      // Fetch LTF candles for this interval (from max period BT_START to BT_END)
      const ltfResult = await cacheService.fetchCandles(targetSymbol, checkInterval, maxPeriodBtStart, btEnd);
      const ltfCandlesMapped = ltfResult.candles.map(c => ({ 
        timestamp: c.timestamp, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume || 0 
      }));
      
      console.log(`📊 [REBACKTEST-LAF] LTF (${checkInterval}): ${ltfCandlesMapped.length} candles`);
      
      // Test each period
      for (const period of testPeriods) {
        const periodBtStart = maxPeriodBtStart + (maxPeriod - period) * DAY_MS;
        const periodWarmup = sliceWarmupForPeriod(warmupCandles, periodBtStart);
        const periodLtf = ltfCandlesMapped.filter(c => c.timestamp >= periodBtStart && c.timestamp <= btEnd);
        
        // Test each combination
        for (const smoothing of testSmoothingLengths) {
          for (const useMacd of testMacdOptions) {
            for (const tfCombo of testTfCombinations) {
              for (const slType of testSlTypes) {
                for (const tpType of testTpTypes) {
                  try {
                    const result = engine.runBacktestFast(periodWarmup, periodLtf, {
                      symbol: targetSymbol,
                      backtestDays: period,
                      warmupDays,
                      capital: soldier.capital,
                      leverage: soldier.leverage,
                      direction: soldier.direction,
                      smoothingLength: smoothing,
                      useMacdFilter: useMacd,
                      macdFast: state.macdFast,
                      macdSlow: state.macdSlow,
                      macdSignal: state.macdSignal,
                      tfCombination: tfCombo as any,
                      slType: slType as any,
                      hardSlPercent: state.hardSlPercent || 3,
                      tpType: tpType as any,
                      fees: btFees,
                      slippage: btSlippage,
                      checkInterval: checkInterval as any,
                      backtestStartTime: periodBtStart,
                      backtestEndTime: btEnd,
                    });
                    
                    // Compute proper riskScore using same logic as manual BT
                    const slEnabled = slType !== 'none';
                    const strategyMeta = buildStrategyMeta({
                      tfCombination: tfCombo,
                      checkInterval,
                      slType
                    });
                    const rawBreakdown = computeRiskScore(
                      { roi: result.netRoi, winRate: result.winRate, maxDrawdown: result.maxDrawdown, slHitRate: result.slHitRate },
                      strategyMeta,
                      marketContext
                    );
                    const riskScoreBreakdown = applyTop3Penalties(rawBreakdown, strategyMeta, marketContext);
                    
                    allResults.push({
                      smoothingLength: smoothing,
                      useMacdFilter: useMacd,
                      tfCombination: tfCombo,
                      slType,
                      tpType,
                      backtestDays: period,
                      checkInterval,
                      fees: btFees,
                      slippage: btSlippage,
                      reinvestmentRate: 0,
                      netRoi: result.netRoi,
                      winRate: result.winRate,
                      totalTrades: result.totalTrades,
                      maxDrawdown: result.maxDrawdown,
                      profitFactor: result.profitFactor,
                      avgTradePercent: result.avgTradePercent,
                      riskScore: riskScoreBreakdown.finalScore,
                      slEnabled,
                      regimeFit: riskScoreBreakdown.regimeFit,
                      slHitRate: result.slHitRate,
                      tradeLog: result.tradeLog || [],
                      comboKey: `S${smoothing}_${useMacd ? 'M' : 'N'}_${tfCombo}_${slType}_${tpType}_${period}d_${checkInterval}`,
                    });
                  } catch (err) {
                    // Skip failed combinations silently
                  }
                }
              }
            }
          }
        }
      }
    }
    
    // ═══════════════════════════════════════════════════════════════════════
    // RISK FILTERS: Reject unsafe strategies before selection
    // Filters: winRate >= 60%, maxConsecLosses <= 3, tradesPerDay <= 3, ROI > 0, maxDD <= 10%
    // ═══════════════════════════════════════════════════════════════════════
    const safeResults = allResults.filter(r => {
      const filterResult = passesStrategyRiskFilters({
        winRate: r.winRate,
        netRoi: r.netRoi,
        totalTrades: r.totalTrades,
        backtestDays: r.backtestDays,
        maxDrawdown: r.maxDrawdown,
        tradeLog: r.tradeLog || [],
      });
      if (!filterResult.passed) {
        if (allResults.indexOf(r) < 3) {
          console.log(`🚫 [REBACKTEST-LAF] Rejected ${r.comboKey}: ${filterResult.failures.join(', ')}`);
        }
      }
      return filterResult.passed;
    });

    // Sort by riskScore descending (same as manual BT)
    safeResults.sort((a, b) => b.riskScore - a.riskScore);
    
    console.log(`✅ [REBACKTEST-LAF] Completed ${allResults.length} combinations, ${safeResults.length} passed risk filters`);
    if (safeResults.length > 0) {
      console.log(`🏆 [REBACKTEST-LAF] Best safe: ${safeResults[0].comboKey} = RiskScore ${safeResults[0].riskScore.toFixed(2)} (ROI: ${safeResults[0].netRoi.toFixed(2)}%)`);
    } else {
      console.log(`⚠️ [REBACKTEST-LAF] NO strategies passed risk filters out of ${allResults.length} tested`);
    }
    
    return {
      best: safeResults[0] || null,
      topResults: safeResults.slice(0, 3),
    };
  }

  private async triggerConfluenceAutoBacktest(
    soldier: SoldierConfig,
    trigger: 'every_8h' | 'after_trade' | 'manual',
    options: ConfluenceAutoBacktestRunOptions = {}
  ): Promise<void> {
    if (soldier.strategyType !== 'confluence') return;
    if (this.isSimulationStrategyLocked(soldier)) return;
    if (!soldier.autoOptimize) return;
    const state: any = soldier.confluenceState as any;
    if (!state) return;

    if (this.confluenceAutoBacktestingSet.has(soldier.id)) return;
    this.confluenceAutoBacktestingSet.add(soldier.id);

    const runTimestamp = options.referenceTimestamp ?? Date.now();
    const fields = this.getConfluenceAutoBacktestFields(soldier);
    const startedAt = runTimestamp;
    if (fields) {
      fields.inProgress = true;
      fields.startedAt = startedAt;
      fields.trigger = trigger;
      fields.lastError = null;
    }
    await this.saveSoldierState(soldier);

    const oldSettings = this.extractConfluenceSettingsSnapshot(soldier);
    const backtestDays = soldier.autoOptimizeBacktestDays || 2;

    // Capture FULL previous strategy with all parameters for history
    const previousStrategy = {
      smoothingLength: state.smoothingLength,
      useMacdFilter: state.useMacdFilter,
      tfCombination: state.tfCombination,
      checkIntervalTf: state.checkIntervalTf,
      slType: ((((state as any).slType as any) === 'fixed' || ((state as any).slType as any) === 'atr' || !state.slType) ? 'atr2x' : state.slType),
      tpType: state.tpType || 'none',
      hardSlPercent: state.hardSlPercent || 3,
      riskScore: state.lastRiskScore || null,
    };

    let optimizationResult: { best: ComboTestResult | null; topResults: ComboTestResult[] } | null = null;
    let lastErr: any = null;

    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          if (fields) fields.attempts = attempt;
          optimizationResult = await this.runConfluenceAutoOptimization(
            soldier,
            soldier.symbol,
            backtestDays,
            { referenceTimestamp: runTimestamp }
          );
          lastErr = null;
          break;
        } catch (e: any) {
          lastErr = e;
          if (fields) fields.lastError = e?.message || String(e);
          this.logger.error(`[CONFLUENCE AUTO-BT] ${soldier.id} attempt ${attempt} failed`, e);
        }
      }

      const completedAt = runTimestamp;
      const best = optimizationResult?.best || null;
      const topResults = optimizationResult?.topResults || [];

      // Build new strategy from best result
      const newStrategy = best ? {
        smoothingLength: best.smoothingLength,
        useMacdFilter: best.useMacdFilter,
        tfCombination: best.tfCombination,
        checkIntervalTf: best.checkInterval || state.checkIntervalTf,
        slType: best.slType,
        tpType: best.tpType,
        hardSlPercent: state.hardSlPercent || 3,
        riskScore: best.riskScore,
      } : null;

      // Format top 3 results for history
      const topResultsForHistory = topResults.map((r, i) => ({
        rank: i + 1,
        roi: `${r.netRoi.toFixed(1)}%`,
        winRate: `${r.winRate.toFixed(0)}%`,
        maxDD: `${r.maxDrawdown.toFixed(1)}%`,
        riskScore: r.riskScore,
        slType: r.slType,
        tpType: r.tpType,
        smoothingLength: r.smoothingLength,
        tfCombination: r.tfCombination,
      }));

      if (fields) {
        fields.inProgress = false;
        fields.completedAt = completedAt;
        fields.lastCompletedAt = completedAt;
        fields.nextScheduledAt = this.computeNextConfluenceAutoBacktestAt(soldier);
      }

      // Handle failure case
      if (lastErr) {
        if (fields) fields.lastError = lastErr?.message || String(lastErr);
        
        // Save strategy history for failed attempt
        db.saveStrategyHistory({
          soldierId: soldier.id,
          timestamp: startedAt,
          triggerType: trigger,
          previousStrategy,
          newStrategy: previousStrategy, // Keep old strategy on failure
          topResults: null,
          reason: `Backtest failed: ${lastErr?.message || String(lastErr)}`,
          status: 'failed',
          deployed: false,
        });
        
        db.addConfluenceBacktestHistory({
          soldierId: soldier.id,
          trigger,
          status: 'FAILED',
          startedAt,
          completedAt,
          attempts: fields?.attempts || 3,
          oldSettings,
          newSettings: null,
          metrics: null,
          error: lastErr?.message || String(lastErr)
        });
        await this.saveSoldierState(soldier);
        return;
      }

      // Deploy the best strategy from the CURRENT ReBackTest run (no historical score comparison)
      const newRiskScore = typeof newStrategy?.riskScore === 'number' ? newStrategy.riskScore : 0;
      
      let deployed = false;
      let reason = '';

      if (newStrategy) {
        // Deploy the best current strategy
        const newSettings = {
          smoothingLength: newStrategy.smoothingLength,
          useMacdFilter: newStrategy.useMacdFilter,
          tfCombination: newStrategy.tfCombination as any,
          checkIntervalTf: newStrategy.checkIntervalTf as any,
          hardSlPercent: newStrategy.hardSlPercent,
          slType: newStrategy.slType,
          tpType: newStrategy.tpType,
          riskScore: newStrategy.riskScore,
        };

        if (soldier.position === 'flat') {
          this.applyConfluenceSettingsSnapshot(soldier, newSettings);
          // Also update SL/TP types in state
          if (soldier.confluenceState) {
            (soldier.confluenceState as any).slType = newStrategy.slType;
            (soldier.confluenceState as any).tpType = newStrategy.tpType;
            (soldier.confluenceState as any).lastRiskScore = newStrategy.riskScore;
          }
          
          // ═══════════════════════════════════════════════════════════════════════
          // STORE RECENT BACKTEST ENTRIES for early entry detection post-rebacktest
          // Extract last 5 entry signals from backtest tradeLog
          // ═══════════════════════════════════════════════════════════════════════
          if (best && best.tradeLog && best.tradeLog.length > 0) {
            soldier.recentBacktestEntries = best.tradeLog
              .slice(-5)
              .map(trade => ({
                timestamp: new Date(trade.entryTime).getTime(),
                price: trade.entryPrice,
                direction: trade.direction as 'long' | 'short',
                tfCombination: best.tfCombination,
                smoothingLength: best.smoothingLength,
                useMacd: best.useMacdFilter,
                netPnlPercent: trade.netPnlPercent,
                exitReason: trade.exitReason,
                source: 'rebacktest' as const
              }));
            console.log(`🎯 [REBACKTEST] ${soldier.id.slice(-8)} | Stored ${soldier.recentBacktestEntries.length} recent backtest entries for early entry detection`);
          }
          
          if (fields) fields.lastSettingsAppliedAt = runTimestamp;
          deployed = true;
          // CRITICAL: Ensure soldier is ACTIVE after successful deployment
          // Previously, soldier could remain 'paused' even though deployed=true
          if (soldier.status === 'paused') {
            soldier.status = 'active';
            soldier.safetyPausedAt = undefined;
            soldier.safetyPauseNextRecheckAt = undefined;
            console.log(`✅ [AUTO-RESUME] ${soldier.id.slice(-8)} | UNPAUSED after strategy deployment`);
          }
          reason = `Auto-deployed best current strategy (risk ${newRiskScore.toFixed(1)})`;
          console.log(`✅ [STRATEGY CHANGE] ${soldier.id}: ${reason}`);
        } else {
          // ═══════════════════════════════════════════════════════════════════════════
          // IMMEDIATE DEPLOYMENT: Top strategy always deployed, even mid-trade
          // The top-ranked strategy passed ALL risk filters (WR>=60%, DD<=10%, ROI>0,
          // trades/day<=3). Deploy it now — exit current trade at market price.
          // No more "trade continuity" stagnation.
          // ═══════════════════════════════════════════════════════════════════════════
          const currentPosition = soldier.position; // 'long' or 'short'
          console.log(`⚡ [IMMEDIATE DEPLOY] ${soldier.id.slice(-8)} | In ${currentPosition} — deploying top strategy (risk ${newRiskScore.toFixed(1)}) immediately`);
          
          // Apply new settings immediately
          this.applyConfluenceSettingsSnapshot(soldier, newSettings);
          if (soldier.confluenceState) {
            (soldier.confluenceState as any).slType = newStrategy.slType;
            (soldier.confluenceState as any).tpType = newStrategy.tpType;
            (soldier.confluenceState as any).lastRiskScore = newStrategy.riskScore;
          }
          if (fields) {
            fields.lastSettingsAppliedAt = runTimestamp;
            fields.pendingApply = false;
            fields.pendingSettings = undefined;
          }
          
          // Store recent backtest entries for early entry detection
          if (best && best.tradeLog && best.tradeLog.length > 0) {
            soldier.recentBacktestEntries = best.tradeLog
              .slice(-5)
              .map(trade => ({
                timestamp: new Date(trade.entryTime).getTime(),
                price: trade.entryPrice,
                direction: trade.direction as 'long' | 'short',
                tfCombination: best.tfCombination,
                smoothingLength: best.smoothingLength,
                useMacd: best.useMacdFilter,
                netPnlPercent: trade.netPnlPercent,
                exitReason: trade.exitReason,
                source: 'rebacktest' as const
              }));
          }
          
          // Exit current position at market price — new strategy takes over on next signal
          let exitPrice = soldier.entryPrice || 0;
          try {
            const mktType = soldier.marketType || 'Futures USD-M';
            const isSpot = mktType === 'Spot USDT' || mktType === 'Spot USDC';
            const exClient = isSpot ? this.spotExchange : this.exchange;
            const ticker = await exClient.fetchTicker(this.formatCcxtSymbol(soldier.symbol, mktType));
            if (ticker?.last && Number.isFinite(ticker.last) && ticker.last > 0) {
              exitPrice = ticker.last;
            }
          } catch (tickerErr: any) {
            console.warn(`⚠️ [IMMEDIATE DEPLOY] ${soldier.id.slice(-8)} | Ticker fetch failed, using entryPrice as exit reference: ${tickerErr.message}`);
          }
          await this.executeConfluenceExit(soldier, exitPrice, 'STRATEGY_UPGRADE', undefined, runTimestamp);
          
          deployed = true;
          // CRITICAL: Ensure soldier is ACTIVE after successful deployment
          if (soldier.status === 'paused') {
            soldier.status = 'active';
            soldier.safetyPausedAt = undefined;
            soldier.safetyPauseNextRecheckAt = undefined;
            console.log(`✅ [AUTO-RESUME] ${soldier.id.slice(-8)} | UNPAUSED after strategy deployment`);
          }
          reason = `Immediate deploy: exited ${currentPosition}, new strategy applied (risk ${newRiskScore.toFixed(1)})`;
          console.log(`✅ [STRATEGY CHANGE] ${soldier.id.slice(-8)}: ${reason}`);
        }
      } else {
        // ═══════════════════════════════════════════════════════════════════════
        // SAFETY EXIT: No strategies passed risk filters
        // Pause soldier to prevent unsafe trading, schedule 2-hour recheck
        // Do NOT fallback to any unsafe strategy
        // ═══════════════════════════════════════════════════════════════════════
        deployed = false;
        const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
        soldier.status = 'paused';
        soldier.safetyPausedAt = runTimestamp;
        soldier.safetyPauseNextRecheckAt = runTimestamp + TWO_HOURS_MS;
        reason = 'SAFETY PAUSE: No strategies passed risk filters (winRate≥60%, maxConsecLosses≤3, tradesPerDay≤3, ROI>0, maxDD≤10%). Soldier paused. Auto-recheck in 2h.';
        this.logger.warn(`🛑 [SAFETY EXIT] ${soldier.id} | ${soldier.symbol} | ${reason}`);
        console.log(`🛑 [SAFETY EXIT] ${soldier.id.slice(-8)} | ${soldier.symbol} | PAUSED — no safe strategies. Next recheck: ${new Date(soldier.safetyPauseNextRecheckAt).toISOString()}`);
      }

      // Save PERMANENT strategy history
      db.saveStrategyHistory({
        soldierId: soldier.id,
        timestamp: startedAt,
        triggerType: trigger,
        previousStrategy,
        newStrategy: newStrategy || previousStrategy,
        topResults: topResultsForHistory,
        reason,
        status: 'success',
        deployed,
      });

      // Also save to existing backtest history for backward compatibility
      const metrics = best ? {
        netRoi: best.netRoi,
        totalTrades: best.totalTrades,
        winRate: best.winRate,
      } : null;

      db.addConfluenceBacktestHistory({
        soldierId: soldier.id,
        trigger,
        status: 'SUCCESS',
        startedAt,
        completedAt,
        attempts: fields?.attempts || 1,
        oldSettings,
        newSettings: newStrategy ? {
          smoothingLength: newStrategy.smoothingLength,
          useMacdFilter: newStrategy.useMacdFilter,
          tfCombination: newStrategy.tfCombination,
          checkIntervalTf: newStrategy.checkIntervalTf,
          hardSlPercent: newStrategy.hardSlPercent,
        } : oldSettings,
        metrics,
        error: null
      });

      await this.saveSoldierState(soldier);
    } finally {
      const fields2 = this.getConfluenceAutoBacktestFields(soldier);
      if (fields2) fields2.inProgress = false;
      this.confluenceAutoBacktestingSet.delete(soldier.id);
    }
  }

  /**
   * SAFETY PAUSE RECHECK: For soldiers paused due to no safe strategies,
   * run a ReBackTest every 2 hours. If a safe strategy is found, unpause and deploy.
   */
  private async checkSafetyPausedSoldierRecheck(soldier: SoldierConfig): Promise<void> {
    if (soldier.strategyType !== 'confluence') return;
    if (!soldier.safetyPausedAt || !soldier.safetyPauseNextRecheckAt) return;

    const now = Date.now();
    if (now < soldier.safetyPauseNextRecheckAt) return; // Not time yet

    console.log(`🔄 [SAFETY RECHECK] ${soldier.id.slice(-8)} | ${soldier.symbol} | Running 2h safety rebacktest...`);

    // Temporarily mark as auto-optimize to allow rebacktest
    const originalAutoOptimize = soldier.autoOptimize;
    soldier.autoOptimize = true;

    try {
      const backtestDays = soldier.autoOptimizeBacktestDays || 2;
      const result = await this.runConfluenceAutoOptimization(soldier, soldier.symbol, backtestDays);

      if (result.best) {
        // Safe strategy found — unpause soldier and deploy
        soldier.status = 'active';
        soldier.safetyPausedAt = undefined;
        soldier.safetyPauseNextRecheckAt = undefined;

        const state: any = soldier.confluenceState as any;
        if (state) {
          state.smoothingLength = result.best.smoothingLength;
          state.useMacdFilter = result.best.useMacdFilter;
          state.tfCombination = result.best.tfCombination;
          if (result.best.checkInterval) state.checkIntervalTf = result.best.checkInterval;
          state.slType = result.best.slType;
          state.tpType = result.best.tpType;
          state.lastRiskScore = result.best.riskScore;
          const tfCombo = result.best.tfCombination || '1h+4h+1d';
          state.use1h = tfCombo.includes('1h');
          state.use4h = tfCombo.includes('4h');
          state.use1d = tfCombo.includes('1d');
        }

        this.logger.info(`✅ [SAFETY RECHECK] ${soldier.id} | ${soldier.symbol} | UNPAUSED — safe strategy found: ${result.best.comboKey} (RiskScore: ${result.best.riskScore.toFixed(2)}, ROI: ${result.best.netRoi.toFixed(2)}%)`);
        console.log(`✅ [SAFETY RECHECK] ${soldier.id.slice(-8)} | ${soldier.symbol} | UNPAUSED — safe strategy deployed`);
      } else {
        // Still no safe strategy — schedule next 2h recheck
        const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
        soldier.safetyPauseNextRecheckAt = now + TWO_HOURS_MS;
        console.log(`🛑 [SAFETY RECHECK] ${soldier.id.slice(-8)} | ${soldier.symbol} | Still no safe strategies. Next recheck: ${new Date(soldier.safetyPauseNextRecheckAt).toISOString()}`);
      }
    } catch (err: any) {
      // Recheck failed — schedule next attempt in 2h
      const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
      soldier.safetyPauseNextRecheckAt = now + TWO_HOURS_MS;
      this.logger.error(`[SAFETY RECHECK] ${soldier.id} recheck failed: ${err?.message || String(err)}`);
    } finally {
      soldier.autoOptimize = originalAutoOptimize;
      await this.saveSoldierState(soldier);
    }
  }

  /**
   * CANDLE STALL RETRY: For soldiers paused due to exchange fetch failures,
   * attempt to recover fresh candles on a schedule.
   * Phase 1: 3 attempts every 2 hours
   * Phase 2: 3 attempts every 4 hours (if phase 1 exhausted)
   * On success: run ReBackTest → reset Trend Start Guard → resume soldier
   */
  private async checkStallPausedSoldierRetry(soldier: SoldierConfig): Promise<void> {
    if (soldier.strategyType !== 'confluence') return;
    if (!soldier.stallDetectedAt || !soldier.stallNextRetryAt) return;

    const now = Date.now();
    if (now < soldier.stallNextRetryAt) return; // Not time yet

    const state: any = soldier.confluenceState as any;
    if (!state) return;

    const symbol = soldier.symbol;
    const marketType = soldier.marketType || 'Futures USD-M';
    const retryCount = (soldier.stallRetryCount || 0) + 1;
    const phase = soldier.stallRetryPhase || 1;

    console.log(
      `🔄 [STALL RETRY] ${soldier.id.slice(-8)} | ${symbol} | ` +
      `Attempt ${retryCount} (phase ${phase}) — testing exchange connection...`
    );

    try {
      // Attempt direct exchange fetch to test connectivity
      const ccxtSymbol = this.formatCcxtSymbol(symbol, marketType);
      const exchangeClient = (marketType === 'Spot USDT' || marketType === 'Spot USDC')
        ? this.spotExchange : this.exchange;
      const directCandles = await exchangeClient.fetchOHLCV(ccxtSymbol, state.checkIntervalTf || '1h', undefined, 5);

      if (!directCandles || directCandles.length === 0) {
        throw new Error(`Exchange returned empty data for ${symbol}`);
      }

      // ═══════════════════════════════════════════════════════════════════════
      // FRESH CANDLES RECEIVED — Run Recovery Protocol
      // ═══════════════════════════════════════════════════════════════════════
      const newestTs = directCandles[directCandles.length - 1][0];
      console.log(
        `✅ [STALL RETRY] ${soldier.id.slice(-8)} | ${symbol} | ` +
        `Exchange connection RESTORED — newest candle: ${new Date(newestTs).toISOString()}`
      );

      // STEP 1: Run ReBackTest using original parameters
      console.log(`🔬 [STALL RECOVERY] ${soldier.id.slice(-8)} | ${symbol} | Running ReBackTest before re-engagement...`);

      const originalAutoOptimize = soldier.autoOptimize;
      soldier.autoOptimize = true;

      let safeStrategyFound = false;
      try {
        const backtestDays = soldier.autoOptimizeBacktestDays || 2;
        const result = await this.runConfluenceAutoOptimization(soldier, symbol, backtestDays);

        if (result.best) {
          safeStrategyFound = true;
          // Apply new best strategy from ReBackTest
          state.smoothingLength = result.best.smoothingLength;
          state.useMacdFilter = result.best.useMacdFilter;
          state.tfCombination = result.best.tfCombination;
          if (result.best.checkInterval) state.checkIntervalTf = result.best.checkInterval;
          state.slType = result.best.slType;
          state.tpType = result.best.tpType;
          state.lastRiskScore = result.best.riskScore;
          const tfCombo = result.best.tfCombination || '1h+4h+1d';
          state.use1h = tfCombo.includes('1h');
          state.use4h = tfCombo.includes('4h');
          state.use1d = tfCombo.includes('1d');

          console.log(
            `✅ [STALL RECOVERY] ${soldier.id.slice(-8)} | ${symbol} | ` +
            `ReBackTest found safe strategy: ${result.best.comboKey} ` +
            `(Risk: ${result.best.riskScore.toFixed(2)}, ROI: ${result.best.netRoi.toFixed(2)}%)`
          );
        } else {
          console.log(
            `⚠️ [STALL RECOVERY] ${soldier.id.slice(-8)} | ${symbol} | ` +
            `ReBackTest found NO safe strategy — transitioning to safety-pause loop`
          );
        }
      } catch (btErr: any) {
        console.error(
          `⚠️ [STALL RECOVERY] ${soldier.id.slice(-8)} | ${symbol} | ` +
          `ReBackTest failed: ${btErr.message} — transitioning to safety-pause loop`
        );
      } finally {
        soldier.autoOptimize = originalAutoOptimize;
      }

      // Clear stall-specific state (exchange connection is restored regardless)
      soldier.stallDetectedAt = undefined;
      soldier.stallError = undefined;
      soldier.stallRetryCount = undefined;
      soldier.stallNextRetryAt = undefined;
      soldier.stallRetryPhase = undefined;
      soldier.stallRecoveryBacktestDone = true;

      if (safeStrategyFound) {
        // SAFE STRATEGY FOUND — Resume soldier with Trend Start Guard
        state.hasSeenFirstReversal = false;
        state.guardActivatedAt = now;

        soldier.status = 'active';

        console.log(
          `🛡️ [STALL RECOVERY] ${soldier.id.slice(-8)} | ${symbol} | ` +
          `Trend Start Guard RE-ENGAGED — waiting for first reversal before trading`
        );
        console.log(
          `✅ [STALL RECOVERY] ${soldier.id.slice(-8)} | ${symbol} | ` +
          `RESUMED — soldier active with Trend Start Guard (will wait for reversal)`
        );

        await this.saveSoldierState(soldier);

        // Emit UI event to clear warning banner
        this.emit('soldierStateUpdate', {
          soldierId: soldier.id,
          soldier: soldier,
          reason: 'candle_stall_recovered',
        });
      } else {
        // NO SAFE STRATEGY — Transition to safety-pause loop (consistent with ReBackTest safety exit)
        // Exchange is back but no strategy passes risk filters — keep soldier paused
        const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
        soldier.status = 'paused';
        soldier.safetyPausedAt = now;
        soldier.safetyPauseNextRecheckAt = now + TWO_HOURS_MS;

        console.log(
          `🛑 [STALL RECOVERY → SAFETY PAUSE] ${soldier.id.slice(-8)} | ${symbol} | ` +
          `Exchange restored but NO safe strategies found. Transitioning to safety-pause loop. ` +
          `Next recheck: ${new Date(soldier.safetyPauseNextRecheckAt).toISOString()}`
        );

        await this.saveSoldierState(soldier);

        // Emit UI event — soldier is still paused but reason changed from stall to safety
        this.emit('soldierStateUpdate', {
          soldierId: soldier.id,
          soldier: soldier,
          reason: 'candle_stall_no_safe_strategy',
        });
      }

    } catch (err: any) {
      // Retry failed — schedule next attempt based on phase/count
      soldier.stallRetryCount = retryCount;
      const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
      const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
      const ATTEMPTS_PER_PHASE = 3;

      if (retryCount % ATTEMPTS_PER_PHASE === 0) {
        // Phase boundary: switch between 2h and 4h intervals
        const nextPhase = phase === 1 ? 2 : 1;
        soldier.stallRetryPhase = nextPhase;
        const waitMs = nextPhase === 2 ? FOUR_HOURS_MS : TWO_HOURS_MS;
        soldier.stallNextRetryAt = now + waitMs;

        console.log(
          `🛑 [STALL RETRY] ${soldier.id.slice(-8)} | ${symbol} | ` +
          `${ATTEMPTS_PER_PHASE} attempts exhausted (phase ${phase}) — ` +
          `switching to phase ${nextPhase} (${nextPhase === 2 ? '4h' : '2h'} intervals). ` +
          `Error: ${err.message} | Next retry: ${new Date(soldier.stallNextRetryAt).toISOString()}`
        );
      } else {
        // Same phase — schedule next attempt at current interval
        const waitMs = phase === 1 ? TWO_HOURS_MS : FOUR_HOURS_MS;
        soldier.stallNextRetryAt = now + waitMs;

        console.log(
          `🛑 [STALL RETRY] ${soldier.id.slice(-8)} | ${symbol} | ` +
          `Attempt ${retryCount} failed — ${err.message} | ` +
          `Next retry: ${new Date(soldier.stallNextRetryAt).toISOString()}`
        );
      }

      // Update error message with latest failure
      soldier.stallError = `API fetch failed: ${err.message}`;
      await this.saveSoldierState(soldier);

      // Emit UI update with latest retry info
      this.emit('soldierStateUpdate', {
        soldierId: soldier.id,
        soldier: soldier,
        reason: 'candle_stall_retry_failed',
      });
    }
  }

  private maybeRunScheduledConfluenceAutoBacktest(soldier: SoldierConfig): void {
    if (soldier.strategyType !== 'confluence') return;
    const fields = this.getConfluenceAutoBacktestFields(soldier);
    if (this.isSimulationStrategyLocked(soldier)) {
      if (fields) fields.nextScheduledAt = null;
      return;
    }
    if (!soldier.autoOptimize) return;
    const freq = soldier.optimizationFrequency || 'never';
    if (freq !== 'every_8h' && freq !== 'whichever_first') {
      if (fields) fields.nextScheduledAt = null;
      return;
    }

    const now = Date.now();
    const nextAt = fields?.nextScheduledAt ?? this.computeNextConfluenceAutoBacktestAt(soldier);
    if (fields && fields.nextScheduledAt === undefined) fields.nextScheduledAt = nextAt;
    if (!nextAt) return;

    if (now >= nextAt) {
      this.triggerConfluenceAutoBacktest(soldier, 'every_8h').catch(err => {
        this.logger.error(`[CONFLUENCE AUTO-BT] Failed to start scheduled backtest for ${soldier.id}`, err);
      });
    }
  }

  /**
   * Calculate the next checkIntervalTf boundary timestamp
   * e.g., for 15m at 00:07:22, returns 00:15:00
   */
  private getNextCheckIntervalBoundary(checkIntervalTf: string): number {
    const tfMs = this.getTimeframeMs(checkIntervalTf);
    const now = Date.now();
    const currentBoundary = Math.floor(now / tfMs) * tfMs;
    return currentBoundary + tfMs;
  }

  /**
   * Schedule an after-trade backtest to run at the next checkIntervalTf boundary
   * This ensures the backtest uses complete candle data, not partial data
   */
  private scheduleAfterTradeBacktest(soldier: SoldierConfig): void {
    const state = soldier.confluenceState;
    if (!state) return;
    if (this.isSimulationStrategyLocked(soldier)) return;
    
    const checkIntervalTf = state.checkIntervalTf || '1h';
    const nextBoundary = this.getNextCheckIntervalBoundary(checkIntervalTf);
    
    this.scheduledAfterTradeBacktests.set(soldier.id, nextBoundary);
    
    const delayMs = nextBoundary - Date.now();
    const delayMinutes = Math.round(delayMs / 60000);
    console.log(`⏰ [AFTER-TRADE BT] ${soldier.id.slice(-8)} | Scheduled for ${new Date(nextBoundary).toISOString()} (${delayMinutes}m from now, aligned to ${checkIntervalTf} grid)`);
  }

  /**
   * Check and run any pending scheduled after-trade backtests that are due
   */
  private maybeRunScheduledAfterTradeBacktests(soldier: SoldierConfig): void {
    if (this.isSimulationStrategyLocked(soldier)) {
      this.scheduledAfterTradeBacktests.delete(soldier.id);
      return;
    }

    const scheduledAt = this.scheduledAfterTradeBacktests.get(soldier.id);
    if (!scheduledAt) return;
    
    const now = Date.now();
    if (now >= scheduledAt) {
      // Remove from scheduled map before triggering
      this.scheduledAfterTradeBacktests.delete(soldier.id);
      
      console.log(`🚀 [AFTER-TRADE BT] ${soldier.id.slice(-8)} | Running scheduled backtest (aligned to checkIntervalTf grid)`);
      this.triggerConfluenceAutoBacktest(soldier, 'after_trade').catch(err => {
        this.logger.error(`[CONFLUENCE AUTO-BT] Failed to run scheduled after-trade backtest for ${soldier.id}`, err);
      });
    }
  }

  /**
   * Evaluate the current market signal direction with given strategy settings
   * Used for intelligent trade continuity - determine if new strategy supports current position
   * Returns: 'long' | 'short' | 'opposite' | 'neutral'
   * - 'long' or 'short': New strategy would signal entry in this direction
   * - 'opposite': New strategy signals opposite to current position (should exit+reverse)
   * - 'neutral': Unclear/no strong signal
   */
  private evaluateConfluenceSignalDirection(
    soldier: SoldierConfig,
    newSettings: {
      smoothingLength: number;
      useMacdFilter: boolean;
      tfCombination: string;
      checkIntervalTf: string;
      hardSlPercent: number;
      slType: string;
      tpType: string;
      riskScore: number;
    }
  ): 'long' | 'short' | 'opposite' | 'neutral' {
    const state = soldier.confluenceState;
    if (!state) return 'neutral';
    
    const currentPosition = soldier.position;
    if (currentPosition === 'flat') return 'neutral';
    
    // Parse tfCombination from new settings
    const tfCombo = newSettings.tfCombination || '1h+4h+1d';
    const use1h = tfCombo.includes('1h');
    const use4h = tfCombo.includes('4h');
    const use1d = tfCombo.includes('1d');
    
    // Check current HA colors from state (already computed from latest candles)
    // These represent the current market conditions
    const tf1h = state.tf1h;
    const tf4h = state.tf4h;
    const tf1d = state.tf1d;
    
    // Determine consensus direction based on active timeframes
    let bullishCount = 0;
    let bearishCount = 0;
    let activeCount = 0;
    
    if (use1h && tf1h) {
      activeCount++;
      if (tf1h.isGreen) bullishCount++;
      if (tf1h.isRed) bearishCount++;
    }
    if (use4h && tf4h) {
      activeCount++;
      if (tf4h.isGreen) bullishCount++;
      if (tf4h.isRed) bearishCount++;
    }
    if (use1d && tf1d) {
      activeCount++;
      if (tf1d.isGreen) bullishCount++;
      if (tf1d.isRed) bearishCount++;
    }
    
    // Also check MACD filter if enabled in new settings
    if (newSettings.useMacdFilter) {
      // MACD histogram rising = bullish momentum, declining = bearish momentum
      if (use1h && tf1h) {
        if (tf1h.isHistRising) bullishCount++;
        if (tf1h.isHistDeclining) bearishCount++;
      }
      if (use4h && tf4h) {
        if (tf4h.isHistRising) bullishCount++;
        if (tf4h.isHistDeclining) bearishCount++;
      }
      if (use1d && tf1d) {
        if (tf1d.isHistRising) bullishCount++;
        if (tf1d.isHistDeclining) bearishCount++;
      }
    }
    
    // Determine signal direction
    let signalDirection: 'long' | 'short' | 'neutral';
    if (bullishCount > bearishCount && bullishCount >= activeCount) {
      signalDirection = 'long';
    } else if (bearishCount > bullishCount && bearishCount >= activeCount) {
      signalDirection = 'short';
    } else {
      signalDirection = 'neutral';
    }
    
    // Compare with current position
    if (signalDirection === currentPosition) {
      return currentPosition; // Same direction - keep trade
    } else if (signalDirection === 'neutral') {
      return 'neutral'; // No clear signal - keep trade conservatively
    } else {
      // Signal is opposite to current position
      return 'opposite';
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // GAP-FILLING: Detect and backfill missing candles after server restart
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Default max candles per symbol/timeframe for pruning
   */
  private readonly MAX_CANDLES_PER_SYMBOL = 2500;

  /**
   * Detect gap and backfill missing candles for a soldier
   * Returns the number of candles backfilled
   */
  private async detectAndBackfillGap(soldier: SoldierConfig): Promise<number> {
    const { id, symbol, timeframe = '3m', strategy, marketType = 'Futures USD-M' } = soldier;
    const tfMs = this.getTimeframeMs(timeframe);
    
    // Get last processed timestamp from soldier state
    const lastProcessed = soldier.lastProcessedCandleTimestamp;
    if (!lastProcessed) {
      console.log(`📊 [GAP-FILL ${id.slice(-8)}] No lastProcessedCandleTimestamp - will start fresh`);
      return 0;
    }

    // Calculate current time and expected candles
    const now = Date.now();
    const expectedNextCandle = lastProcessed + tfMs;
    const candlesSinceLastProcessed = Math.floor((now - lastProcessed) / tfMs);
    
    // If less than 2 candles behind, no gap to fill
    if (candlesSinceLastProcessed <= 1) {
      console.log(`📊 [GAP-FILL ${id.slice(-8)}] No gap detected (${candlesSinceLastProcessed} candles since last)`);
      return 0;
    }

    console.log('');
    console.log('╔═══════════════════════════════════════════════════════════════════════╗');
    console.log(`║  📊 GAP DETECTED: ${symbol} - ${candlesSinceLastProcessed} candles missing`);
    console.log('╚═══════════════════════════════════════════════════════════════════════╝');
    console.log(`   Last processed: ${new Date(lastProcessed).toISOString()}`);
    console.log(`   Current time:   ${new Date(now).toISOString()}`);
    console.log(`   Gap duration:   ${((now - lastProcessed) / 60000).toFixed(1)} minutes`);

    // Fetch all missing candles from exchange (in pages of 1000)
    const missingCandles = await this.fetchCandlesInRange(
      symbol, 
      timeframe, 
      expectedNextCandle, 
      now,
      marketType
    );

    if (!missingCandles || missingCandles.length === 0) {
      console.log(`   ⚠️ No candles returned from exchange for gap period`);
      return 0;
    }

    // Store candles in SQLite (dynamic retention based on backtestDays config)
    const maxCandles = this.calculateMaxCandles(soldier);
    const saveResult = db.saveCandles(symbol, timeframe, missingCandles, maxCandles);
    
    console.log(`   ✅ Backfilled ${missingCandles.length} candles (pruned ${saveResult.pruned} old)`);
    console.log(`   📦 Stored in SQLite: ${symbol}/${timeframe}`);
    console.log('');

    return missingCandles.length;
  }

  /**
   * Fetch candles within a time range (handles pagination for large gaps)
   */
  private async fetchCandlesInRange(
    symbol: string,
    timeframe: string,
    startTime: number,
    endTime: number,
    marketType: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC' = 'Futures USD-M'
  ): Promise<OHLCV[]> {
    const allCandles: OHLCV[] = [];
    const tfMs = this.getTimeframeMs(timeframe);
    const maxBarsPerRequest = 1000;
    
    // Determine exchange client and symbol format
    const isSpotMarket = marketType === 'Spot USDT' || marketType === 'Spot USDC';
    let ccxtSymbol: string;
    let exchangeClient: Exchange;
    
    if (isSpotMarket) {
      if (marketType === 'Spot USDC') {
        ccxtSymbol = symbol.includes('/') ? symbol : 
          symbol.endsWith('USDC') ? symbol.replace('USDC', '/USDC') : symbol.replace('USDT', '/USDC');
      } else {
        ccxtSymbol = symbol.includes('/') ? symbol : symbol.replace('USDT', '/USDT');
      }
      exchangeClient = this.spotExchange;
    } else {
      ccxtSymbol = symbol.replace('USDT', '/USDT:USDT');
      exchangeClient = this.exchange;
    }

    let currentStart = startTime;
    let pageCount = 0;
    const maxPages = 20; // Safety limit: 20 pages × 1000 = 20,000 candles max

    while (currentStart < endTime && pageCount < maxPages) {
      pageCount++;
      
      try {
        console.log(`   📡 Fetching page ${pageCount}: ${new Date(currentStart).toISOString().slice(11, 19)} → ...`);
        
        const raw = await exchangeClient.fetchOHLCV(
          ccxtSymbol, 
          timeframe, 
          currentStart, 
          maxBarsPerRequest
        );

        if (!raw || raw.length === 0) break;

        const candles: OHLCV[] = raw.map((c: any) => ({
          timestamp: c[0],
          open: c[1],
          high: c[2],
          low: c[3],
          close: c[4],
          volume: c[5]
        }));

        // Filter to only include candles within our range
        const filtered = candles.filter(c => c.timestamp >= startTime && c.timestamp <= endTime);
        allCandles.push(...filtered);

        // Move to next page
        const lastTs = candles[candles.length - 1].timestamp;
        currentStart = lastTs + tfMs;

        // Small delay to respect rate limits
        await new Promise(resolve => setTimeout(resolve, 100));

      } catch (err) {
        console.error(`   ❌ Error fetching page ${pageCount}:`, err);
        break;
      }
    }

    // Deduplicate by timestamp
    const uniqueCandles = new Map<number, OHLCV>();
    for (const candle of allCandles) {
      uniqueCandles.set(candle.timestamp, candle);
    }

    return Array.from(uniqueCandles.values()).sort((a, b) => a.timestamp - b.timestamp);
  }

  /**
   * Scan signal log for internal gaps and fill them
   * This fixes gaps like 00:21 -> 00:42 where middle candles are missing
   */
  private async scanAndFillSignalLogGaps(soldier: SoldierConfig): Promise<number> {
    const { id, symbol, timeframe = '3m', strategy, marketType = 'Futures USD-M' } = soldier;
    const tfMs = this.getTimeframeMs(timeframe);
    
    console.log(`🔍 [GAP SCAN ${id.slice(-8)}] Scanning signal log for ${symbol}...`);
    
    // Get all signal log entries sorted by timestamp
    const signalLog = soldier.signalLog || [];
    console.log(`   📋 Signal log entries: ${signalLog.length}`);
    
    if (signalLog.length < 2) {
      console.log(`   ⚠️ Not enough entries to scan for gaps`);
      return 0;
    }
    
    // Sort by candleTimestamp
    const sorted = [...signalLog]
      .filter(e => e.candleTimestamp)
      .sort((a, b) => a.candleTimestamp - b.candleTimestamp);
    
    console.log(`   📋 Sorted entries with timestamps: ${sorted.length}`);
    if (sorted.length >= 2) {
      console.log(`   📋 First: ${new Date(sorted[0].candleTimestamp).toISOString()}`);
      console.log(`   📋 Last:  ${new Date(sorted[sorted.length - 1].candleTimestamp).toISOString()}`);
    }
    
    if (sorted.length < 2) {
      console.log(`   ⚠️ Not enough entries with valid timestamps`);
      return 0;
    }
    
    // Find gaps in the signal log
    const gaps: Array<{ start: number; end: number; missing: number }> = [];
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1].candleTimestamp;
      const curr = sorted[i].candleTimestamp;
      const expectedNext = prev + tfMs;
      
      if (curr > expectedNext) {
        const missingCount = Math.floor((curr - prev) / tfMs) - 1;
        if (missingCount > 0) {
          gaps.push({ start: prev, end: curr, missing: missingCount });
          console.log(`   🕳️ Gap found: ${new Date(prev).toISOString()} → ${new Date(curr).toISOString()} (${missingCount} candles)`);
        }
      }
    }
    
    if (gaps.length === 0) {
      console.log(`📊 [GAP SCAN ${id.slice(-8)}] No internal gaps found in signal log`);
      return 0;
    }
    
    console.log(`🔍 [GAP SCAN ${id.slice(-8)}] Found ${gaps.length} gaps with ${gaps.reduce((sum, g) => sum + g.missing, 0)} missing candles`);
    
    let totalFilled = 0;
    
    for (const gap of gaps) {
      console.log(`   📡 Filling gap: ${new Date(gap.start).toISOString()} → ${new Date(gap.end).toISOString()} (${gap.missing} candles)`);
      
      // Fetch missing candles from exchange
      const startTime = gap.start + tfMs;
      const endTime = gap.end - tfMs;
      
      console.log(`   📡 Fetching from ${new Date(startTime).toISOString()} to ${new Date(endTime).toISOString()}`);
      
      try {
        const missingCandles = await this.fetchCandlesInRange(symbol, timeframe, startTime, endTime, marketType);
        
        console.log(`   📡 Fetched ${missingCandles?.length || 0} candles from exchange`);
        
        if (missingCandles && missingCandles.length > 0) {
          // Save to DB
          const maxCandles = 2 * strategy.slow + 1000;
          db.saveCandles(symbol, timeframe, missingCandles, maxCandles);
          console.log(`   💾 Saved ${missingCandles.length} candles to DB`);
          
          // Process each missing candle
          let processedCount = 0;
          let skippedCount = 0;
          
          for (const candle of missingCandles) {
            // Get historical candles for MA calculation
            const warmupNeeded = strategy.slow + 10;
            const historicalCandles = db.getCandles(symbol, timeframe, undefined, candle.timestamp);
            
            if (historicalCandles.length >= warmupNeeded) {
              const ohlcvCandles: OHLCV[] = historicalCandles.map(c => ({
                timestamp: c.timestamp,
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
                volume: c.volume
              }));
              ohlcvCandles.push(candle);
              
              await this.processSingleCandle(soldier, ohlcvCandles, candle);
              totalFilled++;
              processedCount++;
            } else {
              skippedCount++;
            }
          }
          
          console.log(`   ✅ Processed ${processedCount} candles, skipped ${skippedCount} (insufficient history)`);
        } else {
          console.log(`   ⚠️ No candles returned from exchange for this gap`);
        }
      } catch (err) {
        console.error(`   ❌ Error filling gap:`, err);
      }
    }
    
    if (totalFilled > 0) {
      console.log(`   ✅ Filled ${totalFilled} missing candles in signal log`);
      await this.saveSoldierState(soldier);
    }
    
    return totalFilled;
  }

  /**
   * Process all backfilled candles in order for a soldier
   * This processes candles that were missed during downtime
   */
  private async processBackfilledCandles(soldier: SoldierConfig): Promise<number> {
    const { id, symbol, timeframe = '3m', strategy } = soldier;
    
    // Get last processed timestamp
    const lastProcessed = soldier.lastProcessedCandleTimestamp;
    if (!lastProcessed) return 0;

    // Get candles from DB that are newer than lastProcessed
    const dbCandles = db.getCandles(symbol, timeframe, lastProcessed + 1);
    
    if (!dbCandles || dbCandles.length === 0) {
      return 0;
    }

    // Filter to only closed candles (exclude the current forming one)
    const now = Date.now();
    const tfMs = this.getTimeframeMs(timeframe);
    const currentCandleStart = Math.floor(now / tfMs) * tfMs;
    const closedCandles = dbCandles
      .filter(c => c.timestamp < currentCandleStart)
      .sort((a, b) => a.timestamp - b.timestamp); // CRITICAL: Sort chronologically

    if (closedCandles.length === 0) {
      return 0;
    }

    // Find candles that need processing (after lastProcessedCandleTimestamp)
    const candlesToProcess = closedCandles.filter(c => c.timestamp > lastProcessed);

    if (candlesToProcess.length === 0) {
      console.log(`🔄 [BACKFILL ${id.slice(-8)}] All ${closedCandles.length} candles already processed`);
      return 0;
    }

    console.log(`🔄 [BACKFILL ${id.slice(-8)}] Processing ${candlesToProcess.length} missed candles (of ${closedCandles.length} total)...`);

    let processedCount = 0;
    let signalCount = 0;
    let exitDetectedDuringGap = false; // Track if exit condition would have occurred
    
    for (const candle of candlesToProcess) {

      // We need enough historical candles for MA calculation
      const warmupNeeded = strategy.slow + 10;
      const historicalCandles = db.getCandles(symbol, timeframe, undefined, candle.timestamp);
      
      if (historicalCandles.length < warmupNeeded) {
        console.log(`   ⚠️ Skipping candle ${new Date(candle.timestamp).toISOString().slice(11, 19)} - insufficient history (${historicalCandles.length}/${warmupNeeded})`);
        continue;
      }

      // Convert to OHLCV format for processing
      // Note: historicalCandles already includes candle.timestamp (from getCandles with endTime=candle.timestamp)
      // Do NOT add duplicate - this was causing incorrect MA calculations
      const ohlcvCandles: OHLCV[] = historicalCandles.map(c => ({
        timestamp: c.timestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume
      }));

      // Capture position BEFORE processing this candle
      const positionBeforeCandle = soldier.position;

      // Process this candle through the normal signal detection
      const result = await this.processSingleCandle(soldier, ohlcvCandles, candle);
      processedCount++;
      
      // Track signals generated during backfill
      if (result.signal !== 'None') {
        signalCount++;
        
        // Check if this signal would have triggered an EXIT (not entry)
        // Exit conditions: Long + Short signal (bearish cross) OR Short + Long signal (bullish cross)
        if ((positionBeforeCandle === 'long' && result.signal === 'Short') ||
            (positionBeforeCandle === 'short' && result.signal === 'Long')) {
          exitDetectedDuringGap = true;
          console.log(`   🚪 [GAP EXIT DETECTED] ${positionBeforeCandle.toUpperCase()} position would have exited on ${result.signal} signal at ${new Date(candle.timestamp).toISOString().slice(11, 19)}`);
        }
      }
    }

    console.log(`✅ [GAP HEALED] Soldier ${id.slice(-8)}: ${processedCount} candles processed (${signalCount} signals detected, 0 trades executed)`);
    
    // Re-optimization catch-up: If exit was detected during gap AND autoOptimize is enabled, trigger reopt
    if (exitDetectedDuringGap && soldier.autoOptimize && !soldier.pendingReconfigure) {
      console.log(`🔄 [GAP CATCH-UP] Triggering re-optimization for ${id.slice(-8)} after gap-fill (exit detected during gap)`);
      this.triggerReoptimization(soldier).catch(err => {
        console.error(`❌ [GAP CATCH-UP] Re-optimization failed for ${id.slice(-8)}:`, err);
        this.logger.error(`[SoldierMonitor] Gap catch-up reoptimization failed for ${id}:`, err as Error);
      });
    }
    
    return processedCount;
  }

  /**
   * Process a single historical candle (used during backfill)
   * Creates a full SignalLogEntry for every candle with isBackfilled=true
   */
  private async processSingleCandle(
    soldier: SoldierConfig, 
    candles: OHLCV[], 
    targetCandle: { timestamp: number; open: number; high: number; low: number; close: number; volume: number }
  ): Promise<{ signal: 'Long' | 'Short' | 'None' }> {
    const { id, symbol, strategy } = soldier;
    
    // Calculate MAs
    const closes = candles.map(c => c.close);
    const fastMA = movingAverage(strategy.maType, closes, strategy.fast);
    const slowMA = movingAverage(strategy.maType, closes, strategy.slow);

    if (!fastMA || !slowMA || fastMA.length < 2 || slowMA.length < 2) {
      return { signal: 'None' };
    }

    const len = fastMA.length;
    const currFast = fastMA[len - 1];
    const currSlow = slowMA[len - 1];
    // Use same logic as live processing - always use array values for consistency
    const prevFast = fastMA[len - 2];
    const prevSlow = slowMA[len - 2];

    // Detect crossovers
    const bullishCross = prevFast <= prevSlow && currFast > currSlow;
    const bearishCross = prevFast >= prevSlow && currFast < currSlow;

    // Determine signal
    const signal: 'Long' | 'Short' | 'None' = bullishCross ? 'Long' : bearishCross ? 'Short' : 'None';
    const signalType = bullishCross ? 'BULLISH' : bearishCross ? 'BEARISH' : 'NONE';
    
    console.log(
      `   📊 [${new Date(targetCandle.timestamp).toISOString().slice(11, 19)}] ` +
      `Close: $${targetCandle.close.toFixed(4)} | Fast: ${currFast.toFixed(4)} | Slow: ${currSlow.toFixed(4)} | Signal: ${signalType}`
    );

    // Create full SignalLogEntry for this backfilled candle
    const leverage = soldier.leverage || 1;
    const backfillEntry: SignalLogEntry = {
      timestamp: new Date(targetCandle.timestamp).toISOString(),
      candleTimestamp: targetCandle.timestamp,
      candleClose: targetCandle.close,
      symbol,
      position: soldier.position,
      fastMA: currFast,
      slowMA: currSlow,
      adxValue: null,
      adxThreshold: strategy.useADX ? (strategy.adxThreshold || null) : null,
      adxStatus: 'N/A',
      atrValue: null,
      slMultiplier: strategy.useATR ? (strategy.slMultiplier || null) : null,
      tpMultiplier: strategy.useTP ? (strategy.tpMultiplier || null) : null,
      exitMode: strategy.exitMode || 'MA_CROSS',
      directionFilter: soldier.direction,
      signal,
      action: 'HOLD',  // Backfilled candles don't trigger trades
      reason: signal === 'None' 
        ? 'Backfilled: No crossover detected' 
        : `Backfilled: ${signal} signal detected (no trade executed)`,
      activeStrategy: this.getStrategyString(soldier.strategy),
      pendingStrategy: soldier.pendingReconfigure 
        ? this.getStrategyString(soldier.pendingReconfigure) 
        : undefined,
      capitalAllocated: soldier.capital,
      leverage,
      positionSize: Math.floor(soldier.capital * leverage * 100) / 100,
      signalPrice: targetCandle.close,
      equityAtSignal: soldier.equity,
      reinvestmentRate: soldier.reinvestmentRate,
      orderSubmitted: false,
      orderFilled: false,
      source: soldier.mode === 'live' ? 'LIVE' : 'PAPER',
      isBackfilled: true,
      status: 'Backfilled'
    };

    // Add to signal log
    this.addSignalLogEntry(soldier, backfillEntry);

    // Update soldier state
    soldier.lastProcessedCandleTimestamp = targetCandle.timestamp;
    soldier.prevFastMA = currFast;
    soldier.prevSlowMA = currSlow;
    soldier.currentFastMA = currFast;
    soldier.currentSlowMA = currSlow;

    // Note: We don't execute trades for backfilled candles - just update state
    // This prevents phantom trades from historical data

    // Save state after each candle
    await this.saveSoldierState(soldier);
    
    return { signal };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // CONFLUENCE GAP RECOVERY - Multi-TF recovery with full signal processing
  // Used by both startup recovery AND inline live gap detection
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Handle inline gap replay for a Confluence soldier during live operation.
   * Triggered by processConfluenceSoldier when it detects multiple missed
   * check interval candles. Reuses recoverConfluenceGaps for the heavy lifting.
   * Safety guard: pauses soldier if replay fails (e.g., exchange API down).
   */
  private async handleConfluenceGapReplay(soldier: SoldierConfig): Promise<void> {
    const { id, symbol } = soldier;

    try {
      console.log('');
      console.log(`🔁 [GAP REPLAY] ${id.slice(-8)} | ${symbol} | Starting inline gap replay...`);

      const result = await this.recoverConfluenceGaps(soldier);

      if (result && result.success) {
        console.log(
          `✅ [GAP REPLAY] ${id.slice(-8)} | ${symbol} | ` +
          `Replayed ${result.totalProcessed} candles | ` +
          `Signals: ${result.signalsGenerated} | Trades: ${result.tradesExecuted}`
        );

        this.emit('soldierStateUpdate', {
          soldierId: soldier.id,
          soldier: soldier,
          reason: 'gap_replay_completed',
          recoveredCandles: result.totalRecovered,
          tradesExecuted: result.tradesExecuted,
        });
      } else if (result && !result.success) {
        throw new Error(result.error || 'Gap replay returned failure');
      }
      // result === null means no gaps detected (edge case, safe to continue)

    } catch (err: any) {
      console.error(
        `🚨 [GAP REPLAY] ${id.slice(-8)} | ${symbol} | ` +
        `FAILED: ${err.message} — PAUSING soldier for safety`
      );

      const now = Date.now();
      const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
      soldier.status = 'paused';
      soldier.stallDetectedAt = now;
      soldier.stallError = `Gap replay failed: ${err.message}`;
      soldier.stallRetryCount = 0;
      soldier.stallNextRetryAt = now + TWO_HOURS_MS;
      soldier.stallRetryPhase = 1;
      soldier.stallRecoveryBacktestDone = false;

      await this.saveSoldierState(soldier);

      this.emit('soldierStateUpdate', {
        soldierId: soldier.id,
        soldier: soldier,
        reason: 'gap_replay_failed',
      });
    }
  }

  /**
   * Recover gaps for a Confluence soldier (startup or inline).
   * Fetches all missing candles for all timeframes, processes them chronologically,
   * and executes trades as if running in real-time.
   */
  public async recoverConfluenceGaps(
    soldier: SoldierConfig,
    options: ConfluenceGapRecoveryOptions = {}
  ): Promise<RecoveryResult | null> {
    const { id, symbol, marketType = 'Futures USD-M' } = soldier;
    const state = soldier.confluenceState;

    if (!state) {
      console.log(`⚠️ [GAP RECOVERY] ${id.slice(-8)} | No confluenceState - skipping`);
      return null;
    }

    const checkIntervalTf = state.checkIntervalTf || '1h';
    const tfCombination = state.tfCombination || '1h+4h+1d';
    const lastProcessed = soldier.lastProcessedCandleTimestamp;

    if (!lastProcessed) {
      console.log(`📊 [GAP RECOVERY] ${id.slice(-8)} | No last processed timestamp - fresh start`);
      return null;
    }

    // Quick gap check before starting full recovery
    const gaps = this.gapRecoveryService.detectGaps(
      id,
      symbol,
      lastProcessed,
      checkIntervalTf,
      tfCombination,
      options.currentTimestamp
    );

    if (gaps.length === 0) {
      console.log(`✅ [GAP RECOVERY] ${id.slice(-8)} | No gaps detected`);
      return null;
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // HTFBarBuilder INITIALIZATION — Eliminates lookahead bias in HTF candles
    // During replay, native Binance HTF candles contain final closed values for
    // candles that were still FORMING at the replay timestamp. Instead, we
    // synthesize HTF candles progressively from check interval candles, exactly
    // as the backtest engine does via HTFBarBuilder.
    // ═══════════════════════════════════════════════════════════════════════════
    const htfBuilder = new HTFBarBuilder(checkIntervalTf as '3m' | '15m' | '1h');
    const warmupBars = Math.max(state.macdSlow + state.macdSignal + 10, state.smoothingLength + 10);

    const HTF_PERIOD_MS: Record<string, number> = {
      '1h': 60 * 60 * 1000,
      '4h': 4 * 60 * 60 * 1000,
      '1d': 24 * 60 * 60 * 1000,
    };

    const use1h = tfCombination.includes('1h');
    const use4h = tfCombination.includes('4h');
    const use1d = tfCombination.includes('1d');

    // Fetch warm-up HTF candles from DB: only fully-closed candles before gap period.
    // A candle at timestamp T with period P is fully closed when T + P <= lastProcessed.
    // Query with endTime = lastProcessed - P so DB returns only fully-closed candles.
    const fetchSeedCandles = (tf: string): OHLCV[] => {
      const tfMs = HTF_PERIOD_MS[tf];
      if (!tfMs) return [];
      const endTime = lastProcessed - tfMs;
      const startTime = endTime - (warmupBars + 10) * tfMs;
      try {
        const candles = db.getCandles(symbol, tf, startTime, endTime);
        return candles.slice(-(warmupBars + 1));
      } catch (err: any) {
        console.warn(`⚠️ [GAP REPLAY] ${id.slice(-8)} | Failed to fetch ${tf} seed candles from DB: ${err.message}`);
        return [];
      }
    };

    const seed1h = use1h ? fetchSeedCandles('1h') : [];
    const seed4h = use4h ? fetchSeedCandles('4h') : [];
    const seed1d = use1d ? fetchSeedCandles('1d') : [];

    console.log(
      `🔧 [GAP REPLAY] ${id.slice(-8)} | HTFBarBuilder seeded: ` +
      `1h=${seed1h.length}/${use1h ? warmupBars : 'n/a'} ` +
      `4h=${seed4h.length}/${use4h ? warmupBars : 'n/a'} ` +
      `1d=${seed1d.length}/${use1d ? warmupBars : 'n/a'}`
    );

    // Seed builder with closed HTF candles + initialize forming bars at gap start
    // (matches backtest engine pattern: seedWithNativeHTF + backtestStartTime)
    htfBuilder.seedWithNativeHTF(seed1h, seed4h, seed1d, lastProcessed);

    // Execute full recovery with HTFBarBuilder-enhanced callback
    const result = await this.gapRecoveryService.recoverGaps(
      id,
      symbol,
      lastProcessed,
      checkIntervalTf,
      tfCombination,
      marketType,
      async (candleSnapshot: Map<string, OHLCV[]>, timestamp: number) => {
        // Step 1: Feed check interval candle to HTFBarBuilder for progressive synthesis
        const checkCandles = candleSnapshot.get(checkIntervalTf);
        const targetCandle = checkCandles?.find(c => c.timestamp === timestamp);
        if (targetCandle) {
          htfBuilder.addLTFCandle({
            timestamp: targetCandle.timestamp,
            open: targetCandle.open,
            high: targetCandle.high,
            low: targetCandle.low,
            close: targetCandle.close,
            volume: targetCandle.volume,
          });
        }

        // Step 2: Build corrected snapshot — replace HTF arrays with synthesized candles.
        // Only replace HTF entries that are NOT the check interval itself
        // (check interval candles are accurate; only HTF candles have lookahead bias).
        const correctedSnapshot = new Map<string, OHLCV[]>(candleSnapshot);

        for (const tf of ['1h', '4h', '1d'] as const) {
          if (tf === checkIntervalTf) continue; // Check interval candles are accurate as-is

          const htfState = htfBuilder.getState(tf);
          const synthesized: OHLCV[] = htfState.closedBars.map(b => ({
            timestamp: b.timestamp,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
            volume: b.volume,
          }));

          // Append current forming bar as the last element (matches live behavior
          // where calculateConfluenceTFState uses candles[candles.length - 1] as current)
          if (htfState.forming) {
            synthesized.push({
              timestamp: htfState.forming.startTimestamp,
              open: htfState.forming.open,
              high: htfState.forming.high,
              low: htfState.forming.low,
              close: htfState.forming.close,
              volume: htfState.forming.volume,
            });
          }

          correctedSnapshot.set(tf, synthesized);
        }

        // Step 3: Process with corrected (lookahead-free) HTF data
        return await this.processRecoveredConfluenceCandle(soldier, correctedSnapshot, timestamp);
      },
      { currentTimestamp: options.currentTimestamp }
    );

    // Save final state
    await this.saveSoldierState(soldier);

    return result;
  }

  /**
   * Process a single recovered candle during gap recovery
   * Calculates full indicators and generates signals/trades
   */
  private async processRecoveredConfluenceCandle(
    soldier: SoldierConfig,
    candleSnapshot: Map<string, OHLCV[]>,
    timestamp: number
  ): Promise<{ signal: string; trade: boolean }> {
    const { id, symbol, marketType = 'Futures USD-M' } = soldier;
    const state = soldier.confluenceState!;
    const checkIntervalTf = state.checkIntervalTf || '1h';

    // Get candles for check interval
    const checkCandles = candleSnapshot.get(checkIntervalTf);
    if (!checkCandles || checkCandles.length < 2) {
      return { signal: 'None', trade: false };
    }

    // Find the candle at this timestamp
    const targetCandle = checkCandles.find(c => c.timestamp === timestamp);
    if (!targetCandle) {
      return { signal: 'None', trade: false };
    }

    // Parse TF combination
    const tfCombo = state.tfCombination || '1h+4h+1d';
    const use1h = tfCombo.includes('1h');
    const use4h = tfCombo.includes('4h');
    const use1d = tfCombo.includes('1d');

    // Get HTF candles
    const candles1h = use1h ? candleSnapshot.get('1h') || null : null;
    const candles4h = use4h ? candleSnapshot.get('4h') || null : null;
    const candles1d = use1d ? candleSnapshot.get('1d') || null : null;

    // Validate minimum candle counts
    const warmupBars = Math.max(state.macdSlow + state.macdSignal + 10, state.smoothingLength + 10);
    if (use1h && (!candles1h || candles1h.length < warmupBars)) return { signal: 'None', trade: false };
    if (use4h && (!candles4h || candles4h.length < warmupBars)) return { signal: 'None', trade: false };
    if (use1d && (!candles1d || candles1d.length < warmupBars)) return { signal: 'None', trade: false };

    // Calculate indicators for each TF
    state.tf1h = use1h && candles1h ? this.calculateConfluenceTFState(candles1h, state) : undefined;
    state.tf4h = use4h && candles4h ? this.calculateConfluenceTFState(candles4h, state) : undefined;
    state.tf1d = use1d && candles1d ? this.calculateConfluenceTFState(candles1d, state) : undefined;
    state.lastCheckTimestamp = timestamp;

    // Store TF flags
    state.use1h = use1h;
    state.use4h = use4h;
    state.use1d = use1d;

    const currentPrice = targetCandle.close;
    const position = soldier.position;
    let signal = 'HOLD';
    let tradeExecuted = false;

    // Check exit conditions if in position
    if (position === 'long') {
      const exitCheck = this.checkConfluenceLongExit(state);
      if (exitCheck.shouldExit) {
        signal = 'EXIT_LONG';
        
        // Execute exit during recovery (for both live and paper)
        if (soldier.mode === 'live' || soldier.mode === 'paper') {
          await this.executeConfluenceExit(soldier, currentPrice, exitCheck.reason, exitCheck.triggerTf, timestamp);
          tradeExecuted = true;
          console.log(`   🚪 [GAP RECOVERY] ${id.slice(-8)} | EXIT LONG @ ${currentPrice.toFixed(4)} (${exitCheck.reason})`);
        }
      }
    } else if (position === 'short') {
      const exitCheck = this.checkConfluenceShortExit(state);
      if (exitCheck.shouldExit) {
        signal = 'EXIT_SHORT';
        
        if (soldier.mode === 'live' || soldier.mode === 'paper') {
          await this.executeConfluenceExit(soldier, currentPrice, exitCheck.reason, exitCheck.triggerTf, timestamp);
          tradeExecuted = true;
          console.log(`   🚪 [GAP RECOVERY] ${id.slice(-8)} | EXIT SHORT @ ${currentPrice.toFixed(4)} (${exitCheck.reason})`);
        }
      }
    }

    // Check entry conditions if flat (skip for exit_only soldiers)
    if (position === 'flat' && soldier.status !== 'exit_only') {
      const direction = soldier.direction;

      if (direction !== 'short' && this.checkConfluenceLongEntry(state)) {
        signal = 'ENTRY_LONG';
        
        if (soldier.mode === 'live' || soldier.mode === 'paper') {
          const entryOk = await this.executeConfluenceEntry(soldier, 'long', currentPrice, timestamp);
          tradeExecuted = entryOk;
          if (entryOk) {
            console.log(`   🚀 [GAP RECOVERY] ${id.slice(-8)} | ENTRY LONG @ ${currentPrice.toFixed(4)}`);
          } else {
            signal = 'HOLD';
            console.warn(`   ⚠️ [GAP RECOVERY] ${id.slice(-8)} | ENTRY LONG failed @ ${currentPrice.toFixed(4)} — soldier stays flat`);
          }
        }
      } else if (direction !== 'long' && this.checkConfluenceShortEntry(state)) {
        signal = 'ENTRY_SHORT';
        
        if (soldier.mode === 'live' || soldier.mode === 'paper') {
          const entryOk = await this.executeConfluenceEntry(soldier, 'short', currentPrice, timestamp);
          tradeExecuted = entryOk;
          if (entryOk) {
            console.log(`   🚀 [GAP RECOVERY] ${id.slice(-8)} | ENTRY SHORT @ ${currentPrice.toFixed(4)}`);
          } else {
            signal = 'HOLD';
            console.warn(`   ⚠️ [GAP RECOVERY] ${id.slice(-8)} | ENTRY SHORT failed @ ${currentPrice.toFixed(4)} — soldier stays flat`);
          }
        }
      }
    }

    // Update last processed timestamp
    soldier.lastProcessedCandleTimestamp = timestamp;

    // Create signal log entry for recovered candle
    // Map internal signal to SignalLogEntry format
    const logSignal: 'Long' | 'Short' | 'None' = 
      signal === 'ENTRY_LONG' || signal === 'EXIT_SHORT' ? 'Long' :
      signal === 'ENTRY_SHORT' || signal === 'EXIT_LONG' ? 'Short' : 'None';
    
    const logAction: SignalLogEntry['action'] = 
      signal === 'ENTRY_LONG' ? 'ENTRY_LONG' :
      signal === 'ENTRY_SHORT' ? 'ENTRY_SHORT' :
      signal === 'EXIT_LONG' ? 'EXIT_LONG' :
      signal === 'EXIT_SHORT' ? 'EXIT_SHORT' : 'HOLD';
    
    const recoveryEntry: SignalLogEntry = {
      timestamp: new Date(timestamp).toISOString(),
      candleTimestamp: timestamp,
      candleClose: currentPrice,
      symbol,
      position: soldier.position,
      fastMA: 0,
      slowMA: 0,
      adxValue: null,
      adxThreshold: null,
      adxStatus: 'N/A',
      atrValue: null,
      slMultiplier: null,
      tpMultiplier: null,
      exitMode: 'CONFLUENCE',
      directionFilter: soldier.direction,
      signal: logSignal,
      action: logAction,
      reason: `Gap Recovery: ${signal}`,
      activeStrategy: `Confluence ${state.tfCombination}`,
      capitalAllocated: soldier.capital,
      leverage: soldier.leverage || 1,
      positionSize: soldier.capital * (soldier.leverage || 1) / currentPrice,
      signalPrice: currentPrice,
      equityAtSignal: soldier.equity,
      reinvestmentRate: soldier.reinvestmentRate,
      orderSubmitted: tradeExecuted,
      orderFilled: tradeExecuted,
      source: soldier.mode === 'live' ? 'LIVE' : 'PAPER',
      isBackfilled: true,
      status: 'Backfilled',
    };

    this.addSignalLogEntry(soldier, recoveryEntry);

    return { signal, trade: tradeExecuted };
  }

  /**
   * Start the soldier monitor
   */
  public async start(): Promise<void> {
    if (this.isRunning) {
      this.logger.warn('[SoldierMonitor] Already running');
      return;
    }

    console.log('');
    console.log('╔═══════════════════════════════════════════════════════════════════════╗');
    console.log('║  🎖️  SOLDIER MONITOR - Starting real-time candle monitoring engine   ║');
    console.log('╚═══════════════════════════════════════════════════════════════════════╝');
    this.logger.info('🎖️ [SoldierMonitor] Starting soldier monitoring engine...');
    this.isRunning = true;

    // Load all soldiers from disk
    console.log('🎖️ [MONITOR] Loading soldiers from disk...');
    await this.loadAllSoldiers();

    // Gap detection and backfill for each soldier
    if (this.soldiers.size > 0) {
      console.log('');
      console.log('🔍 [MONITOR] Checking for candle gaps after restart...');
      
      const recoveryResults: { id: string; symbol: string; recovered: number; trades: number }[] = [];
      
      for (const soldier of this.soldiers.values()) {
        if (soldier.status === 'active' || soldier.status === 'exit_only') {
          try {
            // Check if this is a Confluence soldier
            const isConfluence = soldier.strategyType === 'confluence' || soldier.confluenceState;
            
            if (isConfluence) {
              // Use comprehensive Confluence gap recovery with full signal processing
              console.log(`🔄 [GAP RECOVERY] ${soldier.id.slice(-8)} | Starting Confluence recovery...`);
              const result = await this.recoverConfluenceGaps(soldier);
              
              if (result && result.totalRecovered > 0) {
                recoveryResults.push({
                  id: soldier.id,
                  symbol: soldier.symbol,
                  recovered: result.totalRecovered,
                  trades: result.tradesExecuted
                });
              }
            } else {
              // Use existing gap-fill for MA crossover strategies
              // Step 1: Scan signal log for internal gaps and fix them
              await this.scanAndFillSignalLogGaps(soldier);
              
              // Step 2: Detect gap from last processed to now and fetch missing candles
              const backfilledCount = await this.detectAndBackfillGap(soldier);
              
              // Step 3: Process backfilled candles to update soldier state
              if (backfilledCount > 0) {
                await this.processBackfilledCandles(soldier);
                recoveryResults.push({
                  id: soldier.id,
                  symbol: soldier.symbol,
                  recovered: backfilledCount,
                  trades: 0
                });
              }
            }
          } catch (err) {
            console.error(`❌ [GAP-FILL ${soldier.id.slice(-8)}] Error:`, err);
            this.logger.error(`[SoldierMonitor] Gap-fill error for ${soldier.id}:`, err as Error);
          }
        }
      }
      
      // Summary of gap recovery
      if (recoveryResults.length > 0) {
        console.log('');
        console.log('╔═══════════════════════════════════════════════════════════════════════╗');
        console.log('║  📊 GAP RECOVERY SUMMARY                                              ║');
        console.log('╠═══════════════════════════════════════════════════════════════════════╣');
        for (const r of recoveryResults) {
          const tradeInfo = r.trades > 0 ? ` | ${r.trades} trades` : '';
          console.log(`║  ${r.id.slice(-8)} | ${r.symbol.padEnd(12)} | ${r.recovered} candles recovered${tradeInfo}`);
        }
        console.log('╚═══════════════════════════════════════════════════════════════════════╝');
      }
      
      console.log('✅ [MONITOR] Gap check complete');
      console.log('');
    }

    // Start monitoring loop
    this.monitorInterval = setInterval(() => {
      this.monitorLoop().catch(err => {
        this.logger.error('[SoldierMonitor] Monitor loop error:', err);
        console.error('❌ [MONITOR] Loop error:', err);
      });
    }, this.MONITOR_INTERVAL_MS);

    // Run initial check
    console.log('🎖️ [MONITOR] Running initial candle check...');
    await this.monitorLoop();

    console.log('');
    console.log('╔═══════════════════════════════════════════════════════════════════════╗');
    console.log(`║  🎖️ SOLDIER MONITOR ACTIVE: ${String(this.soldiers.size).padStart(2, ' ')} soldiers | Loop: ${this.MONITOR_INTERVAL_MS / 1000}s              ║`);
    console.log('╚═══════════════════════════════════════════════════════════════════════╝');
    
    // List all loaded soldiers
    if (this.soldiers.size > 0) {
      console.log('📋 Loaded soldiers:');
      this.soldiers.forEach(s => {
        console.log(`   → ${s.id.slice(-8)} | ${s.symbol.padEnd(12)} | ${s.status.padEnd(10)} | ${this.getStrategyString(s.strategy)}`);
      });
    } else {
      console.log('📋 No soldiers loaded. Deploy a soldier to start monitoring.');
    }
    console.log('');
    
    this.logger.info(`🎖️ [SoldierMonitor] Started with ${this.soldiers.size} soldiers`);
  }

  /**
   * Stop the soldier monitor
   */
  public stop(): void {
    if (this.monitorInterval) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = null;
    }
    this.isRunning = false;
    this.logger.info('🎖️ [SoldierMonitor] Stopped');
  }

  /**
   * Add a new soldier to monitor
   */
  public addSoldier(soldier: SoldierConfig): void {
    // Ensure new fields are initialized
    this.ensureSoldierFields(soldier);
    
    this.soldiers.set(soldier.id, soldier);
    console.log(`🎖️ [MONITOR] ✅ Added soldier ${soldier.id} for ${soldier.symbol} (${soldier.mode} mode, ${soldier.status})`);
    console.log(`   → Strategy: ${this.getStrategyString(soldier.strategy)}`);
    console.log(`   → Capital: $${soldier.capital.toFixed(2)} | Reinvestment: ${(soldier.reinvestmentRate * 100).toFixed(0)}%`);
    console.log(`   → Position: ${soldier.position || 'flat'}, LastCandle: ${soldier.lastProcessedCandleTimestamp ? new Date(soldier.lastProcessedCandleTimestamp).toISOString() : 'none'}`);
    this.logger.info(`[SoldierMonitor] Added soldier ${soldier.id} for ${soldier.symbol} | Capital: $${soldier.capital.toFixed(2)}`);
  }

  /**
   * Remove a soldier from monitoring
   */
  public removeSoldier(soldierId: string): void {
    this.soldiers.delete(soldierId);
    this.logger.info(`[SoldierMonitor] Removed soldier ${soldierId}`);
  }

  /**
   * Update soldier status
   */
  public updateSoldierStatus(soldierId: string, status: SoldierConfig['status']): void {
    const soldier = this.soldiers.get(soldierId);
    if (soldier) {
      soldier.status = status;
      this.logger.info(`[SoldierMonitor] Updated soldier ${soldierId} status to ${status}`);
    }
  }

  /**
   * Update soldier configuration in memory and broadcast to UI
   * Used for strategy switching and configuration changes
   */
  public updateSoldier(soldierId: string, updatedSoldier: any): void {
    const existingSoldier = this.soldiers.get(soldierId);
    
    if (existingSoldier) {
      // Merge updated config into existing soldier
      const mergedSoldier: SoldierConfig = {
        ...existingSoldier,
        ...updatedSoldier,
        id: soldierId, // Ensure ID is preserved
      };
      
      // Update in memory
      this.soldiers.set(soldierId, mergedSoldier);
      
      // Save to disk
      this.saveSoldierState(mergedSoldier);
      
      // Log the update
      this.logger.info(`[SoldierMonitor] Updated soldier ${soldierId} - strategy: ${updatedSoldier.strategyType || existingSoldier.strategyType}`);
      
      // Emit update event for UI via WebSocket
      this.emit('soldierStateUpdate', {
        soldierId: soldierId,
        soldier: mergedSoldier,
        reason: 'strategy_switch'
      });
    } else {
      this.logger.warn(`[SoldierMonitor] Cannot update soldier ${soldierId}: not found in monitor`);
    }
  }

  /**
   * Queue a strategy reconfiguration (applied after position exit)
   */
  public queueReconfigure(soldierId: string, newStrategy: StrategyConfig): boolean {
    const soldier = this.soldiers.get(soldierId);
    if (!soldier) {
      this.logger.warn(`[SoldierMonitor] Cannot queue reconfig: soldier ${soldierId} not found`);
      return false;
    }

    if (soldier.position === 'flat') {
      // No open position - apply immediately
      const oldStrategy = this.getStrategyString(soldier.strategy);
      const newStrategyStr = this.getStrategyString(newStrategy);
      
      soldier.strategy = { ...newStrategy };
      soldier.lastReconfigTimestamp = Date.now();
      
      // Reset MA state
      soldier.prevFastMA = null;
      soldier.prevSlowMA = null;
      soldier.currentFastMA = null;
      soldier.currentSlowMA = null;
      
      console.log(`🔄 [SOLDIER ${soldierId}] IMMEDIATE RECONFIG: ${oldStrategy} → ${newStrategyStr}`);
      this.logger.info(`[SoldierMonitor] Soldier ${soldierId} immediately reconfigured: ${oldStrategy} → ${newStrategyStr}`);
      
      // Save state
      this.saveSoldierState(soldier);
      return true;
    } else {
      // Has open position - queue for after exit
      soldier.pendingReconfigure = { ...newStrategy };
      
      const currentStrategy = this.getStrategyString(soldier.strategy);
      const pendingStrategy = this.getStrategyString(newStrategy);
      
      console.log(`📋 [SOLDIER ${soldierId}] QUEUED RECONFIG: ${currentStrategy} → ${pendingStrategy} (after position exits)`);
      this.logger.info(`[SoldierMonitor] Soldier ${soldierId} reconfig queued: ${currentStrategy} → ${pendingStrategy}`);
      
      // Save state
      this.saveSoldierState(soldier);
      return true;
    }
  }

  /**
   * Update soldier reinvestment rate
   */
  public updateReinvestmentRate(soldierId: string, rate: number): boolean {
    const soldier = this.soldiers.get(soldierId);
    if (!soldier) return false;
    
    const clampedRate = Math.max(0, Math.min(1, rate)); // Clamp 0-1
    soldier.reinvestmentRate = clampedRate;
    
    console.log(`💰 [SOLDIER ${soldierId}] Reinvestment rate updated to ${(clampedRate * 100).toFixed(0)}%`);
    this.logger.info(`[SoldierMonitor] Soldier ${soldierId} reinvestment rate: ${(clampedRate * 100).toFixed(0)}%`);
    
    this.saveSoldierState(soldier);
    return true;
  }

  /**
   * Get soldier signal log (for frontend display)
   */
  public getSignalLog(soldierId: string, limit?: number): SignalLogEntry[] {
    const soldier = this.soldiers.get(soldierId);
    if (!soldier || !soldier.signalLog) return [];
    
    if (limit && limit > 0) {
      return soldier.signalLog.slice(-limit);
    }
    return soldier.signalLog;
  }

  public async triggerConfluenceAutoBacktestManual(soldierId: string): Promise<{ success: boolean; message: string }> {
    const soldier = this.soldiers.get(soldierId);
    if (!soldier) return { success: false, message: `Soldier ${soldierId} not found` };
    if (soldier.strategyType !== 'confluence') return { success: false, message: 'Soldier is not Confluence strategy' };
    if (!soldier.autoOptimize) return { success: false, message: 'Auto optimization is disabled for this soldier' };
    if (this.isSimulationStrategyLocked(soldier)) {
      return { success: false, message: 'Simulation strategy lock is enabled for this soldier' };
    }

    this.triggerConfluenceAutoBacktest(soldier, 'manual').catch(err => {
      this.logger.error(`[CONFLUENCE AUTO-BT] Manual trigger failed for ${soldier.id}`, err);
    });
    return { success: true, message: 'Confluence auto-backtest triggered' };
  }

  public async triggerConfluenceAutoBacktestAtTimestamp(
    soldierId: string,
    trigger: 'every_8h' | 'after_trade' | 'manual',
    referenceTimestamp: number
  ): Promise<{ success: boolean; message: string }> {
    const soldier = this.soldiers.get(soldierId);
    if (!soldier) return { success: false, message: `Soldier ${soldierId} not found` };
    if (soldier.strategyType !== 'confluence') return { success: false, message: 'Soldier is not Confluence strategy' };
    if (!soldier.autoOptimize) return { success: false, message: 'Auto optimization is disabled for this soldier' };
    if (this.isSimulationStrategyLocked(soldier)) {
      return { success: false, message: 'Simulation strategy lock is enabled for this soldier' };
    }

    await this.triggerConfluenceAutoBacktest(soldier, trigger, { referenceTimestamp });
    return {
      success: true,
      message: `Confluence auto-backtest completed at ${new Date(referenceTimestamp).toISOString()}`
    };
  }

  public async recoverConfluenceGapsAtTimestamp(
    soldierId: string,
    currentTimestamp: number
  ): Promise<{ success: boolean; message: string; result: RecoveryResult | null }> {
    const soldier = this.soldiers.get(soldierId);
    if (!soldier) {
      return { success: false, message: `Soldier ${soldierId} not found`, result: null };
    }
    if (soldier.strategyType !== 'confluence') {
      return { success: false, message: 'Soldier is not Confluence strategy', result: null };
    }

    const result = await this.recoverConfluenceGaps(soldier, { currentTimestamp });
    return {
      success: true,
      message: result
        ? `Recovered ${result.totalRecovered} candles (${result.tradesExecuted} trades) through ${new Date(currentTimestamp).toISOString()}`
        : `No gaps detected through ${new Date(currentTimestamp).toISOString()}`,
      result
    };
  }

  /**
   * Manually trigger gap scan for a specific soldier (can be called via API)
   */
  public async triggerGapScan(soldierId: string): Promise<{ success: boolean; filled: number; message: string }> {
    const soldier = this.soldiers.get(soldierId);
    if (!soldier) {
      return { success: false, filled: 0, message: `Soldier ${soldierId} not found` };
    }

    console.log(`\n🔧 [MANUAL GAP SCAN] Triggered for soldier ${soldierId.slice(-8)} (${soldier.symbol})`);
    
    try {
      // Step 1: Scan signal log for internal gaps
      const internalFilled = await this.scanAndFillSignalLogGaps(soldier);
      
      // Step 2: Detect gap from last processed to now
      const backfilledCount = await this.detectAndBackfillGap(soldier);
      
      // Step 3: Process backfilled candles
      if (backfilledCount > 0) {
        await this.processBackfilledCandles(soldier);
      }
      
      const totalFilled = internalFilled + backfilledCount;
      const message = totalFilled > 0 
        ? `Filled ${totalFilled} candles (${internalFilled} internal gaps, ${backfilledCount} recent)`
        : 'No gaps found';
      
      console.log(`✅ [MANUAL GAP SCAN] Complete: ${message}`);
      
      return { success: true, filled: totalFilled, message };
    } catch (err) {
      console.error(`❌ [MANUAL GAP SCAN] Error:`, err);
      return { success: false, filled: 0, message: String(err) };
    }
  }

  /**
   * Trigger gap scan for ALL active soldiers
   */
  public async triggerGapScanAll(): Promise<{ success: boolean; results: Array<{ soldierId: string; symbol: string; filled: number }> }> {
    console.log(`\n🔧 [MANUAL GAP SCAN] Triggered for ALL soldiers`);
    
    const results: Array<{ soldierId: string; symbol: string; filled: number }> = [];
    
    for (const soldier of this.soldiers.values()) {
      if (soldier.status === 'active' || soldier.status === 'exit_only') {
        const result = await this.triggerGapScan(soldier.id);
        results.push({
          soldierId: soldier.id,
          symbol: soldier.symbol,
          filled: result.filled
        });
      }
    }
    
    const totalFilled = results.reduce((sum, r) => sum + r.filled, 0);
    console.log(`✅ [MANUAL GAP SCAN] Complete: ${totalFilled} total candles filled across ${results.length} soldiers`);
    
    return { success: true, results };
  }

  /**
   * Load all soldiers from SQLite database
   * Falls back to JSON files if database is empty (for migration)
   */
  private async loadAllSoldiers(): Promise<void> {
    console.log(`🎖️ [MONITOR] Loading soldiers from SQLite database...`);
    
    try {
      // Ensure database is initialized
      await db.initialize();
      
      // Try loading from SQLite first
      const allSoldiers = db.getActiveSoldiers();
      
      if (allSoldiers.length > 0) {
        console.log(`🎖️ [MONITOR] Found ${allSoldiers.length} soldier(s) in database`);
        
        for (const soldier of allSoldiers) {
          // Include ALL soldier types (MACO, Confluence, Trend-Hunter) in the monitor
          const strategyLabel = soldier.strategyType === 'confluence' 
            ? `Confluence HA${soldier.confluenceState?.smoothingLength || 5}`
            : soldier.strategyType === 'trend-hunter'
            ? 'Trend Hunter'
            : `${soldier.strategy?.maType || 'SMA'} ${soldier.strategy?.fast || 0}/${soldier.strategy?.slow || 0}`;
          
          console.log(`   → ${soldier.id.slice(-8)} | ${soldier.symbol.padEnd(12)} | ${soldier.status.padEnd(10)} | ${strategyLabel}`);
          
          // Ensure backward compatibility with new fields
          this.ensureSoldierFields(soldier);
          this.soldiers.set(soldier.id, soldier);
          
          // Initialize saved timestamps set from loaded signal log
          if (soldier.signalLog && soldier.signalLog.length > 0) {
            const savedSet = new Set<number>(soldier.signalLog.map((s: SignalLogEntry) => s.candleTimestamp));
            this.savedSignalTimestamps.set(soldier.id, savedSet);
          }
          
          console.log(`   ✅ Loaded for monitoring (signal log: ${soldier.signalLog?.length || 0} entries)`);
          this.logger.info(`[SoldierMonitor] Loaded soldier ${soldier.id} (${soldier.symbol}) - ${soldier.status}`);
        }
      } else {
        // Fallback to JSON files for migration compatibility
        console.log(`🎖️ [MONITOR] No soldiers in database, checking JSON files for migration...`);
        await this.loadSoldiersFromJson();
      }

      console.log(`🎖️ [MONITOR] Total loaded: ${this.soldiers.size} active soldier(s)`);
      this.logger.info(`[SoldierMonitor] Loaded ${this.soldiers.size} active soldiers`);
    } catch (err) {
      console.error(`🎖️ [MONITOR] ❌ Error loading soldiers:`, err);
      this.logger.warn('[SoldierMonitor] Could not load soldiers:', err as Error);
      
      // Fallback to JSON on database error
      console.log(`🎖️ [MONITOR] Falling back to JSON files...`);
      await this.loadSoldiersFromJson();
    }
  }

  /**
   * Fallback: Load soldiers from JSON files (for migration compatibility)
   */
  private async loadSoldiersFromJson(): Promise<void> {
    try {
      const files = await fs.readdir(this.configDir);
      const soldierFiles = files.filter(f => f.endsWith('_soldiers.json') && !f.includes('_backup'));
      
      console.log(`🎖️ [MONITOR] Found ${soldierFiles.length} JSON soldier file(s)`);

      for (const file of soldierFiles) {
        try {
          const filePath = path.join(this.configDir, file);
          const data = await fs.readFile(filePath, 'utf-8');
          const soldiers: SoldierConfig[] = JSON.parse(data);
          
          for (const soldier of soldiers) {
            // Include ALL soldier types (MACO, Confluence, Trend-Hunter)
            if (soldier.status === 'active' || soldier.status === 'exit_only' || soldier.status === 'paused') {
              this.ensureSoldierFields(soldier);
              this.soldiers.set(soldier.id, soldier);
              this.logger.info(`[SoldierMonitor] Loaded soldier ${soldier.id} from JSON`);
            }
          }
        } catch (err) {
          this.logger.warn(`[SoldierMonitor] Could not load ${file}:`, err as Error);
        }
      }
    } catch (err) {
      this.logger.warn('[SoldierMonitor] Could not read config directory:', err as Error);
    }
  }

  /**
   * Main monitoring loop - processes all active soldiers
   * Runs every 30 seconds to catch each 3-minute candle close
   */
  private async monitorLoop(): Promise<void> {
    this.loopCount++;
    
    const allSoldiers = Array.from(this.soldiers.values());
    const activeSoldiers = allSoldiers.filter(
      s => s.status === 'active' || s.status === 'exit_only'
    );

    // Calculate time until next 3-minute candle close
    const now = Date.now();
    const tfMs = 3 * 60 * 1000; // 3 minutes
    const currentCandleStart = Math.floor(now / tfMs) * tfMs;
    const nextCandleClose = currentCandleStart + tfMs;
    const timeUntilClose = Math.floor((nextCandleClose - now) / 1000);
    const currentTime = new Date(now).toISOString().slice(11, 19);
    const nextCloseTime = new Date(nextCandleClose).toISOString().slice(11, 19);

    // Log every loop with timing info
    console.log('');
    console.log(`═══════════════════════════════════════════════════════════════════════`);
    console.log(`🎖️ [MONITOR] Loop #${this.loopCount} | Time: ${currentTime} UTC | Next 3m candle: ${nextCloseTime} (in ${timeUntilClose}s)`);
    console.log(`🎖️ [MONITOR] Soldiers: ${allSoldiers.length} total | ${activeSoldiers.length} active`);
    console.log(`═══════════════════════════════════════════════════════════════════════`);

    if (activeSoldiers.length === 0) {
      console.log(`⏳ [MONITOR] No active soldiers. Waiting for deployments...`);
      if (allSoldiers.length > 0) {
        allSoldiers.forEach(s => {
          console.log(`   → ${s.id.slice(-8)}: ${s.symbol} | status=${s.status} | signalLog=${s.signalLog?.length || 0}`);
        });
      }
      return;
    }

    this.logger.info(`🎖️ [MONITOR] Processing ${activeSoldiers.length} active soldiers...`);

    // Monitor pending limit orders first (check fills, expiry, exit signals)
    await this.monitorPendingLimitOrders();

    for (const soldier of activeSoldiers) {
      try {
        await this.processSoldier(soldier);
      } catch (err) {
        this.logger.error(`[SoldierMonitor] Error processing soldier ${soldier.id}:`, err as Error);
        console.error(`❌ [SOLDIER ${soldier.id}] Error:`, err);
      }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // SAFETY PAUSE RECHECK: Check paused soldiers that need 2-hour rebacktest
    // These soldiers were paused because no strategies passed risk filters
    // ═══════════════════════════════════════════════════════════════════════
    const safetyPausedSoldiers = allSoldiers.filter(
      s => s.status === 'paused' && s.safetyPausedAt && s.safetyPauseNextRecheckAt
    );
    for (const soldier of safetyPausedSoldiers) {
      try {
        await this.checkSafetyPausedSoldierRecheck(soldier);
      } catch (err) {
        this.logger.error(`[SAFETY RECHECK] Error for ${soldier.id}:`, err as Error);
      }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // CANDLE STALL RETRY: Check paused soldiers that need stall recovery
    // These soldiers were auto-paused because exchange candle fetch failed
    // ═══════════════════════════════════════════════════════════════════════
    const stallPausedSoldiers = allSoldiers.filter(
      s => s.status === 'paused' && s.stallDetectedAt && s.stallNextRetryAt
    );
    for (const soldier of stallPausedSoldiers) {
      try {
        await this.checkStallPausedSoldierRetry(soldier);
      } catch (err) {
        this.logger.error(`[STALL RETRY] Error for ${soldier.id}:`, err as Error);
      }
    }
  }

  /**
   * Process a single soldier - fetch candles, detect signals
   * IMPORTANT: Every candle evaluation MUST be logged to signalLog
   */
  private async processSoldier(soldier: SoldierConfig): Promise<void> {
    // Branch by strategy type
    if (soldier.strategyType === 'pulsehunter') {
      if (soldier.phState) {
        await this.processPulseHunterV2(soldier);
      } else {
        await this.processPulseHunterSoldierV2(soldier);
      }
    } else if (soldier.strategyType === 'trend-hunter') {
      await this.processTrendHunterSoldier(soldier);
    } else if (soldier.strategyType === 'confluence' || soldier.confluenceState) {
      await this.processConfluenceSoldier(soldier);
    } else {
      // Default: MA crossover strategy
      await this.processMAStrategySoldier(soldier);
    }
  }

  /**
   * Process PulseHunter V2 soldier (DecisionPacket architecture)
   */
  private async processPulseHunterV2(soldier: SoldierConfig): Promise<void> {
    try {
      const { PHSoldierProcessor } = await import('./pulsehunter/PHSoldierProcessor');
      const processor = new PHSoldierProcessor();
      await processor.process(soldier, this.exchange, db, {
        spotExchangeClient: this.spotExchange,
        marketType: soldier.marketType || 'Futures USD-M'
      });
    } catch (error: any) {
      this.logger.error(`[PH-V2] Processing error for ${soldier.id}:`, error.message);
    }
  }

  /**
   * Process a single soldier using MA strategy
   */
  private async processMAStrategySoldier(soldier: SoldierConfig): Promise<void> {
    const { id, symbol, timeframe, strategy, marketType = 'Futures USD-M' } = soldier;
    const isSpotMarket = marketType === 'Spot USDT' || marketType === 'Spot USDC';

    // Fetch recent candles (uses Spot or Futures API based on marketType)
    const candles = await this.fetchCandles(symbol, timeframe, strategy.slow, marketType);
    
    // ═══════════════════════════════════════════════════════════════════════════
    // CONTINUOUS GAP DETECTION: Check for gaps on every loop (self-healing)
    // ═══════════════════════════════════════════════════════════════════════════
    if (candles && candles.length > 0) {
      const tfMs = this.getTimeframeMs(timeframe);
      const newestFetched = candles[candles.length - 1]?.timestamp;
      
      // Debug log - always show gap check status
      console.log(
        `[GAP DEBUG] Soldier ${id.slice(-8)} | last=${soldier.lastProcessedCandleTimestamp ? new Date(soldier.lastProcessedCandleTimestamp).toISOString() : 'null'} | newest=${newestFetched ? new Date(newestFetched).toISOString() : 'null'}`
      );
      
      if (newestFetched && soldier.lastProcessedCandleTimestamp) {
        const gapMs = newestFetched - soldier.lastProcessedCandleTimestamp;
        const gapCandles = Math.floor(gapMs / tfMs);
        
        // If gap > 1 candle, we have missing candles to backfill
        if (gapCandles > 1) {
          console.log(`🔄 [GAP DETECTED] Soldier ${id.slice(-8)} | ${gapCandles} candles missing (${(gapMs / 60000).toFixed(1)} min) → auto-healing...`);
          
          try {
            // Fetch missing candles from exchange
            const backfilledCount = await this.detectAndBackfillGap(soldier);
            
            // Process backfilled candles to update state
            if (backfilledCount > 0) {
              await this.processBackfilledCandles(soldier);
              console.log(`✅ [GAP HEALED] Soldier ${id.slice(-8)} | ${backfilledCount} candles recovered`);
              
              // Emit event to force UI refresh via WebSocket
              this.emit('soldierStateUpdate', {
                soldierId: soldier.id,
                soldier: soldier,
                reason: 'gap_healed',
                backfilledCount
              });
            }
          } catch (err) {
            console.error(`❌ [GAP ERROR] Soldier ${id.slice(-8)}:`, err);
            this.logger.error(`[SoldierMonitor] Inline gap-fill error for ${id}:`, err as Error);
          }
        }
      }
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // Handle insufficient candles - STILL LOG IT
    // ═══════════════════════════════════════════════════════════════════════════
    if (!candles || candles.length < strategy.slow + 1) {
      console.log(`⚠️ [SOLDIER ${id}] Insufficient candles for ${symbol}: ${candles?.length || 0} (need ${strategy.slow + 1})`);
      this.logger.debug(`[SOLDIER ${id}] Insufficient candles for ${symbol}: ${candles?.length || 0}`);
      
      // Log this check even though we can't calculate MAs
      const leverage = soldier.leverage || 1;
      const insufficientEntry: SignalLogEntry = {
        timestamp: new Date().toISOString(),
        candleTimestamp: Date.now(),
        candleClose: 0,
        symbol,
        position: soldier.position,
        fastMA: 0,
        slowMA: 0,
        adxValue: null,
        adxThreshold: strategy.useADX ? (strategy.adxThreshold || null) : null,
        adxStatus: 'N/A',
        atrValue: null,
        slMultiplier: strategy.useATR ? (strategy.slMultiplier || null) : null,
        tpMultiplier: strategy.useTP ? (strategy.tpMultiplier || null) : null,
        exitMode: strategy.exitMode || 'MA_CROSS',
        directionFilter: soldier.direction,
        signal: 'None',
        action: 'HOLD',
        reason: `Insufficient candles (${candles?.length || 0}/${strategy.slow + 1} required)`,
        activeStrategy: this.getStrategyString(soldier.strategy),
        pendingStrategy: soldier.pendingReconfigure 
          ? this.getStrategyString(soldier.pendingReconfigure) 
          : undefined,
        capitalAllocated: soldier.capital,
        leverage,
        positionSize: Math.floor(soldier.capital * leverage * 100) / 100,
        signalPrice: 0,
        equityAtSignal: soldier.equity,
        reinvestmentRate: soldier.reinvestmentRate,
        orderSubmitted: false,
        orderFilled: false,
        source: soldier.mode === 'live' ? 'LIVE' : 'PAPER'
      };
      this.addSignalLogEntry(soldier, insufficientEntry);
      await this.saveSoldierState(soldier);
      return;
    }

    // Get the latest closed candle (not the current forming one)
    const latestCandle = candles[candles.length - 2]; // Second to last is latest CLOSED

    // Diagnostic: Show candle comparison
    const lastProcessedTime = soldier.lastProcessedCandleTimestamp 
      ? new Date(soldier.lastProcessedCandleTimestamp).toISOString().slice(11, 19)
      : 'NEVER';
    const latestCandleTime = new Date(latestCandle.timestamp).toISOString().slice(11, 19);
    
    console.log(
      `🔍 [SOLDIER ${id.slice(-8)}] Candle check: Last processed=${lastProcessedTime} | Latest available=${latestCandleTime}`
    );

    // Check if we've already processed this candle - this is normal, don't log duplicate
    if (soldier.lastProcessedCandleTimestamp && latestCandle.timestamp <= soldier.lastProcessedCandleTimestamp) {
      console.log(`⏳ [SOLDIER ${id.slice(-8)}] Waiting for next candle... (already processed ${latestCandleTime})`);
      return;
    }
    
    // NEW CANDLE FOUND!
    console.log(`✅ [SOLDIER ${id.slice(-8)}] NEW CANDLE FOUND! Processing ${latestCandleTime}...`);

    // Log candle processing (console for visibility)
    console.log(
      `📊 [SOLDIER ${id}] Processing NEW candle: ${new Date(latestCandle.timestamp).toISOString()} ` +
      `| ${symbol} | Close: $${latestCandle.close.toFixed(4)}`
    );
    this.logger.info(
      `[SOLDIER ${id}] Processing candle: ${new Date(latestCandle.timestamp).toISOString()} ` +
      `| ${symbol} | Close: ${latestCandle.close.toFixed(4)}`
    );

    // Calculate MAs
    const closes = candles.map(c => c.close);
    const fastMA = movingAverage(strategy.maType, closes, strategy.fast);
    const slowMA = movingAverage(strategy.maType, closes, strategy.slow);

    const len = closes.length;
    const currFast = fastMA[len - 2]; // Use closed candle MAs
    const currSlow = slowMA[len - 2];
    const prevFast = fastMA[len - 3];
    const prevSlow = slowMA[len - 3];

    // ═══════════════════════════════════════════════════════════════════════════
    // Handle invalid MA values - STILL LOG IT
    // ═══════════════════════════════════════════════════════════════════════════
    if (isNaN(currFast) || isNaN(currSlow) || isNaN(prevFast) || isNaN(prevSlow)) {
      console.log(`⚠️ [SOLDIER ${id}] Invalid MA values - need more warmup candles`);
      this.logger.debug(`[SOLDIER ${id}] Invalid MA values - need more warmup`);
      
      // Log this check
      const leverage = soldier.leverage || 1;
      const warmupEntry: SignalLogEntry = {
        timestamp: new Date().toISOString(),
        candleTimestamp: latestCandle.timestamp,
        candleClose: latestCandle.close,
        symbol,
        position: soldier.position,
        fastMA: currFast || 0,
        slowMA: currSlow || 0,
        adxValue: null,
        adxThreshold: strategy.useADX ? (strategy.adxThreshold || null) : null,
        adxStatus: 'N/A',
        atrValue: null,
        slMultiplier: strategy.useATR ? (strategy.slMultiplier || null) : null,
        tpMultiplier: strategy.useTP ? (strategy.tpMultiplier || null) : null,
        exitMode: strategy.exitMode || 'MA_CROSS',
        directionFilter: soldier.direction,
        signal: 'None',
        action: 'HOLD',
        reason: 'MA warmup period (insufficient history for calculation)',
        activeStrategy: this.getStrategyString(soldier.strategy),
        pendingStrategy: soldier.pendingReconfigure 
          ? this.getStrategyString(soldier.pendingReconfigure) 
          : undefined,
        capitalAllocated: soldier.capital,
        leverage,
        positionSize: Math.floor(soldier.capital * leverage * 100) / 100,
        signalPrice: latestCandle.close,
        equityAtSignal: soldier.equity,
        reinvestmentRate: soldier.reinvestmentRate,
        orderSubmitted: false,
        orderFilled: false,
        source: soldier.mode === 'live' ? 'LIVE' : 'PAPER'
      };
      this.addSignalLogEntry(soldier, warmupEntry);
      
      // Update last processed to avoid re-processing
      soldier.lastProcessedCandleTimestamp = latestCandle.timestamp;
      await this.saveSoldierState(soldier);
      return;
    }

    // Detect crossover
    const bullishCross = prevFast <= prevSlow && currFast > currSlow;
    const bearishCross = prevFast >= prevSlow && currFast < currSlow;

    // Log signal status (console for visibility)
    let signalType: 'Long' | 'Short' | 'None' = 'None';
    if (bullishCross) signalType = 'Long';
    else if (bearishCross) signalType = 'Short';

    const signalEmoji = signalType === 'Long' ? '🟢' : signalType === 'Short' ? '🔴' : '⚪';
    console.log(
      `${signalEmoji} [SOLDIER ${id}] Signal: ${signalType} | ` +
      `FastMA: ${currFast.toFixed(4)} | SlowMA: ${currSlow.toFixed(4)} | ` +
      `Position: ${soldier.position || 'flat'}`
    );
    this.logger.info(
      `[SOLDIER ${id}] Signal: ${signalType} | ` +
      `FastMA: ${currFast.toFixed(4)} | SlowMA: ${currSlow.toFixed(4)} | ` +
      `Position: ${soldier.position}`
    );

    // ═══════════════════════════════════════════════════════════════════════════
    // Calculate ADX if enabled
    // ═══════════════════════════════════════════════════════════════════════════
    let adxValue: number | null = null;
    let adxStatus: 'STRONG' | 'WEAK' | 'N/A' = 'N/A';
    
    if (strategy.useADX && candles.length >= 14) {
      adxValue = this.calculateADX(candles, 14);
      if (adxValue !== null && strategy.adxThreshold) {
        adxStatus = adxValue >= strategy.adxThreshold ? 'STRONG' : 'WEAK';
      }
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // Calculate ATR if enabled
    // ═══════════════════════════════════════════════════════════════════════════
    let atrValue: number | null = null;
    
    if (strategy.useATR && candles.length >= 14) {
      atrValue = this.calculateATR(candles, 14);
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // Calculate position size (capital × leverage, rounded to tradeable unit)
    // ═══════════════════════════════════════════════════════════════════════════
    const leverage = soldier.leverage || 1;
    const rawPositionSize = soldier.capital * leverage;
    const positionSize = Math.floor(rawPositionSize * 100) / 100; // Round down to 2 decimals

    // Process signal based on current position and direction filter
    // Returns the action taken for signal logging
    const { action, reason, orderSubmitted, orderFilled, fillPrice, slippagePercent } = await this.processSignal(soldier, {
      bullishCross,
      bearishCross,
      currFast,
      currSlow,
      prevFast,
      prevSlow,
      price: latestCandle.close,
      candleTimestamp: latestCandle.timestamp,
      adxValue,
      adxStatus
    });

    // ═══════════════════════════════════════════════════════════════════════════
    // SIGNAL LOG: Record EVERY candle decision with full config details
    // ═══════════════════════════════════════════════════════════════════════════
    const signalLogEntry: SignalLogEntry = {
      timestamp: new Date().toISOString(),
      candleTimestamp: latestCandle.timestamp,
      candleClose: latestCandle.close,
      symbol,
      position: soldier.position,
      
      // MA values - full precision
      fastMA: currFast,
      slowMA: currSlow,
      
      // ADX indicator
      adxValue: strategy.useADX ? adxValue : null,
      adxThreshold: strategy.useADX ? (strategy.adxThreshold || null) : null,
      adxStatus,
      
      // ATR/Risk indicator
      atrValue: strategy.useATR ? atrValue : null,
      slMultiplier: strategy.useATR ? strategy.slMultiplier : null,
      tpMultiplier: strategy.useTP ? strategy.tpMultiplier : null,
      
      // Strategy config
      exitMode: strategy.exitMode || 'MA_CROSS',
      directionFilter: soldier.direction,
      
      // Signal & Action
      signal: signalType,
      action,
      reason,
      
      // Strategy info
      activeStrategy: this.getStrategyString(soldier.strategy),
      pendingStrategy: soldier.pendingReconfigure 
        ? this.getStrategyString(soldier.pendingReconfigure) 
        : undefined,
      
      // Capital & execution
      capitalAllocated: soldier.capital,
      leverage,
      positionSize,
      signalPrice: latestCandle.close,
      
      // Money Management
      equityAtSignal: soldier.equity,
      reinvestmentRate: soldier.reinvestmentRate,
      
      // Order execution
      orderSubmitted,
      orderFilled,
      fillPrice,
      slippagePercent,
      
      // Source - always LIVE or PAPER for signal log
      source: soldier.mode === 'live' ? 'LIVE' : 'PAPER',
      
      // Mark as live candle (not backfilled)
      isBackfilled: false,
      status: 'Live',
      
      // Attach pending re-optimization result (if any)
      reoptimizedAfterExit: soldier._pendingReoptResult ? { ...soldier._pendingReoptResult } : undefined
    };
    
    // Clear pending reopt result after attaching to entry
    if (soldier._pendingReoptResult) {
      soldier._pendingReoptResult = undefined;
    }
    
    this.addSignalLogEntry(soldier, signalLogEntry);
    
    // Log signal log entry creation
    console.log(
      `📋 [SOLDIER ${id}] Signal Log: ${action} | ` +
      `Reason: ${reason} | Orders: ${orderSubmitted ? 'Submitted' : 'No'} → ${orderFilled ? 'Filled' : 'No'}`
    );

    // Update soldier state
    soldier.lastProcessedCandleTimestamp = latestCandle.timestamp;
    soldier.prevFastMA = currFast;
    soldier.prevSlowMA = currSlow;
    soldier.currentFastMA = fastMA[len - 1];
    soldier.currentSlowMA = slowMA[len - 1];

    // Save updated state to disk
    await this.saveSoldierState(soldier);
  }

  /**
   * Process a detected signal
   * Returns action info for signal logging
   */
  private async processSignal(
    soldier: SoldierConfig,
    signal: {
      bullishCross: boolean;
      bearishCross: boolean;
      currFast: number;
      currSlow: number;
      prevFast: number;
      prevSlow: number;
      price: number;
      candleTimestamp: number;
      adxValue: number | null;
      adxStatus: 'STRONG' | 'WEAK' | 'N/A';
    }
  ): Promise<{
    action: SignalLogEntry['action'];
    reason: string;
    orderSubmitted: boolean;
    orderFilled: boolean;
    fillPrice?: number;
    slippagePercent?: number;
  }> {
    const { direction, position, status, strategy, marketType = 'Futures USD-M' } = soldier;
    
    // ═══════════════════════════════════════════════════════════════════════════
    // SPOT MARKET CONSTRAINT: Long-only mode (no shorting allowed)
    // ═══════════════════════════════════════════════════════════════════════════
    const isSpotMarket = marketType === 'Spot USDT' || marketType === 'Spot USDC';
    
    if (isSpotMarket) {
      // Block short entry signals on Spot markets
      if (signal.bearishCross && position === 'flat') {
        return {
          action: 'BLOCKED_DIRECTION',
          reason: `Short entry blocked: Spot ${marketType} is long-only (no shorting)`,
          orderSubmitted: false,
          orderFilled: false
        };
      }
      
      // On exit from long, do NOT flip to short - just go flat
      // This is handled below in the position === 'long' section
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // ADX FILTER: Block entries if ADX is weak (trend strength check)
    // ═══════════════════════════════════════════════════════════════════════════
    if (strategy.useADX && signal.adxStatus === 'WEAK' && position === 'flat') {
      if (signal.bullishCross || signal.bearishCross) {
        return {
          action: 'BLOCKED_ADX',
          reason: `Signal blocked: ADX ${signal.adxValue?.toFixed(1)} < threshold ${strategy.adxThreshold} (weak trend)`,
          orderSubmitted: false,
          orderFilled: false
        };
      }
    }

    // Exit-only mode: only process exits
    if (status === 'exit_only') {
      if (position === 'long' && signal.bearishCross) {
        const result = await this.recordExit(soldier, 'short', signal.price, signal.candleTimestamp, signal.currFast, signal.currSlow, 'MA_CROSS_EXIT_ONLY');
        return { 
          action: 'EXIT_LONG', 
          reason: 'MA cross exit (exit-only mode)', 
          orderSubmitted: true, 
          orderFilled: true,
          fillPrice: result.fillPrice,
          slippagePercent: result.slippagePercent
        };
      } else if (position === 'short' && signal.bullishCross) {
        const result = await this.recordExit(soldier, 'long', signal.price, signal.candleTimestamp, signal.currFast, signal.currSlow, 'MA_CROSS_EXIT_ONLY');
        return { 
          action: 'EXIT_SHORT', 
          reason: 'MA cross exit (exit-only mode)', 
          orderSubmitted: true, 
          orderFilled: true,
          fillPrice: result.fillPrice,
          slippagePercent: result.slippagePercent
        };
      }
      return { 
        action: 'BLOCKED_EXIT_ONLY', 
        reason: 'Exit-only mode, waiting for exit signal', 
        orderSubmitted: false, 
        orderFilled: false 
      };
    }

    // Process based on current position
    if (position === 'flat') {
      // Look for entry signals
      if (signal.bullishCross && (direction === 'long' || direction === 'both')) {
        const result = await this.recordEntry(soldier, 'long', signal.price, signal.candleTimestamp, signal.currFast, signal.currSlow);
        return { 
          action: 'ENTRY_LONG', 
          reason: 'Bullish MA crossover', 
          orderSubmitted: true, 
          orderFilled: true,
          fillPrice: result.fillPrice,
          slippagePercent: result.slippagePercent
        };
      } else if (signal.bearishCross && (direction === 'short' || direction === 'both')) {
        const result = await this.recordEntry(soldier, 'short', signal.price, signal.candleTimestamp, signal.currFast, signal.currSlow);
        return { 
          action: 'ENTRY_SHORT', 
          reason: 'Bearish MA crossover', 
          orderSubmitted: true, 
          orderFilled: true,
          fillPrice: result.fillPrice,
          slippagePercent: result.slippagePercent
        };
      } else if (signal.bullishCross && direction === 'short') {
        return { 
          action: 'BLOCKED_DIRECTION', 
          reason: 'Bullish signal blocked (short-only mode)', 
          orderSubmitted: false, 
          orderFilled: false 
        };
      } else if (signal.bearishCross && direction === 'long') {
        return { 
          action: 'BLOCKED_DIRECTION', 
          reason: 'Bearish signal blocked (long-only mode)', 
          orderSubmitted: false, 
          orderFilled: false 
        };
      }
    } else if (position === 'long') {
      // Look for exit (bearish cross)
      if (signal.bearishCross) {
        const exitResult = await this.recordExit(soldier, 'short', signal.price, signal.candleTimestamp, signal.currFast, signal.currSlow, 'MA_CROSS');
        
        // Flip to short if direction allows AND not a Spot market (Spot = long-only)
        if ((direction === 'short' || direction === 'both') && !isSpotMarket) {
          const entryResult = await this.recordEntry(soldier, 'short', signal.price, signal.candleTimestamp, signal.currFast, signal.currSlow);
          return { 
            action: 'EXIT_LONG',
            reason: 'Bearish MA crossover + flip to short', 
            orderSubmitted: true, 
            orderFilled: true,
            fillPrice: entryResult.fillPrice,
            slippagePercent: entryResult.slippagePercent
          };
        }
        
        const exitReason = isSpotMarket 
          ? 'Bearish MA crossover (Spot: long-only, no flip to short)' 
          : 'Bearish MA crossover';
        return { 
          action: 'EXIT_LONG', 
          reason: exitReason, 
          orderSubmitted: true, 
          orderFilled: true,
          fillPrice: exitResult.fillPrice,
          slippagePercent: exitResult.slippagePercent
        };
      }
    } else if (position === 'short') {
      // Look for exit (bullish cross)
      if (signal.bullishCross) {
        const exitResult = await this.recordExit(soldier, 'long', signal.price, signal.candleTimestamp, signal.currFast, signal.currSlow, 'MA_CROSS');
        
        // Flip to long if direction allows
        if (direction === 'long' || direction === 'both') {
          const entryResult = await this.recordEntry(soldier, 'long', signal.price, signal.candleTimestamp, signal.currFast, signal.currSlow);
          return { 
            action: 'EXIT_SHORT',
            reason: 'Bullish MA crossover + flip to long', 
            orderSubmitted: true, 
            orderFilled: true,
            fillPrice: entryResult.fillPrice,
            slippagePercent: entryResult.slippagePercent
          };
        }
        return { 
          action: 'EXIT_SHORT', 
          reason: 'Bullish MA crossover', 
          orderSubmitted: true, 
          orderFilled: true,
          fillPrice: exitResult.fillPrice,
          slippagePercent: exitResult.slippagePercent
        };
      }
    }

    // No action taken - HOLD with descriptive reason
    let holdReason = 'No MA crossover detected';
    if (position === 'long') {
      holdReason = `Holding LONG position (Fast ${signal.currFast.toFixed(2)} > Slow ${signal.currSlow.toFixed(2)}, no bearish cross)`;
    } else if (position === 'short') {
      holdReason = `Holding SHORT position (Fast ${signal.currFast.toFixed(2)} < Slow ${signal.currSlow.toFixed(2)}, no bullish cross)`;
    } else {
      holdReason = `Flat - no crossover (Fast ${signal.currFast.toFixed(2)} vs Slow ${signal.currSlow.toFixed(2)})`;
    }
    
    return { 
      action: 'HOLD', 
      reason: holdReason, 
      orderSubmitted: false, 
      orderFilled: false 
    };
  }

  /**
   * Record a trade entry
   * Returns fill info for signal log
   * For PAPER mode: simulates fills with slippage
   * For LIVE mode: will use real Binance API (Phase 3)
   */
  private async recordEntry(
    soldier: SoldierConfig,
    direction: 'long' | 'short',
    price: number,
    candleTimestamp: number,
    fastMA: number,
    slowMA: number
  ): Promise<{ fillPrice: number; slippagePercent: number }> {
    const now = Date.now();
    const isLive = soldier.mode === 'live';
    
    // Calculate position size (capital × leverage, rounded down)
    const leverage = soldier.leverage || 1;
    const positionSize = Math.floor(soldier.capital * leverage * 100) / 100;
    
    // Estimate fees (0.04% taker fee for Binance Futures)
    const estimatedFees = positionSize * 0.0004;
    
    // Simulate slippage for paper trading (LIVE will use real fills in Phase 3)
    const { fillPrice, slippagePercent } = this.simulateSlippage(price, direction, true);
    
    // Universal trade state guard: close any orphaned open trade before opening a new one
    this.closeExistingOpenTrade(soldier);

    soldier.position = direction;
    soldier.entryPrice = fillPrice; // Use simulated fill price
    soldier.entryTime = now;
    soldier.totalTrades++;

    // Generate paper order ID (LIVE will use real Binance order ID in Phase 3)
    const orderId = this.generatePaperOrderId();

    const tradeEntry: TradeLogEntry = {
      id: soldier.totalTrades,
      direction,
      
      // Entry data
      entryTime: new Date(now).toISOString(),
      entryTimestamp: now,
      entryPrice: fillPrice,
      entryCandleTimestamp: candleTimestamp,
      entrySignalPrice: price,
      entrySlippagePercent: slippagePercent,
      entryFees: estimatedFees,
      entryOrderId: orderId,
      
      // MA values at entry
      fastMA,
      slowMA,
      
      // Exit data (pending)
      exitTime: 'Pending Exit Signal',  // Shows trade is open
      exitPrice: null,
      pnlPercent: null,
      
      // Status
      status: 'open',
      
      // Source tracking - CRITICAL
      source: isLive ? 'LIVE' : 'PAPER',
      isBacktest: false,  // Deprecated but kept for compatibility
      
      // Strategy snapshot
      strategySnapshot: {
        maType: soldier.strategy.maType,
        fast: soldier.strategy.fast,
        slow: soldier.strategy.slow,
        useADX: soldier.strategy.useADX,
        adxThreshold: soldier.strategy.adxThreshold,
        useATR: soldier.strategy.useATR,
        slMultiplier: soldier.strategy.slMultiplier,
        useTP: soldier.strategy.useTP,
        tpMultiplier: soldier.strategy.tpMultiplier,
        exitMode: soldier.strategy.exitMode
      },
      
      // Capital tracking
      capitalAtEntry: soldier.capital,
      leverage,
      positionSize
    };

    soldier.tradeLog.push(tradeEntry);

    // Console log for visibility
    console.log(
      `🚀🚀🚀 [SOLDIER ${soldier.id}] ENTRY ${direction.toUpperCase()} @ $${fillPrice.toFixed(4)} ` +
      `(signal: $${price.toFixed(4)}, slip: ${slippagePercent.toFixed(3)}%) | ` +
      `${soldier.symbol} | Trade #${soldier.totalTrades} | Order: ${orderId}`
    );
    this.logger.info(
      `🚀 [SOLDIER ${soldier.id}] ENTRY ${direction.toUpperCase()} @ ${fillPrice.toFixed(4)} | ` +
      `${soldier.symbol} | Trade #${soldier.totalTrades} | Slippage: ${slippagePercent.toFixed(3)}%`
    );

    // Emit signal event
    this.emit('signal', {
      soldierId: soldier.id,
      symbol: soldier.symbol,
      direction,
      type: 'entry',
      price: fillPrice,
      timestamp: now,
      candleTimestamp,
      fastMA,
      slowMA,
      reason: 'MA_CROSS'
    } as SignalEvent);

    return { fillPrice, slippagePercent };
  }

  /**
   * Record a trade exit
   * Returns fill info for signal log
   * Handles: slippage simulation, fees, reinvestment, pendingReconfigure
   * For PAPER mode: simulates fills with slippage
   * For LIVE mode: will use real Binance API (Phase 3)
   */
  private async recordExit(
    soldier: SoldierConfig,
    exitDirection: 'long' | 'short',
    price: number,
    candleTimestamp: number,
    fastMA: number,
    slowMA: number,
    reason: string
  ): Promise<{ fillPrice: number; slippagePercent: number }> {
    const now = Date.now();
    const entryPrice = soldier.entryPrice || price;
    const position = soldier.position;
    const isLive = soldier.mode === 'live';
    const { marketType = 'Futures USD-M' } = soldier;
    const isSpotMarket = marketType === 'Spot USDT' || marketType === 'Spot USDC';

    // Find the actual open trade (not just the last entry — handles cross-strategy switches)
    const lastTrade = soldier.tradeLog.find((t: TradeLogEntry) => t.status === 'open')
      || soldier.tradeLog[soldier.tradeLog.length - 1];
    const positionSize = lastTrade?.positionSize || (soldier.capital * (soldier.leverage || 1));

    // Simulate slippage (exit direction opposite for unfavorable fills)
    const exitDir = position === 'long' ? 'long' : 'short';
    const { fillPrice, slippagePercent } = this.simulateSlippage(price, exitDir, false);
    
    // Estimate fees (0.04% taker fee for Binance Futures)
    const exitFees = positionSize * 0.0004;
    const exitOrderId = this.generatePaperOrderId();

    // ═══════════════════════════════════════════════════════════════════════════
    // P&L Calculation, Equity Update, Trade Log
    // ═══════════════════════════════════════════════════════════════════════════
    const entryFees = lastTrade?.entryFees || (positionSize * 0.0004);
    const totalFees = entryFees + exitFees;
    
    // Calculate GROSS P&L (before fees)
    let grossPnlPercent = 0;
    if (position === 'long') {
      grossPnlPercent = ((fillPrice - entryPrice) / entryPrice) * 100;
    } else if (position === 'short') {
      grossPnlPercent = ((entryPrice - fillPrice) / entryPrice) * 100;
    }

    // Apply leverage to gross P&L
    const effectiveLeverage = isSpotMarket ? 1 : soldier.leverage;
    grossPnlPercent *= effectiveLeverage;
    
    // Calculate fee impact as percentage of capital
    const feePercent = (totalFees / soldier.capital) * 100;
    
    // NET P&L = Gross P&L - Fees
    const pnlPercent = grossPnlPercent - feePercent;

    // Calculate dollar P&L (based on INITIAL capital, not leveraged amount)
    const grossPnlDollar = soldier.capital * (grossPnlPercent / 100);
    const pnlDollar = soldier.capital * (pnlPercent / 100);

    // Update equity: Equity = Initial Capital + Sum of All Net P&L
    const oldEquity = soldier.equity;
    soldier.equity = soldier.initialCapital + (soldier.equity - soldier.initialCapital) + pnlDollar;

    // ═══════════════════════════════════════════════════════════════════════════
    // REINVESTMENT LOGIC (FIXED): Use real balance for all trades
    // Step 1: Set capital = equity (real balance, whether win or loss)
    // Step 2: Add reinvestment bonus ONLY if profit
    // ═══════════════════════════════════════════════════════════════════════════
    const capitalBefore = soldier.capital;
    const isProfit = pnlDollar > 0;
    let reinvestAmount = 0;
    
    // Step 1: Capital always reflects real equity (wins AND losses)
    soldier.capital = soldier.equity;
    
    // Step 2: Add reinvestment bonus only on profit
    if (isProfit && soldier.reinvestmentRate > 0) {
      reinvestAmount = pnlDollar * soldier.reinvestmentRate;
      soldier.capital += reinvestAmount;
      
      console.log(
        `💰 [SOLDIER ${soldier.id}] REINVESTMENT: +$${reinvestAmount.toFixed(2)} ` +
        `(${(soldier.reinvestmentRate * 100).toFixed(0)}% of $${pnlDollar.toFixed(2)} net profit) | ` +
        `Capital: $${capitalBefore.toFixed(2)} → $${soldier.capital.toFixed(2)}`
      );
      this.logger.info(
        `💰 [SOLDIER ${soldier.id}] Reinvested $${reinvestAmount.toFixed(2)} | ` +
        `Capital: $${capitalBefore.toFixed(2)} → $${soldier.capital.toFixed(2)}`
      );
    } else if (!isProfit) {
      console.log(
        `📉 [SOLDIER ${soldier.id}] LOSS APPLIED: $${pnlDollar.toFixed(2)} | ` +
        `Capital: $${capitalBefore.toFixed(2)} → $${soldier.capital.toFixed(2)} (real balance)`
      );
      this.logger.info(
        `📉 [SOLDIER ${soldier.id}] Loss applied to capital | ` +
        `Capital: $${capitalBefore.toFixed(2)} → $${soldier.capital.toFixed(2)}`
      );
    }

    // Update last trade in log with all new fields
    if (lastTrade && lastTrade.status === 'open') {
      lastTrade.exitTime = new Date(now).toISOString();
      lastTrade.exitTimestamp = now;
      lastTrade.exitPrice = fillPrice;
      lastTrade.exitCandleTimestamp = candleTimestamp;
      lastTrade.exitSignalPrice = price;
      lastTrade.exitSlippagePercent = slippagePercent;
      lastTrade.exitFees = exitFees;
      lastTrade.exitOrderId = exitOrderId;
      lastTrade.exitReason = reason;
      
      // P&L fields
      lastTrade.grossPnlPercent = grossPnlPercent;
      lastTrade.pnlPercent = pnlPercent;
      lastTrade.pnlDollar = pnlDollar;
      lastTrade.totalFees = totalFees;
      
      // Money Management fields
      lastTrade.capitalBefore = capitalBefore;
      lastTrade.capitalAfter = soldier.capital;
      lastTrade.equityAfter = soldier.equity;
      lastTrade.reinvestmentRate = soldier.reinvestmentRate;
      lastTrade.reinvestAmount = reinvestAmount;
      lastTrade.isProfit = isProfit;
      
      lastTrade.status = 'closed';

      if (pnlPercent > 0) {
        soldier.winningTrades++;
      }
    }

    // Reset position
    soldier.position = 'flat';
    soldier.entryPrice = null;
    soldier.entryTime = null;

    const pnlEmoji = pnlPercent >= 0 ? '✅' : '❌';
    
    // Console log for visibility
    console.log(
      `${pnlEmoji}${pnlEmoji}${pnlEmoji} [SOLDIER ${soldier.id}] EXIT ${position?.toUpperCase()} @ $${fillPrice.toFixed(4)} ` +
      `(signal: $${price.toFixed(4)}, slip: ${slippagePercent.toFixed(3)}%) | ` +
      `P&L: ${pnlPercent >= 0 ? '+' : ''}${pnlPercent.toFixed(2)}% ($${pnlDollar.toFixed(2)}) | ` +
      `Equity: $${oldEquity.toFixed(2)} → $${soldier.equity.toFixed(2)} | ` +
      `${soldier.symbol} | Reason: ${reason}`
    );
    this.logger.info(
      `${pnlEmoji} [SOLDIER ${soldier.id}] EXIT ${position?.toUpperCase()} @ ${fillPrice.toFixed(4)} | ` +
      `P&L: ${pnlPercent >= 0 ? '+' : ''}${pnlPercent.toFixed(2)}% ($${pnlDollar.toFixed(2)}) | ` +
      `Equity: $${soldier.equity.toFixed(2)} | Slippage: ${slippagePercent.toFixed(3)}%`
    );

    // ═══════════════════════════════════════════════════════════════════════════
    // PENDING RECONFIGURE: Apply queued strategy changes after position exit
    // ═══════════════════════════════════════════════════════════════════════════
    if (soldier.pendingReconfigure) {
      const oldStrategy = this.getStrategyString(soldier.strategy);
      const newStrategy = this.getStrategyString(soldier.pendingReconfigure);
      
      console.log(
        `🔄🔄🔄 [SOLDIER ${soldier.id}] RECONFIGURING STRATEGY: ` +
        `${oldStrategy} → ${newStrategy}`
      );
      this.logger.info(
        `🔄 [SOLDIER ${soldier.id}] Applying pending reconfiguration: ${oldStrategy} → ${newStrategy}`
      );

      soldier.strategy = { ...soldier.pendingReconfigure };
      soldier.pendingReconfigure = undefined;
      soldier.lastReconfigTimestamp = now;

      soldier.prevFastMA = null;
      soldier.prevSlowMA = null;
      soldier.currentFastMA = null;
      soldier.currentSlowMA = null;
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // AUTONOMOUS RE-OPTIMIZATION: Trigger if autoOptimize is enabled
    // ═══════════════════════════════════════════════════════════════════════════
    console.log(`🔍 [SOLDIER ${soldier.id}] Auto-Optimize Check: autoOptimize=${soldier.autoOptimize}, pendingReconfigure=${!!soldier.pendingReconfigure}`);
    
    if (soldier.autoOptimize && !soldier.pendingReconfigure) {
      console.log(`🔄 [SOLDIER ${soldier.id}] TRIGGERING RE-OPTIMIZATION after trade exit`);
      this.triggerReoptimization(soldier).catch(err => {
        console.error(`❌ [AUTO-OPTIMIZE] Failed for ${soldier.id}:`, err);
        this.logger.error(`[AutoOptimize] Re-optimization failed for ${soldier.id}:`, err);
      });
    } else {
      console.log(`⏭️ [SOLDIER ${soldier.id}] Skipping re-optimization: autoOptimize=${soldier.autoOptimize}, hasPendingReconfigure=${!!soldier.pendingReconfigure}`);
    }

    // Emit signal event
    this.emit('signal', {
      soldierId: soldier.id,
      symbol: soldier.symbol,
      direction: exitDirection,
      type: 'exit',
      price: fillPrice,
      timestamp: now,
      candleTimestamp,
      fastMA,
      slowMA,
      reason
    } as SignalEvent);

    return { fillPrice, slippagePercent };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // AUTONOMOUS RE-OPTIMIZATION
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Trigger autonomous re-optimization for a soldier
   * 
   * Called automatically after every trade exit when autoOptimize is enabled.
   * Runs full Phase 1 + Phase 2 backtest and applies new champion strategy.
   * 
   * Key behaviors:
   * - Non-blocking (async) - doesn't delay signal processing
   * - Prevents concurrent re-optimizations for same soldier
   * - Preserves capital, equity, trade log - only updates strategy
   * - Emits 'soldierReoptimized' event for UI updates
   */
  private async triggerReoptimization(soldier: SoldierConfig): Promise<void> {
    const soldierId = soldier.id;
    
    console.log(`🔍 [AUTO-OPTIMIZE] triggerReoptimization ENTERED for ${soldierId}`);
    console.log(`🔍 [AUTO-OPTIMIZE] reoptimizingSet has ${soldierId}: ${this.reoptimizingSet.has(soldierId)}`);
    
    // Prevent concurrent re-optimizations for same soldier
    if (this.reoptimizingSet.has(soldierId)) {
      console.log(`⏳ [AUTO-OPTIMIZE] ${soldierId} already re-optimizing, skipping`);
      return;
    }
    
    this.reoptimizingSet.add(soldierId);
    const startTime = Date.now();
    
    console.log('');
    console.log('╔═══════════════════════════════════════════════════════════════════════╗');
    console.log(`║  🔄 AUTONOMOUS RE-OPTIMIZATION - ${soldier.symbol.padEnd(10)} - ${soldierId.slice(-8).padStart(8)} ║`);
    console.log('╚═══════════════════════════════════════════════════════════════════════╝');
    console.log(`🔄 [SOLDIER ${soldierId}] TRIGGERING AUTO-REOPTIMIZATION`);
    this.logger.info(`🔄 [AutoOptimize] Starting re-optimization for ${soldierId} (${soldier.symbol})`);
    
    try {
      // Run full Phase 1 + Phase 2 re-optimization
      const result: ReoptimizationResult = await this.autoOptimizer.runReoptimization({
        symbol: soldier.symbol,
        timeframe: soldier.timeframe,
        backtestDays: soldier.autoOptimizeBacktestDays || 2,
        direction: soldier.direction,
        fees: 0.04,       // Default Binance futures taker fee
        slippage: 0.02,   // Default slippage estimate
        overtradingThreshold: 6  // Max trades per day
      });
      
      if (!result.success || !result.strategy) {
        console.log(`⚠️ [AUTO-OPTIMIZE] ${soldierId} re-optimization failed: ${result.reason}`);
        this.logger.warn(`[AutoOptimize] Re-optimization failed for ${soldierId}: ${result.reason}`);
        this.reoptimizingSet.delete(soldierId);
        return;
      }
      
      // Build new strategy config from result
      const newStrategy: StrategyConfig = {
        maType: result.strategy.maType,
        fast: result.strategy.fast,
        slow: result.strategy.slow,
        useADX: result.strategy.useADX,
        adxThreshold: result.strategy.adxThreshold,
        useATR: result.strategy.useATR,
        slMultiplier: result.strategy.slMultiplier,
        useTP: result.strategy.useTP,
        tpMultiplier: result.strategy.tpMultiplier,
        exitMode: result.strategy.exitMode
      };
      
      const oldStrategy = this.getStrategyString(soldier.strategy);
      const newStrategyStr = this.getStrategyString(newStrategy);
      const isSameStrategy = oldStrategy === newStrategyStr;
      
      // Apply new strategy (even if same combo wins again)
      soldier.strategy = newStrategy;
      soldier.lastReoptimizeTimestamp = Date.now();
      soldier.reoptimizeCount = (soldier.reoptimizeCount || 0) + 1;
      
      // Store pending reopt result for next signal log entry
      soldier._pendingReoptResult = {
        ran: true,
        changed: !isSameStrategy,
        oldStrategy: oldStrategy,
        newStrategy: newStrategyStr
      };
      
      // Reset MA state to force recalculation with new parameters
      soldier.prevFastMA = null;
      soldier.prevSlowMA = null;
      soldier.currentFastMA = null;
      soldier.currentSlowMA = null;
      
      // Save updated state
      await this.saveSoldierState(soldier);
      
      const executionSec = ((Date.now() - startTime) / 1000).toFixed(1);
      
      // Log the result
      if (isSameStrategy) {
        console.log(`✅ [SOLDIER ${soldierId}] RE-OPTIMIZED: ${newStrategyStr} (SAME COMBO - still best!)`);
      } else {
        console.log(`✅ [SOLDIER ${soldierId}] RE-OPTIMIZED: ${oldStrategy} → ${newStrategyStr}`);
      }
      console.log(
        `   → ROI: ${result.phase2ChampionRoi.toFixed(2)}% | ` +
        `ADX: ${newStrategy.useADX ? 'ON' : 'OFF'} | ` +
        `SL: ${newStrategy.slMultiplier}x ATR | ` +
        `TP: ${newStrategy.tpMultiplier}x SL`
      );
      console.log(`   → Combos evaluated: ${result.totalCombosEvaluated} | Time: ${executionSec}s | Reopt count: ${soldier.reoptimizeCount}`);
      
      this.logger.info(
        `✅ [AutoOptimize] ${soldierId} re-optimized: ${newStrategyStr} | ` +
        `ROI: ${result.phase2ChampionRoi.toFixed(2)}% | Time: ${executionSec}s`
      );
      
      // Emit event for UI updates (WebSocket)
      this.emit('soldierReoptimized', {
        soldierId,
        symbol: soldier.symbol,
        oldStrategy: oldStrategy,
        newStrategy: newStrategyStr,
        isSameStrategy,
        roi: result.phase2ChampionRoi,
        combosEvaluated: result.totalCombosEvaluated,
        executionTimeMs: result.executionTimeMs,
        reoptimizeCount: soldier.reoptimizeCount,
        strategyConfig: newStrategy
      });

      // SMART LIMIT ORDER: Scan for missed entries with new strategy
      // Only if position is flat and no pending order
      if (soldier.position === 'flat' && !soldier.pendingLimitOrder) {
        console.log(`📊 [AUTO-OPTIMIZE] ${soldierId} scanning for missed entries with new strategy...`);
        await this.scanForMissedEntry(soldier);
      }
      
    } catch (error: any) {
      console.error(`❌ [AUTO-OPTIMIZE] ${soldierId} error:`, error);
      this.logger.error(`[AutoOptimize] Error for ${soldierId}:`, error);
    } finally {
      this.reoptimizingSet.delete(soldierId);
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // SMART LIMIT ORDERS - Missed Entry Recovery
  // ═══════════════════════════════════════════════════════════════════════════

  // Constants for smart limit orders
  private readonly LIMIT_ORDER_MAX_AGE_MS = 6 * 60 * 60 * 1000; // 6 hours
  private readonly LIMIT_ORDER_SLIPPAGE_BUFFER = 0.0005; // 0.05% price buffer

  /**
   * Scan recent history for valid entry signals after re-optimization
   * Called after triggerReoptimization completes to find missed entries
   */
  private async scanForMissedEntry(soldier: SoldierConfig): Promise<void> {
    const { id, symbol, strategy, timeframe = '3m', direction, marketType = 'Futures USD-M' } = soldier;
    
    // Skip if soldier already has a position or pending limit order
    if (soldier.position !== 'flat') {
      console.log(`📊 [LIMIT ORDER] ${id.slice(-8)} skipping scan - already in ${soldier.position} position`);
      return;
    }
    
    if (soldier.pendingLimitOrder) {
      console.log(`📊 [LIMIT ORDER] ${id.slice(-8)} skipping scan - already has pending order`);
      return;
    }

    console.log(`📊 [LIMIT ORDER] ${id.slice(-8)} scanning last 6 hours for missed entry with new strategy...`);
    
    try {
      const tfMs = this.getTimeframeMs(timeframe);
      const now = Date.now();
      const sixHoursAgo = now - this.LIMIT_ORDER_MAX_AGE_MS;
      
      // Get candles from last 6 hours + warmup period
      const warmupNeeded = strategy.slow + 10;
      const candlesNeeded = Math.ceil(this.LIMIT_ORDER_MAX_AGE_MS / tfMs) + warmupNeeded;
      
      // Fetch candles from database
      const historicalCandles = db.getCandles(symbol, timeframe, undefined, now);
      
      if (!historicalCandles || historicalCandles.length < warmupNeeded) {
        console.log(`📊 [LIMIT ORDER] ${id.slice(-8)} insufficient history for scan`);
        return;
      }

      // Process candles chronologically to find entry signals
      const candlesToScan = historicalCandles
        .filter(c => c.timestamp >= sixHoursAgo && c.timestamp < now)
        .sort((a, b) => a.timestamp - b.timestamp);

      if (candlesToScan.length === 0) {
        console.log(`📊 [LIMIT ORDER] ${id.slice(-8)} no candles in 6-hour window`);
        return;
      }

      console.log(`📊 [LIMIT ORDER] ${id.slice(-8)} scanning ${candlesToScan.length} candles...`);

      let entrySignal: {
        direction: 'long' | 'short';
        price: number;
        timestamp: number;
        candleTimestamp: number;
        fastMA: number;
        slowMA: number;
      } | null = null;

      let exitTriggered = false;
      let simulatedPosition: 'flat' | 'long' | 'short' = 'flat';

      // Simulate candle-by-candle to find valid entry
      for (let i = 0; i < candlesToScan.length; i++) {
        const candle = candlesToScan[i];
        
        // Get historical candles up to this point for MA calculation
        const historicalForMA = historicalCandles.filter(c => c.timestamp <= candle.timestamp);
        
        if (historicalForMA.length < strategy.slow + 2) {
          continue;
        }

        // Calculate MAs
        const closes = historicalForMA.map(c => c.close);
        const fastMA = movingAverage(strategy.maType, closes, strategy.fast);
        const slowMA = movingAverage(strategy.maType, closes, strategy.slow);

        if (!fastMA || !slowMA || fastMA.length < 2 || slowMA.length < 2) {
          continue;
        }

        const len = fastMA.length;
        const currFast = fastMA[len - 1];
        const currSlow = slowMA[len - 1];
        const prevFast = fastMA[len - 2];
        const prevSlow = slowMA[len - 2];

        // Detect crossovers
        const bullishCross = prevFast <= prevSlow && currFast > currSlow;
        const bearishCross = prevFast >= prevSlow && currFast < currSlow;

        // Process based on simulated position
        if (simulatedPosition === 'flat') {
          // Look for entry
          if (bullishCross && (direction === 'long' || direction === 'both')) {
            if (!entrySignal) {
              entrySignal = {
                direction: 'long',
                price: candle.close,
                timestamp: Date.now(), // Will be set to signal detection time
                candleTimestamp: candle.timestamp,
                fastMA: currFast,
                slowMA: currSlow
              };
              simulatedPosition = 'long';
              console.log(`📊 [LIMIT ORDER] Found LONG entry at ${new Date(candle.timestamp).toISOString().slice(11, 19)} @ $${candle.close.toFixed(6)}`);
            }
          } else if (bearishCross && (direction === 'short' || direction === 'both')) {
            const isSpotMarket = marketType === 'Spot USDT' || marketType === 'Spot USDC';
            if (!isSpotMarket && !entrySignal) {
              entrySignal = {
                direction: 'short',
                price: candle.close,
                timestamp: Date.now(),
                candleTimestamp: candle.timestamp,
                fastMA: currFast,
                slowMA: currSlow
              };
              simulatedPosition = 'short';
              console.log(`📊 [LIMIT ORDER] Found SHORT entry at ${new Date(candle.timestamp).toISOString().slice(11, 19)} @ $${candle.close.toFixed(6)}`);
            }
          }
        } else if (simulatedPosition === 'long') {
          // Check for exit
          if (bearishCross) {
            console.log(`📊 [LIMIT ORDER] Exit triggered after LONG entry - signal invalidated`);
            exitTriggered = true;
            entrySignal = null;
            simulatedPosition = 'flat';
          }
        } else if (simulatedPosition === 'short') {
          // Check for exit
          if (bullishCross) {
            console.log(`📊 [LIMIT ORDER] Exit triggered after SHORT entry - signal invalidated`);
            exitTriggered = true;
            entrySignal = null;
            simulatedPosition = 'flat';
          }
        }
      }

      // If we found a valid entry that hasn't been exited, place limit order
      if (entrySignal && !exitTriggered) {
        const signalAge = now - entrySignal.candleTimestamp;
        const signalAgeHours = (signalAge / (60 * 60 * 1000)).toFixed(1);
        
        console.log(`✅ [LIMIT ORDER] ${id.slice(-8)} valid ${entrySignal.direction.toUpperCase()} entry found!`);
        console.log(`   → Signal age: ${signalAgeHours} hours`);
        console.log(`   → Original price: $${entrySignal.price.toFixed(6)}`);
        
        await this.placeLimitOrder(soldier, entrySignal);
      } else {
        console.log(`📊 [LIMIT ORDER] ${id.slice(-8)} no valid missed entry found`);
      }

    } catch (error: any) {
      console.error(`❌ [LIMIT ORDER] ${id.slice(-8)} scan error:`, error);
      this.logger.error(`[LimitOrder] Scan error for ${id}:`, error);
    }
  }

  /**
   * Place a limit order for a missed entry
   */
  private async placeLimitOrder(
    soldier: SoldierConfig,
    signal: {
      direction: 'long' | 'short';
      price: number;
      timestamp: number;
      candleTimestamp: number;
      fastMA: number;
      slowMA: number;
    }
  ): Promise<void> {
    const { id, symbol, mode, marketType = 'Futures USD-M' } = soldier;
    const now = Date.now();
    
    // Calculate position size
    const leverage = soldier.leverage || 1;
    const positionSize = Math.floor(soldier.capital * leverage * 100) / 100;
    
    // Apply slippage buffer to price
    // For LONG: set limit slightly above signal price (easier to fill)
    // For SHORT: set limit slightly below signal price (easier to fill)
    const buffer = this.LIMIT_ORDER_SLIPPAGE_BUFFER;
    const limitPrice = signal.direction === 'long'
      ? signal.price * (1 + buffer)  // Slightly higher for long
      : signal.price * (1 - buffer); // Slightly lower for short

    // Generate order ID
    const orderId = `LMT-${id.slice(-8)}-${now}`;
    
    // Create pending limit order
    const pendingOrder: PendingLimitOrder = {
      id: orderId,
      type: 'limit',
      direction: signal.direction,
      price: limitPrice,
      originalSignalPrice: signal.price,
      originalSignalTimestamp: signal.candleTimestamp,
      candleTimestamp: signal.candleTimestamp,
      createdAt: now,
      expiresAt: signal.candleTimestamp + this.LIMIT_ORDER_MAX_AGE_MS, // 6 hours from signal
      status: 'pending',
      reason: `Missed ${signal.direction.toUpperCase()} entry after re-optimization`,
      fastMA: signal.fastMA,
      slowMA: signal.slowMA,
      positionSize,
      slippageBuffer: buffer
    };

    // For LIVE mode, place actual Binance limit order
    if (mode === 'live') {
      try {
        const binanceOrderId = await this.placeBinanceLimitOrder(soldier, pendingOrder);
        pendingOrder.binanceOrderId = binanceOrderId;
        console.log(`🔶 [LIVE LIMIT] ${id.slice(-8)} Binance order placed: ${binanceOrderId}`);
      } catch (error: any) {
        console.error(`❌ [LIVE LIMIT] ${id.slice(-8)} Binance order failed:`, error);
        this.logger.error(`[LimitOrder] Binance order failed for ${id}:`, error);
        return; // Don't save pending order if Binance order failed
      }
    }

    // Save pending order to soldier
    soldier.pendingLimitOrder = pendingOrder;
    await this.saveSoldierState(soldier);

    // Note: Signal log entry will be added by the main processing loop via createConfluenceSignalLog

    console.log(`📋 [LIMIT ORDER] ${id.slice(-8)} order placed:`);
    console.log(`   → Direction: ${signal.direction.toUpperCase()}`);
    console.log(`   → Limit Price: $${limitPrice.toFixed(6)} (buffer: ${(buffer * 100).toFixed(2)}%)`);
    console.log(`   → Position Size: $${positionSize.toFixed(2)}`);
    console.log(`   → Expires: ${new Date(pendingOrder.expiresAt).toISOString()}`);

    // Emit WebSocket event
    this.emit('limitOrderPlaced', {
      soldierId: id,
      symbol,
      order: pendingOrder
    });
  }

  /**
   * Place limit order on Binance (LIVE mode)
   */
  private async placeBinanceLimitOrder(
    soldier: SoldierConfig,
    order: PendingLimitOrder
  ): Promise<string> {
    const { symbol, marketType = 'Futures USD-M' } = soldier;
    const isSpotMarket = marketType === 'Spot USDT' || marketType === 'Spot USDC';
    
    let ccxtSymbol: string;
    let exchangeClient: Exchange;
    
    if (isSpotMarket) {
      if (marketType === 'Spot USDC') {
        ccxtSymbol = symbol.includes('/') ? symbol : 
          symbol.endsWith('USDC') ? symbol.replace('USDC', '/USDC') : symbol.replace('USDT', '/USDC');
      } else {
        ccxtSymbol = symbol.includes('/') ? symbol : symbol.replace('USDT', '/USDT');
      }
      exchangeClient = this.spotExchange;
    } else {
      ccxtSymbol = symbol.replace('USDT', '/USDT:USDT');
      exchangeClient = this.exchange;
    }

    // Calculate quantity based on position size and price
    const quantity = order.positionSize / order.price;
    
    // Place limit order
    const side = order.direction === 'long' ? 'buy' : 'sell';
    
    console.log(`🔶 [BINANCE] Placing ${side.toUpperCase()} limit order: ${ccxtSymbol} @ $${order.price.toFixed(6)} qty=${quantity.toFixed(6)}`);
    
    const binanceOrder = await exchangeClient.createLimitOrder(
      ccxtSymbol,
      side,
      quantity,
      order.price,
      {
        timeInForce: 'GTC', // Good Till Cancelled
        reduceOnly: false
      }
    );
    
    return binanceOrder.id;
  }

  /**
   * Monitor pending limit orders - called every monitor loop
   */
  private async monitorPendingLimitOrders(): Promise<void> {
    for (const soldier of this.soldiers.values()) {
      if (!soldier.pendingLimitOrder) continue;
      if (soldier.status !== 'active' && soldier.status !== 'exit_only') continue;

      const order = soldier.pendingLimitOrder;
      const { id, symbol, mode, timeframe = '3m' } = soldier;
      const now = Date.now();

      try {
        // Check 0: Soldier already has an open position — cancel stale limit order
        if (soldier.position !== 'flat') {
          console.log(`🗑️ [LIMIT ORDER] ${id.slice(-8)} | Cancelling stale limit order — soldier already in ${soldier.position} position`);
          await this.cancelLimitOrder(soldier, `Stale order: soldier already in ${soldier.position} position`);
          continue;
        }

        // Check 1: Order expired?
        if (now > order.expiresAt) {
          console.log(`⏰ [LIMIT ORDER] ${id.slice(-8)} order expired`);
          await this.cancelLimitOrder(soldier, 'Order expired (6-hour limit)');
          continue;
        }

        // Check 2: Exit signal detected?
        const exitSignal = await this.checkForExitSignal(soldier);
        if (exitSignal) {
          console.log(`🚫 [LIMIT ORDER] ${id.slice(-8)} exit signal detected - cancelling order`);
          await this.cancelLimitOrder(soldier, `Exit signal detected: ${exitSignal}`);
          // Trigger re-optimization since market context changed
          if (soldier.autoOptimize && !soldier.pendingReconfigure) {
            console.log(`🔄 [LIMIT ORDER] ${id.slice(-8)} triggering re-optimization after cancel`);
            this.triggerReoptimization(soldier).catch(err => {
              console.error(`❌ [LIMIT ORDER] Re-optimization failed:`, err);
            });
          }
          continue;
        }

        // Check 3: Order filled?
        if (mode === 'live') {
          // Query Binance for order status
          const filled = await this.checkBinanceOrderFilled(soldier, order);
          if (filled) {
            await this.handleLimitOrderFilled(soldier, order);
            continue;
          }
        } else {
          // Paper mode: simulate fill based on candle high/low
          const filled = await this.simulateLimitOrderFill(soldier, order);
          if (filled) {
            await this.handleLimitOrderFilled(soldier, order);
            continue;
          }
        }

      } catch (error: any) {
        console.error(`❌ [LIMIT ORDER] ${id.slice(-8)} monitor error:`, error);
        this.logger.error(`[LimitOrder] Monitor error for ${id}:`, error);
      }
    }
  }

  /**
   * Check if exit signal would be triggered (for pending order cancellation)
   */
  private async checkForExitSignal(soldier: SoldierConfig): Promise<string | null> {
    const order = soldier.pendingLimitOrder;
    if (!order) return null;

    const { symbol, strategy, timeframe = '3m', marketType = 'Futures USD-M' } = soldier;
    
    try {
      // Fetch current candles
      const candles = await this.fetchCandles(symbol, timeframe, strategy.slow, marketType);
      if (!candles || candles.length < strategy.slow + 2) {
        return null;
      }

      // Calculate MAs
      const closes = candles.map(c => c.close);
      const fastMA = movingAverage(strategy.maType, closes, strategy.fast);
      const slowMA = movingAverage(strategy.maType, closes, strategy.slow);

      if (!fastMA || !slowMA || fastMA.length < 2 || slowMA.length < 2) {
        return null;
      }

      const len = fastMA.length;
      const currFast = fastMA[len - 2]; // Use closed candle
      const currSlow = slowMA[len - 2];
      const prevFast = fastMA[len - 3];
      const prevSlow = slowMA[len - 3];

      // Check for exit signal based on pending order direction
      if (order.direction === 'long') {
        // Exit long = bearish cross
        const bearishCross = prevFast >= prevSlow && currFast < currSlow;
        if (bearishCross) {
          return 'Bearish crossover (would exit long)';
        }
      } else {
        // Exit short = bullish cross
        const bullishCross = prevFast <= prevSlow && currFast > currSlow;
        if (bullishCross) {
          return 'Bullish crossover (would exit short)';
        }
      }

      return null;
    } catch (error) {
      console.error(`❌ [LIMIT ORDER] Exit signal check error:`, error);
      return null;
    }
  }

  /**
   * Check if Binance order was filled (LIVE mode)
   */
  private async checkBinanceOrderFilled(
    soldier: SoldierConfig,
    order: PendingLimitOrder
  ): Promise<boolean> {
    if (!order.binanceOrderId) return false;
    
    const { symbol, marketType = 'Futures USD-M' } = soldier;
    const isSpotMarket = marketType === 'Spot USDT' || marketType === 'Spot USDC';
    
    let ccxtSymbol: string;
    let exchangeClient: Exchange;
    
    if (isSpotMarket) {
      if (marketType === 'Spot USDC') {
        ccxtSymbol = symbol.includes('/') ? symbol : 
          symbol.endsWith('USDC') ? symbol.replace('USDC', '/USDC') : symbol.replace('USDT', '/USDC');
      } else {
        ccxtSymbol = symbol.includes('/') ? symbol : symbol.replace('USDT', '/USDT');
      }
      exchangeClient = this.spotExchange;
    } else {
      ccxtSymbol = symbol.replace('USDT', '/USDT:USDT');
      exchangeClient = this.exchange;
    }

    try {
      const binanceOrder = await exchangeClient.fetchOrder(order.binanceOrderId, ccxtSymbol);
      return binanceOrder.status === 'closed'; // 'closed' means filled
    } catch (error) {
      console.error(`❌ [BINANCE] Order status check failed:`, error);
      return false;
    }
  }

  /**
   * Simulate limit order fill for paper trading
   */
  private async simulateLimitOrderFill(
    soldier: SoldierConfig,
    order: PendingLimitOrder
  ): Promise<boolean> {
    const { symbol, timeframe = '3m' } = soldier;
    
    // Get latest candle to check if price touched limit
    const candles = db.getCandles(symbol, timeframe, order.createdAt);
    if (!candles || candles.length === 0) {
      return false;
    }

    // Check each candle since order was placed
    for (const candle of candles) {
      if (order.direction === 'long') {
        // Long fill: candle low <= limit price
        if (candle.low <= order.price) {
          console.log(`📊 [PAPER] Limit LONG filled @ $${order.price.toFixed(6)} (candle low: $${candle.low.toFixed(6)})`);
          return true;
        }
      } else {
        // Short fill: candle high >= limit price
        if (candle.high >= order.price) {
          console.log(`📊 [PAPER] Limit SHORT filled @ $${order.price.toFixed(6)} (candle high: $${candle.high.toFixed(6)})`);
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Handle limit order fill - execute entry
   */
  private async handleLimitOrderFilled(
    soldier: SoldierConfig,
    order: PendingLimitOrder
  ): Promise<void> {
    const { id, symbol, mode } = soldier;
    const now = Date.now();

    console.log(`✅ [LIMIT ORDER] ${id.slice(-8)} order FILLED!`);
    console.log(`   → Direction: ${order.direction.toUpperCase()}`);
    console.log(`   → Fill Price: $${order.price.toFixed(6)}`);

    // Universal trade state guard: close any orphaned open trade before opening a new one
    this.closeExistingOpenTrade(soldier);

    // Update soldier position
    soldier.position = order.direction;
    soldier.entryPrice = order.price;
    soldier.entryTime = now;
    soldier.totalTrades++;

    // Clear pending order
    const filledOrder = { ...order, status: 'filled' as const };
    soldier.pendingLimitOrder = undefined;

    // Create trade log entry
    const leverage = soldier.leverage || 1;
    const tradeEntry: TradeLogEntry = {
      id: soldier.totalTrades,
      direction: order.direction,
      entryTime: new Date(now).toISOString(),
      entryTimestamp: now,
      entryPrice: order.price,
      entryCandleTimestamp: order.candleTimestamp,
      entrySignalPrice: order.originalSignalPrice,
      entrySlippagePercent: 0, // Limit order = no slippage
      entryFees: order.positionSize * 0.0004, // 0.04% maker fee
      entryOrderId: order.binanceOrderId || order.id,
      fastMA: order.fastMA,
      slowMA: order.slowMA,
      capitalAtEntry: soldier.capital,
      leverage,
      positionSize: order.positionSize,
      exitTime: 'Pending Exit Signal',
      exitPrice: null,
      pnlPercent: null,
      status: 'open',
      source: mode === 'live' ? 'LIVE' : 'PAPER',
      isBacktest: false,
      strategySnapshot: {
        maType: soldier.strategy.maType,
        fast: soldier.strategy.fast,
        slow: soldier.strategy.slow,
        useADX: soldier.strategy.useADX,
        adxThreshold: soldier.strategy.adxThreshold,
        useATR: soldier.strategy.useATR,
        slMultiplier: soldier.strategy.slMultiplier,
        useTP: soldier.strategy.useTP,
        tpMultiplier: soldier.strategy.tpMultiplier,
        exitMode: soldier.strategy.exitMode
      }
    };
    soldier.tradeLog.push(tradeEntry);

    // Log to signal log — use ACTUAL fill time, not historical backtest signal time
    const isConfluence = soldier.strategyType === 'confluence';
    const state = soldier.confluenceState as any;
    const checkInterval = state?.checkIntervalTf || state?.checkInterval || soldier.timeframe || '1h';

    // Fetch the latest candle to get proper OHLCV data and current timestamp
    const recentCandles = db.getCandles(symbol, checkInterval, now - 4 * 60 * 60 * 1000, now);
    const latestCandle = recentCandles.length > 0 ? recentCandles[recentCandles.length - 1] : null;
    const fillCandleTimestamp = latestCandle?.timestamp || soldier.lastProcessedCandleTimestamp || now;
    const fillCandleClose = latestCandle?.close || order.price;

    // Build confluence data field if available (OHLCV/HA/MACD for dashboard display)
    let confluenceData: any = undefined;
    if (isConfluence && state) {
      confluenceData = {
        ltfOhlcv: latestCandle ? {
          open: latestCandle.open,
          high: latestCandle.high,
          low: latestCandle.low,
          close: latestCandle.close,
          volume: latestCandle.volume || 0
        } : null,
        ha1h: state.tf1h ? {
          open: state.tf1h.haOpen,
          close: state.tf1h.haClose,
          color: state.tf1h.isGreen ? '🟢' : state.tf1h.isRed ? '🔴' : '⚪'
        } : null,
        ha4h: state.tf4h ? {
          open: state.tf4h.haOpen,
          close: state.tf4h.haClose,
          color: state.tf4h.isGreen ? '🟢' : state.tf4h.isRed ? '🔴' : '⚪'
        } : null,
        ha1d: state.tf1d ? {
          open: state.tf1d.haOpen,
          close: state.tf1d.haClose,
          color: state.tf1d.isGreen ? '🟢' : state.tf1d.isRed ? '🔴' : '⚪'
        } : null,
        useMacdFilter: state.useMacdFilter,
        macd1h: state.tf1h ? { value: state.tf1h.macdHist, direction: state.tf1h.isHistRising ? '↗️' : state.tf1h.isHistDeclining ? '↘️' : '➡️', ready: true } : null,
        macd4h: state.tf4h ? { value: state.tf4h.macdHist, direction: state.tf4h.isHistRising ? '↗️' : state.tf4h.isHistDeclining ? '↘️' : '➡️', ready: true } : null,
        macd1d: state.tf1d ? { value: state.tf1d.macdHist, direction: state.tf1d.isHistRising ? '↗️' : state.tf1d.isHistDeclining ? '↘️' : '➡️', ready: true } : null,
        haSmoothing: state.smoothingLength,
        slType: state.slType || 'atr2x',
        tpType: state.tpType || 'none',
        tfCombination: state.tfCombination || '1h+4h+1d',
        use1h: state.use1h ?? true,
        use4h: state.use4h ?? true,
        use1d: state.use1d ?? true,
        decision: order.direction === 'long' ? 'ENTRY_LONG' : 'ENTRY_SHORT',
        decisionReason: `Limit order filled @ $${order.price.toFixed(6)} (backtest signal: ${new Date(order.originalSignalTimestamp).toISOString().slice(0, 19)})`
      };
    }

    const signalLogEntry: SignalLogEntry & { data?: any } = {
      timestamp: new Date(now).toISOString(),
      candleTimestamp: fillCandleTimestamp,
      candleClose: fillCandleClose,
      symbol,
      position: order.direction,
      fastMA: order.fastMA,
      slowMA: order.slowMA,
      adxValue: null,
      adxThreshold: soldier.strategy.useADX ? (soldier.strategy.adxThreshold || null) : null,
      adxStatus: 'N/A',
      atrValue: null,
      slMultiplier: soldier.strategy.useATR ? (soldier.strategy.slMultiplier || null) : null,
      tpMultiplier: soldier.strategy.useTP ? (soldier.strategy.tpMultiplier || null) : null,
      exitMode: isConfluence ? 'CONFLUENCE' : (soldier.strategy.exitMode || 'MA_CROSS'),
      directionFilter: soldier.direction,
      signal: order.direction === 'long' ? 'Long' : 'Short',
      action: order.direction === 'long' ? 'ENTRY_LONG' : 'ENTRY_SHORT',
      reason: `Limit order filled @ $${order.price.toFixed(6)} (backtest signal: ${new Date(order.originalSignalTimestamp).toISOString().slice(0, 19)})`,
      activeStrategy: isConfluence ? `Confluence HA${state?.smoothingLength || 10}` : this.getStrategyString(soldier.strategy),
      capitalAllocated: soldier.capital,
      leverage: soldier.leverage || 1,
      positionSize: order.positionSize,
      signalPrice: order.price,
      equityAtSignal: soldier.equity,
      reinvestmentRate: soldier.reinvestmentRate,
      orderSubmitted: true,
      orderFilled: true,
      fillPrice: order.price,
      source: mode === 'live' ? 'LIVE' : 'PAPER',
      limitOrderId: order.id,
      ...(confluenceData ? { data: confluenceData } : {})
    };
    this.addSignalLogEntry(soldier, signalLogEntry);

    // Save state
    await this.saveSoldierState(soldier);

    // Emit events
    this.emit('limitOrderFilled', {
      soldierId: id,
      symbol,
      order: filledOrder
    });

    this.emit('signal', {
      soldierId: id,
      symbol,
      direction: order.direction,
      type: 'entry',
      price: order.price,
      timestamp: now,
      candleTimestamp: fillCandleTimestamp,
      fastMA: order.fastMA,
      slowMA: order.slowMA,
      reason: 'Limit order filled'
    } as SignalEvent);
  }

  /**
   * Cancel a pending limit order
   */
  private async cancelLimitOrder(soldier: SoldierConfig, reason: string): Promise<void> {
    const order = soldier.pendingLimitOrder;
    if (!order) return;

    const { id, symbol, mode } = soldier;
    const now = Date.now();

    console.log(`🚫 [LIMIT ORDER] ${id.slice(-8)} cancelling order: ${reason}`);

    // Cancel on Binance if live
    if (mode === 'live' && order.binanceOrderId) {
      try {
        await this.cancelBinanceLimitOrder(soldier, order);
        console.log(`🔶 [BINANCE] Order ${order.binanceOrderId} cancelled`);
      } catch (error: any) {
        console.error(`❌ [BINANCE] Cancel failed:`, error);
        // Continue anyway to clear local state
      }
    }

    // Clear pending order
    const cancelledOrder = { ...order, status: 'cancelled' as const };
    soldier.pendingLimitOrder = undefined;

    // Log to signal log — use ACTUAL cancellation time, not historical backtest signal time
    const cancelCandleTimestamp = soldier.lastProcessedCandleTimestamp || now;
    const isConfluenceSoldier = soldier.strategyType === 'confluence';
    const cState = soldier.confluenceState as any;

    const signalLogEntry: SignalLogEntry = {
      timestamp: new Date(now).toISOString(),
      candleTimestamp: cancelCandleTimestamp,
      candleClose: order.price,
      symbol,
      position: soldier.position,
      fastMA: order.fastMA,
      slowMA: order.slowMA,
      adxValue: null,
      adxThreshold: soldier.strategy.useADX ? (soldier.strategy.adxThreshold || null) : null,
      adxStatus: 'N/A',
      atrValue: null,
      slMultiplier: soldier.strategy.useATR ? (soldier.strategy.slMultiplier || null) : null,
      tpMultiplier: soldier.strategy.useTP ? (soldier.strategy.tpMultiplier || null) : null,
      exitMode: isConfluenceSoldier ? 'CONFLUENCE' : (soldier.strategy.exitMode || 'MA_CROSS'),
      directionFilter: soldier.direction,
      signal: 'None',
      action: 'LIMIT_ORDER_CANCELLED',
      reason: `Cancelled: ${reason}`,
      activeStrategy: isConfluenceSoldier ? `Confluence HA${cState?.smoothingLength || 10}` : this.getStrategyString(soldier.strategy),
      capitalAllocated: soldier.capital,
      leverage: soldier.leverage || 1,
      positionSize: order.positionSize,
      signalPrice: order.price,
      equityAtSignal: soldier.equity,
      reinvestmentRate: soldier.reinvestmentRate,
      orderSubmitted: false,
      orderFilled: false,
      source: mode === 'live' ? 'LIVE' : 'PAPER',
      limitOrderId: order.id
    };
    this.addSignalLogEntry(soldier, signalLogEntry);

    // Save state
    await this.saveSoldierState(soldier);

    // Emit event
    this.emit('limitOrderCancelled', {
      soldierId: id,
      symbol,
      order: cancelledOrder,
      reason
    });
  }

  /**
   * Cancel limit order on Binance (LIVE mode)
   */
  private async cancelBinanceLimitOrder(
    soldier: SoldierConfig,
    order: PendingLimitOrder
  ): Promise<void> {
    if (!order.binanceOrderId) return;
    
    const { symbol, marketType = 'Futures USD-M' } = soldier;
    const isSpotMarket = marketType === 'Spot USDT' || marketType === 'Spot USDC';
    
    let ccxtSymbol: string;
    let exchangeClient: Exchange;
    
    if (isSpotMarket) {
      if (marketType === 'Spot USDC') {
        ccxtSymbol = symbol.includes('/') ? symbol : 
          symbol.endsWith('USDC') ? symbol.replace('USDC', '/USDC') : symbol.replace('USDT', '/USDC');
      } else {
        ccxtSymbol = symbol.includes('/') ? symbol : symbol.replace('USDT', '/USDT');
      }
      exchangeClient = this.spotExchange;
    } else {
      ccxtSymbol = symbol.replace('USDT', '/USDT:USDT');
      exchangeClient = this.exchange;
    }

    await exchangeClient.cancelOrder(order.binanceOrderId, ccxtSymbol);
  }

  /**
   * Cancel pending limit order on soldier reconfiguration
   */
  public async cancelPendingOrderOnReconfig(soldierId: string): Promise<void> {
    const soldier = this.soldiers.get(soldierId);
    if (!soldier || !soldier.pendingLimitOrder) return;

    await this.cancelLimitOrder(soldier, 'Soldier reconfigured manually');
  }

  /**
   * Fetch candles DIRECTLY from exchange - NEVER use cache for live monitoring
   * This ensures we always have the latest closed candles
   * 
   * @param symbol - Trading pair symbol (e.g., "BTCUSDT" or "BTC/USDT")
   * @param timeframe - Candle timeframe (e.g., "3m", "15m")
   * @param slowPeriod - Slow MA period for warmup calculation
   * @param marketType - Market type: 'Futures USD-M', 'Spot USDT', or 'Spot USDC'
   */
  private async fetchCandles(
    symbol: string, 
    timeframe: string, 
    slowPeriod: number,
    marketType: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC' = 'Futures USD-M'
  ): Promise<OHLCV[] | null> {
    const warmupBars = Math.ceil(slowPeriod * 1.15) + 5; // Extra buffer
    const tfMs = this.getTimeframeMs(timeframe);
    
    // Calculate next candle close time for diagnostic logging
    const now = Date.now();
    const currentCandleStart = Math.floor(now / tfMs) * tfMs;
    const nextCandleClose = currentCandleStart + tfMs;
    const timeUntilClose = nextCandleClose - now;
    
    // Determine if this is a Spot market
    const isSpotMarket = marketType === 'Spot USDT' || marketType === 'Spot USDC';
    const marketLabel = isSpotMarket ? `SPOT(${marketType})` : 'FUTURES';
    
    console.log(`📡 [FETCH] ${symbol} | ${marketLabel} | Now: ${new Date(now).toISOString().slice(11, 19)} | Next candle close in: ${Math.floor(timeUntilClose / 1000)}s`);

    try {
      // ALWAYS fetch fresh candles from exchange for live monitoring
      let ccxtSymbol: string;
      let exchangeClient: Exchange;
      
      if (isSpotMarket) {
        // Format symbol for Binance Spot (e.g., "BTCUSDT" -> "BTC/USDT" or "BTCUSDC" -> "BTC/USDC")
        if (marketType === 'Spot USDC') {
          // Handle USDC pairs
          if (symbol.includes('/')) {
            ccxtSymbol = symbol; // Already formatted
          } else if (symbol.endsWith('USDC')) {
            ccxtSymbol = symbol.replace('USDC', '/USDC');
          } else {
            // Convert USDT pair to USDC (e.g., BTCUSDT -> BTC/USDC)
            ccxtSymbol = symbol.replace('USDT', '/USDC');
          }
        } else {
          // Spot USDT
          if (symbol.includes('/')) {
            ccxtSymbol = symbol;
          } else {
            ccxtSymbol = symbol.replace('USDT', '/USDT');
          }
        }
        exchangeClient = this.spotExchange;
        console.log(`🔶 [FETCH] Using SPOT exchange for ${ccxtSymbol}`);
      } else {
        // Format symbol for Binance Futures (e.g., "BTCUSDT" -> "BTC/USDT:USDT")
        ccxtSymbol = symbol.replace('USDT', '/USDT:USDT');
        exchangeClient = this.exchange;
      }
      
      const raw = await exchangeClient.fetchOHLCV(ccxtSymbol, timeframe, undefined, warmupBars);
      
      if (!raw || raw.length === 0) {
        console.warn(`⚠️ [FETCH] No candles returned from Binance ${marketLabel} for ${symbol}`);
        return null;
      }
      
      const candles: OHLCV[] = raw.map((c: any) => ({
        timestamp: c[0],
        open: c[1],
        high: c[2],
        low: c[3],
        close: c[4],
        volume: c[5]
      }));
      
      // Store candles in SQLite for gap-filling on restart
      // Only store closed candles (exclude the forming one)
      const closedCandles = candles.slice(0, -1);
      if (closedCandles.length > 0) {
        const maxCandles = 2 * slowPeriod + 1000;
        db.saveCandles(symbol, timeframe, closedCandles, maxCandles);
      }
      
      // Log the latest candles for debugging
      const latestClosed = candles[candles.length - 2];
      const forming = candles[candles.length - 1];
      
      if (latestClosed && forming) {
        console.log(
          `📊 [FETCH] ${symbol} | ${marketLabel} | Latest CLOSED: ${new Date(latestClosed.timestamp).toISOString().slice(11, 19)} @ $${latestClosed.close.toFixed(4)} | ` +
          `FORMING: ${new Date(forming.timestamp).toISOString().slice(11, 19)} @ $${forming.close.toFixed(4)}`
        );
      }
      
      return candles;
    } catch (err) {
      this.logger.error(`[SoldierMonitor] Failed to fetch candles for ${symbol} (${marketType}):`, err as Error);
      console.error(`❌ [FETCH] Error fetching ${symbol} (${marketType}):`, err);
      return null;
    }
  }

  /**
   * Fetch candles with robust fallback system for Confluence strategy
   * 
   * Fallback chain:
   * 1. Primary: Direct fetch with retry (3 attempts, exponential backoff)
   * 2. Secondary: Reconstruct from smaller timeframes (5m → 3m → 1m)
   * 3. Final: Use previous candle values as temporary substitute
   * 
   * @returns FallbackResult with candles and metadata about the fetch method used
   */
  private async fetchCandlesWithFallback(
    symbol: string,
    timeframe: string,
    limit: number,
    marketType: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC' = 'Futures USD-M',
    confluenceMode: boolean = false
  ): Promise<FallbackResult> {
    const result = await this.candleFallbackService.fetchCandlesWithFallback(
      symbol,
      timeframe,
      limit,
      this.exchange,
      this.spotExchange,
      marketType,
      confluenceMode
    );
    
    // Log fallback usage
    if (result.method !== 'primary') {
      const warningMsg = `🛡️ [FALLBACK] ${symbol} ${timeframe}: Using ${result.method} (attempts: ${result.attempts})`;
      console.warn(warningMsg);
      if (result.warning) {
        console.warn(`   ⚠️ ${result.warning}`);
      }
    }
    
    // Store closed candles in SQLite for gap-filling on restart
    if (result.candles.length > 1) {
      const closedCandles = result.candles.slice(0, -1);
      const maxCandles = 2 * limit + 1000;
      db.saveCandles(symbol, timeframe, closedCandles, maxCandles);
    }
    
    return result;
  }

  /**
   * Synthesize 1d candles from 4h candles when 1d data is unavailable
   * Groups 6 consecutive 4h candles (24 hours) into 1 daily candle
   */
  private synthesize1dFrom4h(candles4h: ConfluenceCandle[]): ConfluenceCandle[] {
    if (candles4h.length < 6) return [];
    
    const MS_PER_DAY = 24 * 60 * 60 * 1000;
    const result: ConfluenceCandle[] = [];
    
    // Group 4h candles by day boundary (UTC midnight)
    const dailyGroups: Map<number, ConfluenceCandle[]> = new Map();
    
    for (const candle of candles4h) {
      const dayBoundary = Math.floor(candle.timestamp / MS_PER_DAY) * MS_PER_DAY;
      if (!dailyGroups.has(dayBoundary)) {
        dailyGroups.set(dayBoundary, []);
      }
      dailyGroups.get(dayBoundary)!.push(candle);
    }
    
    // Convert groups to 1d candles (only include complete or near-complete days)
    const sortedDays = Array.from(dailyGroups.keys()).sort((a, b) => a - b);
    
    for (const dayTs of sortedDays) {
      const group = dailyGroups.get(dayTs)!;
      // Need at least 5 of 6 4h candles for a valid day (83%)
      if (group.length >= 5) {
        const sorted = [...group].sort((a, b) => a.timestamp - b.timestamp);
        result.push({
          timestamp: dayTs,
          open: sorted[0].open,
          high: Math.max(...sorted.map(c => c.high)),
          low: Math.min(...sorted.map(c => c.low)),
          close: sorted[sorted.length - 1].close,
          volume: sorted.reduce((sum, c) => sum + c.volume, 0),
        });
      }
    }
    
    return result;
  }

  /**
   * Sanitize object to remove undefined values (prevents JSON corruption)
   */
  private sanitizeForJson(obj: any): any {
    if (obj === null || obj === undefined) return null;
    if (typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) {
      return obj.map(item => this.sanitizeForJson(item));
    }
    const sanitized: any = {};
    for (const [key, value] of Object.entries(obj)) {
      if (value !== undefined) {
        sanitized[key] = this.sanitizeForJson(value);
      }
    }
    return sanitized;
  }

  /**
   * Save soldier state to SQLite database (< 10ms target)
   * Falls back to JSON if database fails
   */
  private async saveSoldierState(soldier: SoldierConfig): Promise<void> {
    const startTime = Date.now();
    
    // CRITICAL: Check if soldier was deleted - don't re-save deleted soldiers
    if (!this.soldiers.has(soldier.id)) {
      this.logger.info(`[SoldierMonitor] Skipping save for deleted soldier ${soldier.id}`);
      return;
    }
    
    try {
      // Sanitize soldier to remove undefined values
      const sanitizedSoldier = this.sanitizeForJson(soldier) as SoldierConfig;
      
      // Save to SQLite (fast path)
      db.saveSoldier(sanitizedSoldier);
      
      // Save trade logs separately for new trades
      if (soldier.tradeLog && soldier.tradeLog.length > 0) {
        db.replaceTradeLogs(soldier.id, soldier.tradeLog);
      }
      
      // Save only NEW signal log entries to database (efficient incremental save)
      // Uses Set-based tracking to handle both newer AND older timestamps (for gap-filling)
      if (soldier.signalLog && soldier.signalLog.length > 0) {
        let savedSet = this.savedSignalTimestamps.get(soldier.id);
        if (!savedSet) {
          savedSet = new Set<number>();
          this.savedSignalTimestamps.set(soldier.id, savedSet);
        }
        
        // Find entries not yet saved (works for both newer and older timestamps)
        const unsavedEntries = soldier.signalLog.filter(e => !savedSet!.has(e.candleTimestamp));
        
        if (unsavedEntries.length > 0) {
          for (const entry of unsavedEntries) {
            db.addSignalLog(soldier.id, entry);
            savedSet.add(entry.candleTimestamp);
          }
        }
      }
      
      const duration = Date.now() - startTime;
      if (duration > 50) {
        this.logger.warn(`[SoldierMonitor] Slow save: ${duration}ms for soldier ${soldier.id}`);
      }
    } catch (err) {
      this.logger.error(`[SoldierMonitor] SQLite save failed, falling back to JSON:`, err as Error);
      
      // Fallback to JSON file save
      await this.saveSoldierStateToJson(soldier);
    }
  }

  /**
   * Fallback: Save soldier state to JSON file
   */
  private async saveSoldierStateToJson(soldier: SoldierConfig): Promise<void> {
    try {
      const filePath = path.join(this.configDir, `${soldier.accountId}_soldiers.json`);
      
      let soldiers: SoldierConfig[] = [];
      try {
        const data = await fs.readFile(filePath, 'utf-8');
        soldiers = JSON.parse(data);
      } catch {
        // File doesn't exist, create new
      }

      const sanitizedSoldier = this.sanitizeForJson(soldier) as SoldierConfig;
      const index = soldiers.findIndex(s => s.id === soldier.id);
      if (index >= 0) {
        soldiers[index] = sanitizedSoldier;
      } else {
        soldiers.push(sanitizedSoldier);
      }

      const jsonString = JSON.stringify(soldiers, null, 2);
      try {
        JSON.parse(jsonString);
      } catch (parseErr) {
        this.logger.error(`[SoldierMonitor] JSON validation failed:`, parseErr as Error);
        return;
      }

      await fs.writeFile(filePath, jsonString);
    } catch (err) {
      this.logger.error(`[SoldierMonitor] Failed to save soldier state to JSON:`, err as Error);
    }
  }

  /**
   * Get timeframe in milliseconds
   */
  private getTimeframeMs(timeframe: string): number {
    const map: Record<string, number> = {
      '1m': 60 * 1000,
      '3m': 3 * 60 * 1000,
      '5m': 5 * 60 * 1000,
      '15m': 15 * 60 * 1000,
      '30m': 30 * 60 * 1000,
      '1h': 60 * 60 * 1000,
      '4h': 4 * 60 * 60 * 1000,
      '1d': 24 * 60 * 60 * 1000
    };
    return map[timeframe] || 3 * 60 * 1000;
  }

  /**
   * Get number of candles per day for a given timeframe
   */
  private getCandlesPerDay(timeframe: string): number {
    const tfMs = this.getTimeframeMs(timeframe);
    return Math.floor((24 * 60 * 60 * 1000) / tfMs);
  }

  // ==================== TREND HUNTER (DBB-HA) METHODS ====================

  /**
   * Update HTF levels (Box Top/Bottom, HA_O) for Trend Hunter soldier
   * Called when a new 1H candle closes
   * @param soldier - Trend Hunter soldier config
   * @param htfCandles - Last N 1H candles (closed candles only)
   */
  private updateTrendHunterHTFLevels(soldier: SoldierConfig, htfCandles: OHLCV[]): void {
    if (!soldier.trendHunterState) return;
    
    const state = soldier.trendHunterState;
    const lookback = state.boxLookback || 4;
    
    if (htfCandles.length < lookback) {
      console.log(`📦 [TREND HUNTER] ${soldier.id.slice(-8)} insufficient HTF candles: ${htfCandles.length}/${lookback}`);
      return;
    }
    
    // Get last N closed candles for box calculation
    const boxCandles = htfCandles.slice(-lookback);
    
    // Calculate Box Top/Bottom
    const highs = boxCandles.map(c => c.high);
    const lows = boxCandles.map(c => c.low);
    state.boxTop = Math.max(...highs);
    state.boxBottom = Math.min(...lows);
    
    // Calculate Synthetic HA values
    // HA_C = (O + H + L + C) / 4 for current closed candle
    const lastCandle = htfCandles[htfCandles.length - 1];
    const newHaClose = (lastCandle.open + lastCandle.high + lastCandle.low + lastCandle.close) / 4;
    
    // HA_O = (prev_HA_O + prev_HA_C) / 2
    // If first calculation, use candle open as starting point
    if (state.haOpen === null || state.haClose === null) {
      state.haOpen = (lastCandle.open + newHaClose) / 2;
    } else {
      state.haOpen = (state.haOpen + state.haClose) / 2;
    }
    state.haClose = newHaClose;
    
    // Update last processed HTF timestamp
    state.lastHtfTimestamp = lastCandle.timestamp;
    
    console.log(`📦 [TREND HUNTER] ${soldier.id.slice(-8)} HTF levels updated:`);
    console.log(`   Box: ${state.boxBottom?.toFixed(4)} - ${state.boxTop?.toFixed(4)}`);
    console.log(`   HA_O: ${state.haOpen?.toFixed(4)} | HA_C: ${state.haClose?.toFixed(4)}`);
  }

  /**
   * Calculate Trend Hunter signal based on LTF candle close vs Box/HA_O levels
   * @param soldier - Trend Hunter soldier config
   * @param ltfCandle - Current closed LTF (3m) candle
   * @returns Signal result with action
   */
  private calculateTrendHunterSignal(
    soldier: SoldierConfig,
    ltfCandle: OHLCV
  ): { signal: 'Long' | 'Short' | 'Exit' | 'None'; reason: string } {
    const state = soldier.trendHunterState;
    
    if (!state || state.boxTop === null || state.boxBottom === null || state.haOpen === null) {
      return { signal: 'None', reason: 'HTF levels not initialized' };
    }
    
    const close = ltfCandle.close;
    const position = soldier.position;
    const direction = soldier.direction;
    
    // ===== EXIT LOGIC (HA_O cross) =====
    if (position === 'long') {
      // Long exit: 3m close < HA_O
      if (close < state.haOpen) {
        return { signal: 'Exit', reason: `Close ${close.toFixed(4)} < HA_O ${state.haOpen.toFixed(4)}` };
      }
    } else if (position === 'short') {
      // Short exit: 3m close > HA_O
      if (close > state.haOpen) {
        return { signal: 'Exit', reason: `Close ${close.toFixed(4)} > HA_O ${state.haOpen.toFixed(4)}` };
      }
    }
    
    // ===== ENTRY LOGIC (Box breakout) =====
    if (position === 'flat') {
      // Long entry: 3m close > Box Top
      if (close > state.boxTop && (direction === 'long' || direction === 'both')) {
        return { signal: 'Long', reason: `Close ${close.toFixed(4)} > BoxTop ${state.boxTop.toFixed(4)}` };
      }
      
      // Short entry: 3m close < Box Bottom
      if (close < state.boxBottom && (direction === 'short' || direction === 'both')) {
        return { signal: 'Short', reason: `Close ${close.toFixed(4)} < BoxBottom ${state.boxBottom.toFixed(4)}` };
      }
    }
    
    return { signal: 'None', reason: 'No signal' };
  }

  /**
   * Calculate hard stop-loss price for Trend Hunter position
   * @param entryPrice - Entry price
   * @param direction - Position direction
   * @param slPercent - Stop-loss percentage (default 2.0%)
   * @returns Stop-loss price
   */
  private calculateTrendHunterSL(entryPrice: number, direction: 'long' | 'short', slPercent: number = 2.0): number {
    if (direction === 'long') {
      return entryPrice * (1 - slPercent / 100);
    } else {
      return entryPrice * (1 + slPercent / 100);
    }
  }

  /**
   * Process a Trend Hunter soldier - multi-timeframe Box Breakout + HA strategy
   * HTF (1h): Box calculation, HA_O trailing stop
   * LTF (3m): Entry/Exit triggers
   */
  private async processTrendHunterSoldier(soldier: SoldierConfig): Promise<void> {
    const { id, symbol, timeframe = '3m', marketType = 'Futures USD-M' } = soldier;
    const state = soldier.trendHunterState;
    
    if (!state) {
      console.log(`⚠️ [TREND HUNTER] ${id.slice(-8)} missing trendHunterState - skipping`);
      return;
    }
    
    const htfTimeframe = state.htfTimeframe || '1h';
    const htfMs = this.getTimeframeMs(htfTimeframe);
    const ltfMs = this.getTimeframeMs(timeframe);
    const now = Date.now();
    
    // ═══════════════════════════════════════════════════════════════════════════
    // STEP 1: Check if new HTF candle has closed → update Box/HA_O levels
    // ═══════════════════════════════════════════════════════════════════════════
    const currentHtfCandleStart = Math.floor(now / htfMs) * htfMs;
    const lastHtfCandleClose = currentHtfCandleStart - htfMs;
    
    if (!state.lastHtfTimestamp || state.lastHtfTimestamp < lastHtfCandleClose) {
      console.log(`📦 [TREND HUNTER] ${id.slice(-8)} new HTF candle closed → updating levels...`);
      
      // Fetch HTF candles for Box/HA calculation
      const htfCandles = await this.fetchCandles(symbol, htfTimeframe, state.boxLookback + 2, marketType);
      
      if (htfCandles && htfCandles.length >= state.boxLookback) {
        // Filter to only closed candles (exclude current incomplete candle)
        const closedHtfCandles = htfCandles.filter(c => c.timestamp < currentHtfCandleStart);
        this.updateTrendHunterHTFLevels(soldier, closedHtfCandles);
        if (this.soldiers.has(soldier.id)) db.saveSoldier(soldier);  // Persist updated state (skip if deleted)
      }
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // STEP 2: Fetch LTF candles and check for signals
    // ═══════════════════════════════════════════════════════════════════════════
    const ltfCandles = await this.fetchCandles(symbol, timeframe, 10, marketType);
    
    if (!ltfCandles || ltfCandles.length < 2) {
      console.log(`⚠️ [TREND HUNTER] ${id.slice(-8)} insufficient LTF candles`);
      return;
    }
    
    // Use the last CLOSED candle (not the current incomplete one)
    const currentLtfCandleStart = Math.floor(now / ltfMs) * ltfMs;
    const closedLtfCandles = ltfCandles.filter(c => c.timestamp < currentLtfCandleStart);
    
    if (closedLtfCandles.length === 0) {
      return;  // No closed candle to process
    }
    
    const lastClosedCandle = closedLtfCandles[closedLtfCandles.length - 1];
    
    // Skip if already processed this candle
    if (soldier.lastProcessedCandleTimestamp && lastClosedCandle.timestamp <= soldier.lastProcessedCandleTimestamp) {
      return;
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // STEP 3: Calculate signal and execute
    // ═══════════════════════════════════════════════════════════════════════════
    const signal = this.calculateTrendHunterSignal(soldier, lastClosedCandle);
    
    console.log(`🎯 [TREND HUNTER] ${id.slice(-8)} | ${symbol} | Close: ${lastClosedCandle.close.toFixed(4)} | Signal: ${signal.signal} | ${signal.reason}`);
    
    // Log signal to signal log
    const signalEntry: SignalLogEntry = {
      timestamp: new Date().toISOString(),
      candleTimestamp: lastClosedCandle.timestamp,
      candleClose: lastClosedCandle.close,
      symbol,
      position: soldier.position,
      fastMA: state.boxTop || 0,  // Use boxTop as "fast" indicator for logging
      slowMA: state.haOpen || 0,   // Use haOpen as "slow" indicator for logging
      adxValue: null,
      adxThreshold: null,
      adxStatus: 'N/A',
      atrValue: null,
      slMultiplier: state.hardSlPercent,
      tpMultiplier: null,
      exitMode: 'HA_O',
      directionFilter: soldier.direction,
      signal: signal.signal === 'Long' ? 'Long' : signal.signal === 'Short' ? 'Short' : 'None',
      action: signal.signal === 'Long' ? 'ENTRY_LONG' : signal.signal === 'Short' ? 'ENTRY_SHORT' : 
              signal.signal === 'Exit' && soldier.position === 'long' ? 'EXIT_LONG' :
              signal.signal === 'Exit' && soldier.position === 'short' ? 'EXIT_SHORT' : 'HOLD',
      reason: signal.reason,
      activeStrategy: `TrendHunter Box: ${state.boxBottom?.toFixed(2)}-${state.boxTop?.toFixed(2)} | HA_O: ${state.haOpen?.toFixed(4)}`,
      capitalAllocated: soldier.capital,
      leverage: soldier.leverage,
      positionSize: soldier.capital * soldier.leverage,
      signalPrice: lastClosedCandle.close,
      equityAtSignal: soldier.equity,
      reinvestmentRate: soldier.reinvestmentRate,
      orderSubmitted: signal.signal !== 'None',
      orderFilled: false,
      source: soldier.mode === 'live' ? 'LIVE' : 'PAPER'
    };
    
    soldier.signalLog.push(signalEntry);
    if (soldier.signalLog.length > MAX_SIGNAL_LOG_ENTRIES) {
      soldier.signalLog.shift();
    }
    
    // Execute signal
    if (signal.signal === 'Long' && soldier.position === 'flat') {
      await this.executeTrendHunterEntry(soldier, 'long', lastClosedCandle.close, lastClosedCandle.timestamp);
    } else if (signal.signal === 'Short' && soldier.position === 'flat') {
      await this.executeTrendHunterEntry(soldier, 'short', lastClosedCandle.close, lastClosedCandle.timestamp);
    } else if (signal.signal === 'Exit' && soldier.position !== 'flat') {
      await this.executeTrendHunterExit(soldier, lastClosedCandle.close, lastClosedCandle.timestamp, 'HA_O cross');
    }
    
    // Update last processed candle timestamp
    soldier.lastProcessedCandleTimestamp = lastClosedCandle.timestamp;
    if (this.soldiers.has(soldier.id)) {
      db.saveSoldier(soldier);
      
      // Emit update for UI
      this.emit('soldierStateUpdate', {
        soldierId: soldier.id,
        soldier: soldier,
        reason: 'trend_hunter_update'
      });
    }
  }

  /**
   * Execute Trend Hunter entry with hard stop-loss
   */
  private async executeTrendHunterEntry(
    soldier: SoldierConfig,
    direction: 'long' | 'short',
    price: number,
    candleTimestamp: number
  ): Promise<void> {
    const now = Date.now();
    const isLive = soldier.mode === 'live';
    const state = soldier.trendHunterState!;
    
    // Universal trade state guard: close any orphaned open trade before opening a new one
    this.closeExistingOpenTrade(soldier);

    // Calculate position size
    const leverage = soldier.leverage || 1;
    const positionSize = Math.floor(soldier.capital * leverage * 100) / 100;
    
    // Simulate slippage for paper trading
    const { fillPrice, slippagePercent } = this.simulateSlippage(price, direction, true);
    
    // Calculate hard stop-loss
    const slPrice = this.calculateTrendHunterSL(fillPrice, direction, state.hardSlPercent);
    
    // Update soldier state
    soldier.position = direction;
    soldier.entryPrice = fillPrice;
    soldier.entryTime = now;
    soldier.totalTrades++;
    
    // Create trade log entry
    const tradeEntry: TradeLogEntry = {
      id: soldier.totalTrades,
      direction,
      entryTime: new Date(now).toISOString(),
      entryTimestamp: now,
      entryPrice: fillPrice,
      entryCandleTimestamp: candleTimestamp,
      entrySignalPrice: price,
      entrySlippagePercent: slippagePercent,
      entryFees: positionSize * 0.0004,
      entryOrderId: this.generatePaperOrderId(),
      fastMA: state.boxTop || 0,
      slowMA: state.haOpen || 0,
      exitTime: 'Pending Exit Signal',
      exitPrice: null,
      pnlPercent: null,
      status: 'open',
      source: isLive ? 'LIVE' : 'PAPER',
      isBacktest: false,
      strategySnapshot: {
        maType: 'TrendHunter' as any,
        fast: state.boxLookback,
        slow: 0,
        useADX: false,
        slMultiplier: state.hardSlPercent,
        exitMode: 'HA_O'
      },
      capitalAtEntry: soldier.capital,
      leverage,
      positionSize
    };
    
    soldier.tradeLog.push(tradeEntry);
    db.addTradeLog(soldier.id, tradeEntry);
    
    console.log(`🎯 [TREND HUNTER] ${soldier.id.slice(-8)} ENTRY ${direction.toUpperCase()} @ ${fillPrice.toFixed(4)}`);
    console.log(`   Hard SL: ${slPrice.toFixed(4)} (${state.hardSlPercent}%)`);
    console.log(`   HA_O exit level: ${state.haOpen?.toFixed(4)}`);
    
    // TODO: For LIVE mode, place actual stop-loss order on Binance
    // state.pendingSlOrderId = await this.placeStopLossOrder(soldier, slPrice, direction);
    
    this.emit('tradeOpened', { soldier, trade: tradeEntry });
  }

  /**
   * Execute Trend Hunter exit (HA_O cross or hard SL hit)
   */
  private async executeTrendHunterExit(
    soldier: SoldierConfig,
    exitPrice: number,
    candleTimestamp: number,
    exitReason: string
  ): Promise<void> {
    const now = Date.now();
    const isLive = soldier.mode === 'live';
    
    // Find open trade
    const openTrade = soldier.tradeLog.find(t => t.status === 'open');
    if (!openTrade || !soldier.entryPrice) {
      console.log(`⚠️ [TREND HUNTER] ${soldier.id.slice(-8)} no open trade to exit`);
      return;
    }
    
    // Simulate slippage
    const { fillPrice, slippagePercent } = this.simulateSlippage(exitPrice, soldier.position as 'long' | 'short', false);
    
    // Calculate P&L
    const direction = soldier.position as 'long' | 'short';
    const pnlPercent = direction === 'long'
      ? ((fillPrice - soldier.entryPrice) / soldier.entryPrice) * 100
      : ((soldier.entryPrice - fillPrice) / soldier.entryPrice) * 100;
    
    const positionSize = openTrade.positionSize || (soldier.capital * (soldier.leverage || 1));
    const pnlDollar = (pnlPercent / 100) * positionSize;
    const exitFees = positionSize * 0.0004;
    const netPnl = pnlDollar - (openTrade.entryFees || 0) - exitFees;
    
    // Update trade log entry
    openTrade.exitTime = new Date(now).toISOString();
    openTrade.exitTimestamp = now;
    openTrade.exitPrice = fillPrice;
    openTrade.exitCandleTimestamp = candleTimestamp;
    openTrade.exitSignalPrice = exitPrice;
    openTrade.exitSlippagePercent = slippagePercent;
    openTrade.exitFees = exitFees;
    openTrade.exitOrderId = this.generatePaperOrderId();
    openTrade.pnlPercent = pnlPercent;
    openTrade.pnlDollar = netPnl;
    openTrade.status = 'closed';
    openTrade.exitReason = exitReason;
    
    // Apply reinvestment logic
    const isProfit = netPnl > 0;
    const reinvestAmount = isProfit ? netPnl * soldier.reinvestmentRate : 0;
    const capitalAfter = soldier.capital + reinvestAmount;
    
    openTrade.capitalBefore = soldier.capital;
    openTrade.capitalAfter = capitalAfter;
    openTrade.reinvestmentRate = soldier.reinvestmentRate;
    openTrade.reinvestAmount = reinvestAmount;
    openTrade.isProfit = isProfit;
    
    // Update soldier state
    soldier.capital = capitalAfter;
    soldier.equity += netPnl;
    if (isProfit) soldier.winningTrades++;
    soldier.position = 'flat';
    soldier.entryPrice = null;
    soldier.entryTime = null;
    
    // Update trade in database
    db.updateTradeLog(soldier.id, openTrade.id, openTrade);
    
    console.log(`🏁 [TREND HUNTER] ${soldier.id.slice(-8)} EXIT ${direction.toUpperCase()} @ ${fillPrice.toFixed(4)}`);
    console.log(`   P&L: ${netPnl >= 0 ? '+' : ''}$${netPnl.toFixed(2)} (${pnlPercent >= 0 ? '+' : ''}${pnlPercent.toFixed(2)}%)`);
    console.log(`   Reason: ${exitReason}`);
    
    // TODO: For LIVE mode, cancel pending SL order
    // if (soldier.trendHunterState?.pendingSlOrderId) {
    //   await this.cancelOrder(soldier.trendHunterState.pendingSlOrderId);
    // }
    
    this.emit('tradeClosed', { soldier, trade: openTrade });
  }

  // ==================== END TREND HUNTER METHODS ====================

  /**
   * Calculate optimal max candles for a soldier based on config
   * Uses Math.max of: (backtestDays × candlesPerDay + buffer) vs (2 × slowMA + buffer)
   */
  private calculateMaxCandles(soldier: SoldierConfig): number {
    const backtestDays = soldier.autoOptimizeBacktestDays || 2;
    const candlesPerDay = this.getCandlesPerDay(soldier.timeframe || '3m');
    const slowMA = soldier.strategy?.slow || 250;
    
    // Two retention strategies - use the larger one
    const backtestBasedMax = (backtestDays * candlesPerDay) + 500;  // Backtest window + buffer
    const maBasedMax = (2 * slowMA) + 500;                          // MA warmup + buffer
    
    return Math.max(backtestBasedMax, maBasedMax);
  }

  /**
   * Get current soldier count
   */
  public getSoldierCount(): number {
    return this.soldiers.size;
  }

  /**
   * Get a specific soldier by ID
   */
  public getSoldier(soldierId: string): SoldierConfig | undefined {
    return this.soldiers.get(soldierId);
  }

  /**
   * Get all soldiers (for debugging)
   */
  public getAllSoldiers(): SoldierConfig[] {
    return Array.from(this.soldiers.values());
  }

  /**
   * Force refresh soldiers from disk
   */
  public async refreshSoldiers(): Promise<void> {
    this.soldiers.clear();
    await this.loadAllSoldiers();
  }

  /**
   * Get diagnostic status of the soldier monitor
   */
  public getDiagnostics(): {
    isRunning: boolean;
    loopCount: number;
    soldierCount: number;
    activeSoldiers: Array<{
      id: string;
      symbol: string;
      status: string;
      position: string;
      signalLogCount: number;
      lastProcessed: string | null;
    }>;
  } {
    const allSoldiers = Array.from(this.soldiers.values());
    return {
      isRunning: this.isRunning,
      loopCount: this.loopCount,
      soldierCount: allSoldiers.length,
      activeSoldiers: allSoldiers.map(s => ({
        id: s.id,
        symbol: s.symbol,
        status: s.status,
        position: s.position || 'flat',
        signalLogCount: s.signalLog?.length || 0,
        lastProcessed: s.lastProcessedCandleTimestamp 
          ? new Date(s.lastProcessedCandleTimestamp).toISOString() 
          : null
      }))
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // INDICATOR CALCULATIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Calculate ADX (Average Directional Index)
   * Measures trend strength (not direction)
   */
  private calculateADX(candles: OHLCV[], period: number = 14): number | null {
    if (candles.length < period + 1) return null;

    const trueRanges: number[] = [];
    const plusDMs: number[] = [];
    const minusDMs: number[] = [];

    for (let i = 1; i < candles.length; i++) {
      const high = candles[i].high;
      const low = candles[i].low;
      const prevHigh = candles[i - 1].high;
      const prevLow = candles[i - 1].low;
      const prevClose = candles[i - 1].close;

      // True Range
      const tr = Math.max(
        high - low,
        Math.abs(high - prevClose),
        Math.abs(low - prevClose)
      );
      trueRanges.push(tr);

      // Directional Movement
      const upMove = high - prevHigh;
      const downMove = prevLow - low;

      plusDMs.push(upMove > downMove && upMove > 0 ? upMove : 0);
      minusDMs.push(downMove > upMove && downMove > 0 ? downMove : 0);
    }

    // Smoothed values (Wilder's smoothing)
    const smoothTR = this.wilderSmooth(trueRanges, period);
    const smoothPlusDM = this.wilderSmooth(plusDMs, period);
    const smoothMinusDM = this.wilderSmooth(minusDMs, period);

    if (smoothTR.length === 0) return null;

    // Calculate +DI and -DI
    const plusDI: number[] = [];
    const minusDI: number[] = [];
    const dx: number[] = [];

    for (let i = 0; i < smoothTR.length; i++) {
      const pdi = smoothTR[i] > 0 ? (smoothPlusDM[i] / smoothTR[i]) * 100 : 0;
      const mdi = smoothTR[i] > 0 ? (smoothMinusDM[i] / smoothTR[i]) * 100 : 0;
      plusDI.push(pdi);
      minusDI.push(mdi);

      const diSum = pdi + mdi;
      dx.push(diSum > 0 ? (Math.abs(pdi - mdi) / diSum) * 100 : 0);
    }

    // ADX is smoothed DX
    const adx = this.wilderSmooth(dx, period);
    return adx.length > 0 ? adx[adx.length - 1] : null;
  }

  /**
   * Calculate ATR (Average True Range)
   * Measures volatility
   */
  private calculateATR(candles: OHLCV[], period: number = 14): number | null {
    if (candles.length < period + 1) return null;

    const trueRanges: number[] = [];

    for (let i = 1; i < candles.length; i++) {
      const high = candles[i].high;
      const low = candles[i].low;
      const prevClose = candles[i - 1].close;

      const tr = Math.max(
        high - low,
        Math.abs(high - prevClose),
        Math.abs(low - prevClose)
      );
      trueRanges.push(tr);
    }

    // ATR uses Wilder's smoothing
    const atr = this.wilderSmooth(trueRanges, period);
    return atr.length > 0 ? atr[atr.length - 1] : null;
  }

  /**
   * Wilder's Smoothing Method
   * Used for ADX and ATR calculations
   */
  private wilderSmooth(data: number[], period: number): number[] {
    if (data.length < period) return [];

    const result: number[] = [];

    // First value is simple average
    let sum = 0;
    for (let i = 0; i < period; i++) {
      sum += data[i];
    }
    let smoothed = sum / period;
    result.push(smoothed);

    // Subsequent values use Wilder's formula
    for (let i = period; i < data.length; i++) {
      smoothed = (smoothed * (period - 1) + data[i]) / period;
      result.push(smoothed);
    }

    return result;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // CONFLUENCE STRATEGY PROCESSING
  // Multi-TF Smoothed HA + MACD Filter
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Process a Confluence soldier - Multi-TF Smoothed HA + MACD strategy
   * 
   * Entry: All 3 TFs (1h, 4h, 1d) show GREEN smoothed HA (+ rising MACD hist if enabled)
   * Exit: ANY TF turns RED (or declining MACD hist if enabled)
   * 
   * Uses LIVE forming candle values - does NOT wait for candle close
   */
  private async processConfluenceSoldier(soldier: SoldierConfig): Promise<void> {
    const { id, symbol, marketType = 'Futures USD-M' } = soldier;
    const state = soldier.confluenceState;

    if (!state) {
      console.log(`⚠️ [CONFLUENCE] ${id.slice(-8)} missing confluenceState - skipping`);
      return;
    }

    this.applyPendingConfluenceAutoBacktestSettingsIfAny(soldier);
    this.maybeRunScheduledConfluenceAutoBacktest(soldier);
    this.maybeRunScheduledAfterTradeBacktests(soldier);

    const checkIntervalTf = state.checkIntervalTf || '1h';
    const checkIntervalMs = this.getTimeframeMs(checkIntervalTf);

    // ═══════════════════════════════════════════════════════════════════════════
    // PERFORMANCE GATE: Skip API call if no new candle could have closed
    // Uses mathematical prediction instead of fetching candles to check.
    // Candle timestamps = open time, so the latest CLOSED candle opened at:
    //   floor(now / interval) * interval - interval
    // If we already processed that candle, nothing new can exist → skip entirely.
    // ═══════════════════════════════════════════════════════════════════════════
    const now = Date.now();
    const currentCandleOpenMs = Math.floor(now / checkIntervalMs) * checkIntervalMs;
    const latestClosedCandleOpenMs = currentCandleOpenMs - checkIntervalMs;

    if (soldier.lastProcessedCandleTimestamp && soldier.lastProcessedCandleTimestamp >= latestClosedCandleOpenMs) {
      // No new candle has closed since last processing — skip API call entirely
      return;
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // INLINE GAP DETECTION: Check if multiple check interval candles were missed
    // If gap detected, replay all missed decision points chronologically before
    // continuing normal processing. Matches MACO soldier self-healing behavior.
    // ═══════════════════════════════════════════════════════════════════════════
    if (soldier.lastProcessedCandleTimestamp) {
      const expectedNextTimestamp = soldier.lastProcessedCandleTimestamp + checkIntervalMs;
      if (latestClosedCandleOpenMs > expectedNextTimestamp) {
        const missedCandles = Math.floor((latestClosedCandleOpenMs - soldier.lastProcessedCandleTimestamp) / checkIntervalMs);
        console.log(
          `🔁 [GAP DETECTED] ${id.slice(-8)} | ${symbol} | ` +
          `${missedCandles} ${checkIntervalTf} candles missed ` +
          `(last: ${new Date(soldier.lastProcessedCandleTimestamp).toISOString()} → now: ${new Date(latestClosedCandleOpenMs).toISOString()}) → replaying...`
        );
        await this.handleConfluenceGapReplay(soldier);
        return; // Skip normal processing — next cycle will continue normally
      }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // PARSE tfCombination - CRITICAL: Match backtest engine behavior
    // ═══════════════════════════════════════════════════════════════════════════
    const tfCombo = state.tfCombination || '1h+4h+1d';
    const use1h = tfCombo.includes('1h');
    const use4h = tfCombo.includes('4h');
    const use1d = tfCombo.includes('1d');
    
    // Store TF flags in state for entry/exit checks
    state.use1h = use1h;
    state.use4h = use4h;
    state.use1d = use1d;
    
    // Fetch check interval candles with fallback system
    // confluenceMode=true: prevents stale DB fallback (returns empty + error instead)
    const warmupBars = Math.max(state.macdSlow + state.macdSignal + 10, state.smoothingLength + 10);
    const checkResult = await this.fetchCandlesWithFallback(symbol, checkIntervalTf, warmupBars + 1, marketType, true);
    const checkCandles = checkResult.candles;
    
    // Track fallback method for logging
    let fallbackMethod: string | null = checkResult.method !== 'primary' ? checkResult.method : null;
    
    // ═══════════════════════════════════════════════════════════════════════════
    // CANDLE STALL AUTO-PAUSE: If fetch returned empty (confluence mode blocks
    // stale DB fallback), auto-pause soldier to prevent phantom signals.
    // ═══════════════════════════════════════════════════════════════════════════
    if (!checkCandles || checkCandles.length < 2) {
      const errorMsg = checkResult.error || 'Failed to fetch candles (unknown error)';
      
      // Only trigger auto-pause if we had previously processed at least one candle
      // (not on first-ever fetch which may legitimately be empty)
      if (soldier.lastProcessedCandleTimestamp && !soldier.stallDetectedAt) {
        const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
        soldier.status = 'paused';
        soldier.stallDetectedAt = now;
        soldier.stallError = `API fetch failed: ${errorMsg}`;
        soldier.stallRetryCount = 0;
        soldier.stallNextRetryAt = now + TWO_HOURS_MS;
        soldier.stallRetryPhase = 1;
        soldier.stallRecoveryBacktestDone = false;

        const lastProcessedISO = new Date(soldier.lastProcessedCandleTimestamp).toISOString();
        console.error(
          `🚨 [CANDLE STALL] ${id.slice(-8)} | ${symbol} | AUTO-PAUSED — ` +
          `exchange fetch failed: ${errorMsg} | ` +
          `Last processed: ${lastProcessedISO} | ` +
          `Next retry: ${new Date(soldier.stallNextRetryAt).toISOString()}`
        );

        await this.saveSoldierState(soldier);

        // Emit UI event for persistent warning banner
        this.emit('soldierStateUpdate', {
          soldierId: soldier.id,
          soldier: soldier,
          reason: 'candle_stall_paused',
        });
      } else if (!soldier.lastProcessedCandleTimestamp) {
        console.log(`⚠️ [CONFLUENCE] ${id.slice(-8)} failed to fetch check interval candles (first fetch, no stall yet)`);
      }
      // If stallDetectedAt already set, soldier is already paused — handled by retry loop
      return;
    }

    // Get latest CLOSED candle (second to last, since last is forming)
    const latestClosedCandle = checkCandles[checkCandles.length - 2];
    const latestClosedTimestamp = latestClosedCandle.timestamp;
    
    // ═══════════════════════════════════════════════════════════════════════════
    // STALL RECOVERY: If we were previously stalled but now have fresh candles,
    // the recovery protocol (ReBackTest + Trend Start Guard) runs in the retry
    // handler. Here we just do the normal dedup check.
    // ═══════════════════════════════════════════════════════════════════════════
    
    // Check if we already processed this candle
    if (soldier.lastProcessedCandleTimestamp && soldier.lastProcessedCandleTimestamp >= latestClosedTimestamp) {
      return;
    }

    console.log(`🔀 [CONFLUENCE] ${id.slice(-8)} | ${symbol} | New ${checkIntervalTf} candle closed @ ${new Date(latestClosedTimestamp).toISOString()} | TF: ${tfCombo}`);

    // ═══════════════════════════════════════════════════════════════════════════
    // FETCH ONLY CONFIGURED TIMEFRAMES - With fallback support
    // ═══════════════════════════════════════════════════════════════════════════
    const fallbackResults: { tf: string; method: string }[] = [];
    
    // Use fallback-enabled fetch for all HTF timeframes
    const candlePromises: Promise<FallbackResult | null>[] = [];
    if (use1h) candlePromises.push(this.fetchCandlesWithFallback(symbol, '1h', warmupBars + 1, marketType));
    else candlePromises.push(Promise.resolve(null));
    if (use4h) candlePromises.push(this.fetchCandlesWithFallback(symbol, '4h', warmupBars + 1, marketType));
    else candlePromises.push(Promise.resolve(null));
    if (use1d) candlePromises.push(this.fetchCandlesWithFallback(symbol, '1d', warmupBars + 1, marketType));
    else candlePromises.push(Promise.resolve(null));
    
    const [result1h, result4h, result1d] = await Promise.all(candlePromises);
    
    // Extract candles and track fallback usage
    const candles1h = result1h?.candles || null;
    const candles4h = result4h?.candles || null;
    const candles1d = result1d?.candles || null;
    
    if (result1h && result1h.method !== 'primary') fallbackResults.push({ tf: '1h', method: result1h.method });
    if (result4h && result4h.method !== 'primary') fallbackResults.push({ tf: '4h', method: result4h.method });
    if (result1d && result1d.method !== 'primary') fallbackResults.push({ tf: '1d', method: result1d.method });
    
    // Log fallback summary if any occurred
    if (fallbackResults.length > 0 || fallbackMethod) {
      const allFallbacks = fallbackMethod 
        ? [{ tf: checkIntervalTf, method: fallbackMethod }, ...fallbackResults]
        : fallbackResults;
      console.warn(`🛡️ [CONFLUENCE] ${id.slice(-8)} | ${symbol} | Fallbacks used: ${allFallbacks.map(f => `${f.tf}=${f.method}`).join(', ')}`);
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // CANDLE CONTINUITY CHECK: Detect gaps in fetched candle sequences
    // Missing candles cause indicator miscalculation → silent signal/order failures
    // ═══════════════════════════════════════════════════════════════════════════
    const checkCandleContinuity = (candles: OHLCV[] | null, tf: string, tfMs: number): number => {
      if (!candles || candles.length < 2) return 0;
      let gaps = 0;
      for (let i = 1; i < candles.length; i++) {
        const expected = candles[i - 1].timestamp + tfMs;
        if (candles[i].timestamp !== expected) {
          gaps++;
          if (gaps <= 3) {
            console.warn(
              `🕳️ [CANDLE GAP] ${id.slice(-8)} | ${symbol} | ${tf} gap: ` +
              `${new Date(candles[i - 1].timestamp).toISOString()} → ${new Date(candles[i].timestamp).toISOString()} ` +
              `(expected ${new Date(expected).toISOString()}, missing ${Math.round((candles[i].timestamp - expected) / tfMs)} candles)`
            );
          }
        }
      }
      if (gaps > 3) {
        console.warn(`🕳️ [CANDLE GAP] ${id.slice(-8)} | ${symbol} | ${tf} — ${gaps} total gaps detected (showing first 3)`);
      }
      return gaps;
    };

    const HOUR_MS = 60 * 60 * 1000;
    if (use1h && candles1h) checkCandleContinuity(candles1h, '1h', HOUR_MS);
    if (use4h && candles4h) checkCandleContinuity(candles4h, '4h', 4 * HOUR_MS);
    if (use1d && candles1d) checkCandleContinuity(candles1d, '1d', 24 * HOUR_MS);
    if (checkCandles) checkCandleContinuity(checkCandles, checkIntervalTf, checkIntervalMs);

    // Validate only required timeframes
    if (use1h && (!candles1h || candles1h.length < warmupBars)) {
      console.log(`⚠️ [CONFLUENCE] ${id.slice(-8)} insufficient 1h candles: ${candles1h?.length || 0}`);
      return;
    }
    if (use4h && (!candles4h || candles4h.length < warmupBars)) {
      console.log(`⚠️ [CONFLUENCE] ${id.slice(-8)} insufficient 4h candles: ${candles4h?.length || 0}`);
      return;
    }
    if (use1d && (!candles1d || candles1d.length < warmupBars)) {
      console.log(`⚠️ [CONFLUENCE] ${id.slice(-8)} insufficient 1d candles: ${candles1d?.length || 0}`);
      return;
    }

    // Use CLOSED candles (exclude forming candle) for indicator calculation
    const closed1h = candles1h ? candles1h.slice(0, -1) : null;
    const closed4h = candles4h ? candles4h.slice(0, -1) : null;
    const closed1d = candles1d ? candles1d.slice(0, -1) : null;

    // ═══════════════════════════════════════════════════════════════════════════
    // ATR SOURCE: Use LOWEST ACTIVE HTF candles (matches LAF backtest engine)
    // Priority: 1h > 4h > 1d (lowest available active TF)
    // This ensures SL distances match backtest calculations exactly.
    // ═══════════════════════════════════════════════════════════════════════════
    const atrSourceCandles = use1h && closed1h ? closed1h
      : use4h && closed4h ? closed4h
      : use1d && closed1d ? closed1d
      : null;
    const atrSourceTf = use1h ? '1h' : use4h ? '4h' : use1d ? '1d' : checkIntervalTf;
    const lowestHTFAtr = atrSourceCandles ? this.calculateATR(atrSourceCandles, 14) : null;

    // Calculate indicators ONLY for configured TFs
    // IMPORTANT: pass full candle arrays (including forming candle) so MACD/HA can update intra-candle
    state.tf1h = use1h && candles1h ? this.calculateConfluenceTFState(candles1h, state) : undefined;
    state.tf4h = use4h && candles4h ? this.calculateConfluenceTFState(candles4h, state) : undefined;
    state.tf1d = use1d && candles1d ? this.calculateConfluenceTFState(candles1d, state) : undefined;
    state.lastCheckTimestamp = Date.now();
    
    // Update last processed candle timestamp
    soldier.lastProcessedCandleTimestamp = latestClosedTimestamp;

    // Log TF states (only for configured TFs)
    const tf1hStatus = use1h ? (state.tf1h?.isGreen ? '🟢' : state.tf1h?.isRed ? '🔴' : '⚪') : '⬛';
    const tf4hStatus = use4h ? (state.tf4h?.isGreen ? '🟢' : state.tf4h?.isRed ? '🔴' : '⚪') : '⬛';
    const tf1dStatus = use1d ? (state.tf1d?.isGreen ? '🟢' : state.tf1d?.isRed ? '🔴' : '⚪') : '⬛';
    
    let macdStatus = '';
    if (state.useMacdFilter) {
      const parts: string[] = [];
      if (use1h && state.tf1h) parts.push(`1h${state.tf1h.isHistRising ? '↑' : state.tf1h.isHistDeclining ? '↓' : '→'}`);
      if (use4h && state.tf4h) parts.push(`4h${state.tf4h.isHistRising ? '↑' : state.tf4h.isHistDeclining ? '↓' : '→'}`);
      if (use1d && state.tf1d) parts.push(`1d${state.tf1d.isHistRising ? '↑' : state.tf1d.isHistDeclining ? '↓' : '→'}`);
      if (parts.length > 0) macdStatus = ` | MACD: ${parts.join(' ')}`;
    }

    // Build TF status string showing only active TFs
    const tfParts: string[] = [];
    if (use1h) tfParts.push(`1h${tf1hStatus}`);
    if (use4h) tfParts.push(`4h${tf4hStatus}`);
    if (use1d) tfParts.push(`1d${tf1dStatus}`);
    console.log(`🔀 [CONFLUENCE] ${id.slice(-8)} | HA: ${tfParts.join(' ')}${macdStatus}`);

    // Get current price from the closed candle (aligned with check interval)
    const currentPrice = latestClosedCandle.close;
    const position = soldier.position;
    const direction = soldier.direction;

    const pendingReassign = soldier.pendingReassign;
    if (pendingReassign) {
      if (position !== 'flat' && pendingReassign.stage === 'WAITING_EXIT' && Date.now() > pendingReassign.closeTimeoutAt) {
        pendingReassign.stage = 'FAILED';
        pendingReassign.stageStartedAt = Date.now();
        this.setConfluenceReassignStatus(
          soldier,
          `REASSIGN TIMEOUT: Failed to close ${symbol} within 24h. Admin attention required.`,
          pendingReassign.newSymbol
        );
        await this.saveSoldierState(soldier);
        return;
      }

      if (position === 'flat' && pendingReassign.stage === 'WAITING_EXIT') {
        pendingReassign.stage = 'BACKTESTING';
        pendingReassign.stageStartedAt = Date.now();
        this.setConfluenceReassignStatus(
          soldier,
          `RUNNING BACKTEST ON ${pendingReassign.newSymbol}... (this may take 1-2 minutes)`,
          pendingReassign.newSymbol
        );
        await this.saveSoldierState(soldier);
        await this.startConfluenceReassignBacktestAndApply(soldier);
      }

      if (position !== 'flat' && pendingReassign.stage === 'FORCE_CLOSING') {
        this.setConfluenceReassignStatus(
          soldier,
          `CLOSING ${symbol} POSITION... (force close at market)`,
          pendingReassign.newSymbol
        );
        const exitAction = position === 'long' ? 'EXIT_LONG' : 'EXIT_SHORT';
        this.addSignalLogEntry(soldier, {
          timestamp: new Date(latestClosedTimestamp).toISOString(),
          candleTimestamp: latestClosedTimestamp,
          candleClose: currentPrice,
          symbol,
          position: soldier.position,
          fastMA: 0,
          slowMA: 0,
          adxValue: null,
          adxThreshold: null,
          adxStatus: 'N/A',
          atrValue: null,
          slMultiplier: null,
          tpMultiplier: null,
          exitMode: 'CONFLUENCE',
          directionFilter: direction,
          signal: 'None',
          action: exitAction as any,
          reason: 'REASSIGN_FORCE_CLOSE',
          activeStrategy: `Confluence HA${state.smoothingLength}`,
          capitalAllocated: soldier.capital,
          leverage: soldier.leverage,
          positionSize: (soldier.capital * soldier.leverage) / currentPrice,
          signalPrice: currentPrice,
          equityAtSignal: soldier.equity,
          reinvestmentRate: 0,
          orderSubmitted: true,
          orderFilled: false,
          source: soldier.mode === 'live' ? 'LIVE' : 'PAPER',
        } as any);
        await this.executeConfluenceExit(soldier, currentPrice, 'REASSIGN_FORCE_CLOSE');
        if (soldier.position === 'flat') {
          pendingReassign.stage = 'BACKTESTING';
          pendingReassign.stageStartedAt = Date.now();
          await this.saveSoldierState(soldier);
        }
        return;
      }

      if (position === 'flat' && (pendingReassign.stage === 'BACKTESTING' || pendingReassign.stage === 'APPLYING_SETTINGS')) {
        this.setConfluenceReassignStatus(
          soldier,
          `RUNNING BACKTEST ON ${pendingReassign.newSymbol}... (this may take 1-2 minutes)`,
          pendingReassign.newSymbol
        );
        await this.saveSoldierState(soldier);
        await this.startConfluenceReassignBacktestAndApply(soldier);
      }

      if (position !== 'flat' && pendingReassign.stage === 'WAITING_EXIT') {
        this.setConfluenceReassignStatus(
          soldier,
          `CLOSING ${symbol} POSITION... (waiting for exit signal)`,
          pendingReassign.newSymbol
        );
      }
    }

    // Get the last CLOSED candle OHLC for each timeframe (only if TF is used)
    const lastClosed1h = closed1h ? closed1h[closed1h.length - 1] : null;
    const lastClosed4h = closed4h ? closed4h[closed4h.length - 1] : null;
    const lastClosed1d = closed1d ? closed1d[closed1d.length - 1] : null;
    
    // Calculate progress within each HTF bar based on check interval
    const checkMs = checkIntervalMs;
    const nowMs = latestClosedTimestamp;
    const getProgress = (tfMs: number): string => {
      const barsPerHTF = tfMs / checkMs;
      const htfStart = Math.floor(nowMs / tfMs) * tfMs;
      const elapsed = (nowMs - htfStart) / checkMs;
      return `${Math.ceil(elapsed)}/${barsPerHTF}`;
    };
    
    const progress1h = getProgress(60 * 60 * 1000);
    const progress4h = getProgress(4 * 60 * 60 * 1000);
    const progress1d = getProgress(24 * 60 * 60 * 1000);
    
    // Calculate SL/TP values if in position
    let slValue: number | null = null;
    let tpValue: number | null = null;
    if (soldier.position !== 'flat' && soldier.entryPrice) {
      const slTypeRaw = (((state as any).slType as any) || 'atr2x');
      const slType = slTypeRaw === 'fixed' || slTypeRaw === 'atr' ? 'atr2x' : slTypeRaw;
      const tpType = state.tpType || 'none';

      const slMult = slType === 'atr1x' ? 1 : slType === 'atr2x' ? 2 : slType === 'atr3x' ? 3 : 2;
      const baseAtr = (lowestHTFAtr && Number.isFinite(lowestHTFAtr) && lowestHTFAtr > 0)
        ? lowestHTFAtr
        : soldier.entryPrice * 0.02;
      const computedSlPrice = slType === 'none'
        ? null
        : soldier.position === 'long'
          ? soldier.entryPrice - (baseAtr * slMult)
          : soldier.entryPrice + (baseAtr * slMult);

      if (slType === 'none') {
        slValue = null;
      } else if (Number.isFinite(state.lastSlPrice as any) && (state.lastSlPrice as any) > 0) {
        slValue = state.lastSlPrice as any;
      } else {
        slValue = computedSlPrice;
      }

      if (tpType === 'none') {
        tpValue = null;
      } else if (Number.isFinite(state.lastTpPrice as any) && (state.lastTpPrice as any) > 0) {
        tpValue = state.lastTpPrice as any;
      } else if (slValue && Number.isFinite(slValue)) {
        const slDist = Math.abs(soldier.entryPrice - slValue);
        const m = tpType === '2x' ? 2 : tpType === '3x' ? 3 : tpType === '4x' ? 4 : tpType === '5x' ? 5 : 0;
        if (m > 0) {
          tpValue = soldier.position === 'long'
            ? soldier.entryPrice + slDist * m
            : soldier.entryPrice - slDist * m;
        }
      }
    }

    // Helper to create confluence signal log entry matching BackendDecisionPoint structure
    const createConfluenceSignalLog = (action: string, reason: string): SignalLogEntry & { data: any } => ({
      timestamp: new Date(latestClosedTimestamp).toISOString(),
      candleTimestamp: latestClosedTimestamp,
      candleClose: currentPrice,
      symbol,
      position: soldier.position,
      fastMA: 0,
      slowMA: 0,
      adxValue: null,
      adxThreshold: null,
      adxStatus: 'N/A',
      atrValue: null,
      slMultiplier: null,
      tpMultiplier: null,
      exitMode: 'CONFLUENCE',
      directionFilter: direction,
      signal: action.includes('LONG') ? 'Long' : action.includes('SHORT') ? 'Short' : 'None',
      action: action as any,
      reason,
      activeStrategy: `Confluence HA${state.smoothingLength}`,
      capitalAllocated: soldier.capital,
      leverage: soldier.leverage,
      positionSize: (soldier.capital * soldier.leverage) / currentPrice,
      signalPrice: currentPrice,
      equityAtSignal: soldier.equity,
      reinvestmentRate: 0,
      orderSubmitted: action !== 'HOLD',
      orderFilled: action !== 'HOLD',
      source: soldier.mode === 'live' ? 'LIVE' : 'PAPER',
      data: {
        // LTF OHLCV (check interval candle)
        ltfOhlcv: {
          open: latestClosedCandle.open,
          high: latestClosedCandle.high,
          low: latestClosedCandle.low,
          close: latestClosedCandle.close,
          volume: latestClosedCandle.volume || 0
        },
        // Progress within each HTF bar
        progress1h,
        progress4h,
        progress1d,
        // HTF OHLC data
        ohlc1h: lastClosed1h ? { open: lastClosed1h.open, high: lastClosed1h.high, low: lastClosed1h.low, close: lastClosed1h.close } : null,
        ohlc4h: lastClosed4h ? { open: lastClosed4h.open, high: lastClosed4h.high, low: lastClosed4h.low, close: lastClosed4h.close } : null,
        ohlc1d: lastClosed1d ? { open: lastClosed1d.open, high: lastClosed1d.high, low: lastClosed1d.low, close: lastClosed1d.close } : null,
        // HA indicators with open/close/color
        ha1h: state.tf1h ? { 
          open: state.tf1h.haOpen, 
          close: state.tf1h.haClose, 
          color: state.tf1h.isGreen ? '🟢' : state.tf1h.isRed ? '🔴' : '⚪' 
        } : null,
        ha4h: state.tf4h ? { 
          open: state.tf4h.haOpen, 
          close: state.tf4h.haClose, 
          color: state.tf4h.isGreen ? '🟢' : state.tf4h.isRed ? '🔴' : '⚪' 
        } : null,
        ha1d: state.tf1d ? { 
          open: state.tf1d.haOpen, 
          close: state.tf1d.haClose, 
          color: state.tf1d.isGreen ? '🟢' : state.tf1d.isRed ? '🔴' : '⚪' 
        } : null,
        // MACD histogram with value and direction
        useMacdFilter: state.useMacdFilter,
        macd1h: state.tf1h ? { 
          value: state.tf1h.macdHist, 
          direction: state.tf1h.isHistRising ? '↗️' : state.tf1h.isHistDeclining ? '↘️' : '➡️',
          ready: true 
        } : null,
        macd4h: state.tf4h ? { 
          value: state.tf4h.macdHist, 
          direction: state.tf4h.isHistRising ? '↗️' : state.tf4h.isHistDeclining ? '↘️' : '➡️',
          ready: true 
        } : null,
        macd1d: state.tf1d ? { 
          value: state.tf1d.macdHist, 
          direction: state.tf1d.isHistRising ? '↗️' : state.tf1d.isHistDeclining ? '↘️' : '➡️',
          ready: true 
        } : null,
        // Config
        haSmoothing: state.smoothingLength,
        slType: ((((state as any).slType as any) === 'fixed' || ((state as any).slType as any) === 'atr' || !state.slType) ? 'atr2x' : state.slType),
        slValue,
        tpType: state.tpType || 'none',
        tpValue,
        // TF combination flags (from strategy config)
        tfCombination: tfCombo,
        use1h,
        use4h,
        use1d,
        // Decision
        decision: action,
        decisionReason: reason,
        // Actual fill price (populated after entry, differs from signalPrice due to slippage/market movement)
        entryFillPrice: soldier.entryPrice ?? null,
        entryPosition: soldier.position
      }
    });

    // ═══════════════════════════════════════════════════════════════════════════
    // CHECK EXIT CONDITIONS (if in position)
    // Use candle LOW/HIGH for SL/TP checks (not just close) to catch intrabar stops
    // ═══════════════════════════════════════════════════════════════════════════
    const candleLow = latestClosedCandle.low;
    const candleHigh = latestClosedCandle.high;
    
    if (position === 'long') {
      // LONG SL: triggers if candle LOW touches or breaches slPrice
      const slTypeRaw = (((state as any).slType as any) || 'atr2x');
      const slType = slTypeRaw === 'fixed' || slTypeRaw === 'atr' ? 'atr2x' : slTypeRaw;
      const tpType = state.tpType || 'none';
      const slMult = slType === 'atr1x' ? 1 : slType === 'atr2x' ? 2 : slType === 'atr3x' ? 3 : 2;
      const baseAtr = (lowestHTFAtr && Number.isFinite(lowestHTFAtr) && lowestHTFAtr > 0)
        ? lowestHTFAtr
        : (soldier.entryPrice || currentPrice) * 0.02;
      const computedSlPrice = slType === 'none'
        ? null
        : soldier.entryPrice
          ? (soldier.entryPrice - (baseAtr * slMult))
          : null;
      const slPrice = (slType !== 'none' && Number.isFinite(state.lastSlPrice as any) && (state.lastSlPrice as any) > 0)
        ? (state.lastSlPrice as any)
        : (computedSlPrice ?? 0);

      if (slType !== 'none' && soldier.entryPrice && candleLow <= slPrice) {
        console.log(`🛑 [CONFLUENCE] ${id.slice(-8)} SL HIT | Entry: ${soldier.entryPrice} | SL: ${slPrice.toFixed(4)} | Candle Low: ${candleLow}`);
        this.addSignalLogEntry(soldier, createConfluenceSignalLog('EXIT_LONG', 'HARD_SL'));
        await this.executeConfluenceExit(soldier, slPrice, 'HARD_SL');
        return;
      }

      const tpPrice = (tpType !== 'none' && Number.isFinite(state.lastTpPrice as any) && (state.lastTpPrice as any) > 0)
        ? (state.lastTpPrice as any)
        : null;

      if (tpType !== 'none' && tpPrice && candleHigh >= tpPrice) {
        console.log(`🎯 [CONFLUENCE] ${id.slice(-8)} TP HIT | Entry: ${soldier.entryPrice} | TP: ${tpPrice.toFixed(4)} | Candle High: ${candleHigh}`);
        this.addSignalLogEntry(soldier, createConfluenceSignalLog('EXIT_LONG', 'TAKE_PROFIT'));
        await this.executeConfluenceExit(soldier, tpPrice, 'TAKE_PROFIT');
        return;
      }

      // Check confluence exit conditions
      const exitCheck = this.checkConfluenceLongExit(state);
      if (exitCheck.shouldExit) {
        console.log(`🔴 [CONFLUENCE] ${id.slice(-8)} EXIT LONG | Reason: ${exitCheck.reason} | TF: ${exitCheck.triggerTf}`);
        this.addSignalLogEntry(soldier, createConfluenceSignalLog('EXIT_LONG', `${exitCheck.reason} (${exitCheck.triggerTf})`));
        await this.executeConfluenceExit(soldier, currentPrice, exitCheck.reason, exitCheck.triggerTf);
        return;
      }
    } else if (position === 'short') {
      // SHORT SL: triggers if candle HIGH touches or breaches slPrice
      const slTypeRaw = (((state as any).slType as any) || 'atr2x');
      const slType = slTypeRaw === 'fixed' || slTypeRaw === 'atr' ? 'atr2x' : slTypeRaw;
      const tpType = state.tpType || 'none';
      const slMult = slType === 'atr1x' ? 1 : slType === 'atr2x' ? 2 : slType === 'atr3x' ? 3 : 2;
      const baseAtr = (lowestHTFAtr && Number.isFinite(lowestHTFAtr) && lowestHTFAtr > 0)
        ? lowestHTFAtr
        : (soldier.entryPrice || currentPrice) * 0.02;
      const computedSlPrice = slType === 'none'
        ? null
        : soldier.entryPrice
          ? (soldier.entryPrice + (baseAtr * slMult))
          : null;
      const slPrice = (slType !== 'none' && Number.isFinite(state.lastSlPrice as any) && (state.lastSlPrice as any) > 0)
        ? (state.lastSlPrice as any)
        : (computedSlPrice ?? Infinity);

      if (slType !== 'none' && soldier.entryPrice && candleHigh >= slPrice) {
        console.log(`🛑 [CONFLUENCE] ${id.slice(-8)} SL HIT | Entry: ${soldier.entryPrice} | SL: ${slPrice.toFixed(4)} | Candle High: ${candleHigh}`);
        this.addSignalLogEntry(soldier, createConfluenceSignalLog('EXIT_SHORT', 'HARD_SL'));
        await this.executeConfluenceExit(soldier, slPrice, 'HARD_SL');
        return;
      }

      const tpPrice = (tpType !== 'none' && Number.isFinite(state.lastTpPrice as any) && (state.lastTpPrice as any) > 0)
        ? (state.lastTpPrice as any)
        : null;

      if (tpType !== 'none' && tpPrice && candleLow <= tpPrice) {
        console.log(`🎯 [CONFLUENCE] ${id.slice(-8)} TP HIT | Entry: ${soldier.entryPrice} | TP: ${tpPrice.toFixed(4)} | Candle Low: ${candleLow}`);
        this.addSignalLogEntry(soldier, createConfluenceSignalLog('EXIT_SHORT', 'TAKE_PROFIT'));
        await this.executeConfluenceExit(soldier, tpPrice, 'TAKE_PROFIT');
        return;
      }

      // Check confluence exit conditions
      const exitCheck = this.checkConfluenceShortExit(state);
      if (exitCheck.shouldExit) {
        console.log(`🔴 [CONFLUENCE] ${id.slice(-8)} EXIT SHORT | Reason: ${exitCheck.reason} | TF: ${exitCheck.triggerTf}`);
        this.addSignalLogEntry(soldier, createConfluenceSignalLog('EXIT_SHORT', `${exitCheck.reason} (${exitCheck.triggerTf})`));
        await this.executeConfluenceExit(soldier, currentPrice, exitCheck.reason, exitCheck.triggerTf);
        return;
      }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // PERFORMANCE COOLDOWN CHECK: Block new entries during cooldown
    // Existing positions continue normally (exit checks above still run)
    // ═══════════════════════════════════════════════════════════════════════════
    if (position === 'flat') {
      // Check if cooldown just expired — apply recovery (new strategy + Trend Start Guard)
      this.handleCooldownRecovery(soldier);

      // Reset daily trade counter at UTC midnight
      if (state.perfMonitor) {
        const todayUTC = new Date().toISOString().slice(0, 10);
        if (state.perfMonitor.dailyTradeDate !== todayUTC) {
          state.perfMonitor.dailyTradeCount = 0;
          state.perfMonitor.dailyTradeDate = todayUTC;
        }
      }

      // Block new entries if still in cooldown
      if (this.isInPerformanceCooldown(soldier)) {
        const pm = state.perfMonitor!;
        const remainMs = pm.cooldownUntil! - Date.now();
        const remainMin = Math.ceil(remainMs / 60000);
        const logEntry = createConfluenceSignalLog('HOLD', `PERF COOLDOWN: ${pm.cooldownTriggerRule} — ${remainMin}m remaining`);
        this.addSignalLogEntry(soldier, logEntry);
        await this.saveSoldierState(soldier);
        return;
      }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // CHECK ENTRY CONDITIONS (if flat) - WITH TREND START GUARD
    // Trend Start Guard: Wait for first reversal before entering trades
    // This prevents entering mid-trend when soldier is deployed or assigned new coin
    // ═══════════════════════════════════════════════════════════════════════════
    let action = 'HOLD';
    let reason = 'Waiting for confluence';
    
    // ─────────────────────────────────────────────────────────────────────────────
    // TREND START GUARD: Detect coin reassignment and reset reversal tracking
    // ─────────────────────────────────────────────────────────────────────────────
    if (!state.lastTrackedSymbol) {
      state.lastTrackedSymbol = symbol;
    } else if (state.lastTrackedSymbol !== symbol) {
      // Symbol changed (new deployment or coin reassignment) - reset reversal tracking
      console.log(`🔄 [TREND START] ${id.slice(-8)} | Symbol change detected: ${state.lastTrackedSymbol || 'none'} → ${symbol} | Resetting reversal tracking`);
      state.hasSeenFirstReversal = false;
      state.guardActivatedAt = Date.now();
      state.lastTrackedSymbol = symbol;
      state.prevHAColors = undefined;
      state.prevMACDDirections = undefined;
    }
    
    // ─────────────────────────────────────────────────────────────────────────────
    // TREND START GUARD: Get current HA colors and MACD directions for all TFs
    // ─────────────────────────────────────────────────────────────────────────────
    const getCurrentHAColor = (tfState: ConfluenceTFState | null | undefined): 'green' | 'red' | 'neutral' => {
      if (!tfState) return 'neutral';
      if (tfState.isGreen) return 'green';
      if (tfState.isRed) return 'red';
      return 'neutral';
    };
    
    const getCurrentMACDDirection = (tfState: ConfluenceTFState | null | undefined): 'rising' | 'declining' | 'neutral' => {
      if (!tfState) return 'neutral';
      if (tfState.isHistRising) return 'rising';
      if (tfState.isHistDeclining) return 'declining';
      return 'neutral';
    };
    
    const currentHAColors = {
      tf1h: getCurrentHAColor(state.tf1h),
      tf4h: getCurrentHAColor(state.tf4h),
      tf1d: getCurrentHAColor(state.tf1d),
    };
    
    const currentMACDDirections = {
      tf1h: getCurrentMACDDirection(state.tf1h),
      tf4h: getCurrentMACDDirection(state.tf4h),
      tf1d: getCurrentMACDDirection(state.tf1d),
    };
    
    // ─────────────────────────────────────────────────────────────────────────────
    // TREND START GUARD: Detect reversal (respects backtest config: HA only vs HA+MACD)
    // ─────────────────────────────────────────────────────────────────────────────
    if (!state.hasSeenFirstReversal && state.prevHAColors) {
      // Check for reversal on active TFs
      const use1h = state.use1h ?? true;
      const use4h = state.use4h ?? true;
      const use1d = state.use1d ?? true;
      const useMacd = state.useMacdFilter ?? true;
      
      // Detect HA color change on ANY active TF (green↔red)
      let haReversalDetected = false;
      let reversalTf = '';
      
      if (use1h && state.prevHAColors.tf1h && currentHAColors.tf1h !== 'neutral' && 
          state.prevHAColors.tf1h !== 'neutral' && state.prevHAColors.tf1h !== currentHAColors.tf1h) {
        haReversalDetected = true;
        reversalTf = '1h';
      }
      if (!haReversalDetected && use4h && state.prevHAColors.tf4h && currentHAColors.tf4h !== 'neutral' && 
          state.prevHAColors.tf4h !== 'neutral' && state.prevHAColors.tf4h !== currentHAColors.tf4h) {
        haReversalDetected = true;
        reversalTf = '4h';
      }
      if (!haReversalDetected && use1d && state.prevHAColors.tf1d && currentHAColors.tf1d !== 'neutral' && 
          state.prevHAColors.tf1d !== 'neutral' && state.prevHAColors.tf1d !== currentHAColors.tf1d) {
        haReversalDetected = true;
        reversalTf = '1d';
      }
      
      // If MACD filter is enabled, also require MACD direction change
      let macdReversalDetected = !useMacd; // Auto-pass if MACD not used
      if (useMacd && state.prevMACDDirections) {
        if (use1h && state.prevMACDDirections.tf1h && currentMACDDirections.tf1h !== 'neutral' &&
            state.prevMACDDirections.tf1h !== 'neutral' && state.prevMACDDirections.tf1h !== currentMACDDirections.tf1h) {
          macdReversalDetected = true;
        }
        if (!macdReversalDetected && use4h && state.prevMACDDirections.tf4h && currentMACDDirections.tf4h !== 'neutral' &&
            state.prevMACDDirections.tf4h !== 'neutral' && state.prevMACDDirections.tf4h !== currentMACDDirections.tf4h) {
          macdReversalDetected = true;
        }
        if (!macdReversalDetected && use1d && state.prevMACDDirections.tf1d && currentMACDDirections.tf1d !== 'neutral' &&
            state.prevMACDDirections.tf1d !== 'neutral' && state.prevMACDDirections.tf1d !== currentMACDDirections.tf1d) {
          macdReversalDetected = true;
        }
      }
      
      // First reversal detected when: HA reversed AND (MACD reversed OR MACD not used)
      if (haReversalDetected && macdReversalDetected) {
        state.hasSeenFirstReversal = true;
        console.log(`✅ [TREND START] ${id.slice(-8)} | First reversal detected on ${reversalTf} | Now ready to trade`);
      }
    }
    
    // Update previous state for next iteration
    state.prevHAColors = { ...currentHAColors };
    state.prevMACDDirections = { ...currentMACDDirections };
    
    // ─────────────────────────────────────────────────────────────────────────────
    // ENTRY LOGIC: Only enter if we've seen first reversal (or are in a trade)
    // ENHANCED: Allow early entry via limit order if price is near recent backtest signal
    // ─────────────────────────────────────────────────────────────────────────────
    if (position === 'flat') {
      if (pendingReassign && (pendingReassign.stage === 'WAITING_EXIT' || pendingReassign.stage === 'BACKTESTING' || pendingReassign.stage === 'APPLYING_SETTINGS')) {
        action = 'HOLD';
        reason = pendingReassign.stage === 'WAITING_EXIT'
          ? `CLOSING ${symbol} POSITION... (waiting for exit signal)`
          : `RUNNING BACKTEST ON ${pendingReassign.newSymbol}...`;
      }
      // Check if waiting for first reversal - WITH 48H AUTO-UNLOCK AND EARLY ENTRY CHECK
      else if (!state.hasSeenFirstReversal) {
        // Backward compat: if guard active but no activation timestamp, set it now
        if (!state.guardActivatedAt) {
          state.guardActivatedAt = Date.now();
        }
        // ═══════════════════════════════════════════════════════════════════════
        // 48H AUTO-UNLOCK: If guard has been active for 48+ hours, auto-unlock
        // ═══════════════════════════════════════════════════════════════════════
        const GUARD_MAX_DURATION_MS = 48 * 60 * 60 * 1000;
        if ((Date.now() - state.guardActivatedAt) >= GUARD_MAX_DURATION_MS) {
          state.hasSeenFirstReversal = true;
          console.log(`🔓 [TREND START] ${id.slice(-8)} | Guard auto-unlocked after 48h — now ready to trade`);
          if (pendingReassign && pendingReassign.stage === 'WAITING_TREND_START') {
            pendingReassign.stage = 'READY';
            this.setConfluenceReassignStatus(soldier, `Guard auto-unlocked after 48h on ${symbol}`, symbol);
          }
        } else {
          // ═══════════════════════════════════════════════════════════════════════
          // EARLY ENTRY CHECK: Before waiting for reversal, check if current price
          // is near a recent backtest entry signal (asymmetric: unlimited downside, +1.5% upside)
          // ═══════════════════════════════════════════════════════════════════════
          
          // Determine current TF alignment direction (if any)
          let currentAlignmentDirection: 'long' | 'short' | null = null;
          if (this.checkConfluenceLongEntry(state)) {
            currentAlignmentDirection = 'long';
          } else if (this.checkConfluenceShortEntry(state)) {
            currentAlignmentDirection = 'short';
          }
          
          // Check for matching backtest signal
          const matchingSignal = this.checkBacktestSignalProximity(soldier, currentPrice, currentAlignmentDirection);
          
          if (matchingSignal && currentAlignmentDirection && !soldier.pendingLimitOrder) {
            // Found a matching backtest signal AND current TFs are aligned in same direction
            // Place limit order at historical signal price for early entry
            console.log(`🎯 [EARLY ENTRY] ${id.slice(-8)} | Bypassing Trend Start Guard - price near backtest signal`);
            console.log(`   → Backtest signal: ${matchingSignal.direction.toUpperCase()} @ $${matchingSignal.price.toFixed(6)}`);
            console.log(`   → Current price: $${currentPrice.toFixed(6)} | TF alignment: ${currentAlignmentDirection.toUpperCase()}`);
            
            const orderPlaced = await this.placeEarlyEntryLimitOrder(soldier, matchingSignal, currentPrice);
            if (orderPlaced) {
              action = `EARLY_ENTRY_LIMIT_${matchingSignal.direction.toUpperCase()}`;
              reason = `Limit order @ $${matchingSignal.price.toFixed(6)} (backtest signal match)`;
              // Mark as having seen reversal since we're placing an entry order
              state.hasSeenFirstReversal = true;
            } else {
              action = 'HOLD';
              reason = 'WAITING FOR TREND START (early entry failed)';
            }
          } else if (soldier.pendingLimitOrder) {
            // Already have a pending limit order from early entry
            action = 'HOLD';
            reason = `PENDING LIMIT ORDER: ${soldier.pendingLimitOrder.direction.toUpperCase()} @ $${soldier.pendingLimitOrder.price.toFixed(6)}`;
          } else {
            // No matching backtest signal or TFs not aligned - wait for normal reversal
            action = 'HOLD';
            if (pendingReassign && pendingReassign.stage === 'WAITING_TREND_START') {
              reason = `WAITING FOR TREND START ON ${symbol}`;
              this.setConfluenceReassignStatus(soldier, `WAITING FOR TREND START ON ${symbol}`, symbol);
              if (!pendingReassign.noReversalAlerted && Date.now() > pendingReassign.noReversalAlertAt) {
                pendingReassign.noReversalAlerted = true;
                console.warn(`⚠️ [CONFLUENCE REASSIGN] ${id.slice(-8)} | No reversal detected after 48h on ${symbol}`);
                this.setConfluenceReassignStatus(soldier, `ALERT: No reversal detected after 48h on ${symbol}`, symbol);
              }
            } else {
              reason = 'WAITING FOR TREND START';
            }
            console.log(`⏳ [TREND START] ${id.slice(-8)} | Waiting for first reversal before trading | HA: 1h=${currentHAColors.tf1h} 4h=${currentHAColors.tf4h} 1d=${currentHAColors.tf1d}`);
          }
        }
      }
      // Check LONG entry (after first reversal)
      else if ((direction === 'long' || direction === 'both') && this.checkConfluenceLongEntry(state)) {
        console.log(`🟢 [CONFLUENCE] ${id.slice(-8)} ENTRY LONG | All TFs aligned GREEN`);
        const entryOk = await this.executeConfluenceEntry(soldier, 'long', currentPrice);
        if (entryOk) {
          action = 'ENTRY_LONG';
          reason = 'All TFs aligned GREEN';
        } else {
          action = 'HOLD';
          reason = 'ENTRY LONG FAILED (order rejected or price sanity block)';
          console.warn(`⚠️ [CONFLUENCE] ${id.slice(-8)} | ENTRY LONG signal detected but execution failed — soldier stays flat`);
        }
      }
      // Check SHORT entry (after first reversal)
      else if ((direction === 'short' || direction === 'both') && this.checkConfluenceShortEntry(state)) {
        console.log(`🔴 [CONFLUENCE] ${id.slice(-8)} ENTRY SHORT | All TFs aligned RED`);
        const entryOk = await this.executeConfluenceEntry(soldier, 'short', currentPrice);
        if (entryOk) {
          action = 'ENTRY_SHORT';
          reason = 'All TFs aligned RED';
        } else {
          action = 'HOLD';
          reason = 'ENTRY SHORT FAILED (order rejected or price sanity block)';
          console.warn(`⚠️ [CONFLUENCE] ${id.slice(-8)} | ENTRY SHORT signal detected but execution failed — soldier stays flat`);
        }
      }
      // No entry triggered - build detailed per-TF blocking reasons
      else if (state.hasSeenFirstReversal) {
        action = 'HOLD';
        const blockers: string[] = [];
        const useMacd = state.useMacdFilter ?? true;
        
        // Check each active TF for blocking conditions
        if (use1h && state.tf1h) {
          const haColor = state.tf1h.isGreen ? 'GREEN' : state.tf1h.isRed ? 'RED' : 'NEUTRAL';
          const macdDir = state.tf1h.isHistRising ? 'RISING' : state.tf1h.isHistDeclining ? 'DECLINING' : 'FLAT';
          const haBlocks = (direction === 'long' || direction === 'both') ? !state.tf1h.isGreen : false;
          const haBlocksShort = (direction === 'short' || direction === 'both') ? !state.tf1h.isRed : false;
          const macdBlocksLong = useMacd && (direction === 'long' || direction === 'both') && !state.tf1h.isHistRising;
          const macdBlocksShort = useMacd && (direction === 'short' || direction === 'both') && !state.tf1h.isHistDeclining;
          if (haBlocks || haBlocksShort || macdBlocksLong || macdBlocksShort) {
            blockers.push(`1h: HA=${haColor}${useMacd ? ` MACD=${macdDir}` : ''}`);
          }
        }
        if (use4h && state.tf4h) {
          const haColor = state.tf4h.isGreen ? 'GREEN' : state.tf4h.isRed ? 'RED' : 'NEUTRAL';
          const macdDir = state.tf4h.isHistRising ? 'RISING' : state.tf4h.isHistDeclining ? 'DECLINING' : 'FLAT';
          const haBlocks = (direction === 'long' || direction === 'both') ? !state.tf4h.isGreen : false;
          const haBlocksShort = (direction === 'short' || direction === 'both') ? !state.tf4h.isRed : false;
          const macdBlocksLong = useMacd && (direction === 'long' || direction === 'both') && !state.tf4h.isHistRising;
          const macdBlocksShort = useMacd && (direction === 'short' || direction === 'both') && !state.tf4h.isHistDeclining;
          if (haBlocks || haBlocksShort || macdBlocksLong || macdBlocksShort) {
            blockers.push(`4h: HA=${haColor}${useMacd ? ` MACD=${macdDir}` : ''}`);
          }
        }
        if (use1d && state.tf1d) {
          const haColor = state.tf1d.isGreen ? 'GREEN' : state.tf1d.isRed ? 'RED' : 'NEUTRAL';
          const macdDir = state.tf1d.isHistRising ? 'RISING' : state.tf1d.isHistDeclining ? 'DECLINING' : 'FLAT';
          const haBlocks = (direction === 'long' || direction === 'both') ? !state.tf1d.isGreen : false;
          const haBlocksShort = (direction === 'short' || direction === 'both') ? !state.tf1d.isRed : false;
          const macdBlocksLong = useMacd && (direction === 'long' || direction === 'both') && !state.tf1d.isHistRising;
          const macdBlocksShort = useMacd && (direction === 'short' || direction === 'both') && !state.tf1d.isHistDeclining;
          if (haBlocks || haBlocksShort || macdBlocksLong || macdBlocksShort) {
            blockers.push(`1d: HA=${haColor}${useMacd ? ` MACD=${macdDir}` : ''}`);
          }
        }
        
        reason = blockers.length > 0
          ? `No confluence — blocked by: ${blockers.join(' | ')}`
          : 'Waiting for confluence alignment';
      }
    }

    // Log signal with TF state data for UI display (use helper function)
    this.addSignalLogEntry(soldier, createConfluenceSignalLog(action, reason));

    if (pendingReassign && pendingReassign.stage === 'WAITING_TREND_START' && state.hasSeenFirstReversal) {
      pendingReassign.stage = 'READY';
      pendingReassign.stageStartedAt = Date.now();
      this.setConfluenceReassignStatus(soldier, `READY TO TRADE ${symbol}`, symbol);
      soldier.pendingReassign = undefined;
    }

    // Save updated state
    await this.saveSoldierState(soldier);
  }

  /**
   * Calculate Confluence TF state from candles
   * Uses the LAST candle (forming/live) for real-time evaluation
   */
  private calculateConfluenceTFState(candles: OHLCV[], config: ConfluenceState): ConfluenceTFState {
    const ha = calculateSmoothedHA(candles, config.smoothingLength);
    const closes = candles.map(c => c.close);
    const macd = calculateMACD(closes, config.macdFast, config.macdSlow, config.macdSignal);

    const lastIdx = candles.length - 1;
    const prevIdx = candles.length - 2;

    const haOpen = ha.haOpen[lastIdx];
    const haClose = ha.haClose[lastIdx];
    const currentHist = macd.histogram[lastIdx];
    const prevHist = macd.histogram[prevIdx];

    return {
      haOpen,
      haClose,
      isGreen: haClose > haOpen,
      isRed: haClose < haOpen,
      macdHist: isNaN(currentHist) ? 0 : currentHist,
      prevClosedMacdHist: isNaN(prevHist) ? 0 : prevHist,
      isHistRising: !isNaN(currentHist) && !isNaN(prevHist) && currentHist > prevHist,
      isHistDeclining: !isNaN(currentHist) && !isNaN(prevHist) && currentHist < prevHist,
      lastUpdated: Date.now()
    };
  }

  /**
   * Check if configured TFs are aligned for LONG entry
   * Respects tfCombination - only checks active TFs (matches backtest engine)
   */
  private checkConfluenceLongEntry(state: ConfluenceState): boolean {
    const use1h = state.use1h ?? true;
    const use4h = state.use4h ?? true;
    const use1d = state.use1d ?? true;
    
    // For each TF: if not used, auto-pass. If used, must be GREEN.
    const is1hGreen = !use1h || (state.tf1h?.isGreen === true);
    const is4hGreen = !use4h || (state.tf4h?.isGreen === true);
    const is1dGreen = !use1d || (state.tf1d?.isGreen === true);
    
    if (!is1hGreen || !is4hGreen || !is1dGreen) return false;

    // If MACD filter enabled, check only active TFs
    if (state.useMacdFilter) {
      const macd1hOk = !use1h || (state.tf1h?.isHistRising === true);
      const macd4hOk = !use4h || (state.tf4h?.isHistRising === true);
      const macd1dOk = !use1d || (state.tf1d?.isHistRising === true);
      if (!macd1hOk || !macd4hOk || !macd1dOk) return false;
    }

    return true;
  }

  /**
   * Check if configured TFs are aligned for SHORT entry
   * Respects tfCombination - only checks active TFs (matches backtest engine)
   */
  private checkConfluenceShortEntry(state: ConfluenceState): boolean {
    const use1h = state.use1h ?? true;
    const use4h = state.use4h ?? true;
    const use1d = state.use1d ?? true;
    
    // For each TF: if not used, auto-pass. If used, must be RED.
    const is1hRed = !use1h || (state.tf1h?.isRed === true);
    const is4hRed = !use4h || (state.tf4h?.isRed === true);
    const is1dRed = !use1d || (state.tf1d?.isRed === true);
    
    if (!is1hRed || !is4hRed || !is1dRed) return false;

    // If MACD filter enabled, check only active TFs
    if (state.useMacdFilter) {
      const macd1hOk = !use1h || (state.tf1h?.isHistDeclining === true);
      const macd4hOk = !use4h || (state.tf4h?.isHistDeclining === true);
      const macd1dOk = !use1d || (state.tf1d?.isHistDeclining === true);
      if (!macd1hOk || !macd4hOk || !macd1dOk) return false;
    }

    return true;
  }

  /**
   * Check exit conditions for LONG position
   * Exit on LOWEST active timeframe reversal (respects tfCombination - matches backtest)
   * 
   * LONG EXIT LOGIC:
   * - HA_REVERSAL: Exit when HA turns RED (bearish reversal)
   * - MACD_DECLINE: Exit when MACD histogram is DECLINING (momentum weakening)
   *   e.g., histogram goes from +0.5 to +0.3 = declining = exit long
   */
  private checkConfluenceLongExit(state: ConfluenceState): { shouldExit: boolean; reason: string; triggerTf: string } {
    const use1h = state.use1h ?? true;
    const use4h = state.use4h ?? true;
    const use1d = state.use1d ?? true;
    
    // Check lowest active TF first (1h > 4h > 1d priority)
    // Exit LONG when HA turns RED (bearish)
    if (use1h && state.tf1h?.isRed) return { shouldExit: true, reason: 'HA_REVERSAL', triggerTf: '1h' };
    if (use4h && !use1h && state.tf4h?.isRed) return { shouldExit: true, reason: 'HA_REVERSAL', triggerTf: '4h' };
    if (use1d && !use1h && !use4h && state.tf1d?.isRed) return { shouldExit: true, reason: 'HA_REVERSAL', triggerTf: '1d' };

    // If MACD filter enabled, exit LONG when histogram is DECLINING (bullish momentum weakening)
    // Declining means: currentHist < prevHist (e.g., +0.5 -> +0.3, or -0.1 -> -0.3)
    if (state.useMacdFilter) {
      if (use1h && state.tf1h?.isHistDeclining) return { shouldExit: true, reason: 'MACD_DECLINE', triggerTf: '1h' };
      if (use4h && !use1h && state.tf4h?.isHistDeclining) return { shouldExit: true, reason: 'MACD_DECLINE', triggerTf: '4h' };
      if (use1d && !use1h && !use4h && state.tf1d?.isHistDeclining) return { shouldExit: true, reason: 'MACD_DECLINE', triggerTf: '1d' };
    }

    return { shouldExit: false, reason: '', triggerTf: '' };
  }

  /**
   * Check exit conditions for SHORT position
   * Exit on LOWEST active timeframe reversal (respects tfCombination - matches backtest)
   * 
   * SHORT EXIT LOGIC:
   * - HA_REVERSAL: Exit when HA turns GREEN (bullish reversal)
   * - MACD_RISE: Exit when MACD histogram is RISING (bearish momentum weakening)
   *   e.g., histogram goes from -0.5 to -0.3 = rising (less negative) = exit short
   *   This is positive divergence - bearish momentum weakening
   * 
   * IMPORTANT: Do NOT exit short when histogram becomes MORE negative (e.g., -0.41 -> -0.43)
   * That means bearish momentum is INCREASING, which is GOOD for shorts!
   */
  private checkConfluenceShortExit(state: ConfluenceState): { shouldExit: boolean; reason: string; triggerTf: string } {
    const use1h = state.use1h ?? true;
    const use4h = state.use4h ?? true;
    const use1d = state.use1d ?? true;
    
    // Check lowest active TF first (1h > 4h > 1d priority)
    // Exit SHORT when HA turns GREEN (bullish)
    if (use1h && state.tf1h?.isGreen) return { shouldExit: true, reason: 'HA_REVERSAL', triggerTf: '1h' };
    if (use4h && !use1h && state.tf4h?.isGreen) return { shouldExit: true, reason: 'HA_REVERSAL', triggerTf: '4h' };
    if (use1d && !use1h && !use4h && state.tf1d?.isGreen) return { shouldExit: true, reason: 'HA_REVERSAL', triggerTf: '1d' };

    // If MACD filter enabled, exit SHORT when histogram is RISING (bearish momentum weakening)
    // Rising means: currentHist > prevHist (e.g., -0.5 -> -0.3 = less negative = rising)
    // This indicates positive divergence / weakening bearish momentum
    if (state.useMacdFilter) {
      if (use1h && state.tf1h?.isHistRising) return { shouldExit: true, reason: 'MACD_RISE', triggerTf: '1h' };
      if (use4h && !use1h && state.tf4h?.isHistRising) return { shouldExit: true, reason: 'MACD_RISE', triggerTf: '4h' };
      if (use1d && !use1h && !use4h && state.tf1d?.isHistRising) return { shouldExit: true, reason: 'MACD_RISE', triggerTf: '1d' };
    }

    return { shouldExit: false, reason: '', triggerTf: '' };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PRICE SANITY & ENTRY/EXIT METHODS
  // ═══════════════════════════════════════════════════════════════════════════

  private async verifyPriceSanityOrBlock(
    soldier: SoldierConfig,
    candidatePrice: number,
    context: string,
    historicalTimestamp?: number
  ): Promise<boolean> {
    if (!Number.isFinite(candidatePrice) || candidatePrice <= 0) {
      console.error(`❌ [PRICE SANITY] ${soldier.id.slice(-8)} | ${soldier.symbol} | ${context} | Invalid candidate price: ${candidatePrice}`);
      return false;
    }

    // SIMULATION MODE: Skip live ticker check during historical gap recovery
    // During simulations, we replay historical data where candidate prices are from
    // past candles, but live ticker reflects current market price, causing false positives.
    // If historicalTimestamp is provided and is >1 hour old, this is historical replay.
    if (historicalTimestamp) {
      const ageMs = Date.now() - historicalTimestamp;
      const ONE_HOUR_MS = 60 * 60 * 1000;
      if (ageMs > ONE_HOUR_MS) {
        // Historical simulation - skip live ticker validation
        if (soldier.totalTrades === 0) {
          console.log(
            `🧾 [SIMULATION MODE] ${soldier.id.slice(-8)} | ${soldier.symbol} | ${context} | ` +
            `Historical replay detected (age=${(ageMs / (24 * 60 * 60 * 1000)).toFixed(1)}d) - skipping live ticker check | ` +
            `price=${candidatePrice}`
          );
        }
        return true;
      }
    }

    const marketType = soldier.marketType || 'Futures USD-M';
    const isSpotMarket = marketType === 'Spot USDT' || marketType === 'Spot USDC';
    const exchangeClient = isSpotMarket ? this.spotExchange : this.exchange;

    let refPrice: number | null = null;
    try {
      const ccxtSymbol = this.formatCcxtSymbol(soldier.symbol, marketType);
      const ticker = await exchangeClient.fetchTicker(ccxtSymbol);
      const last = (ticker as any)?.last;
      if (Number.isFinite(last) && last > 0) {
        refPrice = last;
      }
    } catch (err: any) {
      console.warn(`⚠️ [PRICE SANITY] ${soldier.id.slice(-8)} | ${soldier.symbol} | ${context} | Ticker fetch failed: ${err.message}`);
    }

    if (!refPrice) {
      return true;
    }

    const ratio = candidatePrice / refPrice;
    if (soldier.totalTrades === 0) {
      console.log(
        `🧾 [FIRST TRADE AUDIT] ${soldier.id.slice(-8)} | ${soldier.symbol} | ${context} | candidate=${candidatePrice} ticker=${refPrice} ratio=${ratio.toFixed(4)} marketType=${soldier.marketType || 'Futures USD-M'} mode=${soldier.mode}`
      );
    }
    // Block if price deviates more than 20% from market (prevents wrong-symbol price bugs)
    const MAX_DEVIATION = 0.20; // 20%
    if (ratio > (1 + MAX_DEVIATION) || ratio < (1 - MAX_DEVIATION)) {
      console.error(`❌ [PRICE SANITY] ${soldier.id.slice(-8)} | ${soldier.symbol} | ${context} | BLOCKED: candidate=${candidatePrice} vs ticker=${refPrice} (ratio=${ratio.toFixed(4)}, deviation=${((ratio - 1) * 100).toFixed(1)}%, max allowed=±${MAX_DEVIATION * 100}%)`);
      return false;
    }

    return true;
  }

  /**
   * Execute Confluence entry
   */
  private async executeConfluenceEntry(
    soldier: SoldierConfig,
    direction: 'long' | 'short',
    price: number,
    eventTimestamp?: number
  ): Promise<boolean> {
    const { id, symbol, mode, capital, leverage, marketType = 'Futures USD-M' } = soldier;
    const isSpotMarket = marketType === 'Spot USDT' || marketType === 'Spot USDC';
    const effectiveLeverage = isSpotMarket ? 1 : leverage;

    const ok = await this.verifyPriceSanityOrBlock(soldier, price, 'CONFLUENCE_ENTRY', eventTimestamp);
    if (!ok) {
      console.error(`❌ [CONFLUENCE] ${id.slice(-8)} | ${direction.toUpperCase()} ENTRY BLOCKED | Price sanity check failed | candidate=${price}`);
      return false;
    }

    // Cancel any pending early-entry limit order to prevent stale fills
    if (soldier.pendingLimitOrder) {
      console.log(`🗑️ [CONFLUENCE] ${id.slice(-8)} | Cancelling pending limit order — regular entry taking over`);
      await this.cancelLimitOrder(soldier, 'Regular confluence entry supersedes limit order');
    }

    // Universal trade state guard: close any orphaned open trade before opening a new one
    this.closeExistingOpenTrade(soldier);

    // Calculate position size
    const positionValue = capital * effectiveLeverage;
    const positionSize = positionValue / price;

    console.log(`🚀 [CONFLUENCE] ${id.slice(-8)} | ${direction.toUpperCase()} ENTRY | Price: ${price} | Size: ${positionSize.toFixed(4)}`);

    if (mode === 'live') {
      try {
        const ccxtSymbol = this.formatCcxtSymbol(symbol, marketType);
        const exchangeClient = isSpotMarket ? this.spotExchange : this.exchange;
        
        const order = await exchangeClient.createMarketOrder(
          ccxtSymbol,
          direction === 'long' ? 'buy' : 'sell',
          positionSize
        );

        console.log(`✅ [CONFLUENCE] ${id.slice(-8)} | LIVE ${direction.toUpperCase()} FILLED | Order ID: ${order.id}`);

        // ═══════════════════════════════════════════════════════════════════
        // TRADE VERIFICATION: Get actual fill price from Binance
        // ═══════════════════════════════════════════════════════════════════
        let actualEntryPrice = price;  // Default to signal price
        if (soldier.confluenceState) {
          try {
            // Small delay to ensure order is fully processed
            await new Promise(resolve => setTimeout(resolve, 500));
            
            const fillInfo = await this.getActualFillPrice(exchangeClient, order.id, ccxtSymbol);
            if (fillInfo && fillInfo.avgPrice > 0) {
              actualEntryPrice = fillInfo.avgPrice;
              soldier.confluenceState.actualEntryFillPrice = fillInfo.avgPrice;
              soldier.confluenceState.actualEntryFillTime = Date.now();
              
              const slippagePct = ((actualEntryPrice - price) / price) * 100;
              console.log(`📊 [FILL-VERIFY] ${id.slice(-8)} | Actual fill: ${actualEntryPrice.toFixed(4)} | Signal: ${price.toFixed(4)} | Slippage: ${slippagePct.toFixed(3)}%`);
            } else {
              console.warn(`⚠️ [FILL-VERIFY] ${id.slice(-8)} | Could not verify fill price, using signal price`);
            }
          } catch (fillErr: any) {
            console.warn(`⚠️ [FILL-VERIFY] ${id.slice(-8)} | Fill verification failed: ${fillErr.message}`);
          }
        }
        
        // Place protective SL/TP orders (Futures only)
        if (!isSpotMarket && soldier.confluenceState) {
          const state = soldier.confluenceState;
          const slTypeRaw = (((state as any).slType as any) || 'atr2x');
          const slType = slTypeRaw === 'fixed' || slTypeRaw === 'atr' ? 'atr2x' : slTypeRaw;
          const tpType = state.tpType || 'none';

          // Clear any previous tracking before placing new protective orders
          state.pendingSlOrderId = undefined;
          state.lastSlPrice = undefined;
          state.pendingTpOrderId = undefined;
          state.lastTpPrice = undefined;

          // ATR SOURCE: Use LOWEST ACTIVE HTF candles (matches LAF backtest engine)
          const tfCombo = state.tfCombination || '1h+4h+1d';
          const entryUse1h = tfCombo.includes('1h');
          const entryUse4h = tfCombo.includes('4h');
          const entryUse1d = tfCombo.includes('1d');
          const entryAtrTf = entryUse1h ? '1h' : entryUse4h ? '4h' : entryUse1d ? '1d' : (state.checkIntervalTf || '1h');

          let atr: number | null = null;
          if (slType !== 'none') {
            try {
              const atrResult = await this.fetchCandlesWithFallback(symbol, entryAtrTf, 50, marketType);
              const atrCandles = atrResult.candles?.length ? atrResult.candles.slice(0, -1) : [];
              atr = this.calculateATR(atrCandles, 14);
            } catch (err: any) {
              console.warn(`⚠️ [CONFLUENCE] ${id.slice(-8)} | ATR fetch/calc failed (${entryAtrTf}): ${err.message}`);
              atr = null;
            }
          }

          const slMult = slType === 'atr1x' ? 1 : slType === 'atr2x' ? 2 : slType === 'atr3x' ? 3 : 2;
          const baseAtr = (atr && Number.isFinite(atr) && atr > 0) ? atr : actualEntryPrice * 0.02;
          const slDist = slType === 'none' ? 0 : baseAtr * slMult;

          // Use ACTUAL fill price for SL/TP calculation, not signal price
          const slPrice = slType === 'none'
            ? null
            : direction === 'long'
              ? actualEntryPrice - slDist
              : actualEntryPrice + slDist;

          let tpPrice: number | null = null;
          if (tpType !== 'none') {
            const m = tpType === '2x' ? 2 : tpType === '3x' ? 3 : tpType === '4x' ? 4 : tpType === '5x' ? 5 : 0;
            if (m > 0) {
              const tpDist = slDist * m;
              tpPrice = direction === 'long' ? actualEntryPrice + tpDist : actualEntryPrice - tpDist;
            }
          }

          // ═══════════════════════════════════════════════════════════════════
          // SMART SL ORDER PLACEMENT with aggressive retry and emergency exit
          // ═══════════════════════════════════════════════════════════════════
          if (slType !== 'none' && slPrice && Number.isFinite(slPrice) && slPrice > 0) {
            // Use smart SL placement with retry loop (non-blocking)
            this.placeSlOrderWithRetry(
              soldier,
              exchangeClient,
              ccxtSymbol,
              slPrice,
              positionSize,
              direction,
              slType
            );
          }

          // TP order (keep simple placement - TP failure is less critical)
          if (tpType !== 'none' && tpPrice && Number.isFinite(tpPrice) && tpPrice > 0) {
            try {
              const tpSide = direction === 'long' ? 'sell' : 'buy';
              const tpOrder = await exchangeClient.createOrder(
                ccxtSymbol,
                'TAKE_PROFIT_MARKET',
                tpSide,
                positionSize,
                undefined,
                { stopPrice: tpPrice, reduceOnly: true }
              );
              state.pendingTpOrderId = String((tpOrder as any).id);
              state.lastTpPrice = tpPrice;
              console.log(`🎯 [CONFLUENCE] ${id.slice(-8)} | TP ${tpType} TAKE_PROFIT_MARKET @ ${tpPrice.toFixed(4)} | Order ID: ${(tpOrder as any).id}`);
            } catch (tpError: any) {
              console.error(`⚠️ [CONFLUENCE] ${id.slice(-8)} | Failed to place TAKE_PROFIT_MARKET: ${tpError.message}`);
            }
          }
        }

        // Use actual fill price for soldier entry tracking
        soldier.entryPrice = actualEntryPrice;
        
      } catch (error: any) {
        console.error(`❌ [CONFLUENCE] ${id.slice(-8)} | LIVE ORDER FAILED: ${error.message}`);
        return false;
      }
    } else {
      // PAPER MODE: Simulate slippage (1-5 bps) for realistic results
      const { fillPrice: paperFillPrice, slippagePercent: paperSlippage } = this.simulateSlippage(price, direction, true);
      soldier.entryPrice = paperFillPrice;
      console.log(`📝 [CONFLUENCE] ${id.slice(-8)} | PAPER ${direction.toUpperCase()} | Price: ${paperFillPrice.toFixed(4)} (signal: ${price.toFixed(4)}, slip: ${paperSlippage.toFixed(3)}%)`);
    }

    // Update soldier state
    soldier.position = direction;
    // For LIVE mode, entryPrice is already set to actualEntryPrice above
    // For PAPER mode, entryPrice is set to slippage-adjusted price above
    if (mode !== 'live' && !soldier.entryPrice) {
      soldier.entryPrice = price;
    }
    const entryTime = eventTimestamp ?? Date.now();
    soldier.entryTime = entryTime;
    soldier.totalTrades++;

    // ═══════════════════════════════════════════════════════════════════════
    // CREATE 'open' TRADE LOG ENTRY — Makes active positions visible in Trade Log
    // Previously confluence only created trade log on EXIT, so active positions
    // showed as "zero trades" in the UI. This matches MACO/TrendHunter behavior.
    // The closeExistingOpenTrade guard at exit will update this entry with exit data.
    // ═══════════════════════════════════════════════════════════════════════
    const actualEntry = soldier.entryPrice!;
    const entrySlippage = mode === 'live' && soldier.confluenceState?.actualEntryFillPrice
      ? ((soldier.confluenceState.actualEntryFillPrice - price) / price) * 100
      : ((actualEntry - price) / price) * 100;
    const estimatedFees = (capital * effectiveLeverage) * 0.0004;

    const openTradeEntry: TradeLogEntry = {
      id: soldier.totalTrades,
      direction,
      entryTime: new Date(entryTime).toISOString(),
      entryTimestamp: entryTime,
      entryPrice: actualEntry,
      entryCandleTimestamp: entryTime,
      entrySignalPrice: price,
      entrySlippagePercent: entrySlippage,
      entryFees: estimatedFees,
      entryOrderId: `CF_${id}_${entryTime}`,
      fastMA: 0,
      slowMA: 0,
      exitTime: 'Pending Exit Signal',
      exitPrice: null,
      pnlPercent: null,
      status: 'open',
      source: mode === 'live' ? 'LIVE' : 'PAPER',
      isBacktest: false,
      strategySnapshot: {
        maType: 'CONFLUENCE',
        fast: soldier.confluenceState?.smoothingLength || 5,
        slow: soldier.confluenceState?.macdSlow || 26
      },
      capitalAtEntry: capital,
      leverage: effectiveLeverage,
      positionSize
    };

    soldier.tradeLog.push(openTradeEntry);
    db.addTradeLog(id, openTradeEntry);

    await this.saveSoldierState(soldier);

    // Emit entry event with actual fill price for live trades
    const emitPrice = mode === 'live' && soldier.confluenceState?.actualEntryFillPrice 
      ? soldier.confluenceState.actualEntryFillPrice 
      : price;
    this.emit('confluenceEntry', {
      soldierId: id,
      symbol,
      direction,
      price: emitPrice,
      signalPrice: price,
      actualFillPrice: soldier.confluenceState?.actualEntryFillPrice,
      timestamp: entryTime
    });

    return true;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // SMART SL ORDER PLACEMENT - Retry with Emergency Exit Protection
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Smart SL Order Placement with aggressive retry loop
   * 
   * Strategy:
   * - If initial SL placement fails, DO NOT abort the trade
   * - Continue retrying every 5 seconds for up to 3 minutes
   * - After 3 minutes, start monitoring 3m candle HLC for SL breach
   * - If price crosses SL level during retry, trigger emergency market exit
   * 
   * @param soldier - The soldier config
   * @param exchangeClient - CCXT exchange client
   * @param ccxtSymbol - Formatted symbol for CCXT
   * @param slPrice - Target stop-loss price
   * @param positionSize - Position size for SL order
   * @param direction - Trade direction (long/short)
   * @param slType - SL type (atr1x, atr2x, etc.)
   */
  private async placeSlOrderWithRetry(
    soldier: SoldierConfig,
    exchangeClient: any,
    ccxtSymbol: string,
    slPrice: number,
    positionSize: number,
    direction: 'long' | 'short',
    slType: string
  ): Promise<void> {
    const { id, symbol, marketType = 'Futures USD-M' } = soldier;
    const state = soldier.confluenceState;
    if (!state) return;

    const SL_RETRY_INTERVAL_MS = 5000;      // Retry every 5 seconds
    const SL_RETRY_TIMEOUT_MS = 180000;     // 3 minutes max retry time
    const CANDLE_CHECK_INTERVAL_MS = 3000;  // Check price every 3 seconds after timeout

    const slSide = direction === 'long' ? 'sell' : 'buy';
    const retryStartTime = Date.now();
    let attempts = 0;
    let slPlaced = false;

    // Initialize retry state
    state.slRetryState = {
      isRetrying: true,
      retryStartedAt: retryStartTime,
      retryAttempts: 0,
      targetSlPrice: slPrice,
      positionSize,
      direction,
      slType,
      emergencyExitTriggered: false
    };

    console.log(`🛡️ [SL-RETRY] ${id.slice(-8)} | Starting smart SL placement | Target: ${slPrice.toFixed(4)} | Direction: ${direction}`);

    // Run retry loop in background (non-blocking)
    (async () => {
      while (!slPlaced && !state.slRetryState?.emergencyExitTriggered) {
        const elapsed = Date.now() - retryStartTime;
        attempts++;
        state.slRetryState!.retryAttempts = attempts;

        try {
          const slOrder = await exchangeClient.createOrder(
            ccxtSymbol,
            'STOP_MARKET',
            slSide,
            positionSize,
            undefined,
            { stopPrice: slPrice, reduceOnly: true }
          );

          // Success!
          state.pendingSlOrderId = String((slOrder as any).id);
          state.lastSlPrice = slPrice;
          state.slRetryState!.isRetrying = false;
          slPlaced = true;

          console.log(`✅ [SL-RETRY] ${id.slice(-8)} | SL PLACED after ${attempts} attempt(s) | Order ID: ${(slOrder as any).id} | Elapsed: ${(elapsed / 1000).toFixed(1)}s`);
          this.emit('slOrderPlaced', { soldierId: id, symbol, slPrice, orderId: (slOrder as any).id, attempts });
          
          await this.saveSoldierState(soldier);
          return;

        } catch (err: any) {
          console.warn(`⚠️ [SL-RETRY] ${id.slice(-8)} | Attempt ${attempts} failed: ${err.message} | Elapsed: ${(elapsed / 1000).toFixed(1)}s`);

          // Check if we're past the 3-minute threshold
          if (elapsed >= SL_RETRY_TIMEOUT_MS) {
            console.log(`🚨 [SL-RETRY] ${id.slice(-8)} | 3-minute timeout reached | Switching to HLC price monitoring`);
            
            // Enter price monitoring mode
            await this.monitorPriceForEmergencyExit(soldier, exchangeClient, ccxtSymbol, slPrice, positionSize, direction);
            return;
          }

          // Wait before next retry
          await new Promise(resolve => setTimeout(resolve, SL_RETRY_INTERVAL_MS));

          // Check if position is still open (soldier might have exited via other mechanism)
          if (soldier.position === 'flat') {
            console.log(`ℹ️ [SL-RETRY] ${id.slice(-8)} | Position closed externally, stopping SL retry`);
            state.slRetryState!.isRetrying = false;
            return;
          }
        }
      }
    })().catch(err => {
      console.error(`❌ [SL-RETRY] ${id.slice(-8)} | Unexpected error in retry loop:`, err);
      state.slRetryState!.isRetrying = false;
    });
  }

  /**
   * Monitor 3m candle HLC for emergency exit if SL still not placed
   * 
   * Checks current 3m candle high/low against SL price.
   * If price has crossed SL level, immediately places market exit order.
   */
  private async monitorPriceForEmergencyExit(
    soldier: SoldierConfig,
    exchangeClient: any,
    ccxtSymbol: string,
    slPrice: number,
    positionSize: number,
    direction: 'long' | 'short'
  ): Promise<void> {
    const { id, symbol, marketType = 'Futures USD-M' } = soldier;
    const state = soldier.confluenceState;
    if (!state) return;

    const PRICE_CHECK_INTERVAL_MS = 3000;  // Check every 3 seconds
    const MAX_MONITOR_TIME_MS = 300000;    // Max 5 more minutes of monitoring
    const monitorStartTime = Date.now();

    console.log(`🔍 [EMERGENCY-MONITOR] ${id.slice(-8)} | Starting HLC price monitoring | SL: ${slPrice.toFixed(4)} | Direction: ${direction}`);

    while (state.slRetryState?.isRetrying && !state.slRetryState.emergencyExitTriggered) {
      const elapsed = Date.now() - monitorStartTime;

      // Safety limit: don't monitor forever
      if (elapsed >= MAX_MONITOR_TIME_MS) {
        console.error(`🚨 [EMERGENCY-MONITOR] ${id.slice(-8)} | Max monitoring time reached without SL placement | CRITICAL: Position may be unprotected!`);
        this.emit('slPlacementFailed', { soldierId: id, symbol, slPrice, reason: 'MAX_MONITOR_TIMEOUT' });
        state.slRetryState!.isRetrying = false;
        return;
      }

      // Check if position is still open
      if (soldier.position === 'flat') {
        console.log(`ℹ️ [EMERGENCY-MONITOR] ${id.slice(-8)} | Position closed externally, stopping monitor`);
        state.slRetryState!.isRetrying = false;
        return;
      }

      try {
        // Fetch latest 3m candle to check current price levels
        const result = await this.fetchCandlesWithFallback(symbol, '3m', 2, marketType);
        const candles = result.candles;
        
        if (candles && candles.length > 0) {
          const latestCandle = candles[candles.length - 1];
          const candleHigh = latestCandle.high;
          const candleLow = latestCandle.low;
          const currentPrice = latestCandle.close;

          // Check if SL level has been breached
          let slBreached = false;
          if (direction === 'long' && candleLow <= slPrice) {
            slBreached = true;
            console.log(`🚨 [EMERGENCY-MONITOR] ${id.slice(-8)} | LONG SL BREACHED | Candle Low: ${candleLow.toFixed(4)} <= SL: ${slPrice.toFixed(4)}`);
          } else if (direction === 'short' && candleHigh >= slPrice) {
            slBreached = true;
            console.log(`🚨 [EMERGENCY-MONITOR] ${id.slice(-8)} | SHORT SL BREACHED | Candle High: ${candleHigh.toFixed(4)} >= SL: ${slPrice.toFixed(4)}`);
          }

          if (slBreached) {
            // EMERGENCY: Place market exit immediately
            console.log(`🚨🚨🚨 [EMERGENCY-EXIT] ${id.slice(-8)} | TRIGGERING EMERGENCY MARKET EXIT | Position: ${direction.toUpperCase()}`);
            
            state.slRetryState!.emergencyExitTriggered = true;
            state.slRetryState!.isRetrying = false;

            try {
              const exitSide = direction === 'long' ? 'sell' : 'buy';
              const exitOrder = await exchangeClient.createMarketOrder(
                ccxtSymbol,
                exitSide,
                positionSize
              );

              console.log(`✅ [EMERGENCY-EXIT] ${id.slice(-8)} | Emergency exit executed | Order ID: ${exitOrder.id}`);
              
              // Emit emergency exit event
              this.emit('emergencyExit', {
                soldierId: id,
                symbol,
                reason: 'SL_BREACH_DURING_RETRY',
                slPrice,
                breachPrice: direction === 'long' ? candleLow : candleHigh,
                orderId: exitOrder.id
              });

              // Update soldier state to flat
              soldier.position = 'flat';
              await this.saveSoldierState(soldier);
              
              return;

            } catch (exitError: any) {
              console.error(`❌ [EMERGENCY-EXIT] ${id.slice(-8)} | Emergency exit FAILED: ${exitError.message}`);
              this.emit('emergencyExitFailed', { soldierId: id, symbol, error: exitError.message });
              // Don't give up - keep trying in next iteration
              state.slRetryState!.emergencyExitTriggered = false;
            }
          }

          // Also try to place SL order again while monitoring
          try {
            const slSide = direction === 'long' ? 'sell' : 'buy';
            const slOrder = await exchangeClient.createOrder(
              ccxtSymbol,
              'STOP_MARKET',
              slSide,
              positionSize,
              undefined,
              { stopPrice: slPrice, reduceOnly: true }
            );

            state.pendingSlOrderId = String((slOrder as any).id);
            state.lastSlPrice = slPrice;
            state.slRetryState!.isRetrying = false;

            console.log(`✅ [EMERGENCY-MONITOR] ${id.slice(-8)} | SL finally placed during monitoring | Order ID: ${(slOrder as any).id}`);
            this.emit('slOrderPlaced', { soldierId: id, symbol, slPrice, orderId: (slOrder as any).id, attempts: state.slRetryState?.retryAttempts || 0 });
            
            await this.saveSoldierState(soldier);
            return;

          } catch (slErr: any) {
            // SL still failing - continue monitoring
          }
        }

      } catch (fetchErr: any) {
        console.warn(`⚠️ [EMERGENCY-MONITOR] ${id.slice(-8)} | Failed to fetch price data: ${fetchErr.message}`);
      }

      // Wait before next check
      await new Promise(resolve => setTimeout(resolve, PRICE_CHECK_INTERVAL_MS));
    }
  }

  /**
   * Get actual fill price from Binance order
   * 
   * Retrieves the actual execution price from a Binance order,
   * handling partial fills by computing weighted average.
   */
  private async getActualFillPrice(
    exchangeClient: any,
    orderId: string,
    ccxtSymbol: string
  ): Promise<{ avgPrice: number; totalFilled: number; fees: number } | null> {
    try {
      const order = await exchangeClient.fetchOrder(orderId, ccxtSymbol);
      
      if (order.status !== 'closed') {
        console.warn(`⚠️ [FILL-PRICE] Order ${orderId} not closed yet, status: ${order.status}`);
        return null;
      }

      // CCXT provides 'average' field for weighted average fill price
      let avgPrice = order.average;
      let totalFilled = order.filled || order.amount;
      let fees = 0;

      // If average not available, try to compute from trades/fills
      if (!avgPrice && order.trades && order.trades.length > 0) {
        let totalCost = 0;
        let totalQty = 0;
        for (const trade of order.trades) {
          totalCost += trade.price * trade.amount;
          totalQty += trade.amount;
          if (trade.fee && trade.fee.cost) {
            fees += trade.fee.cost;
          }
        }
        avgPrice = totalQty > 0 ? totalCost / totalQty : 0;
        totalFilled = totalQty;
      }

      // Fallback to order price if still no average
      if (!avgPrice) {
        avgPrice = order.price || 0;
      }

      // Extract fees if available
      if (order.fee && order.fee.cost) {
        fees = order.fee.cost;
      }

      return { avgPrice, totalFilled, fees };

    } catch (err: any) {
      console.error(`❌ [FILL-PRICE] Failed to fetch order ${orderId}: ${err.message}`);
      return null;
    }
  }

  /**
   * Execute Confluence exit
   */
  private async executeConfluenceExit(
    soldier: SoldierConfig,
    price: number,
    reason: string,
    triggerTf?: string,
    eventTimestamp?: number
  ): Promise<void> {
    const { id, symbol, mode, position, entryPrice, marketType = 'Futures USD-M' } = soldier;
    
    if (position === 'flat' || !entryPrice) {
      console.log(`⚠️ [CONFLUENCE] ${id.slice(-8)} | No position to exit`);
      return;
    }

    const exitOk = await this.verifyPriceSanityOrBlock(soldier, price, 'CONFLUENCE_EXIT', eventTimestamp);
    if (!exitOk) {
      console.error(`❌ [CONFLUENCE] ${id.slice(-8)} | EXIT BLOCKED | Price sanity check failed | candidate=${price}`);
      return;
    }

    // Cancel any pending early-entry limit order to prevent stale fills after position close
    if (soldier.pendingLimitOrder) {
      console.log(`🗑️ [CONFLUENCE] ${id.slice(-8)} | Cancelling pending limit order — position exiting`);
      await this.cancelLimitOrder(soldier, `Position exit (${reason}) cancels pending limit order`);
    }

    const isSpotMarket = marketType === 'Spot USDT' || marketType === 'Spot USDC';
    const positionValue = soldier.capital * (isSpotMarket ? 1 : soldier.leverage);
    const positionSize = positionValue / entryPrice;

    console.log(`🔚 [CONFLUENCE] ${id.slice(-8)} | ${position.toUpperCase()} EXIT | Price: ${price} | Reason: ${reason}${triggerTf ? ` (${triggerTf})` : ''}`);

    // Track actual exit fill price for live trades
    let actualExitPrice = price;  // Default to signal price
    let exitOrderId: string | null = null;
    const exitTimestamp = eventTimestamp ?? Date.now();

    if (mode === 'live') {
      try {
        const ccxtSymbol = this.formatCcxtSymbol(symbol, marketType);
        const exchangeClient = isSpotMarket ? this.spotExchange : this.exchange;

        const hadProtectiveSlOrder = !isSpotMarket && !!soldier.confluenceState?.pendingSlOrderId;
        const hadProtectiveTpOrder = !isSpotMarket && !!soldier.confluenceState?.pendingTpOrderId;
        const isProtectiveExit = (reason === 'HARD_SL' || reason === 'TAKE_PROFIT') && (hadProtectiveSlOrder || hadProtectiveTpOrder);

        // Cancel pending STOP_MARKET order first (if exists)
        if (!isSpotMarket && soldier.confluenceState?.pendingSlOrderId) {
          try {
            await exchangeClient.cancelOrder(soldier.confluenceState.pendingSlOrderId, ccxtSymbol);
            console.log(`🗑️ [CONFLUENCE] ${id.slice(-8)} | Cancelled STOP_MARKET order ${soldier.confluenceState.pendingSlOrderId}`);
          } catch (cancelError: any) {
            // Order might already be filled or cancelled
            console.warn(`⚠️ [CONFLUENCE] ${id.slice(-8)} | Could not cancel STOP_MARKET: ${cancelError.message}`);
          }
          soldier.confluenceState.pendingSlOrderId = undefined;
          soldier.confluenceState.lastSlPrice = undefined;
        }

        // Cancel pending TP order (if exists)
        if (!isSpotMarket && soldier.confluenceState?.pendingTpOrderId) {
          try {
            await exchangeClient.cancelOrder(soldier.confluenceState.pendingTpOrderId, ccxtSymbol);
            console.log(`🗑️ [CONFLUENCE] ${id.slice(-8)} | Cancelled TP order ${soldier.confluenceState.pendingTpOrderId}`);
          } catch (cancelError: any) {
            console.warn(`⚠️ [CONFLUENCE] ${id.slice(-8)} | Could not cancel TP: ${cancelError.message}`);
          }
          soldier.confluenceState.pendingTpOrderId = undefined;
          soldier.confluenceState.lastTpPrice = undefined;
        }

        // If we are exiting due to SL/TP, assume the reduce-only order handled it and avoid double-closing.
        if (!isSpotMarket && isProtectiveExit) {
          console.log(`✅ [CONFLUENCE] ${id.slice(-8)} | LIVE EXIT CONFIRMED via ${reason} (no market order sent)`);
        } else {
          const order = await exchangeClient.createMarketOrder(
            ccxtSymbol,
            position === 'long' ? 'sell' : 'buy',
            positionSize
          );

          exitOrderId = order.id;
          console.log(`✅ [CONFLUENCE] ${id.slice(-8)} | LIVE EXIT FILLED | Order ID: ${order.id}`);

          // ═══════════════════════════════════════════════════════════════════
          // TRADE VERIFICATION: Get actual exit fill price from Binance
          // ═══════════════════════════════════════════════════════════════════
          if (soldier.confluenceState) {
            try {
              // Small delay to ensure order is fully processed
              await new Promise(resolve => setTimeout(resolve, 500));
              
              const fillInfo = await this.getActualFillPrice(exchangeClient, order.id, ccxtSymbol);
              if (fillInfo && fillInfo.avgPrice > 0) {
                actualExitPrice = fillInfo.avgPrice;
                soldier.confluenceState.actualExitFillPrice = fillInfo.avgPrice;
                soldier.confluenceState.actualExitFillTime = Date.now();
                
                const slippagePct = ((actualExitPrice - price) / price) * 100;
                console.log(`📊 [FILL-VERIFY] ${id.slice(-8)} | Actual exit fill: ${actualExitPrice.toFixed(4)} | Signal: ${price.toFixed(4)} | Slippage: ${slippagePct.toFixed(3)}%`);
              } else {
                console.warn(`⚠️ [FILL-VERIFY] ${id.slice(-8)} | Could not verify exit fill price, using signal price`);
              }
            } catch (fillErr: any) {
              console.warn(`⚠️ [FILL-VERIFY] ${id.slice(-8)} | Exit fill verification failed: ${fillErr.message}`);
            }
          }
        }
      } catch (error: any) {
        console.error(`❌ [CONFLUENCE] ${id.slice(-8)} | LIVE EXIT FAILED: ${error.message}`);
        return;
      }
    } else {
      // PAPER MODE: Simulate slippage (1-5 bps) for realistic results
      const exitDir = position === 'long' ? 'long' : 'short';
      const { fillPrice: paperExitFill, slippagePercent: paperExitSlip } = this.simulateSlippage(price, exitDir as 'long' | 'short', false);
      actualExitPrice = paperExitFill;
      console.log(`📝 [CONFLUENCE] ${id.slice(-8)} | PAPER EXIT | Price: ${paperExitFill.toFixed(4)} (signal: ${price.toFixed(4)}, slip: ${paperExitSlip.toFixed(3)}%)`);
    }

    // ═══════════════════════════════════════════════════════════════════════
    // P&L CALCULATION: Use actual fill prices for accurate P&L
    // Fee calculation is position-size proportional (not hardcoded)
    // ═══════════════════════════════════════════════════════════════════════
    const actualEntry = mode === 'live' && soldier.confluenceState?.actualEntryFillPrice 
      ? soldier.confluenceState.actualEntryFillPrice 
      : entryPrice;
    const actualExit = mode === 'live' ? actualExitPrice : actualExitPrice; // Paper uses slippage-adjusted price now

    // Dynamic fee rate: use originalBTConfig.fees or default 0.04% per side
    const feeRatePerSide = (soldier.originalBTConfig?.fees ?? 0.04) / 100; // Convert % to decimal
    const entryFeeDollar = positionValue * feeRatePerSide;
    const exitFeeDollar = positionValue * feeRatePerSide;
    const totalFeeDollar = entryFeeDollar + exitFeeDollar;
    const totalFeePercent = (totalFeeDollar / soldier.capital) * 100;

    const grossPnlPercent = position === 'long'
      ? ((actualExit - actualEntry) / actualEntry) * 100 * (isSpotMarket ? 1 : soldier.leverage)
      : ((actualEntry - actualExit) / actualEntry) * 100 * (isSpotMarket ? 1 : soldier.leverage);

    // NET P&L = Gross P&L - proportional fees
    const pnlPercent = grossPnlPercent - totalFeePercent;
    const pnlAmount = (pnlPercent / 100) * soldier.capital;
    soldier.equity += pnlAmount;
    
    // Log actual vs signal P&L difference for live trades
    if (mode === 'live' && soldier.confluenceState?.actualEntryFillPrice) {
      const signalPnl = position === 'long'
        ? ((price - entryPrice) / entryPrice) * 100 * (isSpotMarket ? 1 : soldier.leverage)
        : ((entryPrice - price) / entryPrice) * 100 * (isSpotMarket ? 1 : soldier.leverage);
      const pnlDiff = pnlPercent - signalPnl;
      console.log(`📊 [P&L-VERIFY] ${id.slice(-8)} | Actual P&L: ${pnlPercent.toFixed(3)}% | Signal P&L: ${signalPnl.toFixed(3)}% | Diff: ${pnlDiff > 0 ? '+' : ''}${pnlDiff.toFixed(3)}%`);
    }

    if (pnlPercent > 0) {
      soldier.winningTrades++;
    }

    // Log trade with actual fill prices for live trades
    const entrySlippage = mode === 'live' && soldier.confluenceState?.actualEntryFillPrice
      ? ((soldier.confluenceState.actualEntryFillPrice - entryPrice) / entryPrice) * 100
      : 0;
    const exitSlippage = mode === 'live' && actualExitPrice !== price
      ? ((actualExitPrice - price) / price) * 100
      : 0;

    const tradeEntry: TradeLogEntry = {
      id: soldier.tradeLog.length + 1,
      direction: position,
      entryTime: new Date(soldier.entryTime!).toISOString(),
      entryTimestamp: soldier.entryTime!,
      entryPrice: actualEntry,  // Use actual fill price for live trades
      entryCandleTimestamp: soldier.entryTime!,
      entrySignalPrice: entryPrice,  // Keep original signal price for reference
      entrySlippagePercent: entrySlippage,
      entryFees: entryFeeDollar,
      entryOrderId: `CF_${soldier.id}_${Date.now()}`,
      fastMA: 0,
      slowMA: 0,
      exitTime: new Date(exitTimestamp).toISOString(),
      exitTimestamp,
      exitPrice: actualExit,  // Use actual fill price for live trades
      exitCandleTimestamp: exitTimestamp,
      exitSignalPrice: price,  // Keep original signal price for reference
      exitSlippagePercent: exitSlippage,
      exitFees: exitFeeDollar,
      exitOrderId: exitOrderId || `CF_EXIT_${soldier.id}_${exitTimestamp}`,
      exitReason: reason,
      pnlPercent,
      pnlDollar: pnlAmount,
      grossPnlPercent,
      totalFees: totalFeeDollar,
      status: 'closed',
      source: mode === 'live' ? 'LIVE' : 'PAPER',
      isBacktest: false,
      strategySnapshot: {
        maType: 'CONFLUENCE',
        fast: soldier.confluenceState?.smoothingLength || 5,
        slow: soldier.confluenceState?.macdSlow || 26
      },
      capitalAtEntry: soldier.capital,
      leverage: isSpotMarket ? 1 : soldier.leverage,
      positionSize: positionSize
    };
    // Universal trade state guard: close existing open trade if one exists
    const closedExisting = this.closeExistingOpenTrade(soldier, {
      exitTime: tradeEntry.exitTime!,
      exitTimestamp: tradeEntry.exitTimestamp!,
      exitPrice: tradeEntry.exitPrice,
      exitCandleTimestamp: tradeEntry.exitCandleTimestamp,
      exitSignalPrice: tradeEntry.exitSignalPrice,
      exitSlippagePercent: tradeEntry.exitSlippagePercent,
      exitFees: tradeEntry.exitFees,
      exitOrderId: tradeEntry.exitOrderId,
      exitReason: tradeEntry.exitReason,
      pnlPercent: tradeEntry.pnlPercent,
      pnlDollar: tradeEntry.pnlDollar,
      grossPnlPercent: tradeEntry.grossPnlPercent,
      totalFees: tradeEntry.totalFees,
    });

    if (!closedExisting) {
      // No existing open trade — create new entry (normal confluence path)
      soldier.tradeLog.push(tradeEntry);
      db.addTradeLog(id, tradeEntry);
    } else {
      // Update the existing open trade in DB trade_logs table
      db.updateTradeLog(id, closedExisting.id, closedExisting);
    }

    // ═══════════════════════════════════════════════════════════════════════
    // LIVE PERFORMANCE MONITORING: Update tracking and check rules
    // ═══════════════════════════════════════════════════════════════════════
    if (soldier.strategyType === 'confluence') {
      this.updatePerfMonitorAfterTrade(soldier, pnlPercent);
      const violation = this.checkPerfRuleViolations(soldier);
      if (violation) {
        if (this.isSimulationStrategyLocked(soldier)) {
          console.log(
            `⚠️ [PERF MONITOR] ${id.slice(-8)} | Rule violated (${violation.rule}) but cooldown/rebacktest is disabled by simulation strategy lock`
          );
        } else {
        // Rule violated — trigger cooldown after position is closed
        // (cooldown only blocks NEW entries, current exit completes normally)
        console.log(`⚠️ [PERF MONITOR] ${id.slice(-8)} | Rule violated: ${violation.rule} — ${violation.detail}`);
        // Defer cooldown trigger to after position reset (below)
        soldier.position = 'flat';
        soldier.entryPrice = null;
        soldier.entryTime = null;
        await this.triggerPerformanceCooldown(soldier, violation.rule, violation.detail);
        // Skip normal post-exit flow since cooldown handles saving
        this.emit('confluenceExit', {
          soldierId: id, symbol, direction: position, price, pnlPercent, reason, triggerTf, timestamp: exitTimestamp
        });
        return;
        }
      }
    }

    // Reset position
    soldier.position = 'flat';
    soldier.entryPrice = null;
    soldier.entryTime = null;

    this.applyPendingConfluenceAutoBacktestSettingsIfAny(soldier);

    const freq = soldier.optimizationFrequency || 'never';
    if (soldier.autoOptimize && (freq === 'after_trade' || freq === 'whichever_first')) {
      // Schedule after-trade backtest at next checkIntervalTf boundary instead of running immediately
      // This ensures we have complete candle data and don't miss signals
      this.scheduleAfterTradeBacktest(soldier);
    }

    await this.saveSoldierState(soldier);

    // Emit exit event
    this.emit('confluenceExit', {
      soldierId: id,
      symbol,
      direction: position,
      price,
      pnlPercent,
      reason,
      triggerTf,
      timestamp: exitTimestamp
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // LIVE PERFORMANCE MONITORING - 3-Rule Safety System
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Initialize perfMonitor on ConfluenceState if not present
   */
  private initPerfMonitor(state: ConfluenceState): NonNullable<ConfluenceState['perfMonitor']> {
    if (!state.perfMonitor) {
      state.perfMonitor = {
        last10Trades: [],
        consecutiveLosses: 0,
        dailyTradeCount: 0,
        dailyTradeDate: new Date().toISOString().slice(0, 10),
        cooldownUntil: null,
        cooldownTriggerRule: null,
        cooldownTriggerAt: null,
        lastCooldownEndedAt: null,
        cooldownLevel: 0,
        cooldownRebacktestDone: false,
        cooldownNewStrategy: null,
      };
    }
    return state.perfMonitor;
  }

  /**
   * Update performance tracking after a trade exit.
   * Called from executeConfluenceExit after P&L is calculated.
   */
  private updatePerfMonitorAfterTrade(soldier: SoldierConfig, pnlPercent: number): void {
    const state = soldier.confluenceState;
    if (!state) return;
    const pm = this.initPerfMonitor(state);

    const now = Date.now();

    // Update last10Trades (rolling window)
    pm.last10Trades.push({ pnlPercent, timestamp: now });
    if (pm.last10Trades.length > 10) {
      pm.last10Trades = pm.last10Trades.slice(-10);
    }

    // Update consecutive losses
    if (pnlPercent < 0) {
      pm.consecutiveLosses++;
    } else {
      pm.consecutiveLosses = 0;
    }

    // Update daily trade count (reset at UTC midnight)
    const todayUTC = new Date().toISOString().slice(0, 10);
    if (pm.dailyTradeDate !== todayUTC) {
      pm.dailyTradeCount = 0;
      pm.dailyTradeDate = todayUTC;
    }
    pm.dailyTradeCount++;
  }

  /**
   * Check all 3 performance rules and return the first violation (if any).
   * Returns null if all rules pass.
   */
  private checkPerfRuleViolations(soldier: SoldierConfig): { rule: string; detail: string } | null {
    const state = soldier.confluenceState;
    if (!state || !state.perfMonitor) return null;
    const pm = state.perfMonitor;

    // Rule 1: Win Rate over last 10 trades (only check if we have 10 trades)
    if (pm.last10Trades.length >= 10) {
      const wins = pm.last10Trades.filter(t => t.pnlPercent > 0).length;
      const winRate = (wins / pm.last10Trades.length) * 100;
      if (winRate < 60) {
        return { rule: 'WIN_RATE', detail: `Live win rate ${winRate.toFixed(0)}% < 60% (last 10 trades: ${wins}W/${pm.last10Trades.length - wins}L)` };
      }
    }

    // Rule 2: Consecutive losses > 3
    if (pm.consecutiveLosses > 3) {
      return { rule: 'CONSECUTIVE_LOSSES', detail: `${pm.consecutiveLosses} consecutive losses > 3` };
    }

    // Rule 3: Daily trades > 3
    if (pm.dailyTradeCount > 3) {
      return { rule: 'TRADE_FREQUENCY', detail: `${pm.dailyTradeCount} trades today > 3 max` };
    }

    return null;
  }

  /**
   * Trigger performance cooldown with escalation logic.
   * Cooldown durations: 4h → 8h → 12h (escalates if triggered again within 8h of resume).
   * Immediately kicks off a ReBackTest to find a new strategy.
   */
  private async triggerPerformanceCooldown(soldier: SoldierConfig, rule: string, detail: string): Promise<void> {
    const state = soldier.confluenceState;
    if (!state) return;
    if (this.isSimulationStrategyLocked(soldier)) {
      console.log(`🧊 [PERF COOLDOWN] ${soldier.id.slice(-8)} | Strategy lock enabled — skipping cooldown rebacktest path`);
      return;
    }

    const pm = this.initPerfMonitor(state);
    const now = Date.now();

    // Escalation: if last cooldown ended within 8 hours, escalate
    const EIGHT_HOURS_MS = 8 * 60 * 60 * 1000;
    if (pm.lastCooldownEndedAt && (now - pm.lastCooldownEndedAt) < EIGHT_HOURS_MS) {
      pm.cooldownLevel = Math.min(pm.cooldownLevel + 1, 3);
    } else {
      pm.cooldownLevel = 1; // Reset to initial
    }

    // Duration based on level: 1=4h, 2=8h, 3=12h
    const durationMs = pm.cooldownLevel === 1 ? 4 * 60 * 60 * 1000
      : pm.cooldownLevel === 2 ? 8 * 60 * 60 * 1000
      : 12 * 60 * 60 * 1000;

    pm.cooldownUntil = now + durationMs;
    pm.cooldownTriggerRule = rule;
    pm.cooldownTriggerAt = now;
    pm.cooldownRebacktestDone = false;
    pm.cooldownNewStrategy = null;

    const durationHours = durationMs / (60 * 60 * 1000);
    this.logger.warn(`🛑 [PERF COOLDOWN] ${soldier.id} | ${soldier.symbol} | Rule: ${rule} | ${detail} | Cooldown: ${durationHours}h (level ${pm.cooldownLevel}) | Until: ${new Date(pm.cooldownUntil).toISOString()}`);
    console.log(`🛑 [PERF COOLDOWN] ${soldier.id.slice(-8)} | ${soldier.symbol} | ${rule}: ${detail} | ${durationHours}h cooldown (level ${pm.cooldownLevel})`);

    // Immediately trigger ReBackTest to find new safe strategy during cooldown
    try {
      console.log(`🔄 [PERF COOLDOWN] ${soldier.id.slice(-8)} | Running ReBackTest during cooldown...`);
      const backtestDays = soldier.autoOptimizeBacktestDays || 2;
      const result = await this.runConfluenceAutoOptimization(soldier, soldier.symbol, backtestDays);
      pm.cooldownRebacktestDone = true;
      if (result.best) {
        pm.cooldownNewStrategy = result.best;
        console.log(`✅ [PERF COOLDOWN] ${soldier.id.slice(-8)} | New strategy found: ${result.best.comboKey} (RiskScore: ${result.best.riskScore.toFixed(2)})`);
      } else {
        console.log(`⚠️ [PERF COOLDOWN] ${soldier.id.slice(-8)} | No safe strategies found during cooldown ReBackTest`);
      }
    } catch (err: any) {
      this.logger.error(`[PERF COOLDOWN] ${soldier.id} ReBackTest failed: ${err?.message || String(err)}`);
      pm.cooldownRebacktestDone = true; // Mark done even on failure to avoid retrying immediately
    }

    await this.saveSoldierState(soldier);
  }

  /**
   * Check if soldier is currently in performance cooldown.
   * Returns true if in cooldown (entries should be blocked).
   */
  private isInPerformanceCooldown(soldier: SoldierConfig): boolean {
    const state = soldier.confluenceState;
    if (!state?.perfMonitor?.cooldownUntil) return false;
    return Date.now() < state.perfMonitor.cooldownUntil;
  }

  /**
   * Handle cooldown recovery: when cooldown expires, apply new strategy found
   * during cooldown and activate Trend Start Guard.
   * Returns true if recovery was handled (cooldown just ended this cycle).
   */
  private handleCooldownRecovery(soldier: SoldierConfig): boolean {
    const state = soldier.confluenceState;
    if (!state?.perfMonitor) return false;
    const pm = state.perfMonitor;

    if (this.isSimulationStrategyLocked(soldier)) {
      if (!pm.cooldownUntil) return false;
      pm.cooldownUntil = null;
      pm.cooldownTriggerRule = null;
      pm.cooldownTriggerAt = null;
      pm.cooldownRebacktestDone = false;
      pm.cooldownNewStrategy = null;
      return true;
    }

    // Not in cooldown or cooldown still active
    if (!pm.cooldownUntil) return false;
    if (Date.now() < pm.cooldownUntil) return false;

    // Cooldown just expired — apply recovery
    console.log(`✅ [PERF RECOVERY] ${soldier.id.slice(-8)} | ${soldier.symbol} | Cooldown ended. Applying recovery...`);

    // Record cooldown end for escalation tracking
    pm.lastCooldownEndedAt = Date.now();

    // Apply new strategy if found during cooldown
    if (pm.cooldownNewStrategy) {
      const newStrat = pm.cooldownNewStrategy;
      state.smoothingLength = newStrat.smoothingLength;
      state.useMacdFilter = newStrat.useMacdFilter;
      state.tfCombination = newStrat.tfCombination;
      if (newStrat.checkInterval) state.checkIntervalTf = newStrat.checkInterval;
      (state as any).slType = newStrat.slType;
      (state as any).tpType = newStrat.tpType;
      (state as any).lastRiskScore = newStrat.riskScore;
      const tfCombo = newStrat.tfCombination || '1h+4h+1d';
      state.use1h = tfCombo.includes('1h');
      state.use4h = tfCombo.includes('4h');
      state.use1d = tfCombo.includes('1d');

      console.log(`🔄 [PERF RECOVERY] ${soldier.id.slice(-8)} | New strategy applied: ${newStrat.comboKey} (RiskScore: ${newStrat.riskScore?.toFixed(2) || 'N/A'})`);
    } else {
      console.log(`⚠️ [PERF RECOVERY] ${soldier.id.slice(-8)} | No new strategy found — keeping current strategy`);
    }

    // Activate Trend Start Guard — prevents immediate entry after cooldown
    state.hasSeenFirstReversal = false;
    state.guardActivatedAt = Date.now();
    state.prevHAColors = undefined;
    state.prevMACDDirections = undefined;
    console.log(`🛡️ [PERF RECOVERY] ${soldier.id.slice(-8)} | Trend Start Guard ACTIVATED — waiting for reversal before new entries`);

    // Reset cooldown state
    pm.cooldownUntil = null;
    pm.cooldownTriggerRule = null;
    pm.cooldownTriggerAt = null;
    pm.cooldownRebacktestDone = false;
    pm.cooldownNewStrategy = null;

    return true;
  }

  /**
   * ═══════════════════════════════════════════════════════════════════════
   * PULSEHUNTER STRATEGY PROCESSOR (Phase 2A - Dry-Run Signals + Claiming)
   * ═══════════════════════════════════════════════════════════════════════
   * 
   * Features:
   * - Atomic symbol claiming from watch_state
   * - EMA pullback signal generation (ENTRY_LONG, EXIT_LONG, HOLD)
   * - Klines efficiency: one fetchOHLCV call per cycle
   * - NO order placement (dry-run only)
   */
  private async processPulseHunterSoldierV2(soldier: SoldierConfig): Promise<void> {
    await pulseHunterProcessor.process(
      soldier,
      this.exchange,
      this.spotExchange,
      this.formatCcxtSymbol.bind(this),
      this.saveSoldierState.bind(this)
    );
  }

  /**
   * OLD Phase 1 processor (kept for reference, not used)
   */
  private async processPulseHunterSoldierOld(soldier: SoldierConfig): Promise<void> {
    const { id: soldierId, mode } = soldier;
    
    try {
      // Phase 1: Dry-run - no trading, only symbol claiming and logging
      this.logger.info(`[PulseHunter] Processing soldier ${soldierId} (DRY-RUN mode)`);

      // Check if soldier already has a claimed symbol
      const currentClaim = watchlistService.getClaimedSymbol(soldierId);
      
      if (currentClaim) {
        // Already has a symbol claimed - log current state
        this.logger.info(`[PulseHunter] Soldier ${soldierId} already claims ${currentClaim.symbol} (score: ${currentClaim.setupScore})`);
        
        // Write signal log entry showing current claim
        await this.logPulseHunterSignal(soldier, currentClaim, 'HOLD_CLAIM');
        
        // Phase 1: Auto-release after 5 minutes to allow rotation
        const claimAge = Date.now() - currentClaim.lastUpdateTimestamp;
        const TTL_MS = 300_000; // 5 minutes
        
        if (claimAge > TTL_MS) {
          this.logger.info(`[PulseHunter] Claim TTL expired (${Math.round(claimAge / 1000)}s) - releasing ${currentClaim.symbol}`);
          watchlistService.releaseSymbol(currentClaim.symbol, soldierId);
          await this.logPulseHunterSignal(soldier, currentClaim, 'RELEASE_TTL');
        }
        
        return;
      }

      // No current claim - try to claim best available symbol
      this.logger.info(`[PulseHunter] Soldier ${soldierId} has no claim - searching for best symbol...`);
      
      const claimResult = watchlistService.claimBestSymbol(soldierId, 'pulsehunter');
      
      if (claimResult.success && claimResult.symbol) {
        const watchState = watchlistService.getClaimedSymbol(soldierId);
        if (watchState) {
          this.logger.info(`[PulseHunter] ✅ Claimed ${watchState.symbol} with setupScore ${watchState.setupScore}`);
          await this.logPulseHunterSignal(soldier, watchState, 'NEW_CLAIM');
        }
      } else {
        this.logger.warn(`[PulseHunter] ❌ Failed to claim symbol: ${claimResult.error}`);
        
        // Log failure in signal log
        await this.logPulseHunterFailure(soldier, claimResult.error || 'No active symbols');
      }

    } catch (error: any) {
      this.logger.error(`[PulseHunter] Error processing soldier ${soldierId}:`, error);
    }
  }

  /**
   * Log PulseHunter signal to signal_logs table
   */
  private async logPulseHunterSignal(
    soldier: SoldierConfig,
    watchState: WatchState,
    action: 'NEW_CLAIM' | 'HOLD_CLAIM' | 'RELEASE_TTL'
  ): Promise<void> {
    const now = Date.now();
    const timestamp = new Date().toISOString();

    const signalLogEntry: SignalLogEntry = {
      timestamp,
      candleTimestamp: now,
      candleClose: 0, // Not applicable for PulseHunter
      symbol: watchState.symbol,
      position: 'flat',
      
      // MA Values - not applicable
      fastMA: 0,
      slowMA: 0,
      
      // ADX/ATR - not applicable
      adxValue: null,
      adxThreshold: null,
      adxStatus: 'N/A',
      atrValue: null,
      slMultiplier: null,
      tpMultiplier: null,
      
      // Strategy info
      exitMode: 'N/A',
      directionFilter: 'both',
      signal: 'None',
      action,
      reason: `PulseHunter ${action}: setupScore=${watchState.setupScore}, state=${watchState.state}`,
      
      activeStrategy: 'PulseHunter (Phase 1 Dry-Run)',
      
      // Capital - not trading yet
      capitalAllocated: soldier.capital,
      leverage: soldier.leverage,
      positionSize: 0,
      signalPrice: 0,
      equityAtSignal: soldier.equity,
      reinvestmentRate: soldier.reinvestmentRate,
      
      // Order execution - dry-run
      orderSubmitted: false,
      orderFilled: false,
      
      source: soldier.mode === 'live' ? 'LIVE' : 'PAPER',
      isBackfilled: false,
      status: 'Live',
    };

    // Save to signal_logs table
    try {
      db.insertSignalLog(soldier.id, signalLogEntry);
      console.log(`   📊 [PulseHunter] Signal logged: ${action} ${watchState.symbol} (score: ${watchState.setupScore})`);
    } catch (err) {
      this.logger.error(`[PulseHunter] Failed to log signal:`, err as Error);
    }
  }

  /**
   * Log PulseHunter failure (no symbols available)
   */
  private async logPulseHunterFailure(soldier: SoldierConfig, reason: string): Promise<void> {
    const now = Date.now();
    const timestamp = new Date().toISOString();

    const signalLogEntry: SignalLogEntry = {
      timestamp,
      candleTimestamp: now,
      candleClose: 0,
      symbol: 'N/A',
      position: 'flat',
      
      fastMA: 0,
      slowMA: 0,
      
      adxValue: null,
      adxThreshold: null,
      adxStatus: 'N/A',
      atrValue: null,
      slMultiplier: null,
      tpMultiplier: null,
      
      exitMode: 'N/A',
      directionFilter: 'both',
      signal: 'None',
      action: 'HOLD',
      reason: `PulseHunter: ${reason}`,
      
      activeStrategy: 'PulseHunter (Phase 1 Dry-Run)',
      
      capitalAllocated: soldier.capital,
      leverage: soldier.leverage,
      positionSize: 0,
      signalPrice: 0,
      equityAtSignal: soldier.equity,
      reinvestmentRate: soldier.reinvestmentRate,
      
      orderSubmitted: false,
      orderFilled: false,
      
      source: soldier.mode === 'live' ? 'LIVE' : 'PAPER',
      isBackfilled: false,
      status: 'Live',
    };

    try {
      db.insertSignalLog(soldier.id, signalLogEntry);
    } catch (err) {
      this.logger.error(`[PulseHunter] Failed to log failure:`, err as Error);
    }
  }

  /**
   * Format symbol for CCXT based on market type
   */
  private formatCcxtSymbol(symbol: string, marketType: 'Futures USD-M' | 'Spot USDT' | 'Spot USDC'): string {
    if (marketType === 'Spot USDC') {
      if (symbol.includes('/')) return symbol;
      if (symbol.endsWith('USDC')) return symbol.replace('USDC', '/USDC');
      return symbol.replace('USDT', '/USDC');
    } else if (marketType === 'Spot USDT') {
      if (symbol.includes('/')) return symbol;
      return symbol.replace('USDT', '/USDT');
    } else {
      return symbol.replace('USDT', '/USDT:USDT');
    }
  }
}
