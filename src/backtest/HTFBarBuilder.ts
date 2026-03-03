/**
 * HTFBarBuilder.ts
 * 
 * Progressively synthesizes Higher Timeframe (HTF) bars from Lower Timeframe (LTF) candles.
 * Eliminates lookahead bias by only using data available up to the current decision point.
 * 
 * Supports building 1h, 4h, and 1d bars from any LTF (3m, 15m, 1h)
 */

export interface LTFCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface HTFBar {
  timestamp: number;      // Bar open timestamp
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  ltfCandleCount: number; // How many LTF candles contributed
  isComplete: boolean;    // True when bar is fully closed
}

export interface FormingBar {
  startTimestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  ltfCandleCount: number;
  expectedLtfCandles: number;  // Based on LTF interval
  percentComplete: number;
}

export interface HTFState {
  forming: FormingBar | null;
  closedBars: HTFBar[];
  lastClosed: HTFBar | null;
}

// Time constants
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * Validate OHLC data makes mathematical sense
 */
function validateOHLC(open: number, high: number, low: number, close: number, timestamp: number, tf: string): void {
  if (high < low) {
    throw new Error(`OHLC VALIDATION FAILED [${tf}] at ${new Date(timestamp).toISOString()}: High (${high}) < Low (${low})`);
  }
  
  if (close > high || close < low) {
    throw new Error(`OHLC VALIDATION FAILED [${tf}] at ${new Date(timestamp).toISOString()}: Close (${close}) outside High-Low range [${low}, ${high}]`);
  }
  
  if (open > high || open < low) {
    throw new Error(`OHLC VALIDATION FAILED [${tf}] at ${new Date(timestamp).toISOString()}: Open (${open}) outside High-Low range [${low}, ${high}]`);
  }
}
const DAY_MS = 24 * HOUR_MS;

export class HTFBarBuilder {
  private ltfIntervalMs: number;
  
  // Forming bars (incomplete)
  private forming1h: FormingBar | null = null;
  private forming4h: FormingBar | null = null;
  private forming1d: FormingBar | null = null;
  
  // Closed bar history
  private closed1h: HTFBar[] = [];
  private closed4h: HTFBar[] = [];
  private closed1d: HTFBar[] = [];
  
  // Track last processed timestamp to prevent duplicates
  private lastProcessedTimestamp: number = 0;
  
  constructor(ltfInterval: '3m' | '15m' | '1h') {
    switch (ltfInterval) {
      case '3m':
        this.ltfIntervalMs = 3 * MINUTE_MS;
        break;
      case '15m':
        this.ltfIntervalMs = 15 * MINUTE_MS;
        break;
      case '1h':
        this.ltfIntervalMs = HOUR_MS;
        break;
      default:
        this.ltfIntervalMs = HOUR_MS;
    }
  }
  
