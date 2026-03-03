/**
 * IncrementalIndicators.ts
 * 
 * Stateful indicator calculator that updates incrementally as new bars close.
 * Eliminates lookahead by only calculating on closed bars.
 * 
 * Supports:
 * - Smoothed Heikin-Ashi (EMA-smoothed HA)
 * - MACD (line, signal, histogram)
 */

import { HTFBar } from './HTFBarBuilder';

export interface SmoothedHAState {
  haOpen: number;
  haClose: number;
  isGreen: boolean;
  isRed: boolean;
}

export interface MACDState {
  macdLine: number;
  signalLine: number;
  histogram: number;
  prevHistogram: number;
  isHistRising: boolean;
  isHistDeclining: boolean;
}

export interface TFIndicatorState {
  smoothedHA: SmoothedHAState | null;
  macd: MACDState | null;
  barCount: number;
}

interface EMAState {
  value: number;
  initialized: boolean;
  seedBuffer: number[];  // Accumulates first N values for SMA seed
  seedComplete: boolean; // True once SMA seed has been calculated
}

interface TFInternalState {
  // Raw bar data for HA calculation
  prevRawClose: number;
  
  // HA values before smoothing
  rawHaOpen: number;
  rawHaClose: number;
  
  // EMA states for smoothed HA
  haOpenEma: EMAState;
  haCloseEma: EMAState;
  
  // EMA states for MACD
  emaFast: EMAState;
  emaSlow: EMAState;
  emaSignal: EMAState;
  
  // MACD histogram values - track current and previous for rising/declining detection
  currMacdHist: number;  // Histogram from the most recently processed bar
  prevMacdHist: number;  // Histogram from the bar before that
  
  // Bar count processed
  barsProcessed: number;
}

export class IncrementalIndicators {
  private smoothingLength: number;
  private macdFast: number;
  private macdSlow: number;
  private macdSignal: number;
  
  // Internal state per timeframe
  private state1h: TFInternalState;
  private state4h: TFInternalState;
  private state1d: TFInternalState;
  
  constructor(
    smoothingLength: number = 5,
    macdFast: number = 12,
    macdSlow: number = 26,
    macdSignal: number = 9
  ) {
    this.smoothingLength = smoothingLength;
    this.macdFast = macdFast;
    this.macdSlow = macdSlow;
    this.macdSignal = macdSignal;
    
    this.state1h = this.createInitialState();
    this.state4h = this.createInitialState();
    this.state1d = this.createInitialState();
  }
  
  private createInitialState(): TFInternalState {
    return {
      prevRawClose: 0,
      rawHaOpen: 0,
      rawHaClose: 0,
      haOpenEma: { value: 0, initialized: false, seedBuffer: [], seedComplete: false },
      haCloseEma: { value: 0, initialized: false, seedBuffer: [], seedComplete: false },
      emaFast: { value: 0, initialized: false, seedBuffer: [], seedComplete: false },
      emaSlow: { value: 0, initialized: false, seedBuffer: [], seedComplete: false },
      emaSignal: { value: 0, initialized: false, seedBuffer: [], seedComplete: false },
      currMacdHist: 0,
      prevMacdHist: 0,
      barsProcessed: 0
    };
  }
  
  /**
   * Seed indicators with historical closed bars (from native HTF candles)
   * This processes bars in order to build up EMA state
   */
  public seedWithClosedBars(tf: '1h' | '4h' | '1d', bars: HTFBar[]): void {
    const state = this.getTFState(tf);
    
    // Reset state
    Object.assign(state, this.createInitialState());
    
    // Process each bar to build up indicator state
    for (const bar of bars) {
      this.processBar(tf, bar);
    }
    
  }
  
  /**
   * Process a newly closed bar and update indicator state
   */
  public onBarClose(tf: '1h' | '4h' | '1d', bar: HTFBar): void {
    this.processBar(tf, bar);
  }
  
