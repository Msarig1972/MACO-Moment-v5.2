/**
 * SmartEntryService.ts
 * 
 * Smart Initial Entry Logic for Confluence Strategy
 * 
 * Instead of blindly entering at market price, this service:
 * 1. Analyzes last 24 hours to find the most recent trend reversal
 * 2. Calculates the ideal entry price at the reversal point
 * 3. Places limit orders at optimal prices
 * 4. Handles order expiration and re-placement on new reversals
 * 5. Enters immediately if current price is better than ideal
 * 
 * Key Features:
 * - Trend reversal detection using HA color change + MACD histogram direction change
 * - Limit order placement with configurable timeout (2x check interval)
 * - Automatic order cancellation and re-placement on new reversals
 * - Immediate market entry when price is favorable
 * - Full logging of all entry decisions
 */

import { Exchange } from 'ccxt';
import { Logger } from '../utils/Logger';
import { OHLCV } from '../types';
import { calculateSmoothedHA } from '../backtest/SmoothedHA';
import { calculateMACD } from '../backtest/MACD';

export interface ReversalPoint {
  timestamp: number;
  price: number;
  direction: 'bullish' | 'bearish';
  haColorChange: boolean;
  macdDirectionChange: boolean;
  confidence: number;  // 0-1 based on strength of reversal signals
}

export interface SmartEntryState {
  // Entry status
  status: 'IDLE' | 'ANALYZING' | 'DATA_LOADING' | 'WAITING_FOR_REVERSAL' | 'WAITING_FOR_OPTIMAL_ENTRY' | 'LIMIT_ORDER_PLACED' | 'FILLED' | 'CANCELLED';
  
  // Target entry
  targetDirection: 'long' | 'short' | null;
  idealEntryPrice: number | null;
  currentMarketPrice: number | null;
  
  // Limit order tracking
  limitOrderId: string | null;
  limitOrderPrice: number | null;
  limitOrderPlacedAt: number | null;
  limitOrderExpiresAt: number | null;
  
  // Reversal detection
  lastReversalPoint: ReversalPoint | null;
  reversalDetectedAt: number | null;
  
  // Logging
  analysisLog: string[];
}

export interface SmartEntryConfig {
  smoothingLength: number;
  macdFast: number;
  macdSlow: number;
  macdSignal: number;
  checkIntervalMs: number;
  analysisLookbackHours: number;  // Default 24 hours
}

export const DEFAULT_SMART_ENTRY_STATE: SmartEntryState = {
  status: 'IDLE',
  targetDirection: null,
  idealEntryPrice: null,
  currentMarketPrice: null,
  limitOrderId: null,
  limitOrderPrice: null,
  limitOrderPlacedAt: null,
  limitOrderExpiresAt: null,
  lastReversalPoint: null,
  reversalDetectedAt: null,
  analysisLog: [],
};

// Timeframe to milliseconds mapping
const TF_MS: Record<string, number> = {
  '1m': 60 * 1000,
  '3m': 3 * 60 * 1000,
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '1d': 24 * 60 * 60 * 1000,
};

export class SmartEntryService {
  private logger = Logger.getInstance();
  
  constructor() {
    this.logger.info('[SmartEntry] Service initialized');
  }
  
