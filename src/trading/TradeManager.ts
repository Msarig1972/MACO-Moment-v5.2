import { EventEmitter } from 'events';
import * as fs from 'fs/promises';
import * as path from 'path';
import { Logger } from '../utils/Logger';

export interface TradeRecord {
  id: string;
  symbol: string;
  exchange: string;
  soldierId: string;
  direction: 'long' | 'short';
  entryTime: number;
  exitTime?: number;
  entryPrice: number;
  exitPrice?: number;
  pnl?: number;
  exitReason?: string;
  isReversal: boolean;
}

export interface TradeValidation {
  canTrade: boolean;
  reason?: string;
  isReversal?: boolean;
  cooldownRemaining?: number;
  tradesIn24h?: number;
}

export interface TradeManagerState {
  trades: TradeRecord[];
  lastTradeBySymbol: Map<string, TradeRecord>;
  tradesBySoldier: Map<string, TradeRecord[]>;
  version: number;
}

export class TradeManager extends EventEmitter {
  private logger = Logger.getInstance();
  private trades: TradeRecord[] = [];
  private lastTradeBySymbol: Map<string, TradeRecord> = new Map();
  private tradesBySoldier: Map<string, TradeRecord[]> = new Map();
  private persistPath: string;
  private saveTimer?: NodeJS.Timeout;
  private isDirty = false;
  
  // Configuration
  private readonly COOLDOWN_MS = 4 * 60 * 60 * 1000; // 4 hours
  private readonly MAX_TRADES_24H = 6;
  private readonly ROLLING_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours
  private readonly SAVE_INTERVAL_MS = 30000; // Save every 30 seconds if dirty
  
  constructor(persistPath: string = './data/trade_manager_state.json') {
    super();
    this.persistPath = persistPath;
    this.startAutoSave();
  }

  /**
   * Initialize and load persisted state
   */
  public async initialize(): Promise<void> {
    await this.loadState();
    this.logger.info(`TradeManager initialized with ${this.trades.length} historical trades`);
  }

  /**
   * Validate if a trade can be placed
   */
  public validateTrade(
    symbol: string,
    soldierId: string,
    direction: 'long' | 'short'
  ): TradeValidation {
    const now = Date.now();
    
    // Check 24h trade limit for soldier
    const soldierTrades = this.getSoldierTradesIn24h(soldierId);
    if (soldierTrades.length >= this.MAX_TRADES_24H) {
      return {
        canTrade: false,
        reason: `Soldier ${soldierId} has reached 24h trade limit (${this.MAX_TRADES_24H})`,
        tradesIn24h: soldierTrades.length
      };
    }
    
    // Check cooldown and reversal for symbol
    const lastTrade = this.lastTradeBySymbol.get(symbol);
    if (lastTrade && lastTrade.exitTime) {
      const timeSinceExit = now - lastTrade.exitTime;
      const isReversal = lastTrade.direction !== direction;
      
      if (isReversal) {
        // Reversal trades bypass cooldown
        return {
          canTrade: true,
          isReversal: true,
          tradesIn24h: soldierTrades.length
        };
      } else if (timeSinceExit < this.COOLDOWN_MS) {
        // Same direction trade within cooldown
        const cooldownRemaining = this.COOLDOWN_MS - timeSinceExit;
        return {
          canTrade: false,
          reason: `Cooldown active for ${symbol} (${Math.ceil(cooldownRemaining / 60000)} minutes remaining)`,
          cooldownRemaining,
          tradesIn24h: soldierTrades.length
        };
      }
    }
    
    // Trade is allowed
    return {
      canTrade: true,
      isReversal: false,
      tradesIn24h: soldierTrades.length
    };
  }

