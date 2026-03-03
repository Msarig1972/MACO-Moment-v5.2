/**
 * PulseHunter Soldier Processor - Phase 2A Implementation
 * 
 * Complete implementation of PulseHunter soldier processing:
 * - Atomic symbol claiming from watch_state
 * - EMA20 pullback signal generation (dry-run only)
 * - Klines efficiency tracking
 * - Claim release logic
 */

import { Logger } from '../utils/Logger';
import { watchlistService, WatchState } from './WatchlistService';
import { generatePulseHunterSignal } from './PulseHunterProcessor';
import { SoldierConfig, SignalLogEntry } from './SoldierMonitor';
import { db } from '../database/Database';
import type { Exchange } from 'ccxt';

export class PulseHunterSoldierProcessor {
  private logger = Logger.getInstance();

  /**
   * Process PulseHunter soldier - Phase 2A (Dry-Run Signals Only)
   */
  async process(
    soldier: SoldierConfig,
    exchange: Exchange,
    spotExchange: Exchange | null,
    formatCcxtSymbol: (symbol: string, marketType: string) => string,
    saveSoldierState: (soldier: SoldierConfig) => Promise<void>
  ): Promise<void> {
    const { id: soldierId, mode, marketType = 'Futures USD-M' } = soldier;
    const state = soldier.pulseHunterState;
    const config = soldier.pulseHunterConfig;
    
    if (!state || !config) {
      this.logger.error(`[PulseHunter] Soldier ${soldierId} missing state/config`);
      return;
    }

    // Reset cycle OHLCV counter
    state.lastCycleOhlcvCalls = 0;

    try {
      // STEP 1: Handle claim lifecycle
      const currentClaim = state.claimedSymbol
        ? watchlistService.getClaimedSymbol(soldierId)
        : null;

      // Release claim if conditions met
      if (currentClaim && this.shouldReleaseClaim(soldier, currentClaim)) {
        this.logger.info(`[PulseHunter] Releasing claim on ${currentClaim.symbol} (status=${soldier.status})`);
        watchlistService.releaseSymbol(currentClaim.symbol, soldierId);
        state.claimedSymbol = null;
        state.claimTimestamp = null;
        state.position = 'flat';
        state.entryPrice = null;
        state.entryBarIndex = null;
        await saveSoldierState(soldier);
        return;
      }

      // Try to claim if we don't have one
      if (!state.claimedSymbol) {
        const claimResult = watchlistService.claimBestSymbol(soldierId, 'pulsehunter');
        
        if (claimResult.success && claimResult.symbol) {
          state.claimedSymbol = claimResult.symbol;
          state.claimTimestamp = Date.now();
          soldier.symbol = claimResult.symbol; // Update soldier symbol
          
          this.logger.info(`[PulseHunter] ✅ Claimed ${claimResult.symbol} for ${soldierId.slice(-8)}`);
          await saveSoldierState(soldier);
        } else {
          // No symbols available
          this.logger.warn(`[PulseHunter] No symbols available for ${soldierId.slice(-8)}`);
          return;
        }
      }

      // STEP 2: Fetch candles for signal generation
      const symbol = state.claimedSymbol!;
      const timeframe = config.timeframe;
      const limit = 1000; // MANDATORY: Fetch up to 1000 candles per call

      // Get exchange client
      const isSpot = marketType === 'Spot USDT' || marketType === 'Spot USDC';
      const exchangeClient = isSpot ? spotExchange : exchange;
      
      if (!exchangeClient) {
        this.logger.error(`[PulseHunter] Exchange client not initialized`);
        return;
      }

      // Fetch candles via Klines (ONE CALL per cycle)
      const ccxtSymbol = formatCcxtSymbol(symbol, marketType);
      const rawCandles = await exchangeClient.fetchOHLCV(ccxtSymbol, timeframe, undefined, limit);
      state.lastCycleOhlcvCalls++;
      state.totalOhlcvCalls++;

      if (!rawCandles || rawCandles.length < config.emaPeriod + config.pullbackBars + 1) {
        this.logger.warn(`[PulseHunter] Insufficient candles for ${symbol}: ${rawCandles?.length || 0}`);
        return;
      }

      // STEP 3: Generate signal using EMA pullback strategy (use raw CCXT format)
      const signal = generatePulseHunterSignal(rawCandles as any, state, config);

      // STEP 4: Update state based on signal
      const currentBarIndex = rawCandles.length - 1;
      
      if (signal.action === 'ENTRY_LONG') {
        state.position = 'long';
        state.entryPrice = signal.price;
        state.entryTimestamp = rawCandles[currentBarIndex][0];
        state.entryBarIndex = currentBarIndex;
        state.stopLoss = signal.stopLoss;
        state.takeProfit = signal.takeProfit;
        state.totalSignals++;
      } else if (signal.action === 'EXIT_LONG') {
        state.position = 'flat';
        state.entryPrice = null;
        state.entryTimestamp = null;
        state.entryBarIndex = null;
        state.stopLoss = null;
        state.takeProfit = null;
        state.totalSignals++;
      }

      // STEP 5: Log signal (dry-run only, NO orders)
      await this.logSignal(soldier, signal, rawCandles[currentBarIndex]);

      // STEP 6: Log OHLCV efficiency
      this.logger.info(
        `[PulseHunter] ${soldierId.slice(-8)} cycle complete: ` +
        `${signal.action} ${symbol} @ ${signal.price.toFixed(2)} | ` +
        `OHLCV calls: ${state.lastCycleOhlcvCalls} (total: ${state.totalOhlcvCalls})`
      );

      await saveSoldierState(soldier);

    } catch (error: any) {
      this.logger.error(`[PulseHunter] Error processing soldier ${soldierId}:`, error);
    }
  }

