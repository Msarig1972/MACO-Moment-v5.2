/**
 * ConfluenceOps.tsx
 * Multi-TF Smoothed HA + MACD Filter Strategy
 * Features: Dynamic symbols, Candles Used tab, Results tabs, Trade details modal
 */

import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine
} from 'recharts';
import { ConfluenceSoldierDeploymentModal } from './ConfluenceSoldierDeploymentModal';

interface CandleVerificationRow {
  timestamp: number;
  time: string;
  // Full OHLCV
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  // Smoothed HA
  haOpen: number;
  haClose: number;
  haColor: 'green' | 'red' | 'neutral';
  // MACD
  macdHist: number;
  macdTrend: 'rising' | 'declining' | 'flat';
  macdLine?: number;
  signalLine?: number;
}

interface TradeRecord {
  id: number;
  direction: 'long' | 'short';
  entryTime: string;
  entryTimestamp: number;
  entryPrice: number;
  exitTime: string;
  exitTimestamp: number;
  exitPrice: number;
  exitReason: string;
  exitTriggerTf: string;
  grossPnlPercent: number;
  feesPercent: number;
  slippagePercent: number;
  netPnlPercent: number;
  holdingTimeHours: number;
}

interface DebugEntry {
  timestamp: number;
  timeISO: string;
  ltfCandle: { open: number; high: number; low: number; close: number };
  forming1h: { startTime: string; percentComplete: number } | null;
  forming4h: { startTime: string; percentComplete: number } | null;
  forming1d: { startTime: string; percentComplete: number } | null;
  lastClosed1h: { time: string; haColor: string } | null;
  lastClosed4h: { time: string; haColor: string } | null;
  lastClosed1d: { time: string; haColor: string } | null;
  decision: string;
  reason: string;
  // Enhanced fields for trade-level tracking
  tradeId?: number;
  positionState: 'flat' | 'long' | 'short';
  htfStatus: {
    tf1h: 'green' | 'red' | 'neutral';
    tf4h: 'green' | 'red' | 'neutral';
    tf1d: 'green' | 'red' | 'neutral';
  };
  // Entry condition breakdown
  entryConditions?: {
    direction: string;
    longConditionsMet: boolean;
    shortConditionsMet: boolean;
    details: string;
  };
  // Exit details
  exitPrice?: number;
  exitReason?: string;
  // Entry details
  entryPrice?: number;
  slPrice?: number;
  tpPrice?: number;
}

interface BacktestResult {
  symbol: string;
  backtestDays: number;
  backtestStartTime: string;
  backtestEndTime: string;
  capital: number;
  leverage: number;
  direction: string;
  smoothingLength: number;
  useMacdFilter: boolean;
  macdFast: number;
  macdSlow: number;
  macdSignal: number;
  hardSlPercent: number;
  netRoi: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  maxDrawdown: number;
  profitFactor: number;
  avgTradePercent: number;
  avgHoldingTimeHours: number;
  tradesPerDay: number;
  tradeLog: TradeRecord[];
  equityCurve: { timestamp: number; equity: number }[];
  executionTimeMs: number;
  candleData?: {
    tf1h: CandleVerificationRow[];
    tf4h: CandleVerificationRow[];
    tf1d: CandleVerificationRow[];
    totalCandles: { tf1h: number; tf4h: number; tf1d: number };
    warmupCandles: number;
  };
  checkInterval?: string;
  warmupDays?: number;
  ltfCandlesProcessed?: number;
  htfBarsBuilt?: { tf1h: number; tf4h: number; tf1d: number };
  warmupBarsUsed?: { tf1h: number; tf4h: number; tf1d: number };
  debugLog?: DebugEntry[];
  // New: candle data for transparency (same structure as multi-option)
  metadata?: CandleFetchMetadata;
  candleDataNew?: CandleDataResponse;
}

type RegimeFit = 'good' | 'poor' | 'neutral';

interface ComboTestResult {
  comboKey?: string; // Deterministic key for traceability (PART A1)
  smoothingLength: number;
  useMacdFilter: boolean;
  tfCombination: string;
  slType: string;
  tpType: string;
  backtestDays: number;
  checkInterval: string;
  fees: number;
  slippage: number;
  reinvestmentRate: number;
  netRoi: number;
  totalTrades: number;
  winRate: number;
  maxDrawdown: number;
  profitFactor: number;
  avgTradePercent: number;
  // Risk-adjusted scoring fields
  riskScore?: number;
  slEnabled?: boolean;
  regimeFit?: RegimeFit;
  btStart?: number; // Backtest start timestamp for this period
  btEnd?: number;   // Backtest end timestamp for this period
  tradeLog?: Array<{
    id: number;
    direction: string;
    entryTime: string;
    exitTime: string;
    entryPrice: number;
    exitPrice: number;
    netPnlPercent: number;
    exitReason: string;
  }>;
}

// Candle fetch metadata from backend
interface CandleFetchMetadata {
  btStart: number;
  btStartISO: string;
  btEnd: number;
  btEndISO: string;
  warmupStart: number;
  warmupStartISO: string;
  requiredCandles: { ltf: number; tf1h: number; tf4h: number; tf1d: number };
  actualCandles: { ltf: number; tf1h: number; tf4h: number; tf1d: number };
}

// Tracked candle with source for UI display
interface TrackedCandle {
  index: number;
  timestamp: number;
  timeISO: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  source: 'native' | 'synthesized';
}

// Warmup candle (raw OHLCV without source field)
interface WarmupCandle {
  index: number;
  timestamp: number;
  timeISO: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// Warmup data per period
interface WarmupPeriodData {
  tf1h: WarmupCandle[];
  tf4h: WarmupCandle[];
  tf1d: WarmupCandle[];
  btStart: number;
  btStartISO: string;
}

// Candle data structure from API
interface CandleDataResponse {
  ltf: {
    timeframe: string;
    candles: TrackedCandle[];
    total: number;
  };
  warmup: {
    tf1h: TrackedCandle[];
    tf4h: TrackedCandle[];
    tf1d: TrackedCandle[];
  };
  // NEW: Warmup data per period for UI display
  warmupByPeriod?: Record<number, WarmupPeriodData>;
  // Configured periods for UI
  configuredPeriods?: number[];
}

interface MarketContext {
  volatility: number;
  trendStrength: number;
  regime: 'HIGH_VOLATILITY' | 'LOW_VOLATILITY' | 'NORMAL';
  trend: 'TRENDING_UP' | 'TRENDING_DOWN' | 'FLAT';
}

interface MultiOptionResult {
  symbol: string;
  totalCombinations: number;
  testedCombinations: number;
  executionTimeMs: number;
  topCombos: ComboTestResult[];
  periodResults: { period: number; topCombo: ComboTestResult }[];
  // Market context for risk scoring
  marketContext?: MarketContext;
  marketContextHeader?: string;
  marketContextRecommendation?: string;
  // New: candle data for transparency
  metadata?: CandleFetchMetadata;
  candleData?: CandleDataResponse;
  // CRITICAL: Store ACTUAL test parameters used for ReBackTest consistency
  actualTestConfig?: {
    testSmoothingLengths: number[];
    testMacdOptions: boolean[];
    testSlTypes: string[];
    testTpTypes: string[];
    testCheckIntervals: string[];
    testTfCombinations: string[];
    testPeriods: number[];
  };
}

interface ConfluenceSoldier {
  id: string;
  name?: string;
  symbol: string;
  mode: 'paper' | 'live';
  status: 'active' | 'paused' | 'stopped';
  direction: 'long' | 'short' | 'both';
  capital: number;
  equity: number;
  leverage: number;
  position: 'flat' | 'long' | 'short';
  entryPrice: number | null;
  totalTrades: number;
  winningTrades: number;
  marketType?: string;
  createdAt?: string;
  strategyType?: string;
  confluenceState?: {
    smoothingLength: number;
    haSmoothingMethod?: string;
    useMacdFilter: boolean;
    macdFast?: number;
    macdSlow?: number;
    macdSignal?: number;
    ltfTimeframe?: string;
    mtfTimeframe?: string;
    htfTimeframe?: string;
    checkInterval?: string;
    checkIntervalTf?: string;
    tfCombination?: string;
    slType?: string;
    tpType?: string;
    slMultiplier?: number;
    tpMultiplier?: number;
    atrPeriod?: number;
    useAdxFilter?: boolean;
    adxThreshold?: number;
    hardSlPercent?: number;
    tf1h?: { trend?: string; isGreen?: boolean; isRed?: boolean } | null;
    tf4h?: { trend?: string; isGreen?: boolean; isRed?: boolean } | null;
    tf1d?: { trend?: string; isGreen?: boolean; isRed?: boolean } | null;
  };
  backtestReference?: {
    backtestDays?: number;
    backtestNetRoi?: number;
    backtestWinRate?: number;
    testedSymbol?: string;
    optimizedAt?: string;
  };
  // Candle stall pause fields
  stallDetectedAt?: number;
  stallError?: string;
  stallRetryCount?: number;
  stallNextRetryAt?: number;
  stallRetryPhase?: number;
}

interface Account { id: string; name: string; }

// Safe formatting helpers for null/undefined values
const safeFixed = (value: number | null | undefined, decimals = 2): string => {
  return value == null || isNaN(value) ? '–' : value.toFixed(decimals);
};

const safePercent = (value: number | null | undefined, decimals = 2): string => {
  return value == null || isNaN(value) ? '–' : `${value.toFixed(decimals)}%`;
};

const safePF = (value: number | null | undefined): string => {
  if (value == null || isNaN(value)) return '–';
  if (!isFinite(value)) return '∞';
  return value.toFixed(2);
};

// ============================================
// HA/MACD Calculation Functions for Warmup Display
// ============================================

interface CalculatedWarmupCandle {
  index: number;
  timestamp: number;
  timeISO: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  haOpen: number;
  haClose: number;
  haColor: 'green' | 'red';
  // MACD values are null until mathematically valid
  macd: number | null;      // Valid at index >= 25 (need 26 candles for EMA26)
  signal: number | null;    // Valid at index >= 34 (need 26+9-1 = 34 candles)
  histogram: number | null; // Valid at index >= 34
  haReady: boolean;   // HA valid from candle #0
  macdReady: boolean; // MACD line valid from candle #26 (index 25)
  signalReady: boolean; // Signal/Histogram valid from candle #35 (index 34)
}

// EMA calculation helper - returns running EMA values
function calculateEMA(values: number[], period: number): number[] {
  const ema: number[] = [];
  const multiplier = 2 / (period + 1);
  
  for (let i = 0; i < values.length; i++) {
    if (i === 0) {
      ema.push(values[i]);
    } else {
      ema.push((values[i] - ema[i - 1]) * multiplier + ema[i - 1]);
    }
  }
  return ema;
}

// Calculate HA and MACD values for warmup candles
// CRITICAL: MACD values are NULL until mathematically valid:
// - MACD Line: requires 26 candles (valid at index >= 25)
// - Signal Line: requires 26 + 9 - 1 = 34 candles (valid at index >= 34)
// - Histogram: same as Signal Line (valid at index >= 34)
function calculateWarmupIndicators(
  candles: WarmupCandle[],
  smoothingLength: number = 4
): CalculatedWarmupCandle[] {
  if (candles.length === 0) return [];
  
  const result: CalculatedWarmupCandle[] = [];
  
  // First pass: Calculate raw Heikin-Ashi values
  const haOpens: number[] = [];
  const haCloses: number[] = [];
  
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    // HA Close = (O + H + L + C) / 4
    const haClose = (c.open + c.high + c.low + c.close) / 4;
    
    // HA Open: first candle = (O + C) / 2, subsequent = (prevHaOpen + prevHaClose) / 2
    let haOpen: number;
    if (i === 0) {
      haOpen = (c.open + c.close) / 2;
    } else {
      haOpen = (haOpens[i - 1] + haCloses[i - 1]) / 2;
    }
    
    haOpens.push(haOpen);
    haCloses.push(haClose);
  }
  
  // Apply smoothing (EMA) to HA values
  const smoothedHaOpens = calculateEMA(haOpens, smoothingLength);
  const smoothedHaCloses = calculateEMA(haCloses, smoothingLength);
  
  // Calculate MACD (12, 26, 9)
  const closes = candles.map(c => c.close);
  const ema12 = calculateEMA(closes, 12);
  const ema26 = calculateEMA(closes, 26);
  
  // Raw MACD line values (but not valid until index 25)
  const macdLineRaw: number[] = [];
  for (let i = 0; i < candles.length; i++) {
    macdLineRaw.push(ema12[i] - ema26[i]);
  }
  
  // Signal line (EMA of MACD line)
  const signalLineRaw = calculateEMA(macdLineRaw, 9);
  
  // Build result with VALIDITY checks
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const haOpen = smoothedHaOpens[i];
    const haClose = smoothedHaCloses[i];
    
    // VALIDITY THRESHOLDS:
    // - EMA(12) needs 12 values -> mathematically "warming up" for first 11
    // - EMA(26) needs 26 values -> mathematically "warming up" for first 25
    // - MACD Line = EMA12 - EMA26 -> valid when BOTH are valid -> index >= 25
    // - Signal = EMA(9) of MACD -> needs 9 valid MACD values -> index >= 25 + 8 = 33
    // - But standard convention: MACD valid at index 25, Signal at index 34
    const MACD_VALID_INDEX = 25;  // Candle #26 (0-indexed)
    const SIGNAL_VALID_INDEX = 34; // Candle #35 (0-indexed)
    
    const macdReady = i >= MACD_VALID_INDEX;
    const signalReady = i >= SIGNAL_VALID_INDEX;
    
    // Only return values when mathematically valid
    const macd = macdReady ? macdLineRaw[i] : null;
    const signal = signalReady ? signalLineRaw[i] : null;
    const histogram = signalReady ? (macdLineRaw[i] - signalLineRaw[i]) : null;
    
    result.push({
      index: c.index,
      timestamp: c.timestamp,
      timeISO: c.timeISO,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      haOpen,
      haClose,
      haColor: haClose > haOpen ? 'green' : 'red',
      macd,
      signal,
      histogram,
      haReady: true, // HA is valid from candle #0
      macdReady,
      signalReady
    });
  }
  
  return result;
}

// ========== DETAILS TABLE COMPONENT ==========
interface DetailsTableProps {
  candleData: CandleDataResponse;
  combo: ComboTestResult;
  tradeLog: Array<{ id: number; direction: string; entryTime: string; exitTime: string; entryPrice: number; exitPrice: number; netPnlPercent: number; exitReason: string; }>;
  btDirection: 'long' | 'short' | 'both';
  decisionPoints?: BackendDecisionPoint[];  // Backend-calculated decision points
}

interface OHLCVData {
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

interface HAData {
  open: number;
  close: number;
  color: '🟢' | '🔴' | '⚪';
}

interface MACDData {
  value: number;
  direction: '↗️' | '↘️' | '➡️';
  ready?: boolean;
}

// Backend DecisionPoint interface (matches backend DecisionPoint type)
interface BackendDecisionPoint {
  timestamp: number;
  timeISO: string;
  tfCombination?: string;
  use1h?: boolean;
  use4h?: boolean;
  use1d?: boolean;
  ltfOhlcv: { open: number; high: number; low: number; close: number; volume: number };
  progress1h: string;
  progress4h: string;
  progress1d: string;
  ohlc1h: { open: number; high: number; low: number; close: number } | null;
  ohlc4h: { open: number; high: number; low: number; close: number } | null;
  ohlc1d: { open: number; high: number; low: number; close: number } | null;
  ha1h: { open: number; close: number; color: '🟢' | '🔴' | '⚪' } | null;
  ha4h: { open: number; close: number; color: '🟢' | '🔴' | '⚪' } | null;
  ha1d: { open: number; close: number; color: '🟢' | '🔴' | '⚪' } | null;
  macd1h: { value: number; direction: '↗️' | '↘️' | '➡️'; ready: boolean } | null;
  macd4h: { value: number; direction: '↗️' | '↘️' | '➡️'; ready: boolean } | null;
  macd1d: { value: number; direction: '↗️' | '↘️' | '➡️'; ready: boolean } | null;
  position: 'FLAT' | 'LONG' | 'SHORT';
  slType: string;
  slValue: number | null;
  tpType: string;
  tpValue: number | null;
  decision: string;
  decisionReason: string;
}

interface DetailsRow {
  rowType: 'warmup_end' | 'ltf';
  timestamp: string;
  position: 'FLAT' | 'LONG' | 'SHORT';
  // Active timeframe flags for UI display
  use1h: boolean;
  use4h: boolean;
  use1d: boolean;
  // LTF OHLCV
  ltfOhlcv: OHLCVData | null;
  // HTF Progress
  progress1h: string;
  progress4h: string;
  progress1d: string;
  // HTF OHLC
  ohlc1h: OHLCVData | null;
  ohlc4h: OHLCVData | null;
  ohlc1d: OHLCVData | null;
  // HA indicators
  ha1h: HAData | null;
  ha4h: HAData | null;
  ha1d: HAData | null;
  // MACD
  useMacd: boolean;
  macd1h: MACDData | null;
  macd4h: MACDData | null;
  macd1d: MACDData | null;
  // Config
  haSmoothing: number;
  slType: string;
  slValue: number | null;
  tpType: string;
  tpValue: number | null;
  // Decision
  decision: string;
  decisionReason: string;
}

function DetailsTable({ candleData, combo, tradeLog, decisionPoints }: DetailsTableProps) {
  const checkInterval = combo.checkInterval || '15m';
  
  // CRITICAL: Select LTF candles matching the combo's check interval
  // The backend stores separate arrays: tf3m, tf15m, tf1h
  const getLtfCandles = () => {
    const ltfData = candleData.ltf as any;
    if (checkInterval === '3m' && ltfData?.tf3m?.candles?.length) {
      return ltfData.tf3m.candles;
    } else if (checkInterval === '15m' && ltfData?.tf15m?.candles?.length) {
      return ltfData.tf15m.candles;
    } else if (checkInterval === '1h' && ltfData?.tf1h?.candles?.length) {
      return ltfData.tf1h.candles;
    }
    // Fallback to default candles array
    return ltfData?.candles || [];
  };
  const ltfCandles = getLtfCandles();
  
  const periodWarmup = candleData.warmupByPeriod?.[combo.backtestDays];
  const smoothingLength = combo.smoothingLength;
  const useMacd = combo.useMacdFilter;

  // Calculate LTF candles per HTF bar based on check interval
  const intervalMins: Record<string, number> = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60 };
  const ltfMins = intervalMins[checkInterval] || 15;
  const per1h = Math.round(60 / ltfMins);
  const per4h = Math.round(240 / ltfMins);
  const per1d = Math.round(1440 / ltfMins);

  // Trade lookups by ISO timestamp
  const tradeEntries = new Map(tradeLog.map(t => [t.entryTime, t]));
  const tradeExits = new Map(tradeLog.map(t => [t.exitTime, t]));

  // Format helpers
  const fmt = (p: number | null | undefined, d = 4): string => {
    if (p === null || p === undefined || isNaN(p)) return '–';
    return p.toFixed(d);
  };
  const fmtVol = (v: number | undefined): string => {
    if (v === undefined || isNaN(v)) return '–';
    if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
    return v.toFixed(0);
  };
  const fmtOhlc = (o: OHLCVData | null): string => {
    if (!o) return '–';
    return `${fmt(o.open)}/${fmt(o.high)}/${fmt(o.low)}/${fmt(o.close)}`;
  };

  // Get HA color helper
  const getHaColor = (open: number, close: number): '🟢' | '🔴' | '⚪' => {
    if (close > open) return '🟢';
    if (close < open) return '🔴';
    return '⚪';
  };

  // Build warmup end state row with ACTUAL values
  const getWarmupEndRow = (): DetailsRow | null => {
    if (!periodWarmup) return null;
    
    // Calculate indicators for each timeframe
    const calc1h = periodWarmup.tf1h?.length ? calculateWarmupIndicators(periodWarmup.tf1h, smoothingLength) : [];
    const calc4h = periodWarmup.tf4h?.length ? calculateWarmupIndicators(periodWarmup.tf4h, smoothingLength) : [];
    const calc1d = periodWarmup.tf1d?.length ? calculateWarmupIndicators(periodWarmup.tf1d, smoothingLength) : [];
    
    // Get last and previous candles for each TF
    const last1h = calc1h[calc1h.length - 1];
    const last4h = calc4h[calc4h.length - 1];
    const last1d = calc1d[calc1d.length - 1];
    const prev1h = calc1h[calc1h.length - 2];
    const prev4h = calc4h[calc4h.length - 2];
    const prev1d = calc1d[calc1d.length - 2];
    
    // Get raw warmup candles for OHLC
    const raw1h = periodWarmup.tf1h?.[periodWarmup.tf1h.length - 1];
    const raw4h = periodWarmup.tf4h?.[periodWarmup.tf4h.length - 1];
    const raw1d = periodWarmup.tf1d?.[periodWarmup.tf1d.length - 1];
    
    // MACD direction helper
    const getDir = (curr: typeof last1h, prev: typeof prev1h): '↗️' | '↘️' => {
      if (!curr?.signalReady || curr.histogram === null || !prev || prev.histogram === null) return '↘️';
      return curr.histogram > prev.histogram ? '↗️' : '↘️';
    };

    // Parse tfCombination to determine active TFs
    const tfCombo = combo.tfCombination || '1h+4h+1d';
    const warmupUse1h = tfCombo.includes('1h');
    const warmupUse4h = tfCombo.includes('4h');
    const warmupUse1d = tfCombo.includes('1d');
    
    return {
      rowType: 'warmup_end',
      timestamp: 'WARMUP END STATE',
      position: 'FLAT',
      use1h: warmupUse1h,
      use4h: warmupUse4h,
      use1d: warmupUse1d,
      ltfOhlcv: null,
      progress1h: '–', progress4h: '–', progress1d: '–',
      // HTF OHLC from raw warmup candles
      ohlc1h: raw1h ? { open: raw1h.open, high: raw1h.high, low: raw1h.low, close: raw1h.close, volume: raw1h.volume } : null,
      ohlc4h: raw4h ? { open: raw4h.open, high: raw4h.high, low: raw4h.low, close: raw4h.close, volume: raw4h.volume } : null,
      ohlc1d: raw1d ? { open: raw1d.open, high: raw1d.high, low: raw1d.low, close: raw1d.close, volume: raw1d.volume } : null,
      // HA with actual calculated values
      ha1h: last1h?.haReady ? { open: last1h.haOpen, close: last1h.haClose, color: getHaColor(last1h.haOpen, last1h.haClose) } : null,
      ha4h: last4h?.haReady ? { open: last4h.haOpen, close: last4h.haClose, color: getHaColor(last4h.haOpen, last4h.haClose) } : null,
      ha1d: last1d?.haReady ? { open: last1d.haOpen, close: last1d.haClose, color: getHaColor(last1d.haOpen, last1d.haClose) } : null,
      useMacd,
      // MACD with actual values
      macd1h: last1h?.signalReady && last1h.histogram !== null ? { value: last1h.histogram, direction: getDir(last1h, prev1h) } : null,
      macd4h: last4h?.signalReady && last4h.histogram !== null ? { value: last4h.histogram, direction: getDir(last4h, prev4h) } : null,
      macd1d: last1d?.signalReady && last1d.histogram !== null ? { value: last1d.histogram, direction: getDir(last1d, prev1d) } : null,
      haSmoothing: smoothingLength,
      slType: combo.slType || '',
      slValue: null,
      tpType: combo.tpType || '',
      tpValue: null,
      decision: 'WARMUP COMPLETE',
      decisionReason: '60 warmup candles processed per TF'
    };
  };