  /**
   * Record a new trade entry
   */
  public async recordEntry(
    symbol: string,
    exchange: string,
    soldierId: string,
    direction: 'long' | 'short',
    entryPrice: number,
    isReversal: boolean = false
  ): Promise<TradeRecord> {
    const trade: TradeRecord = {
      id: `${symbol}-${soldierId}-${Date.now()}`,
      symbol,
      exchange,
      soldierId,
      direction,
      entryTime: Date.now(),
      entryPrice,
      isReversal
    };
    
    // Add to records
    this.trades.push(trade);
    
    // Update soldier trades
    if (!this.tradesBySoldier.has(soldierId)) {
      this.tradesBySoldier.set(soldierId, []);
    }
    this.tradesBySoldier.get(soldierId)!.push(trade);
    
    // Don't update lastTradeBySymbol yet (wait for exit)
    
    this.isDirty = true;
    this.emit('tradeEntered', trade);
    
    this.logger.info(
      `Trade entered: ${symbol} ${direction} at ${entryPrice}` +
      `${isReversal ? ' (REVERSAL)' : ''}`
    );
    
    return trade;
  }

  /**
   * Record trade exit
   */
  public async recordExit(
    tradeId: string,
    exitPrice: number,
    exitReason: string,
    pnl: number
  ): Promise<void> {
    const trade = this.trades.find(t => t.id === tradeId);
    if (!trade) {
      throw new Error(`Trade ${tradeId} not found`);
    }
    
    // Update trade record
    trade.exitTime = Date.now();
    trade.exitPrice = exitPrice;
    trade.exitReason = exitReason;
    trade.pnl = pnl;
    
    // Update last trade for symbol
    this.lastTradeBySymbol.set(trade.symbol, trade);
    
    this.isDirty = true;
    this.emit('tradeExited', trade);
    
    const duration = (trade.exitTime - trade.entryTime) / 60000; // minutes
    this.logger.info(
      `Trade exited: ${trade.symbol} ${trade.direction} ` +
      `P&L: ${pnl.toFixed(2)}, Duration: ${duration.toFixed(1)}m, ` +
      `Reason: ${exitReason}`
    );
  }

  /**
   * Get trades for a soldier in the last 24h
   */
  private getSoldierTradesIn24h(soldierId: string): TradeRecord[] {
    const now = Date.now();
    const cutoff = now - this.ROLLING_WINDOW_MS;
    
    const soldierTrades = this.tradesBySoldier.get(soldierId) || [];
    return soldierTrades.filter(t => t.entryTime >= cutoff);
  }

  /**
   * Get global trade log
   */
  public getTrades(options?: {
    symbol?: string;
    soldierId?: string;
    limit?: number;
    since?: number;
  }): TradeRecord[] {
    let filtered = [...this.trades];
    
    if (options?.symbol) {
      filtered = filtered.filter(t => t.symbol === options.symbol);
    }
    
    if (options?.soldierId) {
      filtered = filtered.filter(t => t.soldierId === options.soldierId);
    }
    
    if (options?.since) {
      filtered = filtered.filter(t => t.entryTime >= options.since!);
    }
    
    // Sort by entry time descending (newest first)
    filtered.sort((a, b) => b.entryTime - a.entryTime);
    
    if (options?.limit) {
      filtered = filtered.slice(0, options.limit);
    }
    
    return filtered;
  }