  /**
   * Check if claim should be released
   */
  private shouldReleaseClaim(soldier: SoldierConfig, claim: WatchState): boolean {
    const state = soldier.pulseHunterState;
    const config = soldier.pulseHunterConfig;
    
    if (!state || !config) return true;

    // Release if soldier is not active
    if (soldier.status !== 'active') return true;

    // Release if claim age exceeds maxClaimAge
    const claimAge = Date.now() - (state.claimTimestamp || 0);
    if (claimAge > config.maxClaimAge) {
      return true;
    }

    return false;
  }

  /**
   * Log PulseHunter signal to signal_logs table
   */
  private async logSignal(
    soldier: SoldierConfig,
    signal: any,
    candle: any
  ): Promise<void> {
    const now = Date.now();
    const timestamp = new Date().toISOString();
    const state = soldier.pulseHunterState!;

    const signalLogEntry: SignalLogEntry = {
      timestamp,
      candleTimestamp: candle[0],
      candleClose: candle[4],
      symbol: state.claimedSymbol!,
      position: state.position,
      
      // MA Values - use EMA20
      fastMA: signal.ema20,
      slowMA: signal.ema20,
      
      // ADX/ATR - not applicable
      adxValue: null,
      adxThreshold: null,
      adxStatus: 'N/A',
      atrValue: null,
      slMultiplier: null,
      tpMultiplier: null,
      
      // Strategy info
      exitMode: 'EMA20',
      directionFilter: 'long',
      signal: signal.action === 'ENTRY_LONG' ? 'Long' : 'None',
      action: signal.action,
      reason: signal.reason,
      
      activeStrategy: `PulseHunter EMA${soldier.pulseHunterConfig!.emaPeriod} Pullback (DRY-RUN)`,
      
      // Capital - dry-run, no actual trading
      capitalAllocated: soldier.capital,
      leverage: soldier.leverage,
      positionSize: 0, // Dry-run: no position
      signalPrice: signal.price,
      equityAtSignal: soldier.equity,
      reinvestmentRate: soldier.reinvestmentRate,
      
      // Order execution - dry-run only
      orderSubmitted: false,
      orderFilled: false,
      
      source: soldier.mode === 'live' ? 'LIVE' : 'PAPER',
      isBackfilled: false,
      status: 'Live',
    };

    // Save to signal_logs table
    try {
      db.insertSignalLog(soldier.id, signalLogEntry);
      
      const actionEmoji = signal.action === 'ENTRY_LONG' ? '🟢' :
                         signal.action === 'EXIT_LONG' ? '🔴' : '⚪';
      console.log(
        `   ${actionEmoji} [PulseHunter] ${signal.action} ${state.claimedSymbol} @ ${signal.price.toFixed(2)} | ` +
        `${signal.reason}`
      );
    } catch (err) {
      this.logger.error(`[PulseHunter] Failed to log signal:`, err as Error);
    }
  }
}

// Export singleton instance
export const pulseHunterProcessor = new PulseHunterSoldierProcessor();