  /**
   * Analyze candle data to find the most recent trend reversal
   * 
   * A reversal is identified when:
   * 1. HA color changes (green→red or red→green)
   * 2. MACD histogram direction changes (rising→declining or declining→rising)
   * 
   * @param candles - OHLCV data for analysis (typically 24h worth)
   * @param config - Strategy configuration
   * @returns The most recent reversal point, or null if none found
   */
  public detectTrendReversal(
    candles: OHLCV[],
    config: SmartEntryConfig
  ): ReversalPoint | null {
    if (candles.length < config.macdSlow + config.macdSignal + 5) {
      this.logger.warn('[SmartEntry] Insufficient candles for reversal detection');
      return null;
    }
    
    // Calculate indicators
    const ha = calculateSmoothedHA(candles, config.smoothingLength);
    const closes = candles.map(c => c.close);
    const macd = calculateMACD(closes, config.macdFast, config.macdSlow, config.macdSignal);
    
    // Build indicator arrays
    const haColors: ('green' | 'red' | 'neutral')[] = [];
    const macdDirections: ('rising' | 'declining' | 'neutral')[] = [];
    
    for (let i = 0; i < candles.length; i++) {
      const haOpen = ha.haOpen[i];
      const haClose = ha.haClose[i];
      
      if (haClose > haOpen) {
        haColors.push('green');
      } else if (haClose < haOpen) {
        haColors.push('red');
      } else {
        haColors.push('neutral');
      }
      
      if (i > 0) {
        const currHist = macd.histogram[i];
        const prevHist = macd.histogram[i - 1];
        if (!isNaN(currHist) && !isNaN(prevHist)) {
          if (currHist > prevHist) {
            macdDirections.push('rising');
          } else if (currHist < prevHist) {
            macdDirections.push('declining');
          } else {
            macdDirections.push('neutral');
          }
        } else {
          macdDirections.push('neutral');
        }
      } else {
        macdDirections.push('neutral');
      }
    }
    
    // Scan backwards to find the most recent reversal
    // Start from second-to-last candle (last is forming)
    for (let i = candles.length - 2; i > 1; i--) {
      const currentColor = haColors[i];
      const prevColor = haColors[i - 1];
      const currentMacdDir = macdDirections[i];
      const prevMacdDir = macdDirections[i - 1];
      
      // Check for bullish reversal (red → green, declining → rising)
      const haGreenFlip = prevColor === 'red' && currentColor === 'green';
      const macdRisingFlip = prevMacdDir === 'declining' && currentMacdDir === 'rising';
      
      // Check for bearish reversal (green → red, rising → declining)
      const haRedFlip = prevColor === 'green' && currentColor === 'red';
      const macdDecliningFlip = prevMacdDir === 'rising' && currentMacdDir === 'declining';
      
      // Bullish reversal
      if (haGreenFlip || macdRisingFlip) {
        const confidence = (haGreenFlip ? 0.5 : 0) + (macdRisingFlip ? 0.5 : 0);
        
        if (confidence >= 0.5) {
          return {
            timestamp: candles[i].timestamp,
            price: candles[i].low,  // Use low for bullish reversal (ideal long entry)
            direction: 'bullish',
            haColorChange: haGreenFlip,
            macdDirectionChange: macdRisingFlip,
            confidence,
          };
        }
      }
      
      // Bearish reversal
      if (haRedFlip || macdDecliningFlip) {
        const confidence = (haRedFlip ? 0.5 : 0) + (macdDecliningFlip ? 0.5 : 0);
        
        if (confidence >= 0.5) {
          return {
            timestamp: candles[i].timestamp,
            price: candles[i].high,  // Use high for bearish reversal (ideal short entry)
            direction: 'bearish',
            haColorChange: haRedFlip,
            macdDirectionChange: macdDecliningFlip,
            confidence,
          };
        }
      }
    }
    
    return null;
  }
  
  /**
   * Calculate the ideal entry price based on a reversal point
   * 
   * For LONG: Use the reversal candle's low (or slightly below)
   * For SHORT: Use the reversal candle's high (or slightly above)
   * 
   * @param reversal - The detected reversal point
   * @param buffer - Small buffer percentage (default 0.1%)
   */
  public calculateIdealEntryPrice(
    reversal: ReversalPoint,
    buffer: number = 0.001
  ): number {
    if (reversal.direction === 'bullish') {
      // For long entry, place limit at or below reversal low
      return reversal.price * (1 - buffer);
    } else {
      // For short entry, place limit at or above reversal high
      return reversal.price * (1 + buffer);
    }
  }
  
  /**
   * Determine entry action based on current price vs ideal price
   * 
   * @returns 'market' if should enter immediately, 'limit' if should wait, 'skip' if conditions invalid
   */
  public determineEntryAction(
    currentPrice: number,
    idealPrice: number,
    direction: 'long' | 'short'
  ): 'market' | 'limit' | 'skip' {
    if (direction === 'long') {
      // For long: enter immediately if current price is BELOW ideal (better)
      if (currentPrice <= idealPrice) {
        return 'market';
      } else {
        // Current price is higher than ideal - use limit order
        return 'limit';
      }
    } else {
      // For short: enter immediately if current price is ABOVE ideal (better)
      if (currentPrice >= idealPrice) {
        return 'market';
      } else {
        // Current price is lower than ideal - use limit order
        return 'limit';
      }
    }
  }
  