  /**
   * Get trade statistics
   */
  public getStatistics(): {
    totalTrades: number;
    activeTrades: number;
    totalPnL: number;
    winRate: number;
    avgTradeDuration: number;
    tradesBySymbol: Map<string, number>;
    tradesBySoldier: Map<string, number>;
  } {
    const activeTrades = this.trades.filter(t => !t.exitTime).length;
    const completedTrades = this.trades.filter(t => t.exitTime);
    
    const totalPnL = completedTrades.reduce((sum, t) => sum + (t.pnl || 0), 0);
    const wins = completedTrades.filter(t => (t.pnl || 0) > 0).length;
    const winRate = completedTrades.length > 0 ? wins / completedTrades.length : 0;
    
    const durations = completedTrades.map(t => 
      t.exitTime! - t.entryTime
    );
    const avgTradeDuration = durations.length > 0 
      ? durations.reduce((sum, d) => sum + d, 0) / durations.length 
      : 0;
    
    // Count by symbol
    const tradesBySymbol = new Map<string, number>();
    for (const trade of this.trades) {
      const count = tradesBySymbol.get(trade.symbol) || 0;
      tradesBySymbol.set(trade.symbol, count + 1);
    }
    
    // Count by soldier
    const tradesBySoldierCount = new Map<string, number>();
    for (const [soldierId, trades] of this.tradesBySoldier) {
      tradesBySoldierCount.set(soldierId, trades.length);
    }
    
    return {
      totalTrades: this.trades.length,
      activeTrades,
      totalPnL,
      winRate,
      avgTradeDuration,
      tradesBySymbol,
      tradesBySoldier: tradesBySoldierCount
    };
  }

  /**
   * Check if a symbol is in cooldown
   */
  public isInCooldown(symbol: string): boolean {
    const lastTrade = this.lastTradeBySymbol.get(symbol);
    if (!lastTrade || !lastTrade.exitTime) {
      return false;
    }
    
    const timeSinceExit = Date.now() - lastTrade.exitTime;
    return timeSinceExit < this.COOLDOWN_MS;
  }

  /**
   * Get cooldown remaining for a symbol
   */
  public getCooldownRemaining(symbol: string): number {
    const lastTrade = this.lastTradeBySymbol.get(symbol);
    if (!lastTrade || !lastTrade.exitTime) {
      return 0;
    }
    
    const timeSinceExit = Date.now() - lastTrade.exitTime;
    if (timeSinceExit >= this.COOLDOWN_MS) {
      return 0;
    }
    
    return this.COOLDOWN_MS - timeSinceExit;
  }

  /**
   * Get last trade direction for a symbol
   */
  public getLastTradeDirection(symbol: string): 'long' | 'short' | null {
    const lastTrade = this.lastTradeBySymbol.get(symbol);
    return lastTrade ? lastTrade.direction : null;
  }

  /**
   * Check if next trade would be a reversal
   */
  public isReversal(symbol: string, direction: 'long' | 'short'): boolean {
    const lastDirection = this.getLastTradeDirection(symbol);
    if (!lastDirection) {
      return false;
    }
    return lastDirection !== direction;
  }

  /**
   * Load state from disk
   */
  private async loadState(): Promise<void> {
    try {
      const dir = path.dirname(this.persistPath);
      await fs.mkdir(dir, { recursive: true });
      
      const data = await fs.readFile(this.persistPath, 'utf-8');
      const state: TradeManagerState = JSON.parse(data);
      
      // Restore trades
      this.trades = state.trades || [];
      
      // Rebuild maps
      this.lastTradeBySymbol = new Map();
      this.tradesBySoldier = new Map();
      
      for (const trade of this.trades) {
        // Update last trade by symbol (only if exited)
        if (trade.exitTime) {
          const existing = this.lastTradeBySymbol.get(trade.symbol);
          if (!existing || trade.exitTime > existing.exitTime!) {
            this.lastTradeBySymbol.set(trade.symbol, trade);
          }
        }
        
        // Update trades by soldier
        if (!this.tradesBySoldier.has(trade.soldierId)) {
          this.tradesBySoldier.set(trade.soldierId, []);
        }
        this.tradesBySoldier.get(trade.soldierId)!.push(trade);
      }
      
      this.logger.info(`Loaded ${this.trades.length} trades from disk`);
      
    } catch (error: any) {
      if (error.code === 'ENOENT') {
        this.logger.info('No existing trade state found, starting fresh');
      } else {
        this.logger.error('Error loading trade state', error);
      }
    }
  }

