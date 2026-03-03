import { SignalHunter, SignalHunterConfig, TradableSignal } from '../trading/SignalHunter';
import { MomentumScanner } from '../scanner/MomentumScanner';
import { CandleCache } from '../CandleCache';
import { ExchangeManager } from '../ExchangeManager';
import { ChampionResult } from '../backtest/ChampionSelector';

// Mock dependencies
jest.mock('../scanner/MomentumScanner');
jest.mock('../CandleCache');
jest.mock('../ExchangeManager');

describe('SignalHunter', () => {
  let signalHunter: SignalHunter;
  let mockScanner: jest.Mocked<MomentumScanner>;
  let mockCache: jest.Mocked<CandleCache>;
  let mockExchangeManager: jest.Mocked<ExchangeManager>;
  let mockChampions: Map<string, ChampionResult>;

  beforeEach(() => {
    // Setup mocks
    mockScanner = new MomentumScanner({} as any, {} as any, {} as any) as jest.Mocked<MomentumScanner>;
    mockCache = new CandleCache({ type: 'disk', ttlHours: 1 }) as jest.Mocked<CandleCache>;
    mockExchangeManager = {} as jest.Mocked<ExchangeManager>;
    
    // Create mock champion
    mockChampions = new Map();
    mockChampions.set('BTC/USDT', {
      symbol: 'BTC/USDT',
      exchange: 'binance',
      combo: {
        timeframe: '5m',
        fast: 20,
        slow: 50,
        maType: 'EMA',
        window: '1D'
      },
      riskConfig: {
        useADX: false,
        slMultiplier: 1.5,
        tpMultiplier: 2,
        exitMode: 'OCO_Plus_MA'
      },
      performance: {
        netROI: 0.05,
        netROIPercent: 5,
        winRate: 0.6,
        totalTrades: 10,
        maxDrawdown: 100,
        maxDrawdownPercent: 2,
        profitFactor: 2,
        sharpeRatio: 1.5,
        avgTradeDuration: 3600000,
        totalPnL: 50,
        avgWin: 10,
        avgLoss: 5,
        bestTrade: 20,
        worstTrade: -10,
        consecutiveWins: 3,
        consecutiveLosses: 1
      },
      trades: [],
      passesGuardrails: true,
      tradesPerDay: 2,
      selectedAt: new Date().toISOString()
    });
    
    const config: SignalHunterConfig = {
      scanIntervalMs: 60000,
      signalMaxAgeMs: 3600000, // 1h
      cooldownMs: 14400000,    // 4h
      topN: 10,
      exchanges: ['binance']
    };
    
    const exchangeManagers = new Map();
    exchangeManagers.set('binance', mockExchangeManager);
    
    signalHunter = new SignalHunter(
      config,
      mockScanner,
      mockCache,
      exchangeManagers,
      mockChampions
    );
  });

  describe('Reversal Logic', () => {
    it('should bypass cooldown for immediate reversal', async () => {
      // Setup: Simulate a recent exit
      const exitHistory = signalHunter.getExitHistory();
      exitHistory.set('BTC/USDT', Date.now() - 60000); // Exited 1 minute ago
      
      // Create opposite signal
      const reversalSignal: TradableSignal = {
        symbol: 'BTC/USDT',
        exchange: 'binance',
        champion: mockChampions.get('BTC/USDT')!,
        signalType: 'bearish', // Opposite of last trade
        signalStrength: 0.8,
        timestamp: Date.now(),
        candles: [],
        fastMA: 49000,
        slowMA: 50000,
        currentPrice: 48500
      };
      
      // Test: Process signal (should enter despite cooldown)
      const processSignal = (signalHunter as any).processSignal.bind(signalHunter);
      
      // Mock enterPosition to track if it's called
      const enterPositionSpy = jest.spyOn(signalHunter as any, 'enterPosition')
        .mockResolvedValue(undefined);
      
      await processSignal(reversalSignal);
      
      // Assert: Should enter position despite being in cooldown
      expect(enterPositionSpy).toHaveBeenCalledWith(reversalSignal);
    });

    it('should respect cooldown for same direction signal', async () => {
      // Setup: Recent exit with same direction signal
      const exitHistory = signalHunter.getExitHistory();
      exitHistory.set('BTC/USDT', Date.now() - 60000); // Exited 1 minute ago
      
      // Create same direction signal
      const sameSignal: TradableSignal = {
        symbol: 'BTC/USDT',
        exchange: 'binance',
        champion: mockChampions.get('BTC/USDT')!,
        signalType: 'bullish', // Same as last trade
        signalStrength: 0.8,
        timestamp: Date.now(),
        candles: [],
        fastMA: 51000,
        slowMA: 50000,
        currentPrice: 51500
      };
      
      // Test: Process signal (should NOT enter due to cooldown)
      const processSignal = (signalHunter as any).processSignal.bind(signalHunter);
      
      // Mock enterPosition
      const enterPositionSpy = jest.spyOn(signalHunter as any, 'enterPosition')
        .mockResolvedValue(undefined);
      
      // Mock isReversal to return false
      jest.spyOn(signalHunter as any, 'isReversal').mockReturnValue(false);
      
      await processSignal(sameSignal);
      
      // Assert: Should NOT enter position due to cooldown
      expect(enterPositionSpy).not.toHaveBeenCalled();
    });
  });

  describe('Signal Age Filtering', () => {
    it('should filter out signals older than max age', async () => {
      // Create old and new signals
      const oldSignal: TradableSignal = {
        symbol: 'ETH/USDT',
        exchange: 'binance',
        champion: mockChampions.get('BTC/USDT')!,
        signalType: 'bullish',
        signalStrength: 0.5,
        timestamp: Date.now() - 7200000, // 2 hours old
        candles: [],
        fastMA: 3000,
        slowMA: 2950,
        currentPrice: 3050
      };
      
      const freshSignal: TradableSignal = {
        symbol: 'SOL/USDT',
        exchange: 'binance',
        champion: mockChampions.get('BTC/USDT')!,
        signalType: 'bullish',
        signalStrength: 0.7,
        timestamp: Date.now() - 1800000, // 30 minutes old
        candles: [],
        fastMA: 100,
        slowMA: 95,
        currentPrice: 105
      };
      
      // Mock getTradableSignals
      jest.spyOn(signalHunter as any, 'getTradableSignals')
        .mockResolvedValue([oldSignal, freshSignal]);
      
      const processSignalSpy = jest.spyOn(signalHunter as any, 'processSignal')
        .mockResolvedValue(undefined);
      
      // Execute scan
      await (signalHunter as any).scanForSignals();
      
      // Assert: Only fresh signal should be processed
      expect(processSignalSpy).toHaveBeenCalledTimes(1);
      expect(processSignalSpy).toHaveBeenCalledWith(freshSignal);
    });
  });

  describe('Exclusivity Enforcement', () => {
    it('should enforce max 1 soldier per coin', async () => {
      const signal1: TradableSignal = {
        symbol: 'BTC/USDT',
        exchange: 'binance',
        champion: mockChampions.get('BTC/USDT')!,
        signalType: 'bullish',
        signalStrength: 0.8,
        timestamp: Date.now(),
        candles: [],
        fastMA: 51000,
        slowMA: 50000,
        currentPrice: 51500
      };
      
      // Add active position for BTC/USDT
      const activePositions = signalHunter.getActivePositions();
      activePositions.set('BTC/USDT', {
        symbol: 'BTC/USDT',
        soldier: {} as any,
        executor: {} as any,
        entryTime: Date.now() - 60000,
        lastSignal: signal1
      });
      
      // Try to process another signal for same symbol
      const processSignalSpy = jest.spyOn(signalHunter as any, 'processSignal');
      const enterPositionSpy = jest.spyOn(signalHunter as any, 'enterPosition')
        .mockResolvedValue(undefined);
      
      await (signalHunter as any).processSignal(signal1);
      
      // Assert: Should not enter new position
      expect(enterPositionSpy).not.toHaveBeenCalled();
    });
  });

  describe('MA Crossover Detection', () => {
    it('should detect bullish crossover', () => {
      const candles = Array(100).fill(null).map((_, i) => ({
        timestamp: Date.now() - (100 - i) * 300000,
        open: 50000 + i * 10,
        high: 50050 + i * 10,
        low: 49950 + i * 10,
        close: 50000 + i * 10,
        volume: 100
      }));
      
      // Mock MA values for crossover
      const fastMA = Array(100).fill(0).map((_, i) => 50000 + i * 12);
      const slowMA = Array(100).fill(0).map((_, i) => 50000 + i * 8);
      
      const signal = (signalHunter as any).detectCrossover(
        candles,
        fastMA,
        slowMA,
        'BTC/USDT',
        'binance',
        mockChampions.get('BTC/USDT')!
      );
      
      expect(signal).not.toBeNull();
      expect(signal?.signalType).toBe('bullish');
    });

    it('should detect bearish crossover', () => {
      const candles = Array(100).fill(null).map((_, i) => ({
        timestamp: Date.now() - (100 - i) * 300000,
        open: 50000 - i * 10,
        high: 50050 - i * 10,
        low: 49950 - i * 10,
        close: 50000 - i * 10,
        volume: 100
      }));
      
      // Mock MA values for bearish crossover
      const fastMA = Array(100).fill(0).map((_, i) => 50000 - i * 12);
      const slowMA = Array(100).fill(0).map((_, i) => 50000 - i * 8);
      
      const signal = (signalHunter as any).detectCrossover(
        candles,
        fastMA,
        slowMA,
        'BTC/USDT',
        'binance',
        mockChampions.get('BTC/USDT')!
      );
      
      expect(signal).not.toBeNull();
      expect(signal?.signalType).toBe('bearish');
    });
  });

  describe('Exit Mode Handling', () => {
    it('should use OCO_Only exit mode correctly', async () => {
      // Create champion with OCO_Only
      const ocoOnlyChampion = { ...mockChampions.get('BTC/USDT')! };
      ocoOnlyChampion.riskConfig.exitMode = 'OCO_Only';
      
      const signal: TradableSignal = {
        symbol: 'BTC/USDT',
        exchange: 'binance',
        champion: ocoOnlyChampion,
        signalType: 'bullish',
        signalStrength: 0.8,
        timestamp: Date.now(),
        candles: [],
        fastMA: 51000,
        slowMA: 50000,
        currentPrice: 51500,
        atr: 500
      };
      
      // Mock executor creation
      const OrderExecutor = jest.requireMock('../trading/OrderExecutor').OrderExecutor;
      const mockExecutor = {
        enterPosition: jest.fn(),
        checkExitCondition: jest.fn().mockResolvedValue(null),
        getSoldier: jest.fn().mockReturnValue({})
      };
      OrderExecutor.mockImplementation(() => mockExecutor);
      
      // Process signal
      await (signalHunter as any).enterPosition(signal);
      
      // Assert: Executor created with OCO_Only mode
      expect(OrderExecutor).toHaveBeenCalledWith(
        expect.objectContaining({
          exitMode: 'OCO_Only'
        }),
        expect.any(Object),
        expect.any(Object)
      );
    });
  });

  describe('Optimization Trigger', () => {
    it('should trigger optimization after exit if >1h since last', async () => {
      // Set last optimization time to >1h ago
      (signalHunter as any).lastOptimizationTime = Date.now() - 3700000;
      
      // Add exit to history
      const exitHistory = signalHunter.getExitHistory();
      exitHistory.set('BTC/USDT', Date.now());
      
      // Spy on emit
      const emitSpy = jest.spyOn(signalHunter, 'emit');
      
      // Check optimization trigger
      await (signalHunter as any).checkOptimizationTrigger();
      
      // Assert: Should emit optimization needed
      expect(emitSpy).toHaveBeenCalledWith('optimizationNeeded');
    });

    it('should not trigger optimization if <1h since last', async () => {
      // Set last optimization time to <1h ago
      (signalHunter as any).lastOptimizationTime = Date.now() - 1800000; // 30 min ago
      
      // Add exit to history
      const exitHistory = signalHunter.getExitHistory();
      exitHistory.set('BTC/USDT', Date.now());
      
      // Spy on emit
      const emitSpy = jest.spyOn(signalHunter, 'emit');
      
      // Check optimization trigger
      await (signalHunter as any).checkOptimizationTrigger();
      
      // Assert: Should NOT emit optimization needed
      expect(emitSpy).not.toHaveBeenCalledWith('optimizationNeeded');
    });
  });
});