  /**
   * Seed the builder with pre-fetched native HTF candles for warm-up
   * These are real closed bars from Binance, used to initialize indicator state
   * Also initializes forming bars based on backtestStartTime to prevent empty bars on first LTF candle
   */
  public seedWithNativeHTF(
    candles1h: LTFCandle[],
    candles4h: LTFCandle[],
    candles1d: LTFCandle[],
    backtestStartTime?: number
  ): void {
    // Convert native candles to closed HTF bars
    this.closed1h = candles1h.map(c => ({
      timestamp: c.timestamp,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      ltfCandleCount: Math.floor(HOUR_MS / this.ltfIntervalMs),
      isComplete: true
    }));
    
    this.closed4h = candles4h.map(c => ({
      timestamp: c.timestamp,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      ltfCandleCount: Math.floor(4 * HOUR_MS / this.ltfIntervalMs),
      isComplete: true
    }));
    
    this.closed1d = candles1d.map(c => ({
      timestamp: c.timestamp,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      ltfCandleCount: Math.floor(DAY_MS / this.ltfIntervalMs),
      isComplete: true
    }));
    
    // Initialize forming bars if backtestStartTime is provided
    // This ensures the first LTF candle doesn't see empty forming bars
    if (backtestStartTime) {
      // Calculate which HTF bar the backtest starts in
      const htf1hStart = Math.floor(backtestStartTime / HOUR_MS) * HOUR_MS;
      const htf4hStart = Math.floor(backtestStartTime / (4 * HOUR_MS)) * (4 * HOUR_MS);
      const htf1dStart = Math.floor(backtestStartTime / DAY_MS) * DAY_MS;
      
      // Use the last closed bar's close as the initial forming bar values
      // This represents the state at the start of the backtest period
      const last1h = this.closed1h[this.closed1h.length - 1];
      const last4h = this.closed4h[this.closed4h.length - 1];
      const last1d = this.closed1d[this.closed1d.length - 1];
      
      if (last1h) {
        this.forming1h = {
          startTimestamp: htf1hStart,
          open: last1h.close,
          high: last1h.close,
          low: last1h.close,
          close: last1h.close,
          volume: 0,
          ltfCandleCount: 0,
          expectedLtfCandles: Math.floor(HOUR_MS / this.ltfIntervalMs),
          percentComplete: 0
        };
      }
      
      if (last4h) {
        this.forming4h = {
          startTimestamp: htf4hStart,
          open: last4h.close,
          high: last4h.close,
          low: last4h.close,
          close: last4h.close,
          volume: 0,
          ltfCandleCount: 0,
          expectedLtfCandles: Math.floor(4 * HOUR_MS / this.ltfIntervalMs),
          percentComplete: 0
        };
      }
      
      if (last1d) {
        this.forming1d = {
          startTimestamp: htf1dStart,
          open: last1d.close,
          high: last1d.close,
          low: last1d.close,
          close: last1d.close,
          volume: 0,
          ltfCandleCount: 0,
          expectedLtfCandles: Math.floor(DAY_MS / this.ltfIntervalMs),
          percentComplete: 0
        };
      }
      
      // Set lastProcessedTimestamp to just before backtest start
      this.lastProcessedTimestamp = backtestStartTime - 1;
    }
  }
  
  /**
   * Add an LTF candle and update all HTF forming bars
   * Returns which HTF bars closed (if any)
   */
  public addLTFCandle(candle: LTFCandle): { closed1h: boolean; closed4h: boolean; closed1d: boolean } {
    // Prevent duplicate processing
    if (candle.timestamp <= this.lastProcessedTimestamp) {
      return { closed1h: false, closed4h: false, closed1d: false };
    }
    this.lastProcessedTimestamp = candle.timestamp;
    
    const result = {
      closed1h: this.updateHTFBar('1h', candle),
      closed4h: this.updateHTFBar('4h', candle),
      closed1d: this.updateHTFBar('1d', candle)
    };
    
    return result;
  }
  
  /**
   * Update a specific HTF bar with an LTF candle
   * Returns true if the HTF bar just closed
   */
  private updateHTFBar(tf: '1h' | '4h' | '1d', candle: LTFCandle): boolean {
    const tfMs = tf === '1h' ? HOUR_MS : tf === '4h' ? 4 * HOUR_MS : DAY_MS;
    const expectedLtfCandles = Math.floor(tfMs / this.ltfIntervalMs);
    
    // Calculate which HTF bar this candle belongs to
    const htfBarStart = Math.floor(candle.timestamp / tfMs) * tfMs;
    
    // Get current forming bar reference
    let forming: FormingBar | null;
    let closedBars: HTFBar[];
    
    switch (tf) {
      case '1h':
        forming = this.forming1h;
        closedBars = this.closed1h;
        break;
      case '4h':
        forming = this.forming4h;
        closedBars = this.closed4h;
        break;
      case '1d':
        forming = this.forming1d;
        closedBars = this.closed1d;
        break;
    }
    
    let barClosed = false;
    
    // Check if this candle starts a new HTF bar
    if (!forming || htfBarStart > forming.startTimestamp) {
      // Close the previous forming bar (if exists)
      if (forming) {
        // Validate OHLC integrity before closing
        validateOHLC(forming.open, forming.high, forming.low, forming.close, forming.startTimestamp, tf);
        
        const closedBar: HTFBar = {
          timestamp: forming.startTimestamp,
          open: forming.open,
          high: forming.high,
          low: forming.low,
          close: forming.close,
          volume: forming.volume,
          ltfCandleCount: forming.ltfCandleCount,
          isComplete: true
        };
        closedBars.push(closedBar);
        barClosed = true;
      }
      
      // Start a new forming bar
      forming = {
        startTimestamp: htfBarStart,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: candle.volume,
        ltfCandleCount: 1,
        expectedLtfCandles,
        percentComplete: (1 / expectedLtfCandles) * 100
      };
    } else {
      // Update existing forming bar
      forming.high = Math.max(forming.high, candle.high);
      forming.low = Math.min(forming.low, candle.low);
      forming.close = candle.close;
      forming.volume += candle.volume;
      forming.ltfCandleCount++;
      forming.percentComplete = (forming.ltfCandleCount / expectedLtfCandles) * 100;
    }
    
    // Update the reference
    switch (tf) {
      case '1h':
        this.forming1h = forming;
        break;
      case '4h':
        this.forming4h = forming;
        break;
      case '1d':
        this.forming1d = forming;
        break;
    }
    
    return barClosed;
  }
  