  /**
   * Save state to disk
   */
  public async saveState(): Promise<void> {
    try {
      const state: TradeManagerState = {
        trades: this.trades,
        lastTradeBySymbol: this.lastTradeBySymbol,
        tradesBySoldier: this.tradesBySoldier,
        version: 1
      };
      
      // Convert maps to serializable format
      const serializable = {
        ...state,
        lastTradeBySymbol: Array.from(state.lastTradeBySymbol.entries()),
        tradesBySoldier: Array.from(state.tradesBySoldier.entries())
      };
      
      const dir = path.dirname(this.persistPath);
      await fs.mkdir(dir, { recursive: true });
      
      // Write to temp file first (atomic write)
      const tempPath = `${this.persistPath}.tmp`;
      await fs.writeFile(tempPath, JSON.stringify(serializable, null, 2));
      await fs.rename(tempPath, this.persistPath);
      
      this.isDirty = false;
      this.logger.debug(`Saved ${this.trades.length} trades to disk`);
      
    } catch (error) {
      this.logger.error('Error saving trade state', error as Error);
      throw error;
    }
  }

  /**
   * Start auto-save timer
   */
  private startAutoSave(): void {
    this.saveTimer = setInterval(async () => {
      if (this.isDirty) {
        await this.saveState();
      }
    }, this.SAVE_INTERVAL_MS);
  }

  /**
   * Stop auto-save timer
   */
  private stopAutoSave(): void {
    if (this.saveTimer) {
      clearInterval(this.saveTimer);
      this.saveTimer = undefined;
    }
  }

  /**
   * Clean up old trades (optional housekeeping)
   */
  public async cleanupOldTrades(daysToKeep: number = 30): Promise<number> {
    const cutoff = Date.now() - (daysToKeep * 24 * 60 * 60 * 1000);
    const before = this.trades.length;
    
    // Remove old completed trades
    this.trades = this.trades.filter(t => 
      !t.exitTime || t.exitTime >= cutoff || !t.exitTime
    );
    
    // Rebuild maps
    this.tradesBySoldier.clear();
    for (const trade of this.trades) {
      if (!this.tradesBySoldier.has(trade.soldierId)) {
        this.tradesBySoldier.set(trade.soldierId, []);
      }
      this.tradesBySoldier.get(trade.soldierId)!.push(trade);
    }
    
    const removed = before - this.trades.length;
    if (removed > 0) {
      this.isDirty = true;
      await this.saveState();
      this.logger.info(`Cleaned up ${removed} old trades`);
    }
    
    return removed;
  }

  /**
   * Export trades to CSV
   */
  public async exportToCSV(filepath: string): Promise<void> {
    const headers = [
      'ID', 'Symbol', 'Exchange', 'Soldier', 'Direction',
      'Entry Time', 'Exit Time', 'Entry Price', 'Exit Price',
      'P&L', 'Exit Reason', 'Is Reversal', 'Duration (min)'
    ];
    
    const rows = this.trades.map(t => [
      t.id,
      t.symbol,
      t.exchange,
      t.soldierId,
      t.direction,
      new Date(t.entryTime).toISOString(),
      t.exitTime ? new Date(t.exitTime).toISOString() : '',
      t.entryPrice.toString(),
      t.exitPrice?.toString() || '',
      t.pnl?.toFixed(2) || '',
      t.exitReason || '',
      t.isReversal ? 'Yes' : 'No',
      t.exitTime ? ((t.exitTime - t.entryTime) / 60000).toFixed(1) : ''
    ]);
    
    const csv = [headers, ...rows].map(row => row.join(',')).join('\n');
    await fs.writeFile(filepath, csv);
    
    this.logger.info(`Exported ${this.trades.length} trades to ${filepath}`);
  }

  /**
   * Shutdown and save
   */
  public async shutdown(): Promise<void> {
    this.stopAutoSave();
    if (this.isDirty) {
      await this.saveState();
    }
    this.logger.info('TradeManager shutdown complete');
  }
}
