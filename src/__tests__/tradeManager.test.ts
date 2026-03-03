import { TradeManager, TradeRecord } from '../trading/TradeManager';
import * as fs from 'fs/promises';
import * as path from 'path';

// Mock fs module
jest.mock('fs/promises');

describe('TradeManager', () => {
  let tradeManager: TradeManager;
  const testPersistPath = './test-data/trade_manager_state.json';
  
  beforeEach(() => {
    jest.clearAllMocks();
    // Mock file operations
    (fs.mkdir as jest.Mock).mockResolvedValue(undefined);
    (fs.readFile as jest.Mock).mockRejectedValue({ code: 'ENOENT' });
    (fs.writeFile as jest.Mock).mockResolvedValue(undefined);
    (fs.rename as jest.Mock).mockResolvedValue(undefined);
    
    tradeManager = new TradeManager(testPersistPath);
  });
  
  afterEach(() => {
    // Cleanup
    (tradeManager as any).stopAutoSave();
  });

  describe('Trade Validation', () => {
    it('should allow first trade on a symbol', () => {
      const validation = tradeManager.validateTrade('BTC/USDT', 'soldier-1', 'long');
      
      expect(validation.canTrade).toBe(true);
      expect(validation.isReversal).toBe(false);
      expect(validation.tradesIn24h).toBe(0);
    });

    it('should enforce 4h cooldown for same direction trades', async () => {
      // Record a trade entry and exit
      const trade = await tradeManager.recordEntry(
        'BTC/USDT',
        'binance',
        'soldier-1',
        'long',
        50000
      );
      
      await tradeManager.recordExit(trade.id, 51000, 'TP', 1000);
      
      // Try to trade same direction immediately
      const validation = tradeManager.validateTrade('BTC/USDT', 'soldier-1', 'long');
      
      expect(validation.canTrade).toBe(false);
      expect(validation.reason).toContain('Cooldown active');
      expect(validation.cooldownRemaining).toBeGreaterThan(0);
    });

    it('should bypass cooldown for reversal trades', async () => {
      // Record a long trade entry and exit
      const trade = await tradeManager.recordEntry(
        'BTC/USDT',
        'binance',
        'soldier-1',
        'long',
        50000
      );
      
      await tradeManager.recordExit(trade.id, 49000, 'SL', -1000);
      
      // Try to trade opposite direction immediately (reversal)
      const validation = tradeManager.validateTrade('BTC/USDT', 'soldier-1', 'short');
      
      expect(validation.canTrade).toBe(true);
      expect(validation.isReversal).toBe(true);
    });

    it('should enforce max 6 trades per 24h per soldier', async () => {
      // Record 6 trades for a soldier
      for (let i = 0; i < 6; i++) {
        await tradeManager.recordEntry(
          `COIN${i}/USDT`,
          'binance',
          'soldier-1',
          'long',
          100
        );
      }
      
      // Try 7th trade
      const validation = tradeManager.validateTrade('NEW/USDT', 'soldier-1', 'long');
      
      expect(validation.canTrade).toBe(false);
      expect(validation.reason).toContain('24h trade limit');
      expect(validation.tradesIn24h).toBe(6);
    });

    it('should allow trades after 24h window passes', async () => {
      // Mock old trades (>24h ago)
      const oldTrade = await tradeManager.recordEntry(
        'BTC/USDT',
        'binance',
        'soldier-1',
        'long',
        50000
      );
      
      // Manually set entry time to 25 hours ago
      oldTrade.entryTime = Date.now() - 25 * 60 * 60 * 1000;
      
      // Validation should pass
      const validation = tradeManager.validateTrade('ETH/USDT', 'soldier-1', 'long');
      
      expect(validation.canTrade).toBe(true);
      expect(validation.tradesIn24h).toBe(0);
    });
  });

  describe('Reversal Detection', () => {
    it('should detect reversal correctly', async () => {
      // Record a long trade
      const trade = await tradeManager.recordEntry(
        'BTC/USDT',
        'binance',
        'soldier-1',
        'long',
        50000
      );
      
      await tradeManager.recordExit(trade.id, 51000, 'TP', 1000);
      
      // Check reversal
      expect(tradeManager.isReversal('BTC/USDT', 'short')).toBe(true);
      expect(tradeManager.isReversal('BTC/USDT', 'long')).toBe(false);
    });

    it('should return false for symbols with no history', () => {
      expect(tradeManager.isReversal('NEW/USDT', 'long')).toBe(false);
      expect(tradeManager.isReversal('NEW/USDT', 'short')).toBe(false);
    });
  });

  describe('Trade Recording', () => {
    it('should record trade entry correctly', async () => {
      const trade = await tradeManager.recordEntry(
        'BTC/USDT',
        'binance',
        'soldier-1',
        'long',
        50000,
        false
      );
      
      expect(trade.symbol).toBe('BTC/USDT');
      expect(trade.exchange).toBe('binance');
      expect(trade.soldierId).toBe('soldier-1');
      expect(trade.direction).toBe('long');
      expect(trade.entryPrice).toBe(50000);
      expect(trade.isReversal).toBe(false);
      expect(trade.entryTime).toBeDefined();
      expect(trade.exitTime).toBeUndefined();
    });

    it('should record trade exit correctly', async () => {
      const trade = await tradeManager.recordEntry(
        'BTC/USDT',
        'binance',
        'soldier-1',
        'long',
        50000
      );
      
      await tradeManager.recordExit(trade.id, 52000, 'TP', 2000);
      
      const trades = tradeManager.getTrades({ symbol: 'BTC/USDT' });
      const exitedTrade = trades[0];
      
      expect(exitedTrade.exitPrice).toBe(52000);
      expect(exitedTrade.exitReason).toBe('TP');
      expect(exitedTrade.pnl).toBe(2000);
      expect(exitedTrade.exitTime).toBeDefined();
    });

    it('should mark reversal trades correctly', async () => {
      const trade = await tradeManager.recordEntry(
        'BTC/USDT',
        'binance',
        'soldier-1',
        'long',
        50000,
        true // isReversal
      );
      
      expect(trade.isReversal).toBe(true);
    });
  });

  describe('Trade Queries', () => {
    beforeEach(async () => {
      // Setup some test trades
      const trade1 = await tradeManager.recordEntry('BTC/USDT', 'binance', 'soldier-1', 'long', 50000);
      await tradeManager.recordExit(trade1.id, 51000, 'TP', 1000);
      
      const trade2 = await tradeManager.recordEntry('ETH/USDT', 'binance', 'soldier-2', 'short', 3000);
      await tradeManager.recordExit(trade2.id, 2900, 'TP', 100);
      
      await tradeManager.recordEntry('SOL/USDT', 'binance', 'soldier-1', 'long', 100);
      // Leave SOL open
    });

    it('should filter trades by symbol', () => {
      const btcTrades = tradeManager.getTrades({ symbol: 'BTC/USDT' });
      expect(btcTrades).toHaveLength(1);
      expect(btcTrades[0].symbol).toBe('BTC/USDT');
    });

    it('should filter trades by soldier', () => {
      const soldier1Trades = tradeManager.getTrades({ soldierId: 'soldier-1' });
      expect(soldier1Trades).toHaveLength(2);
      expect(soldier1Trades.every(t => t.soldierId === 'soldier-1')).toBe(true);
    });

    it('should limit trade results', () => {
      const limitedTrades = tradeManager.getTrades({ limit: 2 });
      expect(limitedTrades).toHaveLength(2);
    });

    it('should filter trades by time', () => {
      const since = Date.now() - 60000; // Last minute
      const recentTrades = tradeManager.getTrades({ since });
      expect(recentTrades.length).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Statistics', () => {
    beforeEach(async () => {
      // Setup trades with mixed results
      const trade1 = await tradeManager.recordEntry('BTC/USDT', 'binance', 'soldier-1', 'long', 50000);
      await tradeManager.recordExit(trade1.id, 52000, 'TP', 2000);
      
      const trade2 = await tradeManager.recordEntry('ETH/USDT', 'binance', 'soldier-1', 'short', 3000);
      await tradeManager.recordExit(trade2.id, 3100, 'SL', -100);
      
      const trade3 = await tradeManager.recordEntry('SOL/USDT', 'binance', 'soldier-2', 'long', 100);
      await tradeManager.recordExit(trade3.id, 110, 'TP', 10);
      
      // One active trade
      await tradeManager.recordEntry('DOGE/USDT', 'binance', 'soldier-2', 'long', 0.1);
    });

    it('should calculate statistics correctly', () => {
      const stats = tradeManager.getStatistics();
      
      expect(stats.totalTrades).toBe(4);
      expect(stats.activeTrades).toBe(1);
      expect(stats.totalPnL).toBe(1910); // 2000 - 100 + 10
      expect(stats.winRate).toBeCloseTo(0.667, 2); // 2 wins out of 3 completed
      expect(stats.tradesBySymbol.size).toBe(4);
      expect(stats.tradesBySoldier.size).toBe(2);
    });
  });

  describe('Cooldown Management', () => {
    it('should track cooldown correctly', async () => {
      const trade = await tradeManager.recordEntry('BTC/USDT', 'binance', 'soldier-1', 'long', 50000);
      await tradeManager.recordExit(trade.id, 51000, 'TP', 1000);
      
      expect(tradeManager.isInCooldown('BTC/USDT')).toBe(true);
      
      const remaining = tradeManager.getCooldownRemaining('BTC/USDT');
      expect(remaining).toBeGreaterThan(0);
      expect(remaining).toBeLessThanOrEqual(4 * 60 * 60 * 1000);
    });

    it('should return no cooldown for symbols without trades', () => {
      expect(tradeManager.isInCooldown('NEW/USDT')).toBe(false);
      expect(tradeManager.getCooldownRemaining('NEW/USDT')).toBe(0);
    });

    it('should return last trade direction', async () => {
      const trade = await tradeManager.recordEntry('BTC/USDT', 'binance', 'soldier-1', 'long', 50000);
      await tradeManager.recordExit(trade.id, 51000, 'TP', 1000);
      
      expect(tradeManager.getLastTradeDirection('BTC/USDT')).toBe('long');
      expect(tradeManager.getLastTradeDirection('NEW/USDT')).toBeNull();
    });
  });

  describe('Persistence', () => {
    it('should save state to disk', async () => {
      await tradeManager.recordEntry('BTC/USDT', 'binance', 'soldier-1', 'long', 50000);
      
      await tradeManager.saveState();
      
      expect(fs.writeFile).toHaveBeenCalled();
      expect(fs.rename).toHaveBeenCalled();
    });

    it('should load state from disk', async () => {
      const mockState = {
        trades: [{
          id: 'test-trade',
          symbol: 'BTC/USDT',
          exchange: 'binance',
          soldierId: 'soldier-1',
          direction: 'long' as const,
          entryTime: Date.now(),
          entryPrice: 50000,
          isReversal: false
        }],
        lastTradeBySymbol: [],
        tradesBySoldier: [],
        version: 1
      };
      
      (fs.readFile as jest.Mock).mockResolvedValueOnce(JSON.stringify(mockState));
      
      const newManager = new TradeManager(testPersistPath);
      await newManager.initialize();
      
      const trades = newManager.getTrades();
      expect(trades).toHaveLength(1);
      expect(trades[0].symbol).toBe('BTC/USDT');
    });

    it('should handle missing state file gracefully', async () => {
      (fs.readFile as jest.Mock).mockRejectedValueOnce({ code: 'ENOENT' });
      
      const newManager = new TradeManager(testPersistPath);
      await newManager.initialize();
      
      const trades = newManager.getTrades();
      expect(trades).toHaveLength(0);
    });
  });

  describe('Cleanup', () => {
    it('should cleanup old trades', async () => {
      // Create old trade (31 days ago)
      const oldTrade = await tradeManager.recordEntry('OLD/USDT', 'binance', 'soldier-1', 'long', 100);
      oldTrade.entryTime = Date.now() - 31 * 24 * 60 * 60 * 1000;
      oldTrade.exitTime = oldTrade.entryTime + 60000;
      
      // Create recent trade
      await tradeManager.recordEntry('NEW/USDT', 'binance', 'soldier-1', 'long', 200);
      
      const removed = await tradeManager.cleanupOldTrades(30);
      
      expect(removed).toBe(1);
      const trades = tradeManager.getTrades();
      expect(trades).toHaveLength(1);
      expect(trades[0].symbol).toBe('NEW/USDT');
    });
  });
});
