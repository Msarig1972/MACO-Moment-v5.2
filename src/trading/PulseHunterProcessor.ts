/**
 * PulseHunter Signal Generation - Phase 2A
 * 
 * EMA20 Pullback Strategy (Long-Only, Dry-Run):
 * - Entry: Price > EMA20, N red candles pullback, green breakout
 * - Exit: Close < EMA20 OR maxBars reached OR TP hit
 */

import { OHLCV } from '../types';
import { PulseHunterConfig, PulseHunterState } from './PulseHunterState';

export interface PulseHunterSignal {
  action: 'ENTRY_LONG' | 'EXIT_LONG' | 'HOLD';
  reason: string;
  price: number;
  ema20: number;
  stopLoss: number | null;
  takeProfit: number | null;
  barsInTrade: number;
}

/**
 * Calculate EMA
 */
function calculateEMA(values: number[], period: number): number[] {
  const ema: number[] = [];
  const multiplier = 2 / (period + 1);
  
  // First EMA is SMA
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += values[i];
  }
  ema[period - 1] = sum / period;
  
  // Calculate rest
  for (let i = period; i < values.length; i++) {
    ema[i] = (values[i] - ema[i - 1]) * multiplier + ema[i - 1];
  }
  
  return ema;
}

/**
 * Generate PulseHunter signal from candles
 */
export function generatePulseHunterSignal(
  candles: OHLCV[],
  state: PulseHunterState,
  config: PulseHunterConfig
): PulseHunterSignal {
  const closes = candles.map(c => c[4]);
  const ema20Values = calculateEMA(closes, config.emaPeriod);
  
  const lastIdx = candles.length - 1;
  const currentCandle = candles[lastIdx];
  const currentPrice = currentCandle[4]; // close
  const currentEma = ema20Values[lastIdx];
  
  // Update bars in trade if in position
  let barsInTrade = 0;
  if (state.position === 'long' && state.entryBarIndex !== null) {
    barsInTrade = lastIdx - state.entryBarIndex;
  }
  
  // EXIT CONDITIONS (check first)
  if (state.position === 'long') {
    // Exit 1: Close below EMA20
    if (currentPrice < currentEma) {
      return {
        action: 'EXIT_LONG',
        reason: `Close below EMA20 (${currentPrice.toFixed(2)} < ${currentEma.toFixed(2)})`,
        price: currentPrice,
        ema20: currentEma,
        stopLoss: null,
        takeProfit: null,
        barsInTrade
      };
    }
    
    // Exit 2: Max bars reached
    if (barsInTrade >= config.maxBarsInTrade) {
      return {
        action: 'EXIT_LONG',
        reason: `Max bars in trade (${barsInTrade} >= ${config.maxBarsInTrade})`,
        price: currentPrice,
        ema20: currentEma,
        stopLoss: null,
        takeProfit: null,
        barsInTrade
      };
    }
    
    // Exit 3: Take profit hit
    if (state.takeProfit && currentPrice >= state.takeProfit) {
      return {
        action: 'EXIT_LONG',
        reason: `Take profit hit (${currentPrice.toFixed(2)} >= ${state.takeProfit.toFixed(2)})`,
        price: currentPrice,
        ema20: currentEma,
        stopLoss: null,
        takeProfit: null,
        barsInTrade
      };
    }
    
    // Hold position
    return {
      action: 'HOLD',
      reason: `Holding position (entry: ${state.entryPrice?.toFixed(2)}, bars: ${barsInTrade})`,
      price: currentPrice,
      ema20: currentEma,
      stopLoss: currentEma,
      takeProfit: state.takeProfit,
      barsInTrade
    };
  }
  
  // ENTRY CONDITIONS (flat position)
  // Condition 1: Price above EMA20
  if (currentPrice <= currentEma) {
    return {
      action: 'HOLD',
      reason: `Price below EMA20 (${currentPrice.toFixed(2)} <= ${currentEma.toFixed(2)})`,
      price: currentPrice,
      ema20: currentEma,
      stopLoss: null,
      takeProfit: null,
      barsInTrade: 0
    };
  }
  
  // Condition 2: Check for N consecutive red candles (pullback)
  const pullbackBars = config.pullbackBars;
  let redCount = 0;
  
  for (let i = lastIdx - pullbackBars; i < lastIdx; i++) {
    if (i < 0) break;
    const open = candles[i][1];
    const close = candles[i][4];
    if (close < open) redCount++;
  }
  
  if (redCount < pullbackBars) {
    return {
      action: 'HOLD',
      reason: `Insufficient pullback (${redCount}/${pullbackBars} red candles)`,
      price: currentPrice,
      ema20: currentEma,
      stopLoss: null,
      takeProfit: null,
      barsInTrade: 0
    };
  }
  
  // Condition 3: Current candle is green AND breaks previous high
  const currentOpen = currentCandle[1];
  const isGreen = currentPrice > currentOpen;
  const prevHigh = candles[lastIdx - 1][2];
  const breaksHigh = currentPrice > prevHigh;
  
  if (!isGreen || !breaksHigh) {
    return {
      action: 'HOLD',
      reason: `No breakout (green: ${isGreen}, breaks high: ${breaksHigh})`,
      price: currentPrice,
      ema20: currentEma,
      stopLoss: null,
      takeProfit: null,
      barsInTrade: 0
    };
  }
  
  // ENTRY SIGNAL
  const sl = currentEma;
  const risk = currentPrice - sl;
  const tp = currentPrice + (risk * config.tpMultiplier);
  
  return {
    action: 'ENTRY_LONG',
    reason: `EMA pullback entry (${pullbackBars} red candles + green breakout)`,
    price: currentPrice,
    ema20: currentEma,
    stopLoss: sl,
    takeProfit: tp,
    barsInTrade: 0
  };
}