  /**
   * Internal bar processing
   */
  private processBar(tf: '1h' | '4h' | '1d', bar: HTFBar): void {
    const state = this.getTFState(tf);
    const isFirstBar = state.barsProcessed === 0;
    
    // Calculate raw Heikin-Ashi values
    const rawOpen = bar.open;
    const rawClose = bar.close;
    const rawHigh = bar.high;
    const rawLow = bar.low;
    
    let haClose: number;
    let haOpen: number;
    
    if (isFirstBar) {
      // First bar: HA close = average of OHLC, HA open = average of open/close
      haClose = (rawOpen + rawHigh + rawLow + rawClose) / 4;
      haOpen = (rawOpen + rawClose) / 2;
    } else {
      // Subsequent bars: HA close = average of OHLC, HA open = average of prev HA open/close
      haClose = (rawOpen + rawHigh + rawLow + rawClose) / 4;
      haOpen = (state.rawHaOpen + state.rawHaClose) / 2;
    }
    
    // Store raw HA for next bar
    state.rawHaOpen = haOpen;
    state.rawHaClose = haClose;
    state.prevRawClose = rawClose;
    
    // Apply EMA smoothing to HA values
    state.haOpenEma = this.updateEMA(state.haOpenEma, haOpen, this.smoothingLength);
    state.haCloseEma = this.updateEMA(state.haCloseEma, haClose, this.smoothingLength);
    
    // Calculate MACD
    state.emaFast = this.updateEMA(state.emaFast, rawClose, this.macdFast);
    state.emaSlow = this.updateEMA(state.emaSlow, rawClose, this.macdSlow);
    
    if (state.emaFast.initialized && state.emaSlow.initialized) {
      const macdLine = state.emaFast.value - state.emaSlow.value;
      state.emaSignal = this.updateEMA(state.emaSignal, macdLine, this.macdSignal);
      
      if (state.emaSignal.initialized) {
        const currentHist = macdLine - state.emaSignal.value;
        // Shift histogram values: previous current becomes new previous
        state.prevMacdHist = state.currMacdHist;
        state.currMacdHist = currentHist;
      }
    }
    
    state.barsProcessed++;
  }
  
  /**
   * Update EMA with a new value
   */
  private updateEMA(emaState: EMAState, newValue: number, period: number): EMAState {
    // SMA seeding: accumulate first `period` values, then use their average as EMA seed
    // This matches the batch ema() implementation in MA.ts
    if (!emaState.seedComplete) {
      const buffer = [...emaState.seedBuffer, newValue];
      if (buffer.length < period) {
        // Still accumulating seed values
        return { value: newValue, initialized: false, seedBuffer: buffer, seedComplete: false };
      }
      // We have enough values - calculate SMA as seed
      const sma = buffer.reduce((sum, v) => sum + v, 0) / period;
      return { value: sma, initialized: true, seedBuffer: [], seedComplete: true };
    }
    
    const k = 2 / (period + 1);
    const newEma = newValue * k + emaState.value * (1 - k);
    
    return { value: newEma, initialized: true, seedBuffer: [], seedComplete: true };
  }
  
  /**
   * Get the TF internal state reference
   */
  private getTFState(tf: '1h' | '4h' | '1d'): TFInternalState {
    switch (tf) {
      case '1h': return this.state1h;
      case '4h': return this.state4h;
      case '1d': return this.state1d;
    }
  }
  
  /**
   * Get current indicator values for a timeframe
   */
  public getIndicators(tf: '1h' | '4h' | '1d'): TFIndicatorState {
    const state = this.getTFState(tf);
    
    let smoothedHA: SmoothedHAState | null = null;
    let macd: MACDState | null = null;
    
    // Smoothed HA is valid once EMAs are initialized (warmup provides initial state)
    // This ensures HA values from warmup carry over to backtest period immediately
    if (state.haOpenEma.initialized && state.haCloseEma.initialized) {
      const haOpen = state.haOpenEma.value;
      const haClose = state.haCloseEma.value;
      
      smoothedHA = {
        haOpen,
        haClose,
        isGreen: haClose > haOpen,
        isRed: haClose < haOpen
      };
    }
    
    // MACD is valid once all EMAs are initialized (warmup provides initial state)
    // This ensures MACD histogram values are available from first backtest candle
    if (state.emaFast.initialized && 
        state.emaSlow.initialized && 
        state.emaSignal.initialized) {
      
      const macdLine = state.emaFast.value - state.emaSlow.value;
      const signalLine = state.emaSignal.value;
      const histogram = state.currMacdHist;
      
      macd = {
        macdLine,
        signalLine,
        histogram,
        prevHistogram: state.prevMacdHist,
        isHistRising: state.currMacdHist > state.prevMacdHist,
        isHistDeclining: state.currMacdHist < state.prevMacdHist
      };
    }
    
    return {
      smoothedHA,
      macd,
      barCount: state.barsProcessed
    };
  }
  
  /**
   * Check if indicators are ready for trading decisions
   * @param tf - Timeframe to check
   * @param requireMacd - If false, only check HA readiness (for HA-only strategies)
   */
  public isReady(tf: '1h' | '4h' | '1d', requireMacd: boolean = true): boolean {
    const indicators = this.getIndicators(tf);
    
    if (requireMacd) {
      return indicators.smoothedHA !== null && indicators.macd !== null;
    }
    return indicators.smoothedHA !== null;
  }
  
  /**
   * Check if all timeframes have ready indicators
   * @param requireMacd - If false, only check HA readiness
   */
  public isAllReady(requireMacd: boolean = true): boolean {
    return this.isReady('1h', requireMacd) && this.isReady('4h', requireMacd) && this.isReady('1d', requireMacd);
  }
  