  /**
   * Get the current state for a timeframe
   */
  public getState(tf: '1h' | '4h' | '1d'): HTFState {
    switch (tf) {
      case '1h':
        return {
          forming: this.forming1h,
          closedBars: this.closed1h,
          lastClosed: this.closed1h.length > 0 ? this.closed1h[this.closed1h.length - 1] : null
        };
      case '4h':
        return {
          forming: this.forming4h,
          closedBars: this.closed4h,
          lastClosed: this.closed4h.length > 0 ? this.closed4h[this.closed4h.length - 1] : null
        };
      case '1d':
        return {
          forming: this.forming1d,
          closedBars: this.closed1d,
          lastClosed: this.closed1d.length > 0 ? this.closed1d[this.closed1d.length - 1] : null
        };
    }
  }
  
  /**
   * Get closed bar close prices for indicator calculation
   */
  public getClosedCloses(tf: '1h' | '4h' | '1d'): number[] {
    const state = this.getState(tf);
    return state.closedBars.map(b => b.close);
  }
  
  /**
   * Get all closed bars for a timeframe
   */
  public getClosedBars(tf: '1h' | '4h' | '1d'): HTFBar[] {
    return this.getState(tf).closedBars;
  }
  
  /**
   * Get the number of closed bars
   */
  public getClosedBarCount(tf: '1h' | '4h' | '1d'): number {
    return this.getState(tf).closedBars.length;
  }
  
  /**
   * Get debug info for current state
   */
  public getDebugInfo(): {
    forming1h: FormingBar | null;
    forming4h: FormingBar | null;
    forming1d: FormingBar | null;
    closed1hCount: number;
    closed4hCount: number;
    closed1dCount: number;
    lastClosed1h: HTFBar | null;
    lastClosed4h: HTFBar | null;
    lastClosed1d: HTFBar | null;
  } {
    return {
      forming1h: this.forming1h,
      forming4h: this.forming4h,
      forming1d: this.forming1d,
      closed1hCount: this.closed1h.length,
      closed4hCount: this.closed4h.length,
      closed1dCount: this.closed1d.length,
      lastClosed1h: this.closed1h.length > 0 ? this.closed1h[this.closed1h.length - 1] : null,
      lastClosed4h: this.closed4h.length > 0 ? this.closed4h[this.closed4h.length - 1] : null,
      lastClosed1d: this.closed1d.length > 0 ? this.closed1d[this.closed1d.length - 1] : null
    };
  }
  
  /**
   * Reset all state (for new backtest)
   */
  public reset(): void {
    this.forming1h = null;
    this.forming4h = null;
    this.forming1d = null;
    this.closed1h = [];
    this.closed4h = [];
    this.closed1d = [];
    this.lastProcessedTimestamp = 0;
  }
}
