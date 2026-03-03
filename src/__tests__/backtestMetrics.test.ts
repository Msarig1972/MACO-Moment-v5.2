import { ChampionSelector } from '../backtest/ChampionSelector';
import { BacktestReporter } from '../backtest/BacktestReporter';
import { Phase2Result } from '../backtest/Phase2Optimizer';

describe('Backtest Metrics', () => {
  let championSelector: ChampionSelector;
  let reporter: BacktestReporter;
  
  beforeEach(() => {
    championSelector = new ChampionSelector();
    reporter = new BacktestReporter();
  });
  
  describe('Performance Metrics Calculation', () => {
    it('calculates win rate correctly', () => {
      const mockResult: Phase2Result = {
        combo: {
          symbol: 'TEST/USDT',
          exchange: 'test',
          timeframe: '5m',
          fast: 10,
          slow: 20,
          maType: 'SMA',
          window: { label: '1D', durationMs: 86400000 },
          roi: 0,
          trades: 0,
          start: 0,
          end: 86400000
        },
        riskConfig: {
          useADX: false,
          slMultiplier: 1.0,
          tpMultiplier: 2,
          exitMode: 'OCO_Only'
        },
        trades: [
          { pnl: 0.01, entryBar: 0, exitBar: 10, entryPrice: 100, exitPrice: 101, direction: 'long', exitReason: 'TP' },
          { pnl: -0.005, entryBar: 20, exitBar: 30, entryPrice: 101, exitPrice: 100.5, direction: 'long', exitReason: 'SL' },
          { pnl: 0.015, entryBar: 40, exitBar: 50, entryPrice: 100, exitPrice: 101.5, direction: 'long', exitReason: 'TP' },
          { pnl: -0.008, entryBar: 60, exitBar: 70, entryPrice: 102, exitPrice: 101.2, direction: 'short', exitReason: 'SL' },
          { pnl: 0.02, entryBar: 80, exitBar: 90, entryPrice: 101, exitPrice: 103, direction: 'long', exitReason: 'TP' }
        ],
        netROI: 0.032, // Sum of PnLs
        passesGuardrails: true,
        tradesPerDay: 2.5
      };
      
      const champions = championSelector.selectChampions({ 'TEST/USDT': mockResult });
      const champion = champions['TEST/USDT'];
      
      // 3 wins out of 5 trades = 60% win rate
      expect(champion.performance.winRate).toBeCloseTo(0.6, 4);
      expect(champion.performance.totalTrades).toBe(5);
    });
    
    it('calculates profit factor correctly', () => {
      const mockResult: Phase2Result = {
        combo: {
          symbol: 'TEST/USDT',
          exchange: 'test',
          timeframe: '5m',
          fast: 10,
          slow: 20,
          maType: 'SMA',
          window: { label: '1D', durationMs: 86400000 },
          roi: 0,
          trades: 0,
          start: 0,
          end: 86400000
        },
        riskConfig: {
          useADX: false,
          slMultiplier: 1.0,
          tpMultiplier: 2,
          exitMode: 'OCO_Only'
        },
        trades: [
          { pnl: 0.02, entryBar: 0, exitBar: 10, entryPrice: 100, exitPrice: 102, direction: 'long', exitReason: 'TP' },
          { pnl: 0.03, entryBar: 20, exitBar: 30, entryPrice: 100, exitPrice: 103, direction: 'long', exitReason: 'TP' },
          { pnl: -0.01, entryBar: 40, exitBar: 50, entryPrice: 100, exitPrice: 99, direction: 'long', exitReason: 'SL' },
          { pnl: -0.01, entryBar: 60, exitBar: 70, entryPrice: 100, exitPrice: 101, direction: 'short', exitReason: 'SL' }
        ],
        netROI: 0.03,
        passesGuardrails: true,
        tradesPerDay: 2
      };
      
      const champions = championSelector.selectChampions({ 'TEST/USDT': mockResult });
      const champion = champions['TEST/USDT'];
      
      // Total wins: 0.02 + 0.03 = 0.05
      // Total losses: 0.01 + 0.01 = 0.02
      // Profit Factor = 0.05 / 0.02 = 2.5
      expect(champion.performance.profitFactor).toBeCloseTo(2.5, 4);
    });
    
    it('calculates max drawdown correctly', () => {
      const mockResult: Phase2Result = {
        combo: {
          symbol: 'TEST/USDT',
          exchange: 'test',
          timeframe: '5m',
          fast: 10,
          slow: 20,
          maType: 'SMA',
          window: { label: '1D', durationMs: 86400000 },
          roi: 0,
          trades: 0,
          start: 0,
          end: 86400000
        },
        riskConfig: {
          useADX: false,
          slMultiplier: 1.0,
          tpMultiplier: 2,
          exitMode: 'OCO_Only'
        },
        trades: [
          { pnl: 0.05, entryBar: 0, exitBar: 10, entryPrice: 100, exitPrice: 105, direction: 'long', exitReason: 'TP' },
          { pnl: -0.02, entryBar: 20, exitBar: 30, entryPrice: 105, exitPrice: 103, direction: 'long', exitReason: 'SL' },
          { pnl: -0.02, entryBar: 40, exitBar: 50, entryPrice: 103, exitPrice: 101, direction: 'long', exitReason: 'SL' },
          { pnl: -0.01, entryBar: 60, exitBar: 70, entryPrice: 101, exitPrice: 100, direction: 'long', exitReason: 'SL' },
          { pnl: 0.03, entryBar: 80, exitBar: 90, entryPrice: 100, exitPrice: 103, direction: 'long', exitReason: 'TP' }
        ],
        netROI: 0.03,
        passesGuardrails: true,
        tradesPerDay: 2.5
      };
      
      const champions = championSelector.selectChampions({ 'TEST/USDT': mockResult });
      const champion = champions['TEST/USDT'];
      
      // Starting capital: 1000
      // After trade 1: 1050 (peak)
      // After trade 2: 1030
      // After trade 3: 1010
      // After trade 4: 1000 (lowest point, drawdown = 50)
      // After trade 5: 1030
      // Max drawdown = 50 / 1050 = 4.76%
      
      expect(champion.performance.maxDrawdownPercent).toBeGreaterThan(4);
      expect(champion.performance.maxDrawdownPercent).toBeLessThan(5);
    });
    
    it('calculates average trade duration correctly', () => {
      const mockResult: Phase2Result = {
        combo: {
          symbol: 'TEST/USDT',
          exchange: 'test',
          timeframe: '5m',
          fast: 10,
          slow: 20,
          maType: 'SMA',
          window: { label: '1D', durationMs: 86400000 },
          roi: 0,
          trades: 0,
          start: 0,
          end: 86400000
        },
        riskConfig: {
          useADX: false,
          slMultiplier: 1.0,
          tpMultiplier: 2,
          exitMode: 'OCO_Only'
        },
        trades: [
          { pnl: 0.01, entryBar: 0, exitBar: 12, entryPrice: 100, exitPrice: 101, direction: 'long', exitReason: 'TP' },  // 12 bars
          { pnl: 0.01, entryBar: 20, exitBar: 28, entryPrice: 100, exitPrice: 101, direction: 'long', exitReason: 'TP' }  // 8 bars
        ],
        netROI: 0.02,
        passesGuardrails: true,
        tradesPerDay: 1
      };
      
      const champions = championSelector.selectChampions({ 'TEST/USDT': mockResult });
      const champion = champions['TEST/USDT'];
      
      // Average bars = (12 + 8) / 2 = 10 bars
      // 10 bars * 5 minutes = 50 minutes = 3,000,000 ms
      expect(champion.performance.avgTradeDuration).toBe(3000000);
    });
  });
  
  describe('Champion Selection', () => {
    it('selects only gainers when gainersOnly=true', () => {
      const results: Record<string, Phase2Result> = {
        'WIN/USDT': createMockResult('WIN/USDT', 0.05, true),
        'LOSE/USDT': createMockResult('LOSE/USDT', -0.02, true),
        'NEUTRAL/USDT': createMockResult('NEUTRAL/USDT', 0, true)
      };
      
      const champions = championSelector.selectChampions(results, true);
      
      expect(Object.keys(champions)).toContain('WIN/USDT');
      expect(Object.keys(champions)).not.toContain('LOSE/USDT');
      expect(Object.keys(champions)).not.toContain('NEUTRAL/USDT');
    });
    
    it('filters out results that fail guardrails', () => {
      const results: Record<string, Phase2Result> = {
        'GOOD/USDT': createMockResult('GOOD/USDT', 0.05, true),
        'BAD/USDT': createMockResult('BAD/USDT', 0.03, false) // fails guardrails
      };
      
      const champions = championSelector.selectChampions(results);
      
      expect(Object.keys(champions)).toContain('GOOD/USDT');
      expect(Object.keys(champions)).not.toContain('BAD/USDT');
    });
    
    it('ranks champions correctly', () => {
      const champions = {
        'HIGH/USDT': createMockChampion('HIGH/USDT', 0.05),
        'MID/USDT': createMockChampion('MID/USDT', 0.03),
        'LOW/USDT': createMockChampion('LOW/USDT', 0.01)
      };
      
      const ranked = championSelector.rankChampions(champions, 'netROIPercent');
      
      expect(ranked[0].symbol).toBe('HIGH/USDT');
      expect(ranked[1].symbol).toBe('MID/USDT');
      expect(ranked[2].symbol).toBe('LOW/USDT');
    });
  });
  
  describe('Trade Log Generation', () => {
    it('generates detailed trade logs with fees and slippage', () => {
      const champion = createMockChampion('TEST/USDT', 0.02);
      champion.trades = [
        {
          entryBar: 100,
          exitBar: 120,
          entryPrice: 100,
          exitPrice: 102,
          direction: 'long',
          exitReason: 'TP',
          pnl: 0.019  // ~2% gross minus fees
        }
      ];
      
      const feeModel = { feeBps: 10, slippageBps: 5 };
      const report = reporter.generateReport(
        { 'TEST/USDT': champion },
        feeModel,
        { maxTradesPerDay: 4, adxThreshold: 20, adxPeriod: 14, atrPeriod: 14 }
      );
      
      const tradeLog = report.champions['TEST/USDT'].tradeLogs[0];
      
      expect(tradeLog).toHaveProperty('id');
      expect(tradeLog).toHaveProperty('fees');
      expect(tradeLog).toHaveProperty('slippage');
      expect(tradeLog.fees.total).toBeGreaterThan(0);
      expect(tradeLog.slippage.total).toBeGreaterThan(0);
      expect(tradeLog.direction).toBe('long');
      expect(tradeLog.exitReason).toBe('TP');
    });
  });
  
  describe('Report Formatting', () => {
    it('formats report for UI consumption', () => {
      const champion = createMockChampion('TEST/USDT', 0.025);
      const feeModel = { feeBps: 10, slippageBps: 5 };
      
      const report = reporter.generateReport(
        { 'TEST/USDT': champion },
        feeModel,
        { maxTradesPerDay: 4, adxThreshold: 20, adxPeriod: 14, atrPeriod: 14 }
      );
      
      const uiFormat = reporter.formatForUI(report);
      
      expect(uiFormat).toHaveProperty('summary');
      expect(uiFormat).toHaveProperty('champions');
      expect(uiFormat).toHaveProperty('rankings');
      expect(uiFormat.summary.overallROI).toContain('%');
      expect(uiFormat.summary.overallWinRate).toContain('%');
      expect(uiFormat.champions).toBeInstanceOf(Array);
      expect(uiFormat.champions[0]).toHaveProperty('symbol');
      expect(uiFormat.champions[0]).toHaveProperty('config');
      expect(uiFormat.champions[0]).toHaveProperty('performance');
    });
  });
});