  // Build rows from backend decisionPoints OR fall back to LTF candles
  const buildRows = (): DetailsRow[] => {
    const rows: DetailsRow[] = [];
    
    // Add warmup end state as first row
    const warmupRow = getWarmupEndRow();
    if (warmupRow) rows.push(warmupRow);
    
    // USE BACKEND DECISION POINTS if available (preferred - has all calculated values)
    if (decisionPoints && decisionPoints.length > 0) {
      decisionPoints.forEach((dp) => {
        rows.push({
          rowType: 'ltf',
          timestamp: dp.timeISO.substring(0, 19).replace('T', ' '),
          position: dp.position,
          use1h: dp.use1h ?? true,
          use4h: dp.use4h ?? true,
          use1d: dp.use1d ?? true,
          ltfOhlcv: dp.ltfOhlcv,
          progress1h: dp.progress1h,
          progress4h: dp.progress4h,
          progress1d: dp.progress1d,
          ohlc1h: dp.ohlc1h,
          ohlc4h: dp.ohlc4h,
          ohlc1d: dp.ohlc1d,
          ha1h: dp.ha1h,
          ha4h: dp.ha4h,
          ha1d: dp.ha1d,
          useMacd,
          macd1h: dp.macd1h ? { value: dp.macd1h.value, direction: dp.macd1h.direction, ready: dp.macd1h.ready } : null,
          macd4h: dp.macd4h ? { value: dp.macd4h.value, direction: dp.macd4h.direction, ready: dp.macd4h.ready } : null,
          macd1d: dp.macd1d ? { value: dp.macd1d.value, direction: dp.macd1d.direction, ready: dp.macd1d.ready } : null,
          haSmoothing: smoothingLength,
          slType: dp.slType,
          slValue: dp.slValue,
          tpType: dp.tpType,
          tpValue: dp.tpValue,
          decision: dp.decision,
          decisionReason: dp.decisionReason
        });
      });
      return rows;
    }
    
    // FALLBACK: Build from LTF candles with HTF OHLC calculation
    let pos: 'FLAT' | 'LONG' | 'SHORT' = 'FLAT';
    let entry: typeof tradeLog[0] | null = null;
    
    // HTF forming bar trackers
    type FormingBar = { open: number; high: number; low: number; close: number; count: number };
    const forming1h: FormingBar = { open: 0, high: 0, low: 0, close: 0, count: 0 };
    const forming4h: FormingBar = { open: 0, high: 0, low: 0, close: 0, count: 0 };
    const forming1d: FormingBar = { open: 0, high: 0, low: 0, close: 0, count: 0 };
    
    // Last closed HTF bars for HA calculation
    let last1h: OHLCVData | null = null;
    let last4h: OHLCVData | null = null;
    let last1d: OHLCVData | null = null;
    
    // Previous HA values for smoothing
    let prevHa1h: HAData | null = null;
    let prevHa4h: HAData | null = null;
    let prevHa1d: HAData | null = null;
    
    // Helper to update forming bar with LTF candle
    const updateForming = (fb: FormingBar, c: any) => {
      if (fb.count === 0) {
        fb.open = c.open;
        fb.high = c.high;
        fb.low = c.low;
      } else {
        fb.high = Math.max(fb.high, c.high);
        fb.low = Math.min(fb.low, c.low);
      }
      fb.close = c.close;
      fb.count++;
    };
    
    // Helper to calculate HA from OHLC
    const calcHa = (ohlc: OHLCVData, prevHa: HAData | null): HAData => {
      const haClose = (ohlc.open + ohlc.high + ohlc.low + ohlc.close) / 4;
      const haOpen = prevHa ? (prevHa.open + prevHa.close) / 2 : (ohlc.open + ohlc.close) / 2;
      return { open: haOpen, close: haClose, color: getHaColor(haOpen, haClose) };
    };
    
    ltfCandles.forEach((c, i) => {
      const t = c.timeISO || new Date(c.timestamp).toISOString();
      const isEntry = tradeEntries.has(t);
      const isExit = tradeExits.has(t);
      
      if (isEntry) {
        const tr = tradeEntries.get(t)!;
        pos = tr.direction.toUpperCase() as 'LONG' | 'SHORT';
        entry = tr;
      }
      if (isExit) {
        pos = 'FLAT';
        entry = null;
      }
      
      // Update forming HTF bars
      updateForming(forming1h, c);
      updateForming(forming4h, c);
      updateForming(forming1d, c);
      
      // Check for bar closures
      if (forming1h.count >= per1h) {
        last1h = { open: forming1h.open, high: forming1h.high, low: forming1h.low, close: forming1h.close, volume: 0 };
        prevHa1h = calcHa(last1h, prevHa1h);
        forming1h.count = 0;
      }
      if (forming4h.count >= per4h) {
        last4h = { open: forming4h.open, high: forming4h.high, low: forming4h.low, close: forming4h.close, volume: 0 };
        prevHa4h = calcHa(last4h, prevHa4h);
        forming4h.count = 0;
      }
      if (forming1d.count >= per1d) {
        last1d = { open: forming1d.open, high: forming1d.high, low: forming1d.low, close: forming1d.close, volume: 0 };
        prevHa1d = calcHa(last1d, prevHa1d);
        forming1d.count = 0;
      }
      
      let dec = 'NO ACTION';
      let reason = '';
      if (isEntry) {
        dec = `ENTER ${tradeEntries.get(t)!.direction.toUpperCase()}`;
        reason = 'All HA aligned' + (useMacd ? ' + MACD confirmed' : '');
      } else if (isExit) {
        const exitTrade = tradeExits.get(t)!;
        dec = `EXIT ${exitTrade.direction.toUpperCase()}`;
        reason = exitTrade.exitReason || 'Exit signal';
      } else if (pos !== 'FLAT') {
        dec = 'HOLD';
        reason = 'Position active, no exit signal';
      }
      
      const prog1h = `${forming1h.count || per1h}/${per1h}`;
      const prog4h = `${forming4h.count || per4h}/${per4h}`;
      const prog1d = `${forming1d.count || per1d}/${per1d}`;
      
      // Current forming OHLC (shows live values during bar formation)
      const cur1h: OHLCVData | null = forming1h.count > 0 ? { open: forming1h.open, high: forming1h.high, low: forming1h.low, close: forming1h.close, volume: 0 } : last1h;
      const cur4h: OHLCVData | null = forming4h.count > 0 ? { open: forming4h.open, high: forming4h.high, low: forming4h.low, close: forming4h.close, volume: 0 } : last4h;
      const cur1d: OHLCVData | null = forming1d.count > 0 ? { open: forming1d.open, high: forming1d.high, low: forming1d.low, close: forming1d.close, volume: 0 } : last1d;
      
      // Parse tfCombination for fallback rows
      const tfComboFallback = combo.tfCombination || '1h+4h+1d';
      const fallbackUse1h = tfComboFallback.includes('1h');
      const fallbackUse4h = tfComboFallback.includes('4h');
      const fallbackUse1d = tfComboFallback.includes('1d');
      
      rows.push({
        rowType: 'ltf',
        timestamp: t.substring(0, 19).replace('T', ' '),
        position: pos,
        use1h: fallbackUse1h,
        use4h: fallbackUse4h,
        use1d: fallbackUse1d,
        ltfOhlcv: { open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume },
        progress1h: prog1h,
        progress4h: prog4h,
        progress1d: prog1d,
        ohlc1h: cur1h,
        ohlc4h: cur4h,
        ohlc1d: cur1d,
        ha1h: prevHa1h,
        ha4h: prevHa4h,
        ha1d: prevHa1d,
        useMacd,
        macd1h: null,
        macd4h: null,
        macd1d: null,
        haSmoothing: smoothingLength,
        slType: combo.slType || 'none',
        slValue: entry?.entryPrice ? entry.entryPrice * 0.95 : null,
        tpType: combo.tpType || 'none',
        tpValue: (combo.tpType === 'none' || !entry?.entryPrice) ? null : entry.entryPrice * 1.06,
        decision: dec,
        decisionReason: reason
      });
    });
    
    return rows;
  };

  const rows = buildRows();

  return (
    <div className="flex-1 flex flex-col border border-neutral-700 rounded-lg">
      {/* Horizontal + Vertical scrolling container */}
      <div className="flex-1 overflow-auto" style={{ maxHeight: '500px' }}>
        <table className="text-xs min-w-max">
        <thead className="sticky top-0 bg-neutral-800 z-10">
          <tr className="text-neutral-400 text-[9px]">
            <th className="p-1.5 border-b border-neutral-700 text-left whitespace-nowrap sticky left-0 bg-neutral-800 z-20">Timestamp</th>
            <th className="p-1.5 border-b border-neutral-700 whitespace-nowrap">Pos</th>
            <th className="p-1.5 border-b border-neutral-700 text-left whitespace-nowrap">LTF OHLCV</th>
            {/* 1h Group */}
            <th className="p-1.5 border-b border-neutral-700 bg-blue-900/20 whitespace-nowrap">1h Prog</th>
            <th className="p-1.5 border-b border-neutral-700 bg-blue-900/20 text-left whitespace-nowrap">1h OHLC</th>
            <th className="p-1.5 border-b border-neutral-700 bg-blue-900/20 whitespace-nowrap">1h HA</th>
            {/* 4h Group */}
            <th className="p-1.5 border-b border-neutral-700 bg-purple-900/20 whitespace-nowrap">4h Prog</th>
            <th className="p-1.5 border-b border-neutral-700 bg-purple-900/20 text-left whitespace-nowrap">4h OHLC</th>
            <th className="p-1.5 border-b border-neutral-700 bg-purple-900/20 whitespace-nowrap">4h HA</th>
            {/* 1d Group */}
            <th className="p-1.5 border-b border-neutral-700 bg-orange-900/20 whitespace-nowrap">1d Prog</th>
            <th className="p-1.5 border-b border-neutral-700 bg-orange-900/20 text-left whitespace-nowrap">1d OHLC</th>
            <th className="p-1.5 border-b border-neutral-700 bg-orange-900/20 whitespace-nowrap">1d HA</th>
            {/* MACD enabled indicator - always visible */}
            <th className="p-1.5 border-b border-neutral-700 bg-cyan-900/30 whitespace-nowrap">MACD?</th>
            {/* Histogram columns - always visible */}
            <th className="p-1.5 border-b border-neutral-700 bg-blue-900/30 whitespace-nowrap">1h Hist</th>
            <th className="p-1.5 border-b border-neutral-700 bg-purple-900/30 whitespace-nowrap">4h Hist</th>
            <th className="p-1.5 border-b border-neutral-700 bg-orange-900/30 whitespace-nowrap">1d Hist</th>
            {/* Config */}
            <th className="p-1.5 border-b border-neutral-700 whitespace-nowrap">HA S</th>
            <th className="p-1.5 border-b border-neutral-700 whitespace-nowrap">SL Type</th>
            <th className="p-1.5 border-b border-neutral-700 whitespace-nowrap">SL Val</th>
            <th className="p-1.5 border-b border-neutral-700 whitespace-nowrap">TP Type</th>
            <th className="p-1.5 border-b border-neutral-700 whitespace-nowrap">TP Val</th>
            <th className="p-1.5 border-b border-neutral-700 text-left whitespace-nowrap">Decision</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className={`border-t border-neutral-700/50 hover:bg-neutral-700/30 ${
              r.rowType === 'warmup_end' ? 'bg-purple-900/30 font-semibold' :
              (r.decision || '').includes('ENTER') ? 'bg-emerald-900/20' :
              (r.decision || '').includes('EXIT') ? 'bg-red-900/20' : ''
            }`}>
              {/* Timestamp - sticky */}
              <td className="p-1.5 font-mono text-[9px] whitespace-nowrap sticky left-0 bg-neutral-900/95 z-10">{r.timestamp}</td>
              {/* Position */}
              <td className="p-1.5 text-center">
                <span className={`px-1 py-0.5 rounded text-[8px] ${
                  r.position === 'LONG' ? 'bg-emerald-900/50 text-emerald-400' :
                  r.position === 'SHORT' ? 'bg-red-900/50 text-red-400' :
                  'bg-neutral-800 text-neutral-500'
                }`}>{r.position}</span>
              </td>
              {/* LTF OHLCV */}
              <td className="p-1.5 font-mono text-[8px] whitespace-nowrap">
                {r.ltfOhlcv ? (
                  <span title={`O=${fmt(r.ltfOhlcv.open,6)} H=${fmt(r.ltfOhlcv.high,6)} L=${fmt(r.ltfOhlcv.low,6)} C=${fmt(r.ltfOhlcv.close,6)} V=${fmtVol(r.ltfOhlcv.volume)}`}>
                    {fmt(r.ltfOhlcv.open,4)}/{fmt(r.ltfOhlcv.high,4)}/{fmt(r.ltfOhlcv.low,4)}/{fmt(r.ltfOhlcv.close,4)}/{fmtVol(r.ltfOhlcv.volume)}
                  </span>
                ) : '–'}
              </td>
              {/* 1h Group - grayed out if not active */}
              <td className={`p-1.5 text-center text-[8px] ${r.use1h !== false ? 'bg-blue-900/10' : 'bg-neutral-800/50 text-neutral-600'}`}>{r.progress1h}</td>
              <td className={`p-1.5 font-mono text-[8px] whitespace-nowrap ${r.use1h !== false ? 'bg-blue-900/10' : 'bg-neutral-800/50 text-neutral-600'}`}>{fmtOhlc(r.ohlc1h)}</td>
              <td className={`p-1.5 text-center text-[9px] ${r.use1h !== false ? 'bg-blue-900/10' : 'bg-neutral-800/50 text-neutral-600'}`}>
                {r.ha1h ? (
                  <span title={`O:${fmt(r.ha1h.open)} C:${fmt(r.ha1h.close)}`} className="cursor-help">
                    {fmt(r.ha1h.open,4)}/{fmt(r.ha1h.close,4)}/{r.ha1h.color}
                  </span>
                ) : '–'}
              </td>
              {/* 4h Group - grayed out if not active */}
              <td className={`p-1.5 text-center text-[8px] ${r.use4h !== false ? 'bg-purple-900/10' : 'bg-neutral-800/50 text-neutral-600'}`}>{r.progress4h}</td>
              <td className={`p-1.5 font-mono text-[8px] whitespace-nowrap ${r.use4h !== false ? 'bg-purple-900/10' : 'bg-neutral-800/50 text-neutral-600'}`}>{fmtOhlc(r.ohlc4h)}</td>
              <td className={`p-1.5 text-center text-[9px] ${r.use4h !== false ? 'bg-purple-900/10' : 'bg-neutral-800/50 text-neutral-600'}`}>
                {r.ha4h ? (
                  <span title={`O:${fmt(r.ha4h.open)} C:${fmt(r.ha4h.close)}`} className="cursor-help">
                    {fmt(r.ha4h.open,4)}/{fmt(r.ha4h.close,4)}/{r.ha4h.color}
                  </span>
                ) : '–'}
              </td>
              {/* 1d Group - grayed out if not active */}
              <td className={`p-1.5 text-center text-[8px] ${r.use1d !== false ? 'bg-orange-900/10' : 'bg-neutral-800/50 text-neutral-600'}`}>{r.progress1d}</td>
              <td className={`p-1.5 font-mono text-[8px] whitespace-nowrap ${r.use1d !== false ? 'bg-orange-900/10' : 'bg-neutral-800/50 text-neutral-600'}`}>{fmtOhlc(r.ohlc1d)}</td>
              <td className={`p-1.5 text-center text-[9px] ${r.use1d !== false ? 'bg-orange-900/10' : 'bg-neutral-800/50 text-neutral-600'}`}>
                {r.ha1d ? (
                  <span title={`O:${fmt(r.ha1d.open)} C:${fmt(r.ha1d.close)}`} className="cursor-help">
                    {fmt(r.ha1d.open,4)}/{fmt(r.ha1d.close,4)}/{r.ha1d.color}
                  </span>
                ) : '–'}
              </td>
              {/* MACD enabled indicator - always visible */}
              <td className="p-1.5 text-center bg-cyan-900/10 text-[10px]">{useMacd ? '✓' : '✗'}</td>
              {/* Histogram columns - grayed out if TF not active */}
              <td className={`p-1.5 text-center text-[9px] ${r.use1h !== false ? 'bg-blue-900/15' : 'bg-neutral-800/50 text-neutral-600'}`}>
                {r.macd1h ? <span title={`Histogram: ${fmt(r.macd1h.value, 6)}`}>{fmt(r.macd1h.value,4)}/{r.macd1h.direction}</span> : '–'}
              </td>
              <td className={`p-1.5 text-center text-[9px] ${r.use4h !== false ? 'bg-purple-900/15' : 'bg-neutral-800/50 text-neutral-600'}`}>
                {r.macd4h ? <span title={`Histogram: ${fmt(r.macd4h.value, 6)}`}>{fmt(r.macd4h.value,4)}/{r.macd4h.direction}</span> : '–'}
              </td>
              <td className={`p-1.5 text-center text-[9px] ${r.use1d !== false ? 'bg-orange-900/15' : 'bg-neutral-800/50 text-neutral-600'}`}>
                {r.macd1d ? <span title={`Histogram: ${fmt(r.macd1d.value, 6)}`}>{fmt(r.macd1d.value,4)}/{r.macd1d.direction}</span> : '–'}
              </td>
              {/* Config */}
              <td className="p-1.5 text-center text-[9px]">{r.haSmoothing}</td>
              <td className="p-1.5 text-center text-[8px]">{r.slType || '–'}</td>
              <td className="p-1.5 text-center text-[8px]">{r.position !== 'FLAT' && r.slValue ? fmt(r.slValue, 4) : '–'}</td>
              <td className="p-1.5 text-center text-[8px]">{r.tpType || '–'}</td>
              <td className="p-1.5 text-center text-[8px]">{r.position !== 'FLAT' && r.tpValue ? fmt(r.tpValue, 4) : '–'}</td>
              {/* Decision */}
              <td className="p-1.5">
                <span className={`px-1.5 py-0.5 rounded text-[9px] font-medium whitespace-nowrap ${
                  (r.decision || '').includes('ENTER') ? 'bg-emerald-600 text-white' :
                  (r.decision || '').includes('EXIT') ? 'bg-amber-600 text-white' :
                  r.decision === 'HOLD' ? 'bg-neutral-700 text-neutral-300' :
                  r.decision === 'WARMUP COMPLETE' ? 'bg-purple-600 text-white' :
                  'text-neutral-500'
                }`} title={r.decisionReason || ''}>{r.decision || '–'}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      {/* Legend footer */}
      <div className="p-2 text-[9px] text-neutral-500 border-t border-neutral-700 bg-neutral-800/50 flex-shrink-0">
        <span className="mr-3">🟢 = Bullish (C&gt;O)</span>
        <span className="mr-3">🔴 = Bearish (C&lt;O)</span>
        <span className="mr-3">↗️ = Rising</span>
        <span className="mr-3">↘️ = Declining</span>
        <span className="mr-3">HA S = Smoothing Level</span>
        <span>Showing {rows.length} rows ({ltfCandles.length} LTF candles + warmup)</span>
      </div>
    </div>
  );
}