  /**
   * Calculate limit order expiration time
   * Default: 2x check interval
   */
  public calculateOrderExpiration(checkIntervalMs: number, multiplier: number = 2): number {
    return Date.now() + (checkIntervalMs * multiplier);
  }
  
  /**
   * Check if a limit order has expired
   */
  public isOrderExpired(expiresAt: number | null): boolean {
    if (!expiresAt) return false;
    return Date.now() >= expiresAt;
  }
  
  /**
   * Get remaining time until order expiration in human-readable format
   */
  public getTimeUntilExpiration(expiresAt: number | null): string {
    if (!expiresAt) return 'N/A';
    
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) return 'EXPIRED';
    
    const minutes = Math.floor(remaining / 60000);
    const seconds = Math.floor((remaining % 60000) / 1000);
    
    return `${minutes}m ${seconds}s`;
  }
  
  /**
   * Analyze and prepare smart entry for a new soldier
   * 
   * @param candles - Historical candles for analysis
   * @param currentPrice - Current market price
   * @param targetDirection - Desired trade direction from confluence signals
   * @param config - Strategy configuration
   * @returns Updated SmartEntryState with analysis results
   */
  public analyzeForSmartEntry(
    candles: OHLCV[],
    currentPrice: number,
    targetDirection: 'long' | 'short',
    config: SmartEntryConfig
  ): SmartEntryState {
    const state: SmartEntryState = { ...DEFAULT_SMART_ENTRY_STATE };
    state.status = 'ANALYZING';
    state.targetDirection = targetDirection;
    state.currentMarketPrice = currentPrice;
    state.analysisLog = [];
    
    // Detect trend reversal
    const reversal = this.detectTrendReversal(candles, config);
    
    if (!reversal) {
      state.analysisLog.push('No significant reversal detected in last 24h');
      state.status = 'IDLE';
      return state;
    }
    
    state.lastReversalPoint = reversal;
    state.reversalDetectedAt = Date.now();
    state.analysisLog.push(
      `Reversal detected: ${reversal.direction} @ ${new Date(reversal.timestamp).toISOString()} ` +
      `price=${reversal.price.toFixed(4)} confidence=${(reversal.confidence * 100).toFixed(0)}%`
    );
    
    // Check if reversal direction matches target direction
    const reversalMatchesDirection = 
      (targetDirection === 'long' && reversal.direction === 'bullish') ||
      (targetDirection === 'short' && reversal.direction === 'bearish');
    
    if (!reversalMatchesDirection) {
      state.analysisLog.push(
        `Reversal direction (${reversal.direction}) does not match target (${targetDirection}) - skipping smart entry`
      );
      state.status = 'IDLE';
      return state;
    }
    
    // Calculate ideal entry price
    const idealPrice = this.calculateIdealEntryPrice(reversal);
    state.idealEntryPrice = idealPrice;
    state.analysisLog.push(`Ideal entry price: ${idealPrice.toFixed(4)}`);
    
    // Determine entry action
    const action = this.determineEntryAction(currentPrice, idealPrice, targetDirection);
    state.analysisLog.push(
      `Current price: ${currentPrice.toFixed(4)} | Action: ${action.toUpperCase()}`
    );
    
    if (action === 'market') {
      state.status = 'FILLED';  // Will trigger immediate market order
      state.analysisLog.push('Current price is BETTER than ideal - immediate market entry');
    } else {
      state.status = 'WAITING_FOR_OPTIMAL_ENTRY';
      state.limitOrderPrice = idealPrice;
      state.limitOrderExpiresAt = this.calculateOrderExpiration(config.checkIntervalMs);
      state.analysisLog.push(
        `Limit order will be placed at ${idealPrice.toFixed(4)}, expires in ${this.getTimeUntilExpiration(state.limitOrderExpiresAt)}`
      );
    }
    
    return state;
  }
  
  /**
   * Check if we should re-analyze due to new reversal
   */
  public shouldReanalyze(
    state: SmartEntryState,
    candles: OHLCV[],
    config: SmartEntryConfig
  ): boolean {
    if (state.status !== 'LIMIT_ORDER_PLACED' && state.status !== 'WAITING_FOR_OPTIMAL_ENTRY') {
      return false;
    }
    
    const newReversal = this.detectTrendReversal(candles, config);
    
    if (!newReversal) return false;
    
    // Check if this is a different reversal than before
    if (state.lastReversalPoint) {
      // New reversal if timestamp is different and more recent
      if (newReversal.timestamp > state.lastReversalPoint.timestamp) {
        return true;
      }
    }
    
    return false;
  }
  
  /**
   * Format smart entry status for UI display
   */
  public formatStatusForUI(state: SmartEntryState): {
    statusText: string;
    targetPrice: string;
    currentPrice: string;
    countdown: string;
    details: string[];
  } {
    return {
      statusText: this.getStatusText(state.status),
      targetPrice: state.idealEntryPrice ? state.idealEntryPrice.toFixed(4) : 'N/A',
      currentPrice: state.currentMarketPrice ? state.currentMarketPrice.toFixed(4) : 'N/A',
      countdown: this.getTimeUntilExpiration(state.limitOrderExpiresAt),
      details: state.analysisLog,
    };
  }
  
  /**
   * Get human-readable status text
   */
  private getStatusText(status: SmartEntryState['status']): string {
    switch (status) {
      case 'IDLE': return 'Ready';
      case 'ANALYZING': return 'Analyzing market...';
      case 'DATA_LOADING': return '📡 DATA LOADING';
      case 'WAITING_FOR_REVERSAL': return '⏳ WAITING FOR REVERSAL';
      case 'WAITING_FOR_OPTIMAL_ENTRY': return '⏳ WAITING FOR OPTIMAL ENTRY';
      case 'LIMIT_ORDER_PLACED': return '📋 LIMIT ORDER ACTIVE';
      case 'FILLED': return '✅ ENTRY FILLED';
      case 'CANCELLED': return '❌ ORDER CANCELLED';
      default: return status;
    }
  }
  
  /**
   * Log smart entry decision
   */
  public logSmartEntryDecision(
    soldierId: string,
    symbol: string,
    state: SmartEntryState
  ): void {
    const shortId = soldierId.slice(-8);
    
    console.log(`\n${'═'.repeat(60)}`);
    console.log(`🎯 [SMART ENTRY] ${shortId} | ${symbol}`);
    console.log(`${'═'.repeat(60)}`);
    console.log(`Status: ${this.getStatusText(state.status)}`);
    console.log(`Direction: ${state.targetDirection || 'N/A'}`);
    console.log(`Ideal Entry: ${state.idealEntryPrice?.toFixed(4) || 'N/A'}`);
    console.log(`Current Price: ${state.currentMarketPrice?.toFixed(4) || 'N/A'}`);
    
    if (state.limitOrderExpiresAt) {
      console.log(`Order Expires: ${this.getTimeUntilExpiration(state.limitOrderExpiresAt)}`);
    }
    
    if (state.lastReversalPoint) {
      console.log(`\nReversal Point:`);
      console.log(`  Timestamp: ${new Date(state.lastReversalPoint.timestamp).toISOString()}`);
      console.log(`  Price: ${state.lastReversalPoint.price.toFixed(4)}`);
      console.log(`  Direction: ${state.lastReversalPoint.direction}`);
      console.log(`  HA Color Change: ${state.lastReversalPoint.haColorChange ? 'Yes' : 'No'}`);
      console.log(`  MACD Dir Change: ${state.lastReversalPoint.macdDirectionChange ? 'Yes' : 'No'}`);
      console.log(`  Confidence: ${(state.lastReversalPoint.confidence * 100).toFixed(0)}%`);
    }
    
    if (state.analysisLog.length > 0) {
      console.log(`\nAnalysis Log:`);
      state.analysisLog.forEach(log => console.log(`  • ${log}`));
    }
    
    console.log(`${'═'.repeat(60)}\n`);
    
    this.logger.info(`[SmartEntry] ${shortId} | ${symbol} | Status: ${state.status}`, {
      direction: state.targetDirection,
      idealPrice: state.idealEntryPrice,
      currentPrice: state.currentMarketPrice,
      reversal: state.lastReversalPoint,
    });
  }
}

// Singleton instance
let instance: SmartEntryService | null = null;

export function getSmartEntryService(): SmartEntryService {
  if (!instance) {
    instance = new SmartEntryService();
  }
  return instance;
}