// Helper functions for creating mock data
function createMockResult(symbol: string, roi: number, passesGuardrails: boolean): Phase2Result {
  return {
    combo: {
      symbol,
      exchange: 'test',
      timeframe: '5m',
      fast: 10,
      slow: 20,
      maType: 'SMA',
      window: { label: '1D', durationMs: 86400000 },
      roi: 0,
      trades: 0,
      start: 0,
      end: 86400000
    },
    riskConfig: {
      useADX: false,
      slMultiplier: 1.0,
      tpMultiplier: 2,
      exitMode: 'OCO_Only'
    },
    trades: [
      { pnl: roi, entryBar: 0, exitBar: 10, entryPrice: 100, exitPrice: 100 * (1 + roi), direction: 'long', exitReason: 'TP' }
    ],
    netROI: roi,
    passesGuardrails,
    tradesPerDay: 1
  };
}

function createMockChampion(symbol: string, roi: number): any {
  return {
    symbol,
    exchange: 'test',
    combo: {
      timeframe: '5m',
      fast: 10,
      slow: 20,
      maType: 'SMA',
      window: '1D'
    },
    riskConfig: {
      useADX: false,
      slMultiplier: 1.0,
      tpMultiplier: 2,
      exitMode: 'OCO_Only'
    },
    performance: {
      netROI: roi,
      netROIPercent: roi * 100,
      winRate: 0.6,
      totalTrades: 10,
      maxDrawdown: 50,
      maxDrawdownPercent: 5,
      profitFactor: 2,
      sharpeRatio: 1.5,
      avgTradeDuration: 3600000,
      totalPnL: roi * 1000,
      avgWin: 0.02,
      avgLoss: 0.01,
      bestTrade: 0.05,
      worstTrade: -0.02,
      consecutiveWins: 3,
      consecutiveLosses: 2
    },
    trades: [],
    passesGuardrails: true,
    tradesPerDay: 2,
    selectedAt: new Date().toISOString()
  };
}
