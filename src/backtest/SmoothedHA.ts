/**
 * Smoothed Heikin-Ashi Indicator
 * 
 * Calculates Heikin-Ashi candles from EMA-smoothed OHLC values.
 * Used by the Confluence strategy for multi-timeframe trend detection.
 */

import { ema } from './MA';
import { OHLCV } from '../types';

export interface SmoothedHAValues {
  haOpen: number[];
  haClose: number[];
  haHigh: number[];
  haLow: number[];
}

export interface SmoothedHACandle {
  timestamp: number;
  haOpen: number;
  haClose: number;
  haHigh: number;
  haLow: number;
  isGreen: boolean;  // haClose > haOpen
  isRed: boolean;    // haClose < haOpen
}

/**
 * Calculate Smoothed Heikin-Ashi values from OHLCV candles
 * 
 * Formula:
 * 1. Smooth OHLC with EMA(smoothingLength)
 * 2. Calculate HA from smoothed values:
 *    - HA_Close = (smoothO + smoothH + smoothL + smoothC) / 4
 *    - HA_Open = (prev_HA_Open + prev_HA_Close) / 2
 *    - HA_High = max(smoothH, HA_Open, HA_Close)
 *    - HA_Low = min(smoothL, HA_Open, HA_Close)
 * 
 * @param candles - OHLCV candle data
 * @param smoothingLength - EMA period for smoothing (1-10, default 5)
 * @returns SmoothedHAValues with arrays of HA values
 */
export function calculateSmoothedHA(candles: OHLCV[], smoothingLength: number = 5): SmoothedHAValues {
  if (candles.length === 0) {
    return { haOpen: [], haClose: [], haHigh: [], haLow: [] };
  }

  // Extract OHLC arrays
  const closes = candles.map(c => c.close);
  const opens = candles.map(c => c.open);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);

  // Step 1: Smooth OHLC with EMA
  const smoothClose = ema(closes, smoothingLength);
  const smoothOpen = ema(opens, smoothingLength);
  const smoothHigh = ema(highs, smoothingLength);
  const smoothLow = ema(lows, smoothingLength);

  // Step 2: Calculate HA on smoothed values
  const haClose: number[] = [];
  const haOpen: number[] = [];
  const haHigh: number[] = [];
  const haLow: number[] = [];

  for (let i = 0; i < candles.length; i++) {
    // Skip if smoothed values are NaN (warmup period)
    if (isNaN(smoothOpen[i]) || isNaN(smoothHigh[i]) || isNaN(smoothLow[i]) || isNaN(smoothClose[i])) {
      haClose.push(NaN);
      haOpen.push(NaN);
      haHigh.push(NaN);
      haLow.push(NaN);
      continue;
    }

    // HA_Close = (smoothO + smoothH + smoothL + smoothC) / 4
    const hc = (smoothOpen[i] + smoothHigh[i] + smoothLow[i] + smoothClose[i]) / 4;
    haClose.push(hc);

    // HA_Open = (prev_HA_Open + prev_HA_Close) / 2
    if (i === 0 || isNaN(haOpen[i - 1]) || isNaN(haClose[i - 1])) {
      // Seed with smoothed (open + close) / 2
      haOpen.push((smoothOpen[i] + smoothClose[i]) / 2);
    } else {
      haOpen.push((haOpen[i - 1] + haClose[i - 1]) / 2);
    }

    // HA_High = max(smoothH, HA_Open, HA_Close)
    haHigh.push(Math.max(smoothHigh[i], haOpen[i], hc));

    // HA_Low = min(smoothL, HA_Open, HA_Close)
    haLow.push(Math.min(smoothLow[i], haOpen[i], hc));
  }

  return { haOpen, haClose, haHigh, haLow };
}

/**
 * Get the latest Smoothed HA candle from OHLCV data
 * Uses the LAST candle (forming/live candle) for real-time evaluation
 * 
 * @param candles - OHLCV candle data (last one is forming candle)
 * @param smoothingLength - EMA period for smoothing
 * @returns SmoothedHACandle or null if insufficient data
 */
export function getLatestSmoothedHA(candles: OHLCV[], smoothingLength: number = 5): SmoothedHACandle | null {
  if (candles.length < smoothingLength + 1) {
    return null;
  }

  const ha = calculateSmoothedHA(candles, smoothingLength);
  const lastIdx = candles.length - 1;

  if (isNaN(ha.haOpen[lastIdx]) || isNaN(ha.haClose[lastIdx])) {
    return null;
  }

  const haOpen = ha.haOpen[lastIdx];
  const haClose = ha.haClose[lastIdx];

  return {
    timestamp: candles[lastIdx].timestamp,
    haOpen,
    haClose,
    haHigh: ha.haHigh[lastIdx],
    haLow: ha.haLow[lastIdx],
    isGreen: haClose > haOpen,
    isRed: haClose < haOpen
  };
}

/**
 * Get the previous CLOSED Smoothed HA candle (for comparison)
 * Uses the second-to-last candle (last closed candle)
 * 
 * @param candles - OHLCV candle data
 * @param smoothingLength - EMA period for smoothing
 * @returns SmoothedHACandle or null if insufficient data
 */
export function getPreviousClosedSmoothedHA(candles: OHLCV[], smoothingLength: number = 5): SmoothedHACandle | null {
  if (candles.length < smoothingLength + 2) {
    return null;
  }

  const ha = calculateSmoothedHA(candles, smoothingLength);
  const prevIdx = candles.length - 2;

  if (isNaN(ha.haOpen[prevIdx]) || isNaN(ha.haClose[prevIdx])) {
    return null;
  }

  const haOpen = ha.haOpen[prevIdx];
  const haClose = ha.haClose[prevIdx];

  return {
    timestamp: candles[prevIdx].timestamp,
    haOpen,
    haClose,
    haHigh: ha.haHigh[prevIdx],
    haLow: ha.haLow[prevIdx],
    isGreen: haClose > haOpen,
    isRed: haClose < haOpen
  };
}

/**
 * Determine trend from Smoothed HA values
 * @param haOpen - HA Open value
 * @param haClose - HA Close value
 * @returns 'bullish' | 'bearish' | 'neutral'
 */
export function getHATrend(haOpen: number, haClose: number): 'bullish' | 'bearish' | 'neutral' {
  if (isNaN(haOpen) || isNaN(haClose)) return 'neutral';
  if (haClose > haOpen) return 'bullish';
  if (haClose < haOpen) return 'bearish';
  return 'neutral';
}