  /**
   * Get warmup requirements (minimum bars needed per TF)
   */
  public getWarmupRequirement(): number {
    // Need enough bars for MACD (slowest indicator)
    return this.macdSlow + this.macdSignal + 5; // +5 buffer
  }
  
  /**
   * Get indicator values computed WITH a forming bar's current OHLC.
   * This does NOT mutate internal state - it computes what indicators WOULD be
   * if this forming bar were to close at its current values.
   * 
   * Used to get "live" intra-candle indicator updates during backtesting,
   * matching the behavior of live trading where indicators update with each price tick.
   * 
   * @param tf - Timeframe to get indicators for
   * @param formingBar - The current forming bar (partial candle)
   * @returns TFIndicatorState with indicators computed using forming bar
   */
  public getIndicatorsWithFormingBar(tf: '1h' | '4h' | '1d', formingBar: { open: number; high: number; low: number; close: number } | null): TFIndicatorState {
    // If no forming bar provided, return regular closed-bar indicators
    if (!formingBar) {
      return this.getIndicators(tf);
    }
    
    const state = this.getTFState(tf);
    
    // If not enough bars processed yet, return regular indicators
    if (state.barsProcessed === 0 || !state.haOpenEma.initialized) {
      return this.getIndicators(tf);
    }
    
    // Calculate what HA values WOULD be with this forming bar
    // HA Close = (O + H + L + C) / 4
    const liveHaClose = (formingBar.open + formingBar.high + formingBar.low + formingBar.close) / 4;
    // HA Open = (prev HA Open + prev HA Close) / 2
    const liveHaOpen = (state.rawHaOpen + state.rawHaClose) / 2;
    
    // Apply EMA smoothing (simulate what EMA would be with this new value)
    const k_ha = 2 / (this.smoothingLength + 1);
    const liveSmoothedHaOpen = liveHaOpen * k_ha + state.haOpenEma.value * (1 - k_ha);
    const liveSmoothedHaClose = liveHaClose * k_ha + state.haCloseEma.value * (1 - k_ha);
    
    const smoothedHA: SmoothedHAState = {
      haOpen: liveSmoothedHaOpen,
      haClose: liveSmoothedHaClose,
      isGreen: liveSmoothedHaClose > liveSmoothedHaOpen,
      isRed: liveSmoothedHaClose < liveSmoothedHaOpen
    };
    
    // Calculate what MACD would be with forming bar's close
    let macd: MACDState | null = null;
    
    if (state.emaFast.initialized && state.emaSlow.initialized && state.emaSignal.initialized) {
      const k_fast = 2 / (this.macdFast + 1);
      const k_slow = 2 / (this.macdSlow + 1);
      const k_signal = 2 / (this.macdSignal + 1);
      
      // Simulate EMA updates with forming bar close
      const liveEmaFast = formingBar.close * k_fast + state.emaFast.value * (1 - k_fast);
      const liveEmaSlow = formingBar.close * k_slow + state.emaSlow.value * (1 - k_slow);
      const liveMacdLine = liveEmaFast - liveEmaSlow;
      const liveSignalLine = liveMacdLine * k_signal + state.emaSignal.value * (1 - k_signal);
      const liveHistogram = liveMacdLine - liveSignalLine;
      
      macd = {
        macdLine: liveMacdLine,
        signalLine: liveSignalLine,
        histogram: liveHistogram,
        prevHistogram: state.currMacdHist,  // Previous is the last closed bar's histogram
        isHistRising: liveHistogram > state.currMacdHist,
        isHistDeclining: liveHistogram < state.currMacdHist
      };
    }
    
    return {
      smoothedHA,
      macd,
      barCount: state.barsProcessed
    };
  }
  
  /**
   * Get debug info
   */
  public getDebugInfo(): {
    tf1h: { barsProcessed: number; haReady: boolean; macdReady: boolean };
    tf4h: { barsProcessed: number; haReady: boolean; macdReady: boolean };
    tf1d: { barsProcessed: number; haReady: boolean; macdReady: boolean };
  } {
    const get1h = this.getIndicators('1h');
    const get4h = this.getIndicators('4h');
    const get1d = this.getIndicators('1d');
    
    return {
      tf1h: { barsProcessed: get1h.barCount, haReady: get1h.smoothedHA !== null, macdReady: get1h.macd !== null },
      tf4h: { barsProcessed: get4h.barCount, haReady: get4h.smoothedHA !== null, macdReady: get4h.macd !== null },
      tf1d: { barsProcessed: get1d.barCount, haReady: get1d.smoothedHA !== null, macdReady: get1d.macd !== null }
    };
  }
  
  /**
   * Reset all state
   */
  public reset(): void {
    this.state1h = this.createInitialState();
    this.state4h = this.createInitialState();
    this.state1d = this.createInitialState();
  }
}