export default function ConfluenceOps() {
  const navigate = useNavigate();
  
  // Symbols state (dynamic fetching)
  const [symbols, setSymbols] = useState<string[]>([]);
  const [loadingSymbols, setLoadingSymbols] = useState(false);

  // Soldiers state
  const [soldiers, setSoldiers] = useState<ConfluenceSoldier[]>([]);
  const [loading, setLoading] = useState(true);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [selectedSoldier, setSelectedSoldier] = useState<ConfluenceSoldier | null>(null);
  
  // Delete soldier state
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deletingSoldier, setDeletingSoldier] = useState<ConfluenceSoldier | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Backtest configuration
  const [btSymbol, setBtSymbol] = useState('BTCUSDT');
  const [btMarketType, setBtMarketType] = useState<'Futures USD-M' | 'Spot USDT'>('Futures USD-M');
  const [btBacktestDays, setBtBacktestDays] = useState(30);
  const [btCapital, setBtCapital] = useState(1000);
  const [btLeverage, setBtLeverage] = useState(10);
  const [btDirection, setBtDirection] = useState<'long' | 'short' | 'both'>('long');
  const [btSmoothingLength, setBtSmoothingLength] = useState(5);
  const [btUseMacdFilter, setBtUseMacdFilter] = useState(true);
  const [btMacdFast, setBtMacdFast] = useState(12);
  const [btMacdSlow, setBtMacdSlow] = useState(26);
  const [btMacdSignal, setBtMacdSignal] = useState(9);
  const [btHardSlPercent, setBtHardSlPercent] = useState(3.0);

  // Backtest state
  const [backtestRunning, setBtRunning] = useState(false);
  const [backtestResult, setBacktestResult] = useState<BacktestResult | null>(null);
  const [backtestError, setBtError] = useState<string | null>(null);

  // Multi-option testing state
  const [multiOptionResult, setMultiOptionResult] = useState<MultiOptionResult | null>(null);
  const [multiOptionRunning, setMultiOptionRunning] = useState(false);
  
  // Individual "Test All" checkboxes
  const [testAllSmoothing, setTestAllSmoothing] = useState(false);
  const [testAllMacd, setTestAllMacd] = useState(false);
  const [testAllSlTypes, setTestAllSlTypes] = useState(false);
  const [testAllTpTypes, setTestAllTpTypes] = useState(false);
  const [testAllIntervals, setTestAllIntervals] = useState(false);
  
  // MUST HAVE SL filter - excludes strategies without stop loss from results
  const [filterMustHaveSl, setFilterMustHaveSl] = useState(false);
  
  // Table sorting state for Multi-Option Results
  type SortColumn = 'riskScore' | 'netRoi' | 'totalTrades' | 'winRate' | 'maxDrawdown' | 'profitFactor';
  const [sortColumn, setSortColumn] = useState<SortColumn>('riskScore');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
  
  // Backtest period groups
  const [btPeriodGroup, setBtPeriodGroup] = useState<'1' | '3' | '7' | '1+3' | 'allShort' | '14' | '21' | '30' | 'allLong'>('30');
  
  // SL/TP Options
  const [btSlType, setBtSlType] = useState<'atr1x' | 'atr2x' | 'atr3x' | 'none'>('atr2x');
  const [btTpType, setBtTpType] = useState<'none' | '2x' | '3x' | '4x' | '5x'>('none');
  const [btTfCombination, setBtTfCombination] = useState<'1h+4h+1d' | '1h+4h' | '1h+1d' | '4h+1d' | '1h' | '4h' | '1d'>('1h+4h+1d');
  const [tfComboMode, setTfComboMode] = useState<'single' | 'all' | 'no1h'>('single');
  
  // Cost & Reinvestment
  const [btFees, setBtFees] = useState(0.04);
  const [btSlippage, setBtSlippage] = useState(0.02);
  const [btReinvestmentRate, setBtReinvestmentRate] = useState(0);
  
  // Comparison data
  const [comparisonData, setComparisonData] = useState<{ strategy: string; roi: number; trades: number; winRate: number } | null>(null);
  const [loadingComparison, setLoadingComparison] = useState(false);

  // Main tabs above results (Candles / Warmup / Results) - PART 2
  const [mainTab, setMainTab] = useState<'candles' | 'warmup' | 'results'>('results');
  
  // Results sub-tabs
  const [resultsTab, setResultsTab] = useState<'metrics' | 'candles' | 'trades' | 'debug'>('metrics');
  const [candlesTf, setCandlesTf] = useState<'1h' | '4h' | '1d'>('1h');
  
  // Candles tab TF selector
  const [candlesTabTf, setCandlesTabTf] = useState<'3m' | '15m' | '1h' | '4h' | '1d'>('3m');
  
  // Warmup tab TF selector  
  const [warmupTabTf, setWarmupTabTf] = useState<'1h' | '4h' | '1d'>('1h');
  
  // Candle pagination - Enhanced with configurable items per page
  const [candlePage, setCandlePage] = useState(1);
  const [candlesPerPage, setCandlesPerPage] = useState(50);
  
  // Candles sub-tab: 'backtest' or 'warmup' (within the main Candles tab)
  const [candlesSubTab, setCandlesSubTab] = useState<'backtest' | 'warmup'>('backtest');
  
  // Check interval for backtest
  const [btCheckInterval, setBtCheckInterval] = useState<'3m' | '15m' | '1h' | '15m+1h'>('1h');

  // Trade details modal
  const [selectedTrade, setSelectedTrade] = useState<TradeRecord | null>(null);
  
  // Combo trade log modal
  const [selectedComboLog, setSelectedComboLog] = useState<ComboTestResult | null>(null);

  // Debug mode for LAF backtest
  const [btDebugMode, setBtDebugMode] = useState(false);
  const [btUseLafEngine, setBtUseLafEngine] = useState(true);

  // Debug combo modal state (for multi-option test debugging)
  const [debugComboResult, setDebugComboResult] = useState<BacktestResult | null>(null);
  const [debugComboRunning, setDebugComboRunning] = useState(false);
  const [debugComboConfig, setDebugComboConfig] = useState<ComboTestResult | null>(null);
  // PART 6: Unified popup tabs - Overview, Details, Warmup, Trades
  const [debugModalTab, setDebugModalTab] = useState<'overview' | 'details' | 'warmup' | 'trades'>('overview');

  // Deploy state
  const [deployAccountId, setDeployAccountId] = useState('');
  const [deployMode, setDeployMode] = useState<'paper' | 'live'>('paper');
  const [deployCheckInterval, setDeployCheckInterval] = useState('3m');
  const [deploying, setDeploying] = useState(false);
  
  // Soldier deployment modal state
  const [showDeployModal, setShowDeployModal] = useState(false);
  const [deployComboConfig, setDeployComboConfig] = useState<ComboTestResult | null>(null);
  const [deployComboRank, setDeployComboRank] = useState(1);

  // Fetch symbols based on market type
  const fetchSymbols = useCallback(async (mktType: string) => {
    setLoadingSymbols(true);
    try {
      const endpoint = mktType === 'Futures USD-M' ? '/api/symbols/futures' : '/api/symbols/spot?quote=USDT';
      const res = await fetch(endpoint);
      if (res.ok) {
        const data = await res.json();
        const list = data.symbols || [];
        setSymbols(list);
        if (list.length > 0 && !list.includes(btSymbol)) setBtSymbol(list[0]);
      }
    } catch (err) {
      console.error('Failed to fetch symbols:', err);
    } finally {
      setLoadingSymbols(false);
    }
  }, [btSymbol]);

  useEffect(() => { fetchSymbols(btMarketType); }, [btMarketType, fetchSymbols]);

  // Fetch soldiers
  const fetchSoldiers = useCallback(async () => {
    try {
      const res = await fetch('/api/soldiers/confluence');
      if (res.ok) {
        const data = await res.json();
        setSoldiers(data.soldiers || []);
      }
    } catch (err) { console.error('Error fetching soldiers:', err); }
    finally { setLoading(false); }
  }, []);

  // Fetch accounts - use /api/accounts/config for account config with id and displayName
  const fetchAccounts = useCallback(async () => {
    try {
      const res = await fetch('/api/accounts/config');
      if (res.ok) {
        const data = await res.json();
        // Map API response to Account interface
        const mappedAccounts = (data.accounts || []).map((a: any) => ({
          id: a.id,
          name: a.displayName || a.id,
          type: a.active !== false ? 'live' : 'paper',
          exchange: a.exchange
        }));
        setAccounts(mappedAccounts);
        if (mappedAccounts.length > 0 && !deployAccountId) setDeployAccountId(mappedAccounts[0].id);
      }
    } catch (err) { console.error('Error fetching accounts:', err); }
  }, [deployAccountId]);

  useEffect(() => {
    fetchSoldiers();
    fetchAccounts();
    const interval = setInterval(fetchSoldiers, 10000);
    return () => clearInterval(interval);
  }, [fetchSoldiers, fetchAccounts]);

  // Delete soldier handler
  const handleDeleteSoldier = async (soldier: ConfluenceSoldier) => {
    // Check if soldier has open position
    if (soldier.position && soldier.position !== 'flat') {
      setDeleteError(`Cannot delete soldier with open ${soldier.position.toUpperCase()} position. Close the position first.`);
      return;
    }
    
    setDeleting(true);
    setDeleteError(null);
    
    try {
      // Use the confluence-specific delete endpoint (soldiers stored in DB, not files)
      const res = await fetch(`/api/soldiers/confluence/${soldier.id}`, { method: 'DELETE' });
      const data = await res.json();
      
      if (!res.ok) {
        throw new Error(data.error || 'Failed to delete soldier');
      }
      
      // Success - close modals and refresh soldiers list
      setShowDeleteConfirm(false);
      setDeletingSoldier(null);
      setSelectedSoldier(null);
      await fetchSoldiers();
    } catch (err: any) {
      setDeleteError(err.message || 'Failed to delete soldier');
    } finally {
      setDeleting(false);
    }
  };

  // Helper: Get periods based on group selection
  const getPeriodsFromGroup = (): number[] => {
    switch (btPeriodGroup) {
      case '1': return [1];
      case '3': return [3];
      case '7': return [7];
      case '1+3': return [1, 3];
      case 'allShort': return [1, 3, 7];
      case '14': return [14];
      case '21': return [21];
      case '30': return [30];
      case 'allLong': return [14, 21, 30];
      default: return [30];
    }
  };

  // Check if any multi-option testing is enabled
  const isMultiOptionTest = testAllSmoothing || testAllMacd || testAllSlTypes || testAllTpTypes || testAllIntervals || tfComboMode !== 'single' || btCheckInterval === '15m+1h' || btPeriodGroup === '1+3' || btPeriodGroup === 'allShort' || btPeriodGroup === 'allLong';

  // Auto-disable Debug Mode when multi-option test is enabled
  useEffect(() => {
    if (isMultiOptionTest && btDebugMode) {
      setBtDebugMode(false);
    }
  }, [isMultiOptionTest, btDebugMode]);

  // Generate a deterministic combo key for traceability (PART A1)
  const generateComboKey = (combo: ComboTestResult): string => {
    return `${btSymbol}|${combo.backtestDays}d|${combo.checkInterval}|${combo.tfCombination}|S${combo.smoothingLength}|MACD${combo.useMacdFilter}|${combo.slType}|${combo.tpType}|F${combo.fees}|SL${combo.slippage}`;
  };

  // View details for a combo - USE EXISTING DATA, don't re-run backtest (CRITICAL FIX)
  // Fetch decision points from single backtest API for detailed view
  const runDebugCombo = async (combo: ComboTestResult) => {
    setDebugComboRunning(true);
    setDebugComboConfig(combo);
    
    const comboKey = generateComboKey(combo);
    console.log(`[View Details] Opening combo: ${comboKey}`);
    console.log(`[View Details] Summary metrics: ROI=${combo.netRoi?.toFixed(2)}%, Trades=${combo.totalTrades}, Win%=${combo.winRate?.toFixed(1)}%`);
    
    // FETCH DECISION POINTS AND TRADE LOG from single backtest endpoint
    // This ensures HA and MACD values are populated from first row (seeded from warmup)
    let decisionPointsFromApi: BackendDecisionPoint[] = [];
    let tradeLogFromApi: any[] = [];
    try {
      const res = await fetch('/api/backtest/confluence/laf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: btSymbol,
          marketType: btMarketType === 'Futures USD-M' ? 'futures' : 'spot',
          backtestDays: combo.backtestDays,
          capital: btCapital,
          leverage: btLeverage,
          direction: btDirection,
          smoothingLength: combo.smoothingLength,
          useMacdFilter: combo.useMacdFilter,
          macdFast: btMacdFast,
          macdSlow: btMacdSlow,
          macdSignal: btMacdSignal,
          tfCombination: combo.tfCombination,
          slType: combo.slType,
          hardSlPercent: 3.0,
          tpType: combo.tpType,
          fees: combo.fees,
          slippage: combo.slippage,
          checkInterval: combo.checkInterval
        })
      });
      if (res.ok) {
        const data = await res.json();
        decisionPointsFromApi = data.decisionPoints || [];
        tradeLogFromApi = data.tradeLog || [];
        console.log(`[View Details] Fetched ${decisionPointsFromApi.length} decision points, ${tradeLogFromApi.length} trades from API`);
      }
    } catch (err) {
      console.error('[View Details] Failed to fetch decision points:', err);
    }
    
    // Construct BacktestResult-like object from the combo's existing data
    // Use combo metrics (to match summary) but API decision points (for detailed view)
    const resultFromCombo: BacktestResult = {
      symbol: btSymbol,
      backtestDays: combo.backtestDays,
      backtestStartTime: multiOptionResult?.metadata?.btStartISO || '',
      backtestEndTime: multiOptionResult?.metadata?.btEndISO || '',
      capital: btCapital,
      leverage: btLeverage,
      direction: btDirection,
      smoothingLength: combo.smoothingLength,
      useMacdFilter: combo.useMacdFilter,
      macdFast: btMacdFast,
      macdSlow: btMacdSlow,
      macdSignal: btMacdSignal,
      hardSlPercent: 3.0,
      // Use the EXACT same metrics from the combo (to match summary row)
      netRoi: combo.netRoi,
      totalTrades: combo.totalTrades,
      winningTrades: (tradeLogFromApi.length > 0 ? tradeLogFromApi : combo.tradeLog || []).filter(t => t.netPnlPercent > 0).length,
      losingTrades: (tradeLogFromApi.length > 0 ? tradeLogFromApi : combo.tradeLog || []).filter(t => t.netPnlPercent <= 0).length,
      winRate: combo.winRate,
      maxDrawdown: combo.maxDrawdown,
      profitFactor: combo.profitFactor,
      avgTradePercent: combo.avgTradePercent,
      avgHoldingTimeHours: 0,
      tradesPerDay: combo.totalTrades / Math.max(combo.backtestDays, 1),
      // Use trade log from API if available, otherwise fall back to combo
      tradeLog: (tradeLogFromApi.length > 0 ? tradeLogFromApi : combo.tradeLog || []).map((t, i) => ({
        id: t.id || i,
        direction: t.direction as 'long' | 'short',
        entryTime: t.entryTime,
        entryTimestamp: new Date(t.entryTime).getTime(),
        entryPrice: t.entryPrice,
        exitTime: t.exitTime,
        exitTimestamp: new Date(t.exitTime).getTime(),
        exitPrice: t.exitPrice,
        exitReason: t.exitReason,
        exitTriggerTf: '',
        grossPnlPercent: t.netPnlPercent,
        feesPercent: combo.fees,
        slippagePercent: combo.slippage,
        netPnlPercent: t.netPnlPercent,
        holdingTimeHours: (new Date(t.exitTime).getTime() - new Date(t.entryTime).getTime()) / (1000 * 60 * 60)
      })),
      equityCurve: [],
      executionTimeMs: 0,
      checkInterval: combo.checkInterval,
      debugLog: []
    };

    // CRITICAL: Update combo config with decision points and trigger React re-render
    // Must create new object reference for React to detect the change
    const comboWithDecisionPoints = { ...combo, decisionPoints: decisionPointsFromApi };
    setDebugComboConfig(comboWithDecisionPoints);

    console.log(`[View Details] Popup metrics: ROI=${resultFromCombo.netRoi?.toFixed(2)}%, Trades=${resultFromCombo.totalTrades}, Win%=${resultFromCombo.winRate?.toFixed(1)}%`);
    console.log(`[View Details] Decision points: ${decisionPointsFromApi.length}`);
    
    setDebugComboResult(resultFromCombo);
    setDebugComboRunning(false);
  };

  // Run backtest
  const runBacktest = async () => {
    if (isMultiOptionTest) {
      runMultiOptionTest();
      return;
    }
    setBtRunning(true);
    setBtError(null);
    setBacktestResult(null);
    setMultiOptionResult(null);
    try {
      // Use LAF endpoint for lookahead-free backtest
      const endpoint = btUseLafEngine ? '/api/backtest/confluence/laf' : '/api/backtest/confluence';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: btSymbol,
          marketType: btMarketType === 'Futures USD-M' ? 'futures' : 'spot',
          backtestDays: getPeriodsFromGroup()[0],
          capital: btCapital,
          leverage: btLeverage,
          direction: btDirection,
          smoothingLength: btSmoothingLength,
          useMacdFilter: btUseMacdFilter,
          macdFast: btMacdFast,
          macdSlow: btMacdSlow,
          macdSignal: btMacdSignal,
          tfCombination: btTfCombination,
          slType: btSlType,
          hardSlPercent: 3.0,
          tpType: btTpType,
          fees: btFees,
          slippage: btSlippage,
          reinvestmentRate: btReinvestmentRate,
          checkInterval: btCheckInterval,
          debugMode: btDebugMode,
          warmupDays: 60
        })
      });
      if (!res.ok) { const err = await res.json(); throw new Error(err.error || 'Backtest failed'); }
      const result = await res.json();
      setBacktestResult(result);
      setResultsTab(btDebugMode && result.debugLog?.length > 0 ? 'debug' : 'metrics');
    } catch (err: any) { setBtError(err.message); }
    finally { setBtRunning(false); }
  };

  // Run multi-option test with individual checkboxes
  const runMultiOptionTest = async () => {
    setMultiOptionRunning(true);
    setBtError(null);
    setBacktestResult(null);
    setMultiOptionResult(null);
    try {
      // Build test arrays based on individual checkboxes
      const testSmoothingLengths = testAllSmoothing ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] : [btSmoothingLength];
      const testMacdOptions = testAllMacd ? [true, false] : [btUseMacdFilter];
      const testSlTypes = testAllSlTypes ? ['atr1x', 'atr2x', 'atr3x', 'none'] : [btSlType];
      const testTpTypes = testAllTpTypes ? ['none', '2x', '3x', '4x', '5x'] : [btTpType];
      const testCheckIntervals = testAllIntervals 
        ? ['3m', '15m', '1h'] 
        : (btCheckInterval === '15m+1h' ? ['15m', '1h'] : [btCheckInterval]);
      const testTfCombos = tfComboMode === 'all' 
        ? ['1h+4h+1d', '1h+4h', '1h+1d', '4h+1d', '1h', '4h', '1d'] 
        : tfComboMode === 'no1h'
        ? ['4h+1d', '4h', '1d']
        : [btTfCombination];
      const testPeriods = getPeriodsFromGroup();

      // DEBUG: Log test configuration
      console.log(`[Multi-Test] MACD Config: testAllMacd=${testAllMacd}, btUseMacdFilter=${btUseMacdFilter}, testMacdOptions=${JSON.stringify(testMacdOptions)}`);
      console.log(`[Multi-Test] TF Combos: tfComboMode=${tfComboMode}, testTfCombos=${JSON.stringify(testTfCombos)}`);

      // Use LAF multi-option endpoint (lookahead-free)
      const res = await fetch('/api/backtest/confluence/laf/multi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: btSymbol,
          marketType: btMarketType === 'Futures USD-M' ? 'futures' : 'spot',
          capital: btCapital,
          leverage: btLeverage,
          direction: btDirection,
          warmupDays: 60,
          testSmoothingLengths,
          testMacdOptions,
          testTfCombinations: testTfCombos,
          testSlTypes,
          testTpTypes,
          testPeriods,
          testCheckIntervals,
          macdFast: btMacdFast,
          macdSlow: btMacdSlow,
          macdSignal: btMacdSignal,
          hardSlPercent: 3.0,
          fees: btFees,
          slippage: btSlippage
        })
      });
      if (!res.ok) { const err = await res.json(); throw new Error(err.error || 'Multi-option test failed'); }
      const result = await res.json();
      // CRITICAL: Attach actual test parameters to result for ReBackTest consistency
      result.actualTestConfig = {
        testSmoothingLengths,
        testMacdOptions,
        testSlTypes,
        testTpTypes,
        testCheckIntervals,
        testTfCombinations: testTfCombos,
        testPeriods
      };
      setMultiOptionResult(result);
    } catch (err: any) { setBtError(err.message); }
    finally { setMultiOptionRunning(false); }
  };

  // Deploy soldier
  const deployBacktestedSoldier = async () => {
    if (!backtestResult) {
      setBtError('No backtest result available to deploy. Run a backtest first (single backtest), or deploy from a top combo using the 🎖️ button.');
      return;
    }
    if (!deployAccountId) {
      setBtError('No account selected. Please select an account before deploying.');
      return;
    }
    setDeploying(true);
    try {
      const res = await fetch('/api/soldiers/confluence/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: backtestResult.symbol, accountId: deployAccountId, mode: deployMode,
          direction: btDirection, capital: btCapital, leverage: btLeverage,
          marketType: btMarketType, smoothingLength: btSmoothingLength,
          useMacdFilter: btUseMacdFilter, macdFast: btMacdFast, macdSlow: btMacdSlow,
          macdSignal: btMacdSignal, checkIntervalTf: deployCheckInterval, hardSlPercent: btHardSlPercent
        })
      });
      if (!res.ok) { const err = await res.json(); throw new Error(err.error); }
      await fetchSoldiers();
    } catch (err: any) { setBtError(err.message); }
    finally { setDeploying(false); }
  };

  const getTFIndicator = (tf: { isGreen?: boolean; isRed?: boolean } | null | undefined) => {
    if (!tf) return '❓';
    return tf.isGreen ? '🟢' : tf.isRed ? '🔴' : '⚪';
  };

  // Export results to CSV
  const exportResultsToCsv = () => {
    if (!multiOptionResult) return;
    const headers = ['Rank', 'Smoothing', 'MACD', 'TFs', 'SL', 'TP', 'Days', 'Fees%', 'Slip%', 'Reinvest%', 'ROI%', 'Trades', 'WinRate%', 'MaxDD%', 'PF', 'AvgTrade%'];
    const rows = multiOptionResult.topCombos.map((c, i) => [
      i + 1, c.smoothingLength, c.useMacdFilter ? 'ON' : 'OFF', c.tfCombination,
      c.slType, c.tpType, c.backtestDays, c.fees, c.slippage, c.reinvestmentRate,
      c.netRoi.toFixed(2), c.totalTrades, c.winRate.toFixed(1), c.maxDrawdown.toFixed(1),
      c.profitFactor === Infinity ? '∞' : c.profitFactor.toFixed(2), c.avgTradePercent.toFixed(2)
    ]);
    const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `confluence_${btSymbol}_results.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Compare to MA/Trend Hunter
  const compareToMaTrendHunter = async () => {
    if (!backtestResult) return;
    setLoadingComparison(true);
    try {
      const res = await fetch('/api/backtest/trendhunter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: btSymbol,
          marketType: btMarketType === 'Futures USD-M' ? 'futures' : 'spot',
          backtestDays: btBacktestDays,
          capital: btCapital,
          leverage: btLeverage,
          direction: btDirection,
          fees: btFees,
          slippage: btSlippage
        })
      });
      if (res.ok) {
        const result = await res.json();
        setComparisonData({
          strategy: 'TrendHunter',
          roi: result.netRoi || result.bestResult?.netRoi || 0,
          trades: result.totalTrades || result.bestResult?.totalTrades || 0,
          winRate: result.winRate || result.bestResult?.winRate || 0
        });
      }
    } catch (err) {
      console.error('Comparison failed:', err);
    } finally {
      setLoadingComparison(false);
    }
  };

  // Pre-fill settings from best combo
  const applyBestCombo = (combo: ComboTestResult) => {
    setBtSmoothingLength(combo.smoothingLength);
    setBtUseMacdFilter(combo.useMacdFilter);
    setBtTfCombination(combo.tfCombination as any);
    setBtSlType(combo.slType as any);
    setBtTpType(combo.tpType as any);
    setBtBacktestDays(combo.backtestDays);
    // Reset all test options when applying a combo
    setTestAllSmoothing(false);
    setTestAllMacd(false);
    setTestAllSlTypes(false);
    setTestAllTpTypes(false);
    setTestAllIntervals(false);
  };

  // Open deployment modal for a combo
  const openDeployModal = (combo: ComboTestResult, rank: number) => {
    console.log('[ConfluenceOps] Opening deploy modal with combo:', {
      smoothingLength: combo.smoothingLength,
      checkInterval: combo.checkInterval,
      tfCombination: combo.tfCombination,
      slType: combo.slType,
      tpType: combo.tpType,
      useMacdFilter: combo.useMacdFilter
    });
    setDeployComboConfig(combo);
    setDeployComboRank(rank);
    setShowDeployModal(true);
  };

  // Handle soldier deployment from modal
  const handleDeploySoldier = async (config: any) => {
    console.log('[ConfluenceOps] Deploying soldier with config:', {
      smoothingLength: config.smoothingLength,
      checkInterval: config.checkInterval,
      htfTimeframe: config.htfTimeframe,
      ltfTimeframe: config.ltfTimeframe,
      mtfTimeframe: config.mtfTimeframe,
      enableMacdFilter: config.enableMacdFilter
    });
    try {
      const res = await fetch('/api/soldiers/confluence/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config)
      });
      
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || 'Failed to deploy soldier');
      }
      
      const data = await res.json();
      alert(`Soldier ${data.soldierId || config.name} deployed successfully!`);
      fetchSoldiers();
    } catch (err: any) {
      alert(`Deployment failed: ${err.message}`);
      throw err;
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">🔀 Confluence</h1>
          <p className="text-neutral-400 text-sm">Multi-TF Smoothed HA + MACD Filter</p>
        </div>
      </div>

      {/* BACKTEST ENGINE */}
      <div className="bg-neutral-900/50 border border-neutral-800 rounded-xl p-6">
        <h2 className="text-lg font-semibold text-white mb-4">📊 Backtest Engine</h2>
        <div className="grid lg:grid-cols-3 gap-6">
          {/* Config Panel */}
          <div className="lg:col-span-1 bg-neutral-800/50 border border-neutral-700 rounded-xl p-5 space-y-4">
            <h3 className="text-sm font-medium text-neutral-300 border-b border-neutral-700 pb-2">Configuration</h3>
            
            {/* Market Type */}
            <div>
              <label className="text-xs text-neutral-400 block mb-1">Market Type</label>
              <select value={btMarketType} onChange={(e) => setBtMarketType(e.target.value as any)}
                className="w-full bg-neutral-700 border border-neutral-600 rounded px-3 py-2 text-sm text-white">
                <option value="Futures USD-M">Futures USD-M</option>
                <option value="Spot USDT">Spot USDT</option>
              </select>
            </div>

            {/* Symbol */}
            <div>
              <label className="text-xs text-neutral-400 block mb-1">Symbol {loadingSymbols && '(loading...)'}</label>
              <select value={btSymbol} onChange={(e) => setBtSymbol(e.target.value)}
                className="w-full bg-neutral-700 border border-neutral-600 rounded px-3 py-2 text-sm text-white">
                {symbols.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>

            {/* Smoothing Length with Test All checkbox */}
            <div className="border border-neutral-700 rounded-lg p-3">
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs text-neutral-400">Smoothing Length (1-10)</label>
                <label className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" checked={testAllSmoothing} onChange={(e) => setTestAllSmoothing(e.target.checked)}
                    className="rounded bg-neutral-700 border-neutral-600" />
                  <span className={testAllSmoothing ? 'text-purple-400' : 'text-neutral-500'}>Test All (1-10)</span>
                </label>
              </div>
              {!testAllSmoothing && (
                <input type="number" min={1} max={10} value={btSmoothingLength}
                  onChange={(e) => setBtSmoothingLength(Number(e.target.value))}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded px-3 py-2 text-sm text-white" />
              )}
              {testAllSmoothing && <div className="text-xs text-purple-400 bg-purple-900/20 rounded p-2">Testing: 1, 2, 3, 4, 5, 6, 7, 8, 9, 10</div>}
            </div>

            {/* MACD Filter with Compare checkbox */}
            <div className="border border-neutral-700 rounded-lg p-3">
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs text-neutral-400">MACD Filter</label>
                <label className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" checked={testAllMacd} onChange={(e) => setTestAllMacd(e.target.checked)}
                    className="rounded bg-neutral-700 border-neutral-600" />
                  <span className={testAllMacd ? 'text-purple-400' : 'text-neutral-500'}>Compare ON/OFF</span>
                </label>
              </div>
              {!testAllMacd && (
                <button onClick={() => { console.log(`[MACD Toggle] Changing from ${btUseMacdFilter} to ${!btUseMacdFilter}`); setBtUseMacdFilter(!btUseMacdFilter); }}
                  className={`w-full px-3 py-2 rounded text-sm font-medium border-2 ${btUseMacdFilter ? 'bg-emerald-600 text-white border-emerald-400' : 'bg-red-900/50 text-red-300 border-red-600'}`}>
                  {btUseMacdFilter ? '✓ MACD ON - Click to disable' : '✗ MACD OFF - Click to enable'}
                </button>
              )}
              {!testAllMacd && (
                <div className={`text-xs mt-1 p-1 rounded text-center ${btUseMacdFilter ? 'bg-emerald-900/30 text-emerald-400' : 'bg-red-900/30 text-red-400'}`}>
                  Will test: MACD {btUseMacdFilter ? 'ENABLED' : 'DISABLED'}
                </div>
              )}
              {testAllMacd && <div className="text-xs text-purple-400 bg-purple-900/20 rounded p-2">Testing: MACD ON vs OFF (both)</div>}
            </div>

            {/* MACD Parameters (only shown when MACD is ON and not testing all) */}
            {btUseMacdFilter && !testAllMacd && (
              <div className="grid grid-cols-3 gap-2">
                <div><label className="text-xs text-neutral-400 block mb-1">Fast</label>
                  <input type="number" value={btMacdFast} onChange={(e) => setBtMacdFast(Number(e.target.value))}
                    className="w-full bg-neutral-700 border border-neutral-600 rounded px-2 py-1 text-sm text-white" /></div>
                <div><label className="text-xs text-neutral-400 block mb-1">Slow</label>
                  <input type="number" value={btMacdSlow} onChange={(e) => setBtMacdSlow(Number(e.target.value))}
                    className="w-full bg-neutral-700 border border-neutral-600 rounded px-2 py-1 text-sm text-white" /></div>
                <div><label className="text-xs text-neutral-400 block mb-1">Signal</label>
                  <input type="number" value={btMacdSignal} onChange={(e) => setBtMacdSignal(Number(e.target.value))}
                    className="w-full bg-neutral-700 border border-neutral-600 rounded px-2 py-1 text-sm text-white" /></div>
              </div>
            )}

            {/* Direction */}
            <div>
              <label className="text-xs text-neutral-400 block mb-1">Direction</label>
              <select value={btDirection} onChange={(e) => setBtDirection(e.target.value as any)}
                className="w-full bg-neutral-700 border border-neutral-600 rounded px-3 py-2 text-sm text-white">
                <option value="long">Long Only</option>
                <option value="short">Short Only</option>
                <option value="both">Both</option>
              </select>
            </div>

            {/* Capital & Leverage */}
            <div className="grid grid-cols-2 gap-2">
              <div><label className="text-xs text-neutral-400 block mb-1">Capital ($)</label>
                <input type="number" value={btCapital} onChange={(e) => setBtCapital(Number(e.target.value))}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded px-3 py-2 text-sm text-white" /></div>
              <div><label className="text-xs text-neutral-400 block mb-1">Leverage</label>
                <input type="number" value={btLeverage} onChange={(e) => setBtLeverage(Number(e.target.value))}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded px-3 py-2 text-sm text-white"
                  disabled={btMarketType === 'Spot USDT'} /></div>
            </div>

            {/* TF Combination with multi-mode selector */}
            <div className="border border-neutral-700 rounded-lg p-3">
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs text-neutral-400">TF Combination</label>
                <select value={tfComboMode} onChange={(e) => setTfComboMode(e.target.value as any)}
                  className="bg-neutral-700 border border-neutral-600 rounded px-2 py-0.5 text-xs text-white">
                  <option value="single">Single TF</option>
                  <option value="all">All 7 TFs</option>
                  <option value="no1h">4h+1d, 4h, 1d Only</option>
                </select>
              </div>
              {tfComboMode === 'single' && (
                <select value={btTfCombination} onChange={(e) => setBtTfCombination(e.target.value as any)}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded px-3 py-2 text-sm text-white">
                  <optgroup label="All Timeframes">
                    <option value="1h+4h+1d">1h + 4h + 1d (Confluence)</option>
                  </optgroup>
                  <optgroup label="Two Timeframes">
                    <option value="1h+4h">1h + 4h (Short-to-Medium)</option>
                    <option value="1h+1d">1h + 1d (Short-to-Long)</option>
                    <option value="4h+1d">4h + 1d (Medium-to-Long)</option>
                  </optgroup>
                  <optgroup label="Single Timeframe">
                    <option value="1h">1h only (Ultra-short)</option>
                    <option value="4h">4h only (Swing)</option>
                    <option value="1d">1d only (Position)</option>
                  </optgroup>
                </select>
              )}
              {tfComboMode === 'all' && <div className="text-xs text-purple-400 bg-purple-900/20 rounded p-2">Testing: All 7 TF combinations</div>}
              {tfComboMode === 'no1h' && <div className="text-xs text-cyan-400 bg-cyan-900/20 rounded p-2">Testing: 4h+1d, 4h, 1d (no 1h combos)</div>}
            </div>

            {/* SL Type with Test All checkbox */}
            <div className="border border-neutral-700 rounded-lg p-3">
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs text-neutral-400">Stop Loss Type</label>
                <label className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" checked={testAllSlTypes} onChange={(e) => setTestAllSlTypes(e.target.checked)}
                    className="rounded bg-neutral-700 border-neutral-600" />
                  <span className={testAllSlTypes ? 'text-purple-400' : 'text-neutral-500'}>Test All SL Types</span>
                </label>
              </div>
              {!testAllSlTypes && (
                <select value={btSlType} onChange={(e) => setBtSlType(e.target.value as any)}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded px-3 py-2 text-sm text-white">
                  <option value="atr1x">ATR 1x</option>
                  <option value="atr2x">ATR 2x</option>
                  <option value="atr3x">ATR 3x</option>
                  <option value="none">No SL</option>
                </select>
              )}
              {testAllSlTypes && <div className="text-xs text-purple-400 bg-purple-900/20 rounded p-2">Testing: ATR 1x, ATR 2x, ATR 3x, No SL</div>}
            </div>

            {/* TP Type with Test All checkbox */}
            <div className="border border-neutral-700 rounded-lg p-3">
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs text-neutral-400">Take Profit</label>
                <label className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" checked={testAllTpTypes} onChange={(e) => setTestAllTpTypes(e.target.checked)}
                    className="rounded bg-neutral-700 border-neutral-600" />
                  <span className={testAllTpTypes ? 'text-purple-400' : 'text-neutral-500'}>Test All TP Options</span>
                </label>
              </div>
              {!testAllTpTypes && (
                <select value={btTpType} onChange={(e) => setBtTpType(e.target.value as any)}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded px-3 py-2 text-sm text-white">
                  <option value="none">No TP (Exit on signal)</option>
                  <option value="2x">2x SL Distance</option>
                  <option value="3x">3x SL Distance</option>
                  <option value="4x">4x SL Distance</option>
                  <option value="5x">5x SL Distance</option>
                </select>
              )}
              {testAllTpTypes && <div className="text-xs text-purple-400 bg-purple-900/20 rounded p-2">Testing: No TP, 2x, 3x, 4x, 5x</div>}
            </div>

            {/* Backtest Period - Grouped Dropdowns */}
            <div className="border border-neutral-700 rounded-lg p-3">
              <label className="text-xs text-neutral-400 block mb-2">Backtest Period</label>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-neutral-500 block mb-1">Short-term</label>
                  <select value={['1', '3', '7', '1+3', 'allShort'].includes(btPeriodGroup) ? btPeriodGroup : ''} 
                    onChange={(e) => e.target.value && setBtPeriodGroup(e.target.value as any)}
                    className="w-full bg-neutral-700 border border-neutral-600 rounded px-2 py-1.5 text-sm text-white">
                    <option value="">--</option>
                    <option value="1">1 Day</option>
                    <option value="3">3 Days</option>
                    <option value="7">7 Days</option>
                    <option value="1+3">1d + 3d only</option>
                    <option value="allShort">All Short (1+3+7)</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs text-neutral-500 block mb-1">Long-term</label>
                  <select value={['14', '21', '30', 'allLong'].includes(btPeriodGroup) ? btPeriodGroup : ''} 
                    onChange={(e) => e.target.value && setBtPeriodGroup(e.target.value as any)}
                    className="w-full bg-neutral-700 border border-neutral-600 rounded px-2 py-1.5 text-sm text-white">
                    <option value="">--</option>
                    <option value="14">14 Days</option>
                    <option value="21">21 Days</option>
                    <option value="30">30 Days</option>
                    <option value="allLong">All Long (14+21+30)</option>
                  </select>
                </div>
              </div>
              {(btPeriodGroup === '1+3' || btPeriodGroup === 'allShort' || btPeriodGroup === 'allLong') && (
                <div className="text-xs text-purple-400 bg-purple-900/20 rounded p-2 mt-2">
                  Testing: {btPeriodGroup === '1+3' ? '1, 3 days' : btPeriodGroup === 'allShort' ? '1, 3, 7 days' : '14, 21, 30 days'}
                </div>
              )}
            </div>

            {/* Check Interval with Test All checkbox */}
            <div className="border border-neutral-700 rounded-lg p-3">
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs text-neutral-400">Check Interval</label>
                <label className="flex items-center gap-1.5 text-xs">
                  <input type="checkbox" checked={testAllIntervals} onChange={(e) => setTestAllIntervals(e.target.checked)}
                    className="rounded bg-neutral-700 border-neutral-600" />
                  <span className={testAllIntervals ? 'text-purple-400' : 'text-neutral-500'}>Test All Intervals</span>
                </label>
              </div>
              {!testAllIntervals && (
                <select value={btCheckInterval} onChange={(e) => setBtCheckInterval(e.target.value as any)}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded px-3 py-2 text-sm text-white">
                  <option value="3m">Every 3 minutes</option>
                  <option value="15m">Every 15 minutes</option>
                  <option value="1h">Every 1 hour</option>
                  <option value="15m+1h">15m + 1h only</option>
                </select>
              )}
              {testAllIntervals && <div className="text-xs text-purple-400 bg-purple-900/20 rounded p-2">Testing: 3m, 15m, 1h intervals</div>}
              {!testAllIntervals && btCheckInterval === '15m+1h' && <div className="text-xs text-purple-400 bg-purple-900/20 rounded p-2 mt-2">Testing: 15m, 1h intervals (no 3m)</div>}
            </div>

            {/* Debug Mode Toggle */}
            <div className={`border rounded-lg p-3 ${isMultiOptionTest ? 'border-neutral-700 bg-neutral-800/30 opacity-60' : 'border-amber-700/50 bg-amber-900/10'}`}>
              <div className="flex items-center justify-between">
                <div>
                  <label className={`text-xs font-medium ${isMultiOptionTest ? 'text-neutral-500' : 'text-amber-400'}`}>🔍 Debug Mode (LAF Validation)</label>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    {isMultiOptionTest ? 'Only available for single backtests' : 'Show decision log to verify no lookahead bias'}
                  </p>
                </div>
                <button 
                  onClick={() => !isMultiOptionTest && setBtDebugMode(!btDebugMode)}
                  disabled={isMultiOptionTest}
                  title={isMultiOptionTest ? 'Debug mode only available for single backtests. Use "🔍 Debug" button on combo results instead.' : ''}
                  className={`px-3 py-1.5 rounded text-xs font-medium transition-colors ${
                    isMultiOptionTest ? 'bg-neutral-700 text-neutral-500 cursor-not-allowed' :
                    btDebugMode ? 'bg-amber-600 text-white' : 'bg-neutral-700 text-neutral-400 hover:bg-neutral-600'
                  }`}>
                  {btDebugMode ? 'ON' : 'OFF'}
                </button>
              </div>
              {btDebugMode && !isMultiOptionTest && (
                <div className="mt-2 text-xs text-amber-300/70 bg-amber-900/20 rounded p-2">
                  ⚠️ Debug mode limits log to first 100 decision points. Check interval determines decision frequency.
                </div>
              )}
              {isMultiOptionTest && (
                <div className="mt-2 text-xs text-neutral-500 bg-neutral-800/50 rounded p-2">
                  💡 After multi-option test, use "🔍 Debug" button on any combo to validate it.
                </div>
              )}
            </div>

            {/* Fee & Slippage */}
            <div className="border-t border-neutral-700 pt-3">
              <label className="text-xs text-neutral-400 block mb-2">Cost Settings</label>
              <div className="grid grid-cols-2 gap-2">
                <div><label className="text-xs text-neutral-500 block mb-1">Fee/side (%)</label>
                  <input type="number" step="0.01" value={btFees} onChange={(e) => setBtFees(Number(e.target.value))}
                    className="w-full bg-neutral-700 border border-neutral-600 rounded px-2 py-1 text-sm text-white" /></div>
                <div><label className="text-xs text-neutral-500 block mb-1">Slippage/side (%)</label>
                  <input type="number" step="0.01" value={btSlippage} onChange={(e) => setBtSlippage(Number(e.target.value))}
                    className="w-full bg-neutral-700 border border-neutral-600 rounded px-2 py-1 text-sm text-white" /></div>
              </div>
            </div>

            {/* Reinvestment Rate */}
            <div>
              <label className="text-xs text-neutral-400 block mb-1">Reinvestment Rate (%)</label>
              <div className="flex items-center gap-2">
                <input type="range" min={0} max={100} value={btReinvestmentRate}
                  onChange={(e) => setBtReinvestmentRate(Number(e.target.value))}
                  className="flex-1" />
                <span className="text-white text-sm w-12 text-right">{btReinvestmentRate}%</span>
              </div>
              <div className="text-xs text-neutral-500 mt-1">
                {btReinvestmentRate === 0 ? 'Fixed position size' : btReinvestmentRate === 100 ? 'Full compounding' : 'Partial compounding'}
              </div>
            </div>

            {/* Combo Count Summary */}
            {isMultiOptionTest && (
              <div className="border-t border-neutral-700 pt-3">
                <div className="text-xs text-purple-400 bg-purple-900/20 rounded p-2">
                  <div className="font-medium mb-1">🧪 Multi-Option Test Mode</div>
                  <div className="text-neutral-400">
                    {(testAllSmoothing ? 10 : 1) * (testAllMacd ? 2 : 1) * (testAllSlTypes ? 5 : 1) * (testAllTpTypes ? 5 : 1) * (testAllIntervals ? 3 : btCheckInterval === '15m+1h' ? 2 : 1) * getPeriodsFromGroup().length} combinations will be tested
                  </div>
                </div>
              </div>
            )}

            <button onClick={runBacktest} disabled={backtestRunning || multiOptionRunning || loadingSymbols}
              className={`w-full ${isMultiOptionTest ? 'bg-purple-600 hover:bg-purple-700' : 'bg-blue-600 hover:bg-blue-700'} disabled:bg-neutral-700 text-white font-medium py-2 rounded-lg`}>
              {backtestRunning || multiOptionRunning ? '⏳ Running...' : isMultiOptionTest ? '🧪 Run Multi-Option Test' : '📊 Run Backtest'}
            </button>
            {backtestError && <div className="text-red-400 text-xs">{backtestError}</div>}
          </div>

          {/* Results Panel */}
          <div className="lg:col-span-2 bg-neutral-800/50 border border-neutral-700 rounded-xl p-5">
            {/* Main Tabs: Candles / Warmup / Results - Always visible when results exist */}
            {(multiOptionResult || backtestResult) && (
              <div className="flex gap-1 border-b border-neutral-700 mb-4">
                <button onClick={() => setMainTab('candles')}
                  className={`px-4 py-2 text-sm font-medium rounded-t-lg transition-colors ${mainTab === 'candles' ? 'bg-cyan-700 text-white' : 'text-neutral-400 hover:text-white hover:bg-neutral-700/50'}`}>
                  🕯️ Candles
                </button>
                <button onClick={() => setMainTab('warmup')}
                  className={`px-4 py-2 text-sm font-medium rounded-t-lg transition-colors ${mainTab === 'warmup' ? 'bg-amber-700 text-white' : 'text-neutral-400 hover:text-white hover:bg-neutral-700/50'}`}>
                  🔥 Warmup
                </button>
                <button onClick={() => setMainTab('results')}
                  className={`px-4 py-2 text-sm font-medium rounded-t-lg transition-colors ${mainTab === 'results' ? 'bg-emerald-700 text-white' : 'text-neutral-400 hover:text-white hover:bg-neutral-700/50'}`}>
                  📊 Results
                </button>
              </div>
            )}

            {/* ========== CANDLES TAB (ENHANCED) - With sub-tabs for Backtest/Warmup and full pagination ========== */}
            {mainTab === 'candles' && (multiOptionResult?.candleData || backtestResult?.candleDataNew) && (() => {
              const candleData = multiOptionResult?.candleData || backtestResult?.candleDataNew;
              const metadata = multiOptionResult?.metadata || backtestResult?.metadata;
              if (!candleData) return null;
              
              // Get LTF timeframe from data
              const ltfTf = candleData.ltf.timeframe as '3m' | '15m' | '1h';
              
              // Calculate expected candle counts for each timeframe based on backtest period
              const btDurationMs = metadata ? (metadata.btEnd - metadata.btStart) : 0;
              const expectedCounts: Record<string, number> = {
                '3m': Math.floor(btDurationMs / (3 * 60 * 1000)),
                '15m': Math.floor(btDurationMs / (15 * 60 * 1000)),
                '1h': Math.floor(btDurationMs / (60 * 60 * 1000)),
                '4h': Math.floor(btDurationMs / (4 * 60 * 60 * 1000)),
                '1d': Math.floor(btDurationMs / (24 * 60 * 60 * 1000))
              };
              
              // Get candles based on TF selection (backtest only - warmup is in separate tab)
              let currentCandles: TrackedCandle[] = [];
              let currentCount = 0;
              let expectedCount = 0;
              let displayLabel = '';
              
              // Backtest period candles - check for each LTF timeframe
              if (candlesTabTf === '3m') {
                const tf3mData = (candleData.ltf as any).tf3m;
                currentCandles = tf3mData?.candles || [];
                currentCount = tf3mData?.total || 0;
                displayLabel = '3m';
              } else if (candlesTabTf === '15m') {
                const tf15mData = (candleData.ltf as any).tf15m;
                currentCandles = tf15mData?.candles || [];
                currentCount = tf15mData?.total || 0;
                displayLabel = '15m';
              } else if (candlesTabTf === '1h') {
                const tf1hData = (candleData.ltf as any).tf1h;
                currentCandles = tf1hData?.candles || [];
                currentCount = tf1hData?.total || 0;
                displayLabel = '1h';
              }
              expectedCount = expectedCounts[candlesTabTf] || currentCount;
              
              // Pagination calculations
              const totalPages = Math.max(1, Math.ceil(currentCandles.length / candlesPerPage));
              const safePage = Math.min(candlePage, totalPages);
              const startIdx = (safePage - 1) * candlesPerPage;
              const endIdx = Math.min(startIdx + candlesPerPage, currentCandles.length);
              const pageCandles = currentCandles.slice(startIdx, endIdx);
              
              return (
                <div className="space-y-4">
                  {/* Header with BT period info */}
                  <div className="flex items-center justify-between">
                    <h3 className="text-lg font-semibold text-white">🕯️ Candle Data Viewer</h3>
                    {metadata && (
                      <div className="text-xs text-neutral-400">
                        BT: <span className="text-cyan-400">{metadata.btStartISO?.split('T')[0]}</span> → 
                        <span className="text-cyan-400">{metadata.btEndISO?.split('T')[0]}</span>
                      </div>
                    )}
                  </div>

                  {/* TF Selector - LTF timeframes only (warmup is in separate tab) */}
                  <div className="flex items-center gap-4">
                    <div className="flex gap-1">
                      {(['3m', '15m', '1h'] as const).map(tf => {
                        const tfData = tf === '3m' ? (candleData.ltf as any).tf3m :
                                      tf === '15m' ? (candleData.ltf as any).tf15m :
                                      (candleData.ltf as any).tf1h;
                        const count = tfData?.total || 0;
                        const hasData = count > 0;
                        return (
                          <button key={tf} onClick={() => { setCandlesTabTf(tf); setCandlePage(1); }}
                            className={`px-3 py-1.5 text-xs rounded flex items-center gap-1 ${
                              candlesTabTf === tf 
                                ? 'bg-cyan-600 text-white' 
                                : hasData 
                                  ? 'bg-neutral-700 text-neutral-300 hover:text-white hover:bg-neutral-600'
                                  : 'bg-neutral-800 text-neutral-500 hover:bg-neutral-700'
                            }`}>
                            {tf}
                            <span className={`text-[10px] ${hasData ? 'opacity-75' : 'opacity-50'}`}>({count})</span>
                          </button>
                        );
                      })}
                    </div>
                    
                    {/* Counter display */}
                    <div className="text-sm font-medium px-3 py-1 rounded bg-cyan-900/30 text-cyan-400">
                      {displayLabel}: {currentCount} / {expectedCount}
                      {currentCount === expectedCount && <span className="ml-1">✓</span>}
                    </div>
                  </div>

                  {/* Pagination Controls */}
                  {currentCandles.length > 0 && (
                    <div className="flex items-center justify-between bg-neutral-800/50 rounded-lg px-3 py-2">
                      <div className="flex items-center gap-2">
                        <button onClick={() => setCandlePage(1)} disabled={safePage === 1}
                          className="px-2 py-1 text-xs bg-neutral-700 rounded disabled:opacity-30 hover:bg-neutral-600">⏮ First</button>
                        <button onClick={() => setCandlePage(p => Math.max(1, p - 1))} disabled={safePage === 1}
                          className="px-2 py-1 text-xs bg-neutral-700 rounded disabled:opacity-30 hover:bg-neutral-600">◀ Prev</button>
                        <span className="text-sm text-neutral-300 mx-2">
                          Page <input type="number" min={1} max={totalPages} value={safePage} 
                            onChange={(e) => setCandlePage(Math.max(1, Math.min(totalPages, Number(e.target.value) || 1)))}
                            className="w-12 px-1 py-0.5 text-center bg-neutral-700 rounded text-white mx-1" /> of {totalPages}
                        </span>
                        <button onClick={() => setCandlePage(p => Math.min(totalPages, p + 1))} disabled={safePage === totalPages}
                          className="px-2 py-1 text-xs bg-neutral-700 rounded disabled:opacity-30 hover:bg-neutral-600">Next ▶</button>
                        <button onClick={() => setCandlePage(totalPages)} disabled={safePage === totalPages}
                          className="px-2 py-1 text-xs bg-neutral-700 rounded disabled:opacity-30 hover:bg-neutral-600">Last ⏭</button>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-neutral-400">Per page:</span>
                        <select value={candlesPerPage} onChange={(e) => { setCandlesPerPage(Number(e.target.value)); setCandlePage(1); }}
                          className="bg-neutral-700 text-white text-xs rounded px-2 py-1">
                          <option value={20}>20</option>
                          <option value={50}>50</option>
                          <option value={100}>100</option>
                          <option value={200}>200</option>
                        </select>
                        <span className="text-xs text-neutral-500">
                          Showing {startIdx + 1}-{endIdx} of {currentCandles.length}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Candle Table */}
                  {currentCandles.length > 0 ? (
                    <div className="max-h-80 overflow-auto border border-neutral-700 rounded">
                      <table className="w-full text-xs">
                        <thead className="sticky top-0 bg-neutral-800 z-10">
                          <tr className="text-neutral-400">
                            <th className="text-left p-2 border-b border-neutral-700">#</th>
                            <th className="text-left p-2 border-b border-neutral-700">Timestamp (ISO)</th>
                            <th className="text-right p-2 border-b border-neutral-700">Open</th>
                            <th className="text-right p-2 border-b border-neutral-700">High</th>
                            <th className="text-right p-2 border-b border-neutral-700">Low</th>
                            <th className="text-right p-2 border-b border-neutral-700">Close</th>
                            <th className="text-right p-2 border-b border-neutral-700">Volume</th>
                            <th className="text-center p-2 border-b border-neutral-700">Source</th>
                            <th className="text-center p-2 border-b border-neutral-700">Type</th>
                          </tr>
                        </thead>
                        <tbody>
                          {pageCandles.map((c, i) => (
                            <tr key={startIdx + i} className="border-t border-neutral-700/50 hover:bg-neutral-700/30">
                              <td className="p-2 text-neutral-500">{startIdx + i + 1}</td>
                              <td className="p-2 text-neutral-300 font-mono text-[10px]">{c.timeISO}</td>
                              <td className="p-2 text-right text-white">{c.open.toFixed(2)}</td>
                              <td className="p-2 text-right text-emerald-400">{c.high.toFixed(2)}</td>
                              <td className="p-2 text-right text-red-400">{c.low.toFixed(2)}</td>
                              <td className="p-2 text-right text-white font-medium">{c.close.toFixed(2)}</td>
                              <td className="p-2 text-right text-neutral-500">{(c.volume / 1000).toFixed(1)}K</td>
                              <td className="p-2 text-center">
                                <span className={`px-1.5 py-0.5 rounded text-[10px] ${c.source === 'native' ? 'bg-blue-900/50 text-blue-400' : 'bg-purple-900/50 text-purple-400'}`}>
                                  {c.source}
                                </span>
                              </td>
                              <td className="p-2 text-center">
                                <span className="px-1.5 py-0.5 rounded text-[10px] bg-cyan-900/50 text-cyan-400">BT</span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-8 text-center">
                      <div className="text-neutral-400 mb-2">
                        No {candlesTabTf} candles available. LTF candles are only fetched for the configured check interval ({ltfTf}).
                      </div>
                      {candlesTabTf !== ltfTf && (
                        <button onClick={() => setCandlesTabTf(ltfTf)}
                          className="px-4 py-2 bg-cyan-700 text-white rounded text-sm hover:bg-cyan-600">
                          View {ltfTf} candles ({candleData.ltf.total} available)
                        </button>
                      )}
                    </div>
                  )}

                  {/* Info footer */}
                  <div className="text-xs text-neutral-500 bg-neutral-800/30 rounded p-2">
                    📊 <strong>Backtest Period:</strong> LTF candles from BT_START to BT_END. These are decision points - system evaluates signals at each candle.
                  </div>
                </div>
              );
            })()}

            {/* ========== WARMUP TAB - Enhanced with tabs by timeframe and tables per period ========== */}
            {mainTab === 'warmup' && (multiOptionResult?.candleData || backtestResult?.candleDataNew) && (() => {
              const candleData = multiOptionResult?.candleData || backtestResult?.candleDataNew;
              if (!candleData) return null;
              
              // Get configured periods (default to [7] if not available)
              const periods = candleData.configuredPeriods || [7];
              const warmupByPeriod = candleData.warmupByPeriod || {};
              
              // Helper to get candles for a specific timeframe and period
              const getWarmupCandles = (tf: '1h' | '4h' | '1d', period: number): WarmupCandle[] => {
                const periodData = warmupByPeriod[period];
                if (!periodData) return [];
                return tf === '1h' ? periodData.tf1h : tf === '4h' ? periodData.tf4h : periodData.tf1d;
              };
              
              // Get BT_START for a period
              const getBtStartISO = (period: number): string => {
                return warmupByPeriod[period]?.btStartISO || 'N/A';
              };
              
              return (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-lg font-semibold text-white">🔥 Warmup Candles (Native HTF)</h3>
                    <div className="text-xs text-neutral-400">
                      Indicator seeding data • {periods.length} period{periods.length > 1 ? 's' : ''} configured
                    </div>
                  </div>

                  {/* Info Banner */}
                  <div className="bg-amber-900/20 border border-amber-700/50 rounded-lg p-3 text-xs">
                    <div className="text-amber-400 font-medium mb-1">📍 Dynamic Warmup Per Period</div>
                    <div className="text-neutral-300">
                      Each backtest period has its own 60-candle warmup ending exactly at that period's BT_START.
                      HA/MACD values are calculated sequentially from oldest to newest candle.
                    </div>
                  </div>

                  {/* Timeframe Tabs (1h / 4h / 1d) */}
                  <div className="flex gap-2 border-b border-neutral-700 pb-2">
                    {(['1h', '4h', '1d'] as const).map(tf => {
                      // Count total candles across all periods for this TF
                      const totalCandles = periods.reduce((sum, p) => sum + getWarmupCandles(tf, p).length, 0);
                      return (
                        <button key={tf} onClick={() => setWarmupTabTf(tf)}
                          className={`px-4 py-2 text-sm font-medium rounded-t transition-colors ${
                            warmupTabTf === tf 
                              ? 'bg-amber-600 text-white border-b-2 border-amber-400' 
                              : 'text-neutral-400 hover:text-white hover:bg-neutral-700/50'
                          }`}>
                          {tf} <span className="text-xs opacity-75">({totalCandles} total)</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Tables for each period */}
                  <div className="space-y-6 max-h-[600px] overflow-y-auto pr-2">
                    {periods.sort((a, b) => a - b).map(period => {
                      const rawCandles = getWarmupCandles(warmupTabTf, period);
                      const calculatedCandles = calculateWarmupIndicators(rawCandles, btSmoothingLength);
                      const btStartISO = getBtStartISO(period);
                      
                      return (
                        <div key={period} className="border border-neutral-700 rounded-lg overflow-hidden">
                          {/* Table Header */}
                          <div className="bg-neutral-800 px-3 py-2 flex items-center justify-between border-b border-neutral-700">
                            <div className="text-sm font-medium text-amber-400">
                              Warmup Candles for {warmupTabTf} - {period}-day backtest
                            </div>
                            <div className="text-xs text-neutral-400">
                              {calculatedCandles.length} candles • BT_START: <span className="text-cyan-400 font-mono">{btStartISO}</span>
                            </div>
                          </div>
                          
                          {/* Scrollable Table */}
                          <div className="max-h-64 overflow-auto">
                            <table className="w-full text-xs">
                              <thead className="sticky top-0 bg-neutral-800 z-10">
                                <tr className="text-neutral-400">
                                  <th className="text-left p-2 border-b border-neutral-700 whitespace-nowrap">#</th>
                                  <th className="text-left p-2 border-b border-neutral-700 whitespace-nowrap">Timestamp (UTC)</th>
                                  <th className="text-right p-2 border-b border-neutral-700 whitespace-nowrap">O</th>
                                  <th className="text-right p-2 border-b border-neutral-700 whitespace-nowrap">H</th>
                                  <th className="text-right p-2 border-b border-neutral-700 whitespace-nowrap">L</th>
                                  <th className="text-right p-2 border-b border-neutral-700 whitespace-nowrap">C</th>
                                  <th className="text-right p-2 border-b border-neutral-700 whitespace-nowrap">V</th>
                                  <th className="text-center p-2 border-b border-neutral-700 bg-blue-900/20 whitespace-nowrap">HA/O</th>
                                  <th className="text-center p-2 border-b border-neutral-700 bg-blue-900/20 whitespace-nowrap">HA/C</th>
                                  <th className="text-center p-2 border-b border-neutral-700 bg-blue-900/20 whitespace-nowrap">HA Color</th>
                                  <th className="text-center p-2 border-b border-neutral-700 bg-purple-900/20 whitespace-nowrap">MACD</th>
                                  <th className="text-center p-2 border-b border-neutral-700 bg-purple-900/20 whitespace-nowrap">Signal</th>
                                  <th className="text-center p-2 border-b border-neutral-700 bg-purple-900/20 whitespace-nowrap">Hist</th>
                                </tr>
                              </thead>
                              <tbody>
                                {calculatedCandles.length === 0 ? (
                                  <tr>
                                    <td colSpan={13} className="p-4 text-center text-neutral-500">
                                      No warmup data available for {period}-day period
                                    </td>
                                  </tr>
                                ) : (
                                  calculatedCandles.map((c, i) => (
                                    <tr key={i} className={`border-t border-neutral-700/50 hover:bg-neutral-700/30 ${c.signalReady ? '' : 'opacity-60'}`}>
                                      <td className="p-1.5 text-neutral-500">{c.index}</td>
                                      <td className="p-1.5 text-neutral-300 font-mono text-[10px]">{c.timeISO}</td>
                                      <td className="p-1.5 text-right text-white">{c.open.toFixed(4)}</td>
                                      <td className="p-1.5 text-right text-emerald-400">{c.high.toFixed(4)}</td>
                                      <td className="p-1.5 text-right text-red-400">{c.low.toFixed(4)}</td>
                                      <td className="p-1.5 text-right text-white font-medium">{c.close.toFixed(4)}</td>
                                      <td className="p-1.5 text-right text-neutral-400">{(c.volume / 1000).toFixed(1)}K</td>
                                      <td className="p-1.5 text-center bg-blue-900/10 text-blue-300">{c.haOpen.toFixed(4)}</td>
                                      <td className="p-1.5 text-center bg-blue-900/10 text-blue-300">{c.haClose.toFixed(4)}</td>
                                      <td className="p-1.5 text-center bg-blue-900/10">
                                        <span className={`inline-block w-3 h-3 rounded-full ${c.haColor === 'green' ? 'bg-emerald-500' : 'bg-red-500'}`}></span>
                                      </td>
                                      <td className={`p-1.5 text-center bg-purple-900/10 ${c.macd !== null ? 'text-purple-300' : 'text-neutral-600'}`}>
                                        {c.macd !== null ? c.macd.toFixed(6) : '–'}
                                      </td>
                                      <td className={`p-1.5 text-center bg-purple-900/10 ${c.signal !== null ? 'text-purple-300' : 'text-neutral-600'}`}>
                                        {c.signal !== null ? c.signal.toFixed(6) : '–'}
                                      </td>
                                      <td className={`p-1.5 text-center bg-purple-900/10 ${c.histogram !== null ? (c.histogram >= 0 ? 'text-emerald-400' : 'text-red-400') : 'text-neutral-600'}`}>
                                        {c.histogram !== null ? c.histogram.toFixed(6) : '–'}
                                      </td>
                                    </tr>
                                  ))
                                )}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Footer Note */}
                  <div className="text-xs text-neutral-500 bg-neutral-800/30 rounded p-2">
                    <strong>Legend:</strong> HA/O = Heikin-Ashi Open (smoothed, valid from candle #0), HA/C = Heikin-Ashi Close (smoothed), 
                    MACD = 12,26,9 standard. <strong>Readiness:</strong> MACD valid at candle #26 (index 25), Signal/Hist valid at candle #35 (index 34).
                    "–" indicates value not yet mathematically valid. Rows with opacity are still warming up.
                  </div>
                </div>
              );
            })()}

            {/* ========== RESULTS TAB ========== */}
            {mainTab === 'results' && multiOptionResult && (
              <div className="space-y-4">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-lg font-semibold text-white">🧪 Multi-Option Test Results</h3>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-neutral-400">
                      {multiOptionResult.testedCombinations}/{multiOptionResult.totalCombinations} combos in {(multiOptionResult.executionTimeMs/1000).toFixed(1)}s
                    </span>
                    <button onClick={exportResultsToCsv}
                      className="px-3 py-1 bg-neutral-700 hover:bg-neutral-600 text-white text-xs rounded">
                      📥 Export CSV
                    </button>
                  </div>
                </div>

                {/* Market Context Header - Sticky */}
                {multiOptionResult.marketContextHeader && (
                  <div className="sticky top-0 z-10 bg-gradient-to-r from-blue-900/80 to-purple-900/80 border border-blue-500/30 rounded-lg p-3 mb-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-sm font-bold text-blue-200">📊 {multiOptionResult.marketContextHeader}</div>
                        <div className="text-xs text-blue-300/80 mt-1">{multiOptionResult.marketContextRecommendation}</div>
                      </div>
                      <div className="text-xs text-neutral-400">
                        Volatility: {((multiOptionResult.marketContext?.volatility ?? 0) * 100).toFixed(1)}% | 
                        Trend: {multiOptionResult.marketContext?.trend?.replace('_', ' ') || 'N/A'}
                      </div>
                    </div>
                  </div>
                )}

                {/* Top 25 Combinations */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="text-sm font-medium text-neutral-300">🏆 Top 25 Combinations (by Risk Score)</h4>
                    <label className="flex items-center gap-2 text-xs">
                      <input 
                        type="checkbox" 
                        checked={filterMustHaveSl} 
                        onChange={(e) => setFilterMustHaveSl(e.target.checked)}
                        className="rounded bg-neutral-700 border-neutral-600 text-red-500"
                      />
                      <span className={filterMustHaveSl ? 'text-red-400 font-medium' : 'text-neutral-400'}>
                        🛡️ MUST HAVE SL (exclude no-SL strategies)
                      </span>
                    </label>
                  </div>
                  <div className="max-h-[600px] overflow-y-auto overflow-x-auto">
                    <table className="text-xs min-w-[1400px]">
                      <thead className="sticky top-0 bg-neutral-800 z-10">
                        <tr className="text-neutral-400">
                          <th className="text-left p-1 whitespace-nowrap">#</th>
                          <th className="text-center p-1 whitespace-nowrap">Smooth</th>
                          <th className="text-center p-1 whitespace-nowrap">MACD</th>
                          <th className="text-left p-1 whitespace-nowrap">TFs</th>
                          <th className="text-left p-1 whitespace-nowrap">SL</th>
                          <th className="text-left p-1 whitespace-nowrap">TP</th>
                          <th className="text-center p-1 whitespace-nowrap">Days</th>
                          <th className="text-center p-1 whitespace-nowrap">Intv</th>
                          <th 
                            className="text-right p-1 cursor-pointer hover:text-white select-none whitespace-nowrap"
                            onClick={() => {
                              if (sortColumn === 'netRoi') setSortDirection(d => d === 'desc' ? 'asc' : 'desc');
                              else { setSortColumn('netRoi'); setSortDirection('desc'); }
                            }}
                            title="Sort by ROI"
                          >
                            ROI%{sortColumn === 'netRoi' && <span className="ml-1">{sortDirection === 'desc' ? '↓' : '↑'}</span>}
                          </th>
                          <th 
                            className="text-right p-1 cursor-pointer hover:text-white select-none whitespace-nowrap"
                            onClick={() => {
                              if (sortColumn === 'totalTrades') setSortDirection(d => d === 'desc' ? 'asc' : 'desc');
                              else { setSortColumn('totalTrades'); setSortDirection('desc'); }
                            }}
                            title="Sort by Trades"
                          >
                            Trades{sortColumn === 'totalTrades' && <span className="ml-1">{sortDirection === 'desc' ? '↓' : '↑'}</span>}
                          </th>
                          <th 
                            className="text-right p-1 cursor-pointer hover:text-white select-none whitespace-nowrap"
                            onClick={() => {
                              if (sortColumn === 'winRate') setSortDirection(d => d === 'desc' ? 'asc' : 'desc');
                              else { setSortColumn('winRate'); setSortDirection('desc'); }
                            }}
                            title="Sort by Win Rate"
                          >
                            Win%{sortColumn === 'winRate' && <span className="ml-1">{sortDirection === 'desc' ? '↓' : '↑'}</span>}
                          </th>
                          <th 
                            className="text-right p-1 cursor-pointer hover:text-white select-none whitespace-nowrap"
                            onClick={() => {
                              if (sortColumn === 'maxDrawdown') setSortDirection(d => d === 'desc' ? 'asc' : 'desc');
                              else { setSortColumn('maxDrawdown'); setSortDirection('asc'); }
                            }}
                            title="Sort by Max Drawdown"
                          >
                            MaxDD{sortColumn === 'maxDrawdown' && <span className="ml-1">{sortDirection === 'desc' ? '↓' : '↑'}</span>}
                          </th>
                          <th 
                            className="text-right p-1 cursor-pointer hover:text-white select-none whitespace-nowrap"
                            onClick={() => {
                              if (sortColumn === 'profitFactor') setSortDirection(d => d === 'desc' ? 'asc' : 'desc');
                              else { setSortColumn('profitFactor'); setSortDirection('desc'); }
                            }}
                            title="Sort by Profit Factor"
                          >
                            PF{sortColumn === 'profitFactor' && <span className="ml-1">{sortDirection === 'desc' ? '↓' : '↑'}</span>}
                          </th>
                          <th className="text-center p-1 whitespace-nowrap">Regime</th>
                          <th 
                            className="text-right p-1 cursor-pointer hover:text-white select-none whitespace-nowrap"
                            onClick={() => {
                              if (sortColumn === 'riskScore') setSortDirection(d => d === 'desc' ? 'asc' : 'desc');
                              else { setSortColumn('riskScore'); setSortDirection('desc'); }
                            }}
                            title="Sort by Risk Score"
                          >
                            <span className="text-yellow-400 font-bold">Score</span>
                            {sortColumn === 'riskScore' && <span className="ml-1">{sortDirection === 'desc' ? '↓' : '↑'}</span>}
                          </th>
                          <th className="text-center p-1 whitespace-nowrap"></th>
                        </tr>
                      </thead>
                      <tbody>
                        {(() => {
                          // Filter and sort the results
                          let filtered = filterMustHaveSl 
                            ? multiOptionResult.topCombos.filter(c => c.slType !== 'none')
                            : multiOptionResult.topCombos;
                          
                          // Sort by selected column
                          const sorted = [...filtered].sort((a, b) => {
                            let aVal = 0, bVal = 0;
                            switch (sortColumn) {
                              case 'riskScore': aVal = a.riskScore ?? 0; bVal = b.riskScore ?? 0; break;
                              case 'netRoi': aVal = a.netRoi ?? 0; bVal = b.netRoi ?? 0; break;
                              case 'totalTrades': aVal = a.totalTrades ?? 0; bVal = b.totalTrades ?? 0; break;
                              case 'winRate': aVal = a.winRate ?? 0; bVal = b.winRate ?? 0; break;
                              case 'maxDrawdown': aVal = a.maxDrawdown ?? 0; bVal = b.maxDrawdown ?? 0; break;
                              case 'profitFactor': 
                                aVal = isFinite(a.profitFactor ?? 0) ? (a.profitFactor ?? 0) : 999; 
                                bVal = isFinite(b.profitFactor ?? 0) ? (b.profitFactor ?? 0) : 999; 
                                break;
                            }
                            return sortDirection === 'desc' ? bVal - aVal : aVal - bVal;
                          });
                          
                          return sorted.map((c, i) => {
                            // Color coding for Win Rate: <40% red, 40-65% yellow, >65% green
                            const winRateVal = c.winRate ?? 0;
                            const winRateColor = winRateVal < 40 ? 'text-red-400' 
                              : winRateVal > 65 ? 'text-emerald-400' 
                              : 'text-yellow-400';
                            
                            // Color coding for MaxDD: >30% red bold with warning
                            const maxDDVal = c.maxDrawdown ?? 0;
                            const maxDDColor = maxDDVal > 30 ? 'text-red-500 font-bold' : 'text-orange-400';
                            const maxDDWarning = maxDDVal > 30 ? '⚠️ ' : '';
                            
                            // Regime fit display
                            const regimeFitDisplay = c.regimeFit === 'good' ? '✅ Good' 
                              : c.regimeFit === 'poor' ? '⚠️ Poor' 
                              : '➖ Neutral';
                            const regimeFitColor = c.regimeFit === 'good' ? 'text-emerald-400' 
                              : c.regimeFit === 'poor' ? 'text-yellow-400' 
                              : 'text-neutral-400';
                            
                            // SL type display with color
                            const slTypeColor = c.slType === 'none' ? 'text-red-400' : 'text-emerald-400';
                            
                            return (
                              <tr key={c.comboKey || `combo-${i}`} className={`border-t border-neutral-700 ${i === 0 ? 'bg-yellow-900/20 ring-1 ring-yellow-500/30' : ''} hover:bg-neutral-700/30`}>
                                <td className="p-1 text-neutral-400">{i + 1}</td>
                                <td className="p-1 text-center text-white">{c.smoothingLength}</td>
                                <td className="p-1 text-center">{c.useMacdFilter ? '✓' : '✗'}</td>
                                <td className="p-1 text-neutral-300">{c.tfCombination}</td>
                                <td className={`p-1 ${slTypeColor}`}>{c.slType || '–'}</td>
                                <td className="p-1 text-neutral-300">{c.tpType || '–'}</td>
                                <td className="p-1 text-center text-neutral-400">{c.backtestDays}d</td>
                                <td className="p-1 text-center text-cyan-400">{c.checkInterval || '–'}</td>
                                <td className={`p-1 text-right font-medium ${(c.netRoi ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{safePercent(c.netRoi)}</td>
                                <td className="p-1 text-right text-white">{c.totalTrades ?? 0}</td>
                                <td className={`p-1 text-right ${winRateColor}`}>{safePercent(c.winRate, 1)}</td>
                                <td className={`p-1 text-right ${maxDDColor}`}>{maxDDWarning}{safePercent(c.maxDrawdown, 1)}</td>
                                <td className="p-1 text-right text-neutral-300">{safePF(c.profitFactor)}</td>
                                <td className={`p-1 text-center text-xs ${regimeFitColor}`}>{regimeFitDisplay}</td>
                                <td className="p-1 text-right font-bold text-yellow-400">{(c.riskScore ?? 0).toFixed(2)}</td>
                                <td className="p-1 text-center flex gap-1 justify-center">
                                  <button 
                                    onClick={() => runDebugCombo(c)} 
                                    disabled={debugComboRunning}
                                    className="text-cyan-400 hover:text-cyan-300 text-sm disabled:opacity-50"
                                    title="View Details - Opens unified analysis popup">
                                    {debugComboRunning && debugComboConfig === c ? '⏳' : '🔍'}
                                  </button>
                                  <button 
                                    onClick={() => { setDebugModalTab('trades'); runDebugCombo(c); }}
                                    disabled={debugComboRunning}
                                    className="text-emerald-400 hover:text-emerald-300 text-sm disabled:opacity-50"
                                    title="View Trades - Jump to trades tab">
                                    📈
                                  </button>
                                  <button 
                                    onClick={() => openDeployModal(c, i + 1)}
                                    className="text-purple-400 hover:text-purple-300 text-sm"
                                    title="Deploy as Soldier">
                                    🎖️
                                  </button>
                                </td>
                              </tr>
                            );
                          });
                        })()}
                      </tbody>
                    </table>
                  </div>
                  <div className="text-xs text-neutral-500 mt-2">
                    <strong>Legend:</strong> Score = Risk-Adjusted Score (higher is better) | 
                    <span className="text-red-400">Win% &lt;40%</span> | <span className="text-yellow-400">Win% 40-65%</span> | <span className="text-emerald-400">Win% &gt;65%</span> | 
                    <span className="text-red-500">MaxDD &gt;30% ⚠️</span> | 
                    <span className="text-emerald-400">SL enabled</span> | <span className="text-red-400">SL=none</span>
                  </div>
                </div>

                {/* Best per Period */}
                {multiOptionResult.periodResults.length > 0 && (
                  <div>
                    <h4 className="text-sm font-medium text-neutral-300 mb-2">📅 Best Combo per Time Period</h4>
                    <div className="grid grid-cols-4 gap-2">
                      {multiOptionResult.periodResults.map(p => (
                        <div key={p.period} className="bg-neutral-700/50 rounded-lg p-3">
                          <div className="text-xs text-neutral-400 mb-1">{p.period}D Period</div>
                          <div className={`text-lg font-bold ${(p.topCombo?.netRoi ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                            {safePercent(p.topCombo?.netRoi)}
                          </div>
                          <div className="text-xs text-neutral-500 mt-1">
                            S{p.topCombo?.smoothingLength ?? '–'} | {p.topCombo?.useMacdFilter ? 'MACD' : 'NoMACD'} | {p.topCombo?.slType ?? '–'}/{p.topCombo?.tpType ?? '–'}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Single Backtest Results - Only show when Results tab is active */}
            {mainTab === 'results' && !backtestResult && !multiOptionResult ? (
              <div className="flex items-center justify-center h-64 text-neutral-500">
                {backtestRunning || multiOptionRunning ? (
                  <div className="text-center">
                    <div className="animate-spin w-8 h-8 border-2 border-purple-500 border-t-transparent rounded-full mx-auto mb-2" />
                    <p>{multiOptionRunning ? 'Testing all combinations...' : 'Running multi-TF backtest...'}</p>
                  </div>
                ) : 'Configure and run a backtest'}
              </div>
            ) : mainTab === 'results' && backtestResult && (
              <div className="space-y-4">
                {/* Tabs */}
                <div className="flex gap-2 border-b border-neutral-700 pb-2">
                  {(['metrics', 'candles', 'trades', ...(backtestResult.debugLog && backtestResult.debugLog.length > 0 ? ['debug'] : [])] as const).map(tab => (
                    <button key={tab} onClick={() => setResultsTab(tab as any)}
                      className={`px-4 py-2 text-sm font-medium rounded-t ${resultsTab === tab ? (tab === 'debug' ? 'bg-amber-700 text-white' : 'bg-neutral-700 text-white') : 'text-neutral-400 hover:text-white'}`}>
                      {tab === 'metrics' ? '📈 Metrics' : tab === 'candles' ? '🕯️ Candles Used' : tab === 'trades' ? '📋 Trade Log' : '🔍 Debug Log'}
                    </button>
                  ))}
                </div>

                {/* Metrics Tab */}
                {resultsTab === 'metrics' && (
                  <>
                    <div className="grid grid-cols-4 gap-3">
                      <div className="bg-neutral-700/50 rounded-lg p-3 text-center">
                        <div className={`text-xl font-bold ${(backtestResult.netRoi ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{safePercent(backtestResult.netRoi)}</div>
                        <div className="text-xs text-neutral-400">Net ROI</div>
                      </div>
                      <div className="bg-neutral-700/50 rounded-lg p-3 text-center">
                        <div className="text-xl font-bold text-white">{backtestResult.totalTrades ?? 0}</div>
                        <div className="text-xs text-neutral-400">Trades</div>
                      </div>
                      <div className="bg-neutral-700/50 rounded-lg p-3 text-center">
                        <div className="text-xl font-bold text-emerald-400">{safePercent(backtestResult.winRate, 1)}</div>
                        <div className="text-xs text-neutral-400">Win Rate</div>
                      </div>
                      <div className="bg-neutral-700/50 rounded-lg p-3 text-center">
                        <div className="text-xl font-bold text-orange-400">{safePercent(backtestResult.maxDrawdown)}</div>
                        <div className="text-xs text-neutral-400">Max DD</div>
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-3 text-sm">
                      <div className="bg-neutral-700/30 rounded p-2"><span className="text-neutral-400">PF:</span> <span className="text-white">{safePF(backtestResult.profitFactor)}</span></div>
                      <div className="bg-neutral-700/30 rounded p-2"><span className="text-neutral-400">Avg Hold:</span> <span className="text-white">{safeFixed(backtestResult.avgHoldingTimeHours, 1)}h</span></div>
                      <div className="bg-neutral-700/30 rounded p-2"><span className="text-neutral-400">Trades/Day:</span> <span className="text-white">{safeFixed(backtestResult.tradesPerDay)}</span></div>
                    </div>
                    {backtestResult.equityCurve.length > 0 && (
                      <div className="h-48">
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart data={backtestResult.equityCurve}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
                            <XAxis dataKey="timestamp" tickFormatter={(ts) => new Date(ts).toLocaleDateString()} stroke="#6B7280" tick={{ fontSize: 10 }} />
                            <YAxis stroke="#6B7280" tick={{ fontSize: 10 }} />
                            <Tooltip contentStyle={{ backgroundColor: '#1F2937', border: 'none' }} />
                            <ReferenceLine y={btCapital} stroke="#6B7280" strokeDasharray="3 3" />
                            <Line type="monotone" dataKey="equity" stroke={(backtestResult.netRoi ?? 0) >= 0 ? '#10B981' : '#EF4444'} strokeWidth={2} dot={false} />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    )}

                    {/* Compare to Other Strategies */}
                    <div className="border-t border-neutral-700 pt-3">
                      <div className="flex items-center justify-between">
                        <span className="text-sm text-neutral-400">Compare Performance</span>
                        <button onClick={compareToMaTrendHunter} disabled={loadingComparison}
                          className="px-3 py-1 bg-neutral-700 hover:bg-neutral-600 disabled:bg-neutral-800 text-white text-xs rounded">
                          {loadingComparison ? '⏳...' : '📊 vs TrendHunter'}
                        </button>
                      </div>
                      {comparisonData && (
                        <div className="mt-3 grid grid-cols-2 gap-3">
                          <div className="bg-blue-900/20 border border-blue-800/50 rounded-lg p-3">
                            <div className="text-xs text-blue-400 mb-1">🔀 Confluence</div>
                            <div className={`text-lg font-bold ${(backtestResult.netRoi ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{safePercent(backtestResult.netRoi)}</div>
                            <div className="text-xs text-neutral-400">{backtestResult.totalTrades ?? 0} trades | {safePercent(backtestResult.winRate, 1)} win</div>
                          </div>
                          <div className="bg-purple-900/20 border border-purple-800/50 rounded-lg p-3">
                            <div className="text-xs text-purple-400 mb-1">🎯 {comparisonData.strategy}</div>
                            <div className={`text-lg font-bold ${(comparisonData.roi ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{safePercent(comparisonData.roi)}</div>
                            <div className="text-xs text-neutral-400">{comparisonData.trades ?? 0} trades | {safePercent(comparisonData.winRate, 1)} win</div>
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                )}

                {/* Candles Tab - Enhanced with full OHLCV, pagination, horizontal scroll */}
                {resultsTab === 'candles' && backtestResult.candleData && (() => {
                  const currentCandles = candlesTf === '1h' ? backtestResult.candleData.tf1h : candlesTf === '4h' ? backtestResult.candleData.tf4h : backtestResult.candleData.tf1d;
                  const totalPages = Math.ceil(currentCandles.length / candlesPerPage);
                  const startIdx = (candlePage - 1) * candlesPerPage;
                  const pageCandles = currentCandles.slice(startIdx, startIdx + candlesPerPage);
                  
                  return (
                    <div>
                      {/* TF Selector */}
                      <div className="flex gap-2 mb-3">
                        {(['1h', '4h', '1d'] as const).map(tf => (
                          <button key={tf} onClick={() => { setCandlesTf(tf); setCandlePage(1); }}
                            className={`px-3 py-1 text-xs rounded ${candlesTf === tf ? 'bg-blue-600 text-white' : 'bg-neutral-700 text-neutral-400'}`}>{tf}</button>
                        ))}
                      </div>
                      
                      {/* Stats */}
                      <div className="text-xs text-neutral-400 mb-2 flex justify-between">
                        <span>Total: 1h={backtestResult.candleData.totalCandles.tf1h}, 4h={backtestResult.candleData.totalCandles.tf4h}, 1d={backtestResult.candleData.totalCandles.tf1d} | Warmup: {backtestResult.candleData.warmupCandles}</span>
                        <span>Showing {startIdx + 1}-{Math.min(startIdx + candlesPerPage, currentCandles.length)} of {currentCandles.length}</span>
                      </div>
                      
                      {/* Pagination */}
                      <div className="flex items-center gap-2 mb-2">
                        <button onClick={() => setCandlePage(1)} disabled={candlePage === 1}
                          className="px-2 py-1 text-xs bg-neutral-700 rounded disabled:opacity-50">⏮</button>
                        <button onClick={() => setCandlePage(p => Math.max(1, p - 1))} disabled={candlePage === 1}
                          className="px-2 py-1 text-xs bg-neutral-700 rounded disabled:opacity-50">◀</button>
                        <span className="text-xs text-neutral-400">Page {candlePage} of {totalPages}</span>
                        <button onClick={() => setCandlePage(p => Math.min(totalPages, p + 1))} disabled={candlePage === totalPages}
                          className="px-2 py-1 text-xs bg-neutral-700 rounded disabled:opacity-50">▶</button>
                        <button onClick={() => setCandlePage(totalPages)} disabled={candlePage === totalPages}
                          className="px-2 py-1 text-xs bg-neutral-700 rounded disabled:opacity-50">⏭</button>
                        <input type="number" min={1} max={totalPages} value={candlePage} onChange={(e) => setCandlePage(Math.max(1, Math.min(totalPages, Number(e.target.value))))}
                          className="w-16 px-2 py-1 text-xs bg-neutral-700 rounded text-white" />
                      </div>
                      
                      {/* Scrollable Table */}
                      <div className="max-h-72 overflow-auto border border-neutral-700 rounded">
                        <table className="text-xs min-w-max">
                          <thead className="sticky top-0 bg-neutral-800 z-10">
                            <tr className="text-neutral-400">
                              <th className="text-left p-1.5 whitespace-nowrap border-b border-neutral-700">Time</th>
                              <th className="text-right p-1.5 whitespace-nowrap border-b border-neutral-700">Open</th>
                              <th className="text-right p-1.5 whitespace-nowrap border-b border-neutral-700">High</th>
                              <th className="text-right p-1.5 whitespace-nowrap border-b border-neutral-700">Low</th>
                              <th className="text-right p-1.5 whitespace-nowrap border-b border-neutral-700">Close</th>
                              <th className="text-right p-1.5 whitespace-nowrap border-b border-neutral-700">Volume</th>
                              <th className="text-right p-1.5 whitespace-nowrap border-b border-neutral-700 bg-blue-900/30">HA Open</th>
                              <th className="text-right p-1.5 whitespace-nowrap border-b border-neutral-700 bg-blue-900/30">HA Close</th>
                              <th className="text-center p-1.5 whitespace-nowrap border-b border-neutral-700 bg-blue-900/30">Color</th>
                              <th className="text-right p-1.5 whitespace-nowrap border-b border-neutral-700 bg-purple-900/30">MACD Hist</th>
                              <th className="text-center p-1.5 whitespace-nowrap border-b border-neutral-700 bg-purple-900/30">Trend</th>
                            </tr>
                          </thead>
                          <tbody>
                            {pageCandles.map((c, i) => (
                              <tr key={startIdx + i} className="border-t border-neutral-700/50 hover:bg-neutral-700/30">
                                <td className="p-1.5 text-neutral-300 whitespace-nowrap">{new Date(c.timestamp).toLocaleString()}</td>
                                <td className="p-1.5 text-right text-white">{c.open?.toFixed(2) || '-'}</td>
                                <td className="p-1.5 text-right text-emerald-400">{c.high?.toFixed(2) || '-'}</td>
                                <td className="p-1.5 text-right text-red-400">{c.low?.toFixed(2) || '-'}</td>
                                <td className="p-1.5 text-right text-white font-medium">{c.close.toFixed(2)}</td>
                                <td className="p-1.5 text-right text-neutral-500">{c.volume ? (c.volume / 1000).toFixed(1) + 'K' : '-'}</td>
                                <td className="p-1.5 text-right text-blue-300 bg-blue-900/10">{c.haOpen.toFixed(2)}</td>
                                <td className="p-1.5 text-right text-blue-300 bg-blue-900/10">{c.haClose.toFixed(2)}</td>
                                <td className="p-1.5 text-center bg-blue-900/10">{c.haColor === 'green' ? '🟢' : c.haColor === 'red' ? '🔴' : '⚪'}</td>
                                <td className={`p-1.5 text-right bg-purple-900/10 ${c.macdHist >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{c.macdHist.toFixed(4)}</td>
                                <td className="p-1.5 text-center bg-purple-900/10">
                                  {c.macdTrend === 'rising' ? <span className="text-emerald-400">↑</span> : c.macdTrend === 'declining' ? <span className="text-red-400">↓</span> : <span className="text-neutral-400">→</span>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })()}

                {/* Trades Tab */}
                {resultsTab === 'trades' && (
                  <div className="max-h-72 overflow-y-auto">
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 bg-neutral-800"><tr className="text-neutral-400">
                        <th className="text-left p-1">#</th><th className="text-left p-1">Dir</th><th className="text-left p-1">Entry</th>
                        <th className="text-left p-1">Exit</th><th className="text-right p-1">Entry$</th><th className="text-right p-1">Exit$</th>
                        <th className="text-right p-1">PnL%</th><th className="text-left p-1">Reason</th><th className="text-center p-1"></th>
                      </tr></thead>
                      <tbody>
                        {backtestResult.tradeLog.map(t => (
                          <tr key={t.id} className="border-t border-neutral-700 hover:bg-neutral-700/30">
                            <td className="p-1">{t.id}</td>
                            <td className={`p-1 ${t.direction === 'long' ? 'text-emerald-400' : 'text-red-400'}`}>{t.direction.toUpperCase()}</td>
                            <td className="p-1 text-neutral-300">{new Date(t.entryTimestamp).toLocaleString()}</td>
                            <td className="p-1 text-neutral-300">{new Date(t.exitTimestamp).toLocaleString()}</td>
                            <td className="p-1 text-right text-white">{t.entryPrice.toFixed(2)}</td>
                            <td className="p-1 text-right text-white">{t.exitPrice.toFixed(2)}</td>
                            <td className={`p-1 text-right font-medium ${t.netPnlPercent >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{t.netPnlPercent.toFixed(2)}%</td>
                            <td className="p-1 text-neutral-400">{t.exitReason} ({t.exitTriggerTf})</td>
                            <td className="p-1"><button onClick={() => setSelectedTrade(t)} className="text-blue-400 hover:underline">Details</button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {backtestResult.tradeLog.length === 0 && <div className="text-center text-neutral-500 py-4">No trades</div>}
                  </div>
                )}

                {/* Debug Log Tab */}
                {resultsTab === 'debug' && backtestResult.debugLog && (
                  <div className="space-y-3">
                    {/* Debug Header Info */}
                    <div className="bg-amber-900/20 border border-amber-700/50 rounded-lg p-3">
                      <div className="flex items-center justify-between mb-2">
                        <h4 className="text-sm font-medium text-amber-400">🔍 LAF Decision Log - Lookahead Validation</h4>
                        <span className="text-xs text-neutral-400">{backtestResult.debugLog.length} decision points logged</span>
                      </div>
                      <div className="grid grid-cols-3 gap-3 text-xs">
                        <div className="bg-neutral-800/50 rounded p-2">
                          <span className="text-neutral-500">Check Interval:</span>
                          <span className="text-white ml-1 font-medium">{backtestResult.checkInterval || btCheckInterval}</span>
                        </div>
                        <div className="bg-neutral-800/50 rounded p-2">
                          <span className="text-neutral-500">LTF Processed:</span>
                          <span className="text-white ml-1 font-medium">{backtestResult.ltfCandlesProcessed?.toLocaleString() || '–'}</span>
                        </div>
                        <div className="bg-neutral-800/50 rounded p-2">
                          <span className="text-neutral-500">HTF Built:</span>
                          <span className="text-white ml-1 font-medium">
                            1h:{backtestResult.htfBarsBuilt?.tf1h || 0} 4h:{backtestResult.htfBarsBuilt?.tf4h || 0} 1d:{backtestResult.htfBarsBuilt?.tf1d || 0}
                          </span>
                        </div>
                      </div>
                      <div className="mt-2 text-xs text-amber-300/80">
                        <strong>✓ Verify:</strong> Only closed HTF bars (from prior periods) are used • No future data accessed • Decisions at LTF check interval
                      </div>
                    </div>

                    {/* Scrollable Debug Log Table */}
                    <div className="max-h-96 overflow-auto border border-neutral-700 rounded-lg">
                      <table className="w-full text-xs">
                        <thead className="sticky top-0 bg-neutral-800 z-10">
                          <tr className="text-neutral-400">
                            <th className="text-left p-2 whitespace-nowrap border-b border-neutral-700">Decision Time</th>
                            <th className="text-center p-2 whitespace-nowrap border-b border-neutral-700">LTF Close</th>
                            <th className="text-center p-2 whitespace-nowrap border-b border-neutral-700 bg-blue-900/20">Last Closed 1H</th>
                            <th className="text-center p-2 whitespace-nowrap border-b border-neutral-700 bg-purple-900/20">Last Closed 4H</th>
                            <th className="text-center p-2 whitespace-nowrap border-b border-neutral-700 bg-orange-900/20">Last Closed 1D</th>
                            <th className="text-center p-2 whitespace-nowrap border-b border-neutral-700 bg-cyan-900/20">Forming 1H</th>
                            <th className="text-center p-2 whitespace-nowrap border-b border-neutral-700 bg-cyan-900/20">Forming 4H</th>
                            <th className="text-center p-2 whitespace-nowrap border-b border-neutral-700 bg-cyan-900/20">Forming 1D</th>
                            <th className="text-left p-2 whitespace-nowrap border-b border-neutral-700">Decision</th>
                            <th className="text-left p-2 whitespace-nowrap border-b border-neutral-700">Reason</th>
                          </tr>
                        </thead>
                        <tbody>
                          {backtestResult.debugLog.map((entry, idx) => (
                            <tr key={idx} className={`border-t border-neutral-700/50 hover:bg-neutral-700/30 ${entry.decision !== 'HOLD' ? 'bg-emerald-900/10' : ''}`}>
                              <td className="p-2 text-neutral-300 whitespace-nowrap font-mono text-[10px]">
                                {new Date(entry.timestamp).toLocaleString()}
                              </td>
                              <td className="p-2 text-center text-white font-medium">
                                ${entry.ltfCandle.close.toFixed(2)}
                              </td>
                              <td className="p-2 text-center bg-blue-900/10">
                                {entry.lastClosed1h ? (
                                  <div>
                                    <span className={entry.lastClosed1h.haColor === 'green' ? 'text-emerald-400' : entry.lastClosed1h.haColor === 'red' ? 'text-red-400' : 'text-neutral-400'}>
                                      {entry.lastClosed1h.haColor === 'green' ? '🟢' : entry.lastClosed1h.haColor === 'red' ? '🔴' : '⚪'}
                                    </span>
                                    <div className="text-[9px] text-neutral-500">{new Date(entry.lastClosed1h.time).toLocaleTimeString()}</div>
                                  </div>
                                ) : <span className="text-neutral-600">–</span>}
                              </td>
                              <td className="p-2 text-center bg-purple-900/10">
                                {entry.lastClosed4h ? (
                                  <div>
                                    <span className={entry.lastClosed4h.haColor === 'green' ? 'text-emerald-400' : entry.lastClosed4h.haColor === 'red' ? 'text-red-400' : 'text-neutral-400'}>
                                      {entry.lastClosed4h.haColor === 'green' ? '🟢' : entry.lastClosed4h.haColor === 'red' ? '🔴' : '⚪'}
                                    </span>
                                    <div className="text-[9px] text-neutral-500">{new Date(entry.lastClosed4h.time).toLocaleTimeString()}</div>
                                  </div>
                                ) : <span className="text-neutral-600">–</span>}
                              </td>
                              <td className="p-2 text-center bg-orange-900/10">
                                {entry.lastClosed1d ? (
                                  <div>
                                    <span className={entry.lastClosed1d.haColor === 'green' ? 'text-emerald-400' : entry.lastClosed1d.haColor === 'red' ? 'text-red-400' : 'text-neutral-400'}>
                                      {entry.lastClosed1d.haColor === 'green' ? '🟢' : entry.lastClosed1d.haColor === 'red' ? '🔴' : '⚪'}
                                    </span>
                                    <div className="text-[9px] text-neutral-500">{new Date(entry.lastClosed1d.time).toLocaleDateString()}</div>
                                  </div>
                                ) : <span className="text-neutral-600">–</span>}
                              </td>
                              <td className="p-2 text-center bg-cyan-900/10 text-[10px]">
                                {entry.forming1h ? (
                                  <div className="text-cyan-400">{entry.forming1h.percentComplete.toFixed(0)}%</div>
                                ) : <span className="text-neutral-600">–</span>}
                              </td>
                              <td className="p-2 text-center bg-cyan-900/10 text-[10px]">
                                {entry.forming4h ? (
                                  <div className="text-cyan-400">{entry.forming4h.percentComplete.toFixed(0)}%</div>
                                ) : <span className="text-neutral-600">–</span>}
                              </td>
                              <td className="p-2 text-center bg-cyan-900/10 text-[10px]">
                                {entry.forming1d ? (
                                  <div className="text-cyan-400">{entry.forming1d.percentComplete.toFixed(0)}%</div>
                                ) : <span className="text-neutral-600">–</span>}
                              </td>
                              <td className="p-2">
                                <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                  entry.decision === 'ENTRY_LONG' ? 'bg-emerald-600 text-white' :
                                  entry.decision === 'ENTRY_SHORT' ? 'bg-red-600 text-white' :
                                  entry.decision === 'HOLD' ? 'bg-neutral-700 text-neutral-400' :
                                  'bg-amber-600 text-white'
                                }`}>
                                  {entry.decision}
                                </span>
                              </td>
                              <td className="p-2 text-neutral-400 text-[10px] max-w-32 truncate" title={entry.reason}>
                                {entry.reason || '–'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Validation Legend */}
                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <div className="bg-neutral-800/50 rounded-lg p-3">
                        <div className="font-medium text-neutral-300 mb-2">📊 Column Legend</div>
                        <ul className="space-y-1 text-neutral-400">
                          <li><span className="text-blue-400">Last Closed 1H/4H/1D</span> - HTF bars used for decision (must be from PRIOR period)</li>
                          <li><span className="text-cyan-400">Forming %</span> - Current incomplete bar progress (NOT used for decisions)</li>
                          <li><span className="text-white">LTF Close</span> - Price at decision time from check interval candle</li>
                        </ul>
                      </div>
                      <div className="bg-neutral-800/50 rounded-lg p-3">
                        <div className="font-medium text-neutral-300 mb-2">✅ What to Verify</div>
                        <ul className="space-y-1 text-neutral-400">
                          <li>• Last Closed timestamps are always BEFORE decision time</li>
                          <li>• No forming bar data influences entry/exit decisions</li>
                          <li>• Decision frequency matches check interval setting</li>
                        </ul>
                      </div>
                    </div>
                  </div>
                )}

                {/* Deploy Section */}
                <div className="border-t border-neutral-700 pt-4">
                  <div className="grid grid-cols-4 gap-3">
                    <div><label className="text-xs text-neutral-400 block mb-1">Account</label>
                      <select value={deployAccountId} onChange={(e) => setDeployAccountId(e.target.value)}
                        className="w-full bg-neutral-700 border border-neutral-600 rounded px-2 py-1.5 text-sm text-white">
                        {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select></div>
                    <div><label className="text-xs text-neutral-400 block mb-1">Mode</label>
                      <select value={deployMode} onChange={(e) => setDeployMode(e.target.value as any)}
                        className="w-full bg-neutral-700 border border-neutral-600 rounded px-2 py-1.5 text-sm text-white">
                        <option value="paper">Paper</option><option value="live">Live</option>
                      </select></div>
                    <div><label className="text-xs text-neutral-400 block mb-1">Check Interval</label>
                      <select value={deployCheckInterval} onChange={(e) => setDeployCheckInterval(e.target.value)}
                        className="w-full bg-neutral-700 border border-neutral-600 rounded px-2 py-1.5 text-sm text-white">
                        <option value="3m">3m</option><option value="15m">15m</option><option value="1h">1h</option>
                      </select></div>
                    <div className="flex items-end">
                      <button onClick={deployBacktestedSoldier} disabled={deploying || !deployAccountId || !backtestResult}
                        className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:bg-neutral-700 text-white font-medium py-1.5 rounded text-sm">
                        {deploying ? '⏳...' : '🚀 Deploy'}
                      </button></div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* SOLDIERS GRID */}
      <div className="bg-neutral-900/50 border border-neutral-800 rounded-xl p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-white">🎖️ Deployed Soldiers ({soldiers.length})</h2>
          <button 
            onClick={fetchSoldiers} 
            className="text-xs text-neutral-400 hover:text-white flex items-center gap-1"
          >
            🔄 Refresh
          </button>
        </div>
        {loading ? (
          <div className="text-neutral-400 text-center py-8">
            <div className="animate-spin w-6 h-6 border-2 border-purple-500 border-t-transparent rounded-full mx-auto mb-2"></div>
            Loading soldiers...
          </div>
        ) : soldiers.length === 0 ? (
          <div className="bg-neutral-800/50 border border-neutral-700 rounded-xl p-8 text-center">
            <div className="text-4xl mb-3">🎖️</div>
            <p className="text-neutral-400 mb-2">No soldiers deployed yet</p>
            <p className="text-xs text-neutral-500">Run a backtest and click the 🎖️ button on top results to deploy</p>
          </div>
        ) : (
          <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
            {soldiers.map(s => {
              const roi = s.capital > 0 ? ((s.equity - s.capital) / s.capital) * 100 : 0;
              const winRate = s.totalTrades > 0 ? (s.winningTrades / s.totalTrades) * 100 : 0;
              return (
                <div 
                  key={s.id} 
                  className={`bg-neutral-800/50 border rounded-xl overflow-hidden transition-all hover:border-opacity-60 ${
                    s.status === 'active' ? 'border-emerald-500/40' : 
                    s.status === 'paused' ? 'border-yellow-500/40' : 'border-neutral-700'
                  }`}
                >
                  {/* Header */}
                  <div className={`px-4 py-3 border-b ${
                    s.status === 'active' ? 'bg-emerald-500/10 border-emerald-500/20' : 
                    s.status === 'paused' ? 'bg-yellow-500/10 border-yellow-500/20' : 'bg-neutral-700/30 border-neutral-700'
                  }`}>
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="text-lg font-bold text-white">{s.symbol}</span>
                        <span className={`text-xs px-1.5 py-0.5 rounded ${
                          s.direction === 'long' ? 'bg-emerald-500/20 text-emerald-400' :
                          s.direction === 'short' ? 'bg-red-500/20 text-red-400' :
                          'bg-purple-500/20 text-purple-400'
                        }`}>
                          {s.direction.toUpperCase()}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`px-2 py-0.5 rounded text-xs font-medium ${
                          s.mode === 'live' ? 'bg-red-500/20 text-red-400' : 'bg-blue-500/20 text-blue-400'
                        }`}>
                          {s.mode.toUpperCase()}
                        </span>
                        <span className={`w-2 h-2 rounded-full ${
                          s.status === 'active' ? 'bg-emerald-400 animate-pulse' : 
                          s.status === 'paused' ? 'bg-yellow-400' : 'bg-neutral-500'
                        }`}></span>
                      </div>
                    </div>
                    {/* Soldier Name */}
                    <div className="text-xs text-neutral-400 mt-1 font-mono truncate">{s.id}</div>
                  </div>

                  {/* Candle Stall Warning Banner */}
                  {s.stallDetectedAt && (
                    <div className="px-3 py-2 bg-red-900/40 border-b border-red-500/30">
                      <div className="flex items-start gap-2">
                        <span className="text-red-400 text-sm mt-0.5 shrink-0">⚠️</span>
                        <div className="flex-1 min-w-0">
                          <div className="text-xs font-medium text-red-300">
                            Connection Error — Paused
                          </div>
                          <div className="text-[10px] text-red-400/80 mt-0.5 truncate" title={s.stallError || ''}>
                            {s.stallError || 'Exchange fetch failed'}
                          </div>
                          <div className="text-[10px] text-neutral-500 mt-0.5">
                            Since: {new Date(s.stallDetectedAt).toLocaleString()}
                            {s.stallNextRetryAt && (
                              <> · Next retry: {new Date(s.stallNextRetryAt).toLocaleString()}</>
                            )}
                            {s.stallRetryCount != null && s.stallRetryCount > 0 && (
                              <> · Attempts: {s.stallRetryCount}</>
                            )}
                          </div>
                          <div className="flex gap-1 mt-1.5">
                            <button
                              onClick={async (e) => {
                                e.stopPropagation();
                                if (confirm(`Reassign ${s.symbol} to a new symbol?`)) {
                                  setSelectedSoldier(s);
                                }
                              }}
                              className="px-2 py-0.5 text-[10px] bg-orange-600/30 hover:bg-orange-600/40 text-orange-300 rounded transition-colors"
                            >
                              Reassign
                            </button>
                            <button
                              onClick={async (e) => {
                                e.stopPropagation();
                                try {
                                  await fetch(`/api/soldiers/confluence/${s.id}/resume`, { method: 'POST' });
                                  fetchSoldiers();
                                } catch (err) { console.error(err); }
                              }}
                              className="px-2 py-0.5 text-[10px] bg-emerald-600/30 hover:bg-emerald-600/40 text-emerald-300 rounded transition-colors"
                            >
                              Resume (if fixed)
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* TF Confluence Status */}
                  <div className="px-4 py-2 bg-neutral-900/30 flex items-center justify-center gap-4 text-sm">
                    <div className="flex items-center gap-1">
                      <span className="text-neutral-500">LTF:</span>
                      <span className={`w-3 h-3 rounded-full ${
                        s.confluenceState?.tf1h?.isGreen ? 'bg-emerald-500' : 
                        s.confluenceState?.tf1h?.isRed ? 'bg-red-500' : 'bg-neutral-600'
                      }`}></span>
                    </div>
                    <div className="flex items-center gap-1">
                      <span className="text-neutral-500">MTF:</span>
                      <span className={`w-3 h-3 rounded-full ${
                        s.confluenceState?.tf4h?.isGreen ? 'bg-emerald-500' : 
                        s.confluenceState?.tf4h?.isRed ? 'bg-red-500' : 'bg-neutral-600'
                      }`}></span>
                    </div>
                    <div className="flex items-center gap-1">
                      <span className="text-neutral-500">HTF:</span>
                      <span className={`w-3 h-3 rounded-full ${
                        s.confluenceState?.tf1d?.isGreen ? 'bg-emerald-500' : 
                        s.confluenceState?.tf1d?.isRed ? 'bg-red-500' : 'bg-neutral-600'
                      }`}></span>
                    </div>
                  </div>

                  {/* Metrics */}
                  <div className="px-4 py-3 grid grid-cols-2 gap-3">
                    <div className="bg-neutral-700/20 rounded-lg p-2">
                      <div className="text-[10px] text-neutral-500 uppercase">Position</div>
                      <div className={`text-sm font-medium ${
                        s.position === 'long' ? 'text-emerald-400' : 
                        s.position === 'short' ? 'text-red-400' : 'text-neutral-400'
                      }`}>
                        {s.position.toUpperCase()}
                        {s.entryPrice && <span className="text-xs text-neutral-500 ml-1">@{s.entryPrice.toFixed(4)}</span>}
                      </div>
                    </div>
                    <div className="bg-neutral-700/20 rounded-lg p-2">
                      <div className="text-[10px] text-neutral-500 uppercase">Equity</div>
                      <div className={`text-sm font-medium ${roi >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        ${s.equity.toFixed(2)}
                      </div>
                    </div>
                    <div className="bg-neutral-700/20 rounded-lg p-2">
                      <div className="text-[10px] text-neutral-500 uppercase">ROI</div>
                      <div className={`text-sm font-medium ${roi >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {roi >= 0 ? '+' : ''}{roi.toFixed(2)}%
                      </div>
                    </div>
                    <div className="bg-neutral-700/20 rounded-lg p-2">
                      <div className="text-[10px] text-neutral-500 uppercase">Win Rate</div>
                      <div className="text-sm font-medium text-white">
                        {s.totalTrades > 0 ? `${winRate.toFixed(1)}%` : '–'} 
                        <span className="text-xs text-neutral-500 ml-1">({s.winningTrades}/{s.totalTrades})</span>
                      </div>
                    </div>
                  </div>

                  {/* Controls */}
                  <div className="px-4 py-3 border-t border-neutral-700/50 flex items-center justify-between">
                    <div className="flex gap-1">
                      <button
                        onClick={() => navigate(`/soldiers/${s.id}`)}
                        className="px-2 py-1 text-xs bg-cyan-600/20 hover:bg-cyan-600/30 text-cyan-400 rounded transition-colors"
                        title="View Full Details Page"
                      >
                        🔍 Full Details
                      </button>
                      <button
                        onClick={() => setSelectedSoldier(s)}
                        className="px-2 py-1 text-xs bg-neutral-700 hover:bg-neutral-600 text-neutral-300 rounded transition-colors"
                        title="Quick View"
                      >
                        📊
                      </button>
                    </div>
                    <div className="flex gap-1">
                      {s.status === 'active' ? (
                        <button
                          onClick={async () => {
                            try {
                              await fetch(`/api/soldiers/confluence/${s.id}/pause`, { method: 'POST' });
                              fetchSoldiers();
                            } catch (err) { console.error(err); }
                          }}
                          className="px-2 py-1 text-xs bg-yellow-600/20 hover:bg-yellow-600/30 text-yellow-400 rounded transition-colors"
                          title="Pause Soldier"
                        >
                          ⏸️
                        </button>
                      ) : s.status === 'paused' ? (
                        <button
                          onClick={async () => {
                            try {
                              await fetch(`/api/soldiers/confluence/${s.id}/resume`, { method: 'POST' });
                              fetchSoldiers();
                            } catch (err) { console.error(err); }
                          }}
                          className="px-2 py-1 text-xs bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-400 rounded transition-colors"
                          title="Resume Soldier"
                        >
                          ▶️
                        </button>
                      ) : null}
                      {s.position !== 'flat' && (
                        <button
                          onClick={async () => {
                            if (confirm(`Exit current ${s.position} position for ${s.symbol}?`)) {
                              try {
                                await fetch(`/api/soldiers/confluence/${s.id}/exit`, { method: 'POST' });
                                fetchSoldiers();
                              } catch (err) { console.error(err); }
                            }
                          }}
                          className="px-2 py-1 text-xs bg-orange-600/20 hover:bg-orange-600/30 text-orange-400 rounded transition-colors"
                          title="Exit Position"
                        >
                          🚪
                        </button>
                      )}
                      <button
                        onClick={async () => {
                          if (confirm(`Stop and remove soldier ${s.id}? This cannot be undone.`)) {
                            try {
                              await fetch(`/api/soldiers/confluence/${s.id}`, { method: 'DELETE' });
                              fetchSoldiers();
                            } catch (err) { console.error(err); }
                          }
                        }}
                        className="px-2 py-1 text-xs bg-red-600/20 hover:bg-red-600/30 text-red-400 rounded transition-colors"
                        title="Stop Soldier"
                      >
                        🛑
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Trade Details Modal */}
      {selectedTrade && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={() => setSelectedTrade(null)}>
          <div className="bg-neutral-900 border border-neutral-700 rounded-xl p-6 max-w-md w-full mx-4" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between mb-4"><h3 className="text-lg font-bold text-white">Trade #{selectedTrade.id} Details</h3>
              <button onClick={() => setSelectedTrade(null)} className="text-neutral-400 hover:text-white">✕</button></div>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-neutral-400">Direction:</span><span className={selectedTrade.direction === 'long' ? 'text-emerald-400' : 'text-red-400'}>{selectedTrade.direction.toUpperCase()}</span></div>
              <div className="flex justify-between"><span className="text-neutral-400">Entry Time:</span><span className="text-white">{new Date(selectedTrade.entryTimestamp).toLocaleString()}</span></div>
              <div className="flex justify-between"><span className="text-neutral-400">Entry Price:</span><span className="text-white">${selectedTrade.entryPrice.toFixed(4)}</span></div>
              <div className="flex justify-between"><span className="text-neutral-400">Exit Time:</span><span className="text-white">{new Date(selectedTrade.exitTimestamp).toLocaleString()}</span></div>
              <div className="flex justify-between"><span className="text-neutral-400">Exit Price:</span><span className="text-white">${selectedTrade.exitPrice.toFixed(4)}</span></div>
              <div className="flex justify-between"><span className="text-neutral-400">Exit Reason:</span><span className="text-white">{selectedTrade.exitReason}</span></div>
              <div className="flex justify-between"><span className="text-neutral-400">Trigger TF:</span><span className="text-white">{selectedTrade.exitTriggerTf}</span></div>
              <hr className="border-neutral-700" />
              <div className="flex justify-between"><span className="text-neutral-400">Gross PnL:</span><span className={selectedTrade.grossPnlPercent >= 0 ? 'text-emerald-400' : 'text-red-400'}>{selectedTrade.grossPnlPercent.toFixed(2)}%</span></div>
              <div className="flex justify-between"><span className="text-neutral-400">Fees:</span><span className="text-orange-400">-{selectedTrade.feesPercent.toFixed(2)}%</span></div>
              <div className="flex justify-between"><span className="text-neutral-400">Slippage:</span><span className="text-orange-400">-{selectedTrade.slippagePercent.toFixed(2)}%</span></div>
              <div className="flex justify-between font-bold"><span className="text-neutral-300">Net PnL:</span><span className={selectedTrade.netPnlPercent >= 0 ? 'text-emerald-400' : 'text-red-400'}>{selectedTrade.netPnlPercent.toFixed(2)}%</span></div>
              <div className="flex justify-between"><span className="text-neutral-400">Holding Time:</span><span className="text-white">{selectedTrade.holdingTimeHours.toFixed(1)} hours</span></div>
            </div>
          </div>
        </div>
      )}

      {/* Combo Trade Log Modal */}
      {selectedComboLog && selectedComboLog.tradeLog && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={() => setSelectedComboLog(null)}>
          <div className="bg-neutral-900 border border-neutral-700 rounded-xl p-6 max-w-3xl w-full mx-4 max-h-[80vh] overflow-hidden flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between mb-4">
              <div>
                <h3 className="text-lg font-bold text-white">Trade Log</h3>
                <div className="text-xs text-neutral-400">
                  S{selectedComboLog.smoothingLength} | {selectedComboLog.useMacdFilter ? 'MACD' : 'NoMACD'} | {selectedComboLog.tfCombination} | {selectedComboLog.slType}/{selectedComboLog.tpType} | {selectedComboLog.backtestDays}d
                </div>
              </div>
              <button onClick={() => setSelectedComboLog(null)} className="text-neutral-400 hover:text-white">✕</button>
            </div>
            <div className="overflow-auto flex-1">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-neutral-800">
                  <tr className="text-neutral-400">
                    <th className="text-left p-2">#</th>
                    <th className="text-left p-2">Dir</th>
                    <th className="text-left p-2">Entry Time</th>
                    <th className="text-left p-2">Exit Time</th>
                    <th className="text-right p-2">Entry$</th>
                    <th className="text-right p-2">Exit$</th>
                    <th className="text-right p-2">PnL%</th>
                    <th className="text-left p-2">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedComboLog.tradeLog.map((t, i) => (
                    <tr key={i} className="border-t border-neutral-700 hover:bg-neutral-700/30">
                      <td className="p-2">{t.id}</td>
                      <td className={`p-2 ${t.direction === 'long' ? 'text-emerald-400' : 'text-red-400'}`}>{t.direction?.toUpperCase() ?? '–'}</td>
                      <td className="p-2 text-neutral-300">{t.entryTime ? new Date(t.entryTime).toLocaleString() : '–'}</td>
                      <td className="p-2 text-neutral-300">{t.exitTime ? new Date(t.exitTime).toLocaleString() : '–'}</td>
                      <td className="p-2 text-right text-white">{safeFixed(t.entryPrice)}</td>
                      <td className="p-2 text-right text-white">{safeFixed(t.exitPrice)}</td>
                      <td className={`p-2 text-right font-medium ${(t.netPnlPercent ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{safePercent(t.netPnlPercent)}</td>
                      <td className="p-2 text-neutral-400">{t.exitReason ?? '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {selectedComboLog.tradeLog.length === 0 && <div className="text-center text-neutral-500 py-8">No trades</div>}
            </div>
            <div className="mt-4 pt-4 border-t border-neutral-700 flex justify-between text-sm">
              <span className="text-neutral-400">Total: {selectedComboLog.totalTrades ?? 0} trades</span>
              <span className={(selectedComboLog.netRoi ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}>Net ROI: {safePercent(selectedComboLog.netRoi)}</span>
            </div>
          </div>
        </div>
      )}

      {/* PART 6: Unified Popup - View Details with Overview/HTF Status/Warmup/Trades tabs */}
      {(debugComboResult || debugComboRunning) && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50" onClick={() => { setDebugComboResult(null); setDebugComboConfig(null); setDebugModalTab('overview'); }}>
          <div className="bg-neutral-900 border border-cyan-700/50 rounded-xl p-6 max-w-7xl w-full mx-4 max-h-[90vh] overflow-hidden flex flex-col" onClick={e => e.stopPropagation()}>
            {/* Header */}
            <div className="flex justify-between items-start mb-4">
              <div>
                <h3 className="text-lg font-bold text-cyan-400">🔍 View Details</h3>
                {debugComboConfig && (
                  <div className="text-xs text-neutral-400 mt-1">
                    S{debugComboConfig.smoothingLength} | {debugComboConfig.useMacdFilter ? 'MACD' : 'NoMACD'} | {debugComboConfig.tfCombination} | {debugComboConfig.slType}/{debugComboConfig.tpType} | {debugComboConfig.backtestDays}d | {debugComboConfig.checkInterval || '1h'}
                  </div>
                )}
              </div>
              <button onClick={() => { setDebugComboResult(null); setDebugComboConfig(null); setDebugModalTab('overview'); }} className="text-neutral-400 hover:text-white text-xl">✕</button>
            </div>

            {/* Loading State */}
            {debugComboRunning && (
              <div className="flex-1 flex items-center justify-center">
                <div className="text-center">
                  <div className="animate-spin w-10 h-10 border-3 border-amber-500 border-t-transparent rounded-full mx-auto mb-3" />
                  <p className="text-amber-400">Running LAF backtest with debug mode...</p>
                  <p className="text-xs text-neutral-500 mt-1">This may take a moment</p>
                </div>
              </div>
            )}

            {/* Debug Results */}
            {debugComboResult && !debugComboRunning && (
              <div className="flex-1 overflow-hidden flex flex-col">
                {/* Stats Header */}
                <div className="bg-amber-900/20 border border-amber-700/50 rounded-lg p-3 mb-3">
                  <div className="grid grid-cols-6 gap-3 text-xs">
                    <div className="bg-neutral-800/50 rounded p-2">
                      <span className="text-neutral-500">Check Interval:</span>
                      <span className="text-white ml-1 font-medium">{debugComboResult.checkInterval || '–'}</span>
                    </div>
                    <div className="bg-neutral-800/50 rounded p-2">
                      <span className="text-neutral-500">LTF Processed:</span>
                      <span className="text-white ml-1 font-medium">{debugComboResult.ltfCandlesProcessed?.toLocaleString() || '–'}</span>
                    </div>
                    <div className="bg-neutral-800/50 rounded p-2">
                      <span className="text-neutral-500">Trades:</span>
                      <span className="text-white ml-1 font-medium">{debugComboResult.totalTrades}</span>
                    </div>
                    <div className="bg-neutral-800/50 rounded p-2">
                      <span className="text-neutral-500">Win Rate:</span>
                      <span className="text-white ml-1 font-medium">{safePercent(debugComboResult.winRate, 1)}</span>
                    </div>
                    <div className="bg-neutral-800/50 rounded p-2">
                      <span className="text-neutral-500">Net ROI:</span>
                      <span className={`ml-1 font-medium ${(debugComboResult.netRoi ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {safePercent(debugComboResult.netRoi)}
                      </span>
                    </div>
                    <div className="bg-neutral-800/50 rounded p-2">
                      <span className="text-neutral-500">Debug Entries:</span>
                      <span className="text-amber-400 ml-1 font-medium">{debugComboResult.debugLog?.length || 0}</span>
                    </div>
                  </div>
                </div>

                {/* PART 6: Unified Popup Tabs - Overview / HTF Status / Warmup / Trades */}
                <div className="flex gap-1 mb-3 border-b border-neutral-700 pb-1">
                  <button 
                    onClick={() => setDebugModalTab('overview')}
                    className={`px-4 py-2 text-sm font-medium rounded-t transition-colors ${debugModalTab === 'overview' ? 'bg-cyan-700 text-white' : 'bg-neutral-700/50 text-neutral-400 hover:text-white'}`}>
                    📋 Overview
                  </button>
                  <button 
                    onClick={() => setDebugModalTab('details')}
                    className={`px-4 py-2 text-sm font-medium rounded-t transition-colors ${debugModalTab === 'details' ? 'bg-amber-700 text-white' : 'bg-neutral-700/50 text-neutral-400 hover:text-white'}`}>
                    📊 Details
                  </button>
                  <button 
                    onClick={() => setDebugModalTab('warmup')}
                    className={`px-4 py-2 text-sm font-medium rounded-t transition-colors ${debugModalTab === 'warmup' ? 'bg-purple-700 text-white' : 'bg-neutral-700/50 text-neutral-400 hover:text-white'}`}>
                    🔥 Warmup
                  </button>
                  <button 
                    onClick={() => setDebugModalTab('trades')}
                    className={`px-4 py-2 text-sm font-medium rounded-t transition-colors ${debugModalTab === 'trades' ? 'bg-emerald-700 text-white' : 'bg-neutral-700/50 text-neutral-400 hover:text-white'}`}>
                    📊 Trades ({debugComboResult.totalTrades})
                  </button>
                </div>

                {/* ========== OVERVIEW TAB ========== */}
                {debugModalTab === 'overview' && (
                  <div className="flex-1 overflow-auto space-y-4">
                    {/* Summary Stats */}
                    <div className="grid grid-cols-4 gap-4">
                      <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-4 text-center">
                        <div className={`text-2xl font-bold ${(debugComboResult.netRoi ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                          {safePercent(debugComboResult.netRoi)}
                        </div>
                        <div className="text-xs text-neutral-400 mt-1">Final ROI</div>
                      </div>
                      <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-4 text-center">
                        <div className="text-2xl font-bold text-white">{debugComboResult.totalTrades}</div>
                        <div className="text-xs text-neutral-400 mt-1">Total Trades</div>
                      </div>
                      <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-4 text-center">
                        <div className="text-2xl font-bold text-emerald-400">{safePercent(debugComboResult.winRate, 1)}</div>
                        <div className="text-xs text-neutral-400 mt-1">Win Rate</div>
                      </div>
                      <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-4 text-center">
                        <div className="text-2xl font-bold text-orange-400">{safePercent(debugComboResult.maxDrawdown, 1)}</div>
                        <div className="text-xs text-neutral-400 mt-1">Max Drawdown</div>
                      </div>
                    </div>

                    {/* Additional Metrics */}
                    <div className="grid grid-cols-3 gap-4">
                      <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-3">
                        <div className="text-xs text-neutral-400">Profit Factor</div>
                        <div className="text-lg font-bold text-white">{safePF(debugComboResult.profitFactor)}</div>
                      </div>
                      <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-3">
                        <div className="text-xs text-neutral-400">Avg Trade %</div>
                        <div className={`text-lg font-bold ${(debugComboResult.avgTradePercent ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                          {safePercent(debugComboResult.avgTradePercent)}
                        </div>
                      </div>
                      <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-3">
                        <div className="text-xs text-neutral-400">Avg Holding Time</div>
                        <div className="text-lg font-bold text-white">{safeFixed(debugComboResult.avgHoldingTimeHours, 1)}h</div>
                      </div>
                    </div>

                    {/* Win/Loss Breakdown */}
                    <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-4">
                      <div className="text-sm font-medium text-neutral-300 mb-3">Win/Loss Breakdown</div>
                      <div className="flex items-center gap-4">
                        <div className="flex-1">
                          <div className="flex justify-between text-xs mb-1">
                            <span className="text-emerald-400">Winning: {debugComboResult.winningTrades}</span>
                            <span className="text-red-400">Losing: {debugComboResult.losingTrades}</span>
                          </div>
                          <div className="h-3 bg-neutral-700 rounded-full overflow-hidden flex">
                            <div 
                              className="bg-emerald-500 h-full" 
                              style={{ width: `${debugComboResult.totalTrades > 0 ? (debugComboResult.winningTrades / debugComboResult.totalTrades) * 100 : 0}%` }}
                            />
                            <div 
                              className="bg-red-500 h-full" 
                              style={{ width: `${debugComboResult.totalTrades > 0 ? (debugComboResult.losingTrades / debugComboResult.totalTrades) * 100 : 0}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Backtest Period Info */}
                    <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-4">
                      <div className="text-sm font-medium text-neutral-300 mb-2">Backtest Period</div>
                      <div className="grid grid-cols-2 gap-4 text-xs">
                        <div>
                          <span className="text-neutral-400">Start:</span>
                          <span className="text-white ml-2">{debugComboResult.backtestStartTime}</span>
                        </div>
                        <div>
                          <span className="text-neutral-400">End:</span>
                          <span className="text-white ml-2">{debugComboResult.backtestEndTime}</span>
                        </div>
                        <div>
                          <span className="text-neutral-400">Duration:</span>
                          <span className="text-white ml-2">{debugComboResult.backtestDays} days</span>
                        </div>
                        <div>
                          <span className="text-neutral-400">Check Interval:</span>
                          <span className="text-cyan-400 ml-2">{debugComboResult.checkInterval || '1h'}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* ========== DETAILS TAB - Decision-making transparency ========== */}
                {debugModalTab === 'details' && (
                  <>
                    {multiOptionResult?.candleData && debugComboConfig ? (
                      <DetailsTable 
                        candleData={multiOptionResult.candleData}
                        combo={debugComboConfig}
                        tradeLog={debugComboConfig.tradeLog || []}
                        btDirection={btDirection}
                        decisionPoints={(debugComboConfig as any).decisionPoints}
                      />
                    ) : (
                      <div className="flex-1 flex items-center justify-center text-neutral-500">
                        <div className="text-center">
                          <div className="text-4xl mb-2">📭</div>
                          <p>No candle data available</p>
                          <p className="text-xs mt-1 text-neutral-600">
                            Candle data is required for the Details view.
                          </p>
                        </div>
                      </div>
                    )}
                    {/* Details Legend */}
                    <div className="mt-3 grid grid-cols-4 gap-2 text-xs">
                      <div className="bg-neutral-800/50 rounded-lg p-2">
                        <span className="text-emerald-400">🟢</span>
                        <span className="text-neutral-500"> HA Close {'>'} Open (bullish)</span>
                      </div>
                      <div className="bg-neutral-800/50 rounded-lg p-2">
                        <span className="text-red-400">🔴</span>
                        <span className="text-neutral-500"> HA Close {'<'} Open (bearish)</span>
                      </div>
                      <div className="bg-neutral-800/50 rounded-lg p-2">
                        <span className="text-emerald-400">↗️</span>
                        <span className="text-neutral-500"> MACD rising</span>
                      </div>
                      <div className="bg-neutral-800/50 rounded-lg p-2">
                        <span className="text-red-400">↘️</span>
                        <span className="text-neutral-500"> MACD declining</span>
                      </div>
                    </div>
                  </>
                )}

                {/* ========== WARMUP TAB IN POPUP ========== */}
                {debugModalTab === 'warmup' && (
                  <div className="flex-1 overflow-auto space-y-4">
                    <div className="bg-purple-900/20 border border-purple-700/50 rounded-lg p-3 text-xs">
                      <div className="text-purple-400 font-medium mb-1">🔥 Warmup Phase Explanation</div>
                      <div className="text-neutral-300">
                        60 native HTF candles (1h, 4h, 1d) were fetched before BT_START for indicator seeding.
                        MACD requires ~35 bars (26 slow + 9 signal) to become ready. Smoothed HA requires {debugComboConfig?.smoothingLength || 5} bars.
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-4">
                      {/* 1H Warmup Summary */}
                      <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-3">
                        <div className="text-sm font-medium text-blue-400 mb-2">1H Warmup</div>
                        <div className="text-xs space-y-1">
                          <div className="flex justify-between">
                            <span className="text-neutral-400">Candles:</span>
                            <span className="text-white">{debugComboResult.warmupBarsUsed?.tf1h || 60}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-neutral-400">HA Ready After:</span>
                            <span className="text-emerald-400">{debugComboConfig?.smoothingLength || 5} bars</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-neutral-400">MACD Ready After:</span>
                            <span className="text-emerald-400">~35 bars</span>
                          </div>
                        </div>
                      </div>

                      {/* 4H Warmup Summary */}
                      <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-3">
                        <div className="text-sm font-medium text-purple-400 mb-2">4H Warmup</div>
                        <div className="text-xs space-y-1">
                          <div className="flex justify-between">
                            <span className="text-neutral-400">Candles:</span>
                            <span className="text-white">{debugComboResult.warmupBarsUsed?.tf4h || 60}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-neutral-400">HA Ready After:</span>
                            <span className="text-emerald-400">{debugComboConfig?.smoothingLength || 5} bars</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-neutral-400">MACD Ready After:</span>
                            <span className="text-emerald-400">~35 bars</span>
                          </div>
                        </div>
                      </div>

                      {/* 1D Warmup Summary */}
                      <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-3">
                        <div className="text-sm font-medium text-orange-400 mb-2">1D Warmup</div>
                        <div className="text-xs space-y-1">
                          <div className="flex justify-between">
                            <span className="text-neutral-400">Candles:</span>
                            <span className="text-white">{debugComboResult.warmupBarsUsed?.tf1d || 60}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-neutral-400">HA Ready After:</span>
                            <span className="text-emerald-400">{debugComboConfig?.smoothingLength || 5} bars</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-neutral-400">MACD Ready After:</span>
                            <span className="text-emerald-400">~35 bars</span>
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="bg-neutral-800/50 border border-neutral-700 rounded-lg p-4">
                      <div className="text-sm font-medium text-neutral-300 mb-2">Indicator Readiness</div>
                      <div className="text-xs text-neutral-400">
                        <p className="mb-2">
                          <strong className="text-white">Smoothed Heikin-Ashi:</strong> Requires {debugComboConfig?.smoothingLength || 5} closed bars to compute smoothed values.
                        </p>
                        <p className="mb-2">
                          <strong className="text-white">MACD:</strong> Requires {26 + 9} = 35 bars minimum (26 for slow EMA + 9 for signal line).
                          {!debugComboConfig?.useMacdFilter && <span className="text-amber-400 ml-1">(MACD filter is OFF for this combo)</span>}
                        </p>
                        <p>
                          <strong className="text-white">Total Warmup:</strong> 60 native candles per HTF ensures all indicators are ready before simulation begins.
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {/* ========== TRADES TAB ========== */}
                {debugModalTab === 'trades' && (
                  <>
                    {debugComboResult.tradeLog && debugComboResult.tradeLog.length > 0 ? (
                      <div className="flex-1 overflow-auto border border-neutral-700 rounded-lg">
                        <table className="w-full text-xs">
                          <thead className="sticky top-0 bg-neutral-800 z-10">
                            <tr className="text-neutral-400">
                              <th className="text-left p-2 whitespace-nowrap border-b border-neutral-700">#</th>
                              <th className="text-center p-2 whitespace-nowrap border-b border-neutral-700">Dir</th>
                              <th className="text-left p-2 whitespace-nowrap border-b border-neutral-700">Entry Time (ISO)</th>
                              <th className="text-right p-2 whitespace-nowrap border-b border-neutral-700">Entry Price</th>
                              <th className="text-left p-2 whitespace-nowrap border-b border-neutral-700">Exit Time (ISO)</th>
                              <th className="text-right p-2 whitespace-nowrap border-b border-neutral-700">Exit Price</th>
                              <th className="text-right p-2 whitespace-nowrap border-b border-neutral-700">Fees %</th>
                              <th className="text-right p-2 whitespace-nowrap border-b border-neutral-700">Gross %</th>
                              <th className="text-right p-2 whitespace-nowrap border-b border-neutral-700">Net P&L %</th>
                              <th className="text-right p-2 whitespace-nowrap border-b border-neutral-700">Balance</th>
                              <th className="text-left p-2 whitespace-nowrap border-b border-neutral-700">Exit Reason</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(() => {
                              let runningBalance = debugComboResult.capital || 1000;
                              return debugComboResult.tradeLog.map((trade, idx) => {
                                const pnlDollar = runningBalance * ((trade.netPnlPercent ?? 0) / 100);
                                runningBalance += pnlDollar;
                                return (
                                  <tr key={idx} className={`border-t border-neutral-700/50 hover:bg-neutral-700/30 ${(trade.netPnlPercent ?? 0) >= 0 ? 'bg-emerald-900/5' : 'bg-red-900/5'}`}>
                                    <td className="p-2 text-neutral-400">{trade.id ?? idx + 1}</td>
                                    <td className={`p-2 text-center font-medium ${trade.direction === 'long' ? 'text-emerald-400' : 'text-red-400'}`}>
                                      {trade.direction?.toUpperCase() ?? '–'}
                                    </td>
                                    <td className="p-2 text-neutral-300 font-mono text-[10px]">
                                      {trade.entryTime || (trade.entryTimestamp ? new Date(trade.entryTimestamp).toISOString() : '–')}
                                    </td>
                                    <td className="p-2 text-right text-white font-mono text-[10px]">
                                      {trade.entryPrice != null ? trade.entryPrice.toFixed(8) : '–'}
                                    </td>
                                    <td className="p-2 text-neutral-300 font-mono text-[10px]">
                                      {trade.exitTime || (trade.exitTimestamp ? new Date(trade.exitTimestamp).toISOString() : '–')}
                                    </td>
                                    <td className="p-2 text-right text-white font-mono text-[10px]">
                                      {trade.exitPrice != null ? trade.exitPrice.toFixed(8) : '–'}
                                    </td>
                                    <td className="p-2 text-right text-orange-400 text-[10px]">
                                      {(trade.feesPercent ?? 0).toFixed(3)}%
                                    </td>
                                    <td className="p-2 text-right text-neutral-400 text-[10px]">
                                      {(trade.grossPnlPercent ?? 0).toFixed(3)}%
                                    </td>
                                    <td className={`p-2 text-right font-medium ${(trade.netPnlPercent ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                                      {(trade.netPnlPercent ?? 0) >= 0 ? '+' : ''}{(trade.netPnlPercent ?? 0).toFixed(3)}%
                                    </td>
                                    <td className="p-2 text-right text-white font-mono text-[10px]">
                                      ${runningBalance.toFixed(2)}
                                    </td>
                                    <td className="p-2 text-neutral-400 text-[10px]">
                                      {trade.exitReason ?? '–'}{trade.exitTriggerTf ? ` (${trade.exitTriggerTf})` : ''}
                                    </td>
                                  </tr>
                                );
                              });
                            })()}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="flex-1 flex items-center justify-center text-neutral-500">
                        <div className="text-center">
                          <div className="text-4xl mb-2">📭</div>
                          <p>No trades recorded</p>
                        </div>
                      </div>
                    )}
                    {/* Trades Summary */}
                    <div className="mt-3 grid grid-cols-4 gap-3 text-xs">
                      <div className="bg-neutral-800/50 rounded-lg p-2">
                        <span className="text-neutral-500">Starting Capital:</span>
                        <span className="text-white ml-1">${debugComboResult.capital.toFixed(2)}</span>
                      </div>
                      <div className="bg-neutral-800/50 rounded-lg p-2">
                        <span className="text-neutral-500">Final Balance:</span>
                        <span className={`ml-1 ${(debugComboResult.netRoi ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                          ${(debugComboResult.capital * (1 + (debugComboResult.netRoi ?? 0) / 100)).toFixed(2)}
                        </span>
                      </div>
                      <div className="bg-neutral-800/50 rounded-lg p-2">
                        <span className="text-neutral-500">Win/Loss:</span>
                        <span className="text-emerald-400 ml-1">{debugComboResult.winningTrades}W</span>
                        <span className="text-neutral-500"> / </span>
                        <span className="text-red-400">{debugComboResult.losingTrades}L</span>
                      </div>
                      <div className="bg-neutral-800/50 rounded-lg p-2">
                        <span className="text-neutral-500">Max Drawdown:</span>
                        <span className="text-orange-400 ml-1">{safePercent(debugComboResult.maxDrawdown, 2)}</span>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Confluence Soldier Deployment Modal */}
      {deployComboConfig && (
        <ConfluenceSoldierDeploymentModal
          key={`deploy-modal-${deployComboConfig.comboKey || deployComboConfig.smoothingLength}-${deployComboConfig.checkInterval}`}
          isOpen={showDeployModal}
          onClose={() => { setShowDeployModal(false); setDeployComboConfig(null); }}
          onDeploy={handleDeploySoldier}
          backtestConfig={{
            symbol: btSymbol,
            smoothingLength: deployComboConfig.smoothingLength,
            haSmoothingMethod: 'HMA',
            tfCombination: deployComboConfig.tfCombination,
            slType: deployComboConfig.slType,
            tpType: deployComboConfig.tpType,
            atrPeriod: 14,
            atrSlMultiplier: deployComboConfig.slType === 'atr1x' ? 1 : deployComboConfig.slType === 'atr2x' ? 2 : 3,
            atrTpMultiplier: deployComboConfig.tpType === '2x' ? 2 : deployComboConfig.tpType === '3x' ? 3 : deployComboConfig.tpType === '4x' ? 4 : 5,
            backtestDays: deployComboConfig.backtestDays,
            checkInterval: deployComboConfig.checkInterval || '3m',
            direction: btDirection,
            capital: btCapital,
            leverage: btLeverage,
            marketType: btMarketType,
            netRoi: deployComboConfig.netRoi,
            winRate: deployComboConfig.winRate,
            totalTrades: deployComboConfig.totalTrades,
            maxDrawdown: deployComboConfig.maxDrawdown,
            profitFactor: deployComboConfig.profitFactor,
            useMacdFilter: deployComboConfig.useMacdFilter || false,
            // CRITICAL: Use ACTUAL test parameters from multi-option result (not checkbox states)
            // This ensures ReBackTest uses exactly what was tested in manual BT
            testPeriods: multiOptionResult?.actualTestConfig?.testPeriods || [deployComboConfig.backtestDays],
            testTfCombinations: multiOptionResult?.actualTestConfig?.testTfCombinations || [deployComboConfig.tfCombination],
            testCheckIntervals: multiOptionResult?.actualTestConfig?.testCheckIntervals || [deployComboConfig.checkInterval || '1h'],
            testSlTypes: multiOptionResult?.actualTestConfig?.testSlTypes || [deployComboConfig.slType],
            testTpTypes: multiOptionResult?.actualTestConfig?.testTpTypes || [deployComboConfig.tpType],
            testSmoothingLengths: multiOptionResult?.actualTestConfig?.testSmoothingLengths || [deployComboConfig.smoothingLength],
            testMacdOptions: multiOptionResult?.actualTestConfig?.testMacdOptions || [deployComboConfig.useMacdFilter || false],
            // Recent backtest entry signals for early entry detection (bypass Trend Start Guard)
            // Extract last 5 entry signals from tradeLog for price comparison at deployment
            recentBacktestEntries: (deployComboConfig.tradeLog || [])
              .filter((t: any) => t.entryTimestamp && t.entryPrice)
              .slice(-5)
              .map((t: any) => ({
                timestamp: t.entryTimestamp || new Date(t.entryTime).getTime(),
                price: t.entryPrice,
                direction: t.direction as 'long' | 'short',
                tfCombination: deployComboConfig.tfCombination,
                smoothingLength: deployComboConfig.smoothingLength,
                useMacd: deployComboConfig.useMacdFilter || false,
                netPnlPercent: t.netPnlPercent,
                exitReason: t.exitReason
              }))
          }}
          accounts={accounts.map(a => ({ id: a.id, name: a.name, accountId: a.id }))}
          rank={deployComboRank}
        />
      )}

      {/* Confluence Soldier Details Modal */}
      {selectedSoldier && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={() => setSelectedSoldier(null)}>
          <div className="bg-neutral-900 border border-neutral-700 rounded-xl p-6 max-w-2xl w-full mx-4 max-h-[85vh] overflow-auto" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-start mb-4">
              <div>
                <h3 className="text-lg font-bold text-white">{selectedSoldier.name || selectedSoldier.id}</h3>
                <div className="text-sm text-neutral-400">{selectedSoldier.symbol} • {selectedSoldier.marketType}</div>
              </div>
              <button onClick={() => setSelectedSoldier(null)} className="text-neutral-400 hover:text-white text-xl">✕</button>
            </div>
            
            {/* Status & Position */}
            <div className="grid grid-cols-2 gap-4 mb-4">
              <div className="bg-neutral-800/50 rounded-lg p-3">
                <div className="text-xs text-neutral-400 mb-1">Status</div>
                <div className={`font-medium ${
                  selectedSoldier.status === 'active' ? 'text-emerald-400' :
                  selectedSoldier.status === 'paused' ? 'text-yellow-400' : 'text-neutral-400'
                }`}>
                  {selectedSoldier.status?.toUpperCase()}
                </div>
              </div>
              <div className="bg-neutral-800/50 rounded-lg p-3">
                <div className="text-xs text-neutral-400 mb-1">Position</div>
                <div className={`font-medium ${
                  selectedSoldier.position === 'long' ? 'text-emerald-400' :
                  selectedSoldier.position === 'short' ? 'text-red-400' : 'text-neutral-400'
                }`}>
                  {selectedSoldier.position?.toUpperCase() || 'FLAT'}
                </div>
              </div>
            </div>

            {/* Capital & Performance */}
            <div className="grid grid-cols-3 gap-3 mb-4">
              <div className="bg-neutral-800/50 rounded-lg p-3">
                <div className="text-xs text-neutral-400 mb-1">Capital</div>
                <div className="text-white font-medium">${selectedSoldier.capital?.toFixed(2)}</div>
              </div>
              <div className="bg-neutral-800/50 rounded-lg p-3">
                <div className="text-xs text-neutral-400 mb-1">Equity</div>
                <div className="text-white font-medium">${selectedSoldier.equity?.toFixed(2)}</div>
              </div>
              <div className="bg-neutral-800/50 rounded-lg p-3">
                <div className="text-xs text-neutral-400 mb-1">ROI</div>
                <div className={`font-medium ${
                  (selectedSoldier.equity - selectedSoldier.capital) >= 0 ? 'text-emerald-400' : 'text-red-400'
                }`}>
                  {selectedSoldier.capital > 0 ? (((selectedSoldier.equity - selectedSoldier.capital) / selectedSoldier.capital) * 100).toFixed(2) : '0.00'}%
                </div>
              </div>
            </div>

            {/* Last Optimization Info */}
            {selectedSoldier.backtestReference && (
              <div className="bg-purple-900/20 border border-purple-700/30 rounded-lg p-3 mb-4">
                <div className="flex items-center justify-between text-sm">
                  <div className="flex items-center gap-2">
                    <span className="text-purple-400">📊</span>
                    <span className="text-neutral-400">Last Optimization:</span>
                    <span className="text-white">
                      {selectedSoldier.backtestReference.optimizedAt 
                        ? new Date(selectedSoldier.backtestReference.optimizedAt).toLocaleString()
                        : selectedSoldier.createdAt 
                          ? new Date(selectedSoldier.createdAt).toLocaleString()
                          : 'N/A'}
                    </span>
                  </div>
                  {selectedSoldier.backtestReference.testedSymbol && (
                    <div className="text-xs text-neutral-500">
                      Tested on: <span className="text-cyan-400">{selectedSoldier.backtestReference.testedSymbol}</span>
                    </div>
                  )}
                </div>
                {selectedSoldier.backtestReference.backtestDays && (
                  <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
                    <div className="bg-neutral-800/50 rounded p-2">
                      <span className="text-neutral-500">Backtest Days:</span>
                      <span className="text-white ml-1">{selectedSoldier.backtestReference.backtestDays}d</span>
                    </div>
                    {selectedSoldier.backtestReference.backtestNetRoi != null && (
                      <div className="bg-neutral-800/50 rounded p-2">
                        <span className="text-neutral-500">Expected ROI:</span>
                        <span className={`ml-1 ${selectedSoldier.backtestReference.backtestNetRoi >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                          {selectedSoldier.backtestReference.backtestNetRoi.toFixed(2)}%
                        </span>
                      </div>
                    )}
                    {selectedSoldier.backtestReference.backtestWinRate != null && (
                      <div className="bg-neutral-800/50 rounded p-2">
                        <span className="text-neutral-500">Expected WR:</span>
                        <span className="text-white ml-1">{selectedSoldier.backtestReference.backtestWinRate.toFixed(1)}%</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Confluence Strategy Settings */}
            <div className="bg-neutral-800/30 rounded-lg p-4 mb-4">
              <h4 className="text-sm font-medium text-white mb-3">Confluence Strategy Configuration</h4>
              <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-neutral-400">Direction:</span>
                  <span className={`${selectedSoldier.direction === 'long' ? 'text-emerald-400' : selectedSoldier.direction === 'short' ? 'text-red-400' : 'text-blue-400'}`}>
                    {selectedSoldier.direction?.toUpperCase() || 'BOTH'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-400">Leverage:</span>
                  <span className="text-white">{selectedSoldier.leverage}x</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-400">HA Smoothing:</span>
                  <span className="text-white">
                    {selectedSoldier.confluenceState?.haSmoothingMethod || 'EMA'} ({selectedSoldier.confluenceState?.smoothingLength || 5})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-400">TF Combination:</span>
                  <span className="text-cyan-400 font-medium">
                    {selectedSoldier.confluenceState?.tfCombination || 
                      (() => {
                        const cs = selectedSoldier.confluenceState;
                        if (!cs) return '4h';
                        const tfs = [cs.ltfTimeframe, cs.mtfTimeframe, cs.htfTimeframe].filter(Boolean);
                        return tfs.length > 0 ? tfs.join('+') : cs.htfTimeframe || '4h';
                      })()}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-400">Check Interval:</span>
                  <span className="text-cyan-400 font-medium">
                    {selectedSoldier.confluenceState?.checkInterval || 
                     selectedSoldier.confluenceState?.checkIntervalTf || 
                     selectedSoldier.confluenceState?.ltfTimeframe || '3m'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-400">MACD Filter:</span>
                  <span className={selectedSoldier.confluenceState?.useMacdFilter ? 'text-emerald-400' : 'text-neutral-500'}>
                    {selectedSoldier.confluenceState?.useMacdFilter ? 'Enabled' : 'Disabled'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-400">SL Type:</span>
                  <span className="text-orange-400 font-medium">
                    {selectedSoldier.confluenceState?.slType || 'atr1x'}
                    {selectedSoldier.confluenceState?.slMultiplier ? ` (${selectedSoldier.confluenceState.slMultiplier}x)` : ''}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-400">TP Type:</span>
                  <span className="text-emerald-400 font-medium">
                    {selectedSoldier.confluenceState?.tpType || 'none'}
                    {selectedSoldier.confluenceState?.tpMultiplier ? ` (${selectedSoldier.confluenceState.tpMultiplier}x)` : ''}
                  </span>
                </div>
                {selectedSoldier.confluenceState?.useAdxFilter && (
                  <div className="flex justify-between col-span-2">
                    <span className="text-neutral-400">ADX Filter:</span>
                    <span className="text-purple-400">≥ {selectedSoldier.confluenceState.adxThreshold || 25}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Current HTF Status - Show configured TFs only */}
            {selectedSoldier.confluenceState && (
              <div className="bg-neutral-800/30 rounded-lg p-4 mb-4">
                <h4 className="text-sm font-medium text-white mb-3">Current Timeframe Status</h4>
                <div className="flex gap-4 justify-center">
                  {(() => {
                    const cs = selectedSoldier.confluenceState;
                    const tfCombo = cs.tfCombination || '';
                    const items: { label: string; trend?: string }[] = [];
                    
                    // Show only configured timeframes from tfCombination
                    if (tfCombo.includes('1h') || cs.ltfTimeframe === '1h' || cs.mtfTimeframe === '1h' || cs.htfTimeframe === '1h') {
                      items.push({ label: '1H', trend: cs.tf1h?.trend });
                    }
                    if (tfCombo.includes('4h') || cs.ltfTimeframe === '4h' || cs.mtfTimeframe === '4h' || cs.htfTimeframe === '4h') {
                      items.push({ label: '4H', trend: cs.tf4h?.trend });
                    }
                    if (tfCombo.includes('1d') || cs.ltfTimeframe === '1d' || cs.mtfTimeframe === '1d' || cs.htfTimeframe === '1d') {
                      items.push({ label: '1D', trend: cs.tf1d?.trend });
                    }
                    
                    // Fallback: if no TFs detected, show the htfTimeframe
                    if (items.length === 0 && cs.htfTimeframe) {
                      items.push({ label: cs.htfTimeframe.toUpperCase(), trend: undefined });
                    }
                    
                    return items.map(item => (
                      <div key={item.label} className="text-center">
                        <div className="text-xs text-neutral-400">{item.label}</div>
                        <div className={`text-lg ${item.trend === 'up' ? 'text-emerald-400' : item.trend === 'down' ? 'text-red-400' : 'text-neutral-400'}`}>
                          {item.trend === 'up' ? '🟢' : item.trend === 'down' ? '🔴' : '⚪'}
                        </div>
                      </div>
                    ));
                  })()}
                </div>
              </div>
            )}

            {/* Trade Statistics */}
            <div className="grid grid-cols-3 gap-3 mb-4">
              <div className="bg-neutral-800/50 rounded-lg p-3 text-center">
                <div className="text-xs text-neutral-400 mb-1">Total Trades</div>
                <div className="text-white font-medium">{selectedSoldier.totalTrades}</div>
              </div>
              <div className="bg-neutral-800/50 rounded-lg p-3 text-center">
                <div className="text-xs text-neutral-400 mb-1">Winning</div>
                <div className="text-emerald-400 font-medium">{selectedSoldier.winningTrades}</div>
              </div>
              <div className="bg-neutral-800/50 rounded-lg p-3 text-center">
                <div className="text-xs text-neutral-400 mb-1">Win Rate</div>
                <div className="text-white font-medium">
                  {selectedSoldier.totalTrades > 0 ? ((selectedSoldier.winningTrades / selectedSoldier.totalTrades) * 100).toFixed(1) : '0.0'}%
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex justify-between items-center">
              <button
                onClick={() => {
                  setDeletingSoldier(selectedSoldier);
                  setShowDeleteConfirm(true);
                  setDeleteError(null);
                }}
                className="px-4 py-2 bg-red-600/20 hover:bg-red-600/40 text-red-400 border border-red-600/50 rounded-lg transition-colors flex items-center gap-2"
                title={selectedSoldier.position !== 'flat' ? 'Close position before deleting' : 'Delete soldier'}
              >
                🗑️ Delete Soldier
              </button>
              <button
                onClick={() => setSelectedSoldier(null)}
                className="px-4 py-2 bg-neutral-700 hover:bg-neutral-600 text-white rounded-lg transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Soldier Confirmation Modal */}
      {showDeleteConfirm && deletingSoldier && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-[60]" onClick={() => { setShowDeleteConfirm(false); setDeleteError(null); }}>
          <div className="bg-neutral-900 border border-red-600/50 rounded-xl p-6 max-w-md w-full mx-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-3 mb-4">
              <div className="text-3xl">⚠️</div>
              <div>
                <h3 className="text-lg font-bold text-white">Delete Soldier</h3>
                <div className="text-sm text-neutral-400">{deletingSoldier.name || deletingSoldier.id}</div>
              </div>
            </div>
            
            {/* Position Warning */}
            {deletingSoldier.position && deletingSoldier.position !== 'flat' && (
              <div className="bg-red-900/30 border border-red-600/50 rounded-lg p-3 mb-4">
                <div className="text-red-400 font-medium text-sm flex items-center gap-2">
                  🚨 Cannot Delete - Open Position
                </div>
                <div className="text-red-300/80 text-xs mt-1">
                  This soldier has an active {deletingSoldier.position.toUpperCase()} position. 
                  Close the position before deleting.
                </div>
              </div>
            )}
            
            {/* Delete Error */}
            {deleteError && (
              <div className="bg-red-900/30 border border-red-600/50 rounded-lg p-3 mb-4">
                <div className="text-red-400 text-sm">{deleteError}</div>
              </div>
            )}
            
            {/* Confirmation Text */}
            {(!deletingSoldier.position || deletingSoldier.position === 'flat') && (
              <div className="bg-amber-900/20 border border-amber-600/30 rounded-lg p-3 mb-4">
                <div className="text-amber-400 text-sm">
                  This action cannot be undone. The soldier and all its trade history will be permanently removed.
                </div>
              </div>
            )}
            
            {/* Action Buttons */}
            <div className="flex justify-end gap-3">
              <button
                onClick={() => { setShowDeleteConfirm(false); setDeleteError(null); }}
                className="px-4 py-2 bg-neutral-700 hover:bg-neutral-600 text-white rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => handleDeleteSoldier(deletingSoldier)}
                disabled={deleting || (deletingSoldier.position && deletingSoldier.position !== 'flat')}
                className={`px-4 py-2 rounded-lg transition-colors flex items-center gap-2 ${
                  (deletingSoldier.position && deletingSoldier.position !== 'flat')
                    ? 'bg-neutral-700 text-neutral-500 cursor-not-allowed'
                    : 'bg-red-600 hover:bg-red-500 text-white'
                }`}
              >
                {deleting ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    Deleting...
                  </>
                ) : (
                  <>🗑️ Confirm Delete</>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
