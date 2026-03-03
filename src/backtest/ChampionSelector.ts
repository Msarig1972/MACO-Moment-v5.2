import { Phase2Result } from './Phase2Optimizer';
import { Logger } from '../utils/Logger';

export interface ChampionResult {
  symbol: string;
  exchange: string;
  combo: {
    timeframe: string;
    fast: number;
    slow: number;
    maType: string;
    window: string;
  };
  riskConfig: {
    useADX: boolean;
    slMultiplier: number;
    tpMultiplier: number;
    exitMode: string;
  };
  performance: {
    netROI: number;          // Net ROI as decimal
    netROIPercent: number;   // Net ROI as percentage
    winRate: number;         // Win rate as decimal
    totalTrades: number;
    maxDrawdown: number;     // Max drawdown as decimal
    maxDrawdownPercent: number;
    profitFactor: number;    // Total wins / Total losses
    sharpeRatio: number | null;
    avgTradeDuration: number; // In milliseconds
    totalPnL: number;        // Total P&L in currency
    avgWin: number;
    avgLoss: number;
    bestTrade: number;
    worstTrade: number;
    consecutiveWins: number;
    consecutiveLosses: number;
  };
  trades: any[];  // Detailed trades will be added by reporter
  passesGuardrails: boolean;
  tradesPerDay: number;
  passesStability: boolean;
  stabilityRatio: number;
  subPeriodROIs: number[];
  selectedAt: string;  // ISO timestamp
}

export class ChampionSelector {
  private logger = Logger.getInstance();
  private readonly INITIAL_CAPITAL = 1000; // Fixed $1,000 capital
  
  /**
   * Select the single best champion per symbol
   * @param phase2Results All Phase 2 results
   * @param gainersOnly If true, only select from symbols with positive gain
   */
  public selectChampions(
    phase2Results: Record<string, Phase2Result>,
    gainersOnly: boolean = true
  ): Record<string, ChampionResult> {
    const champions: Record<string, ChampionResult> = {};
    
    for (const [symbol, result] of Object.entries(phase2Results)) {
      // Skip if gainers only and ROI is negative
      if (gainersOnly && result.netROI <= 0) {
        this.logger.debug(`Skipping ${symbol} - negative ROI: ${result.netROI}`);
        continue;
      }
      
      // Skip if doesn't pass guardrails (includes stability check)
      if (!result.passesGuardrails) {
        const reason = !result.passesStability ? 
          `stability ratio ${result.stabilityRatio.toFixed(2)}` : 
          `${result.tradesPerDay.toFixed(2)} trades/day`;
        this.logger.debug(`Skipping ${symbol} - fails guardrails: ${reason}`);
        continue;
      }
      
      // Calculate performance metrics
      const performance = this.calculatePerformanceMetrics(result);
      
      // Create champion result
      const champion: ChampionResult = {
        symbol,
        exchange: result.combo.exchange,
        combo: {
          timeframe: result.combo.timeframe,
          fast: result.combo.fast,
          slow: result.combo.slow,
          maType: result.combo.maType,
          window: result.combo.window.label
        },
        riskConfig: {
          useADX: result.riskConfig.useADX,
          slMultiplier: result.riskConfig.slMultiplier,
          tpMultiplier: result.riskConfig.tpMultiplier,
          exitMode: result.riskConfig.exitMode
        },
        performance,
        trades: result.trades, // Will be enhanced by reporter
        passesGuardrails: result.passesGuardrails,
        tradesPerDay: result.tradesPerDay,
        passesStability: result.passesStability,
        stabilityRatio: result.stabilityRatio,
        subPeriodROIs: result.subPeriodROIs,
        selectedAt: new Date().toISOString()
      };
      
      champions[symbol] = champion;
      
      this.logger.info(
        `Champion selected for ${symbol}: ` +
        `ROI=${performance.netROIPercent.toFixed(2)}% ` +
        `WinRate=${(performance.winRate * 100).toFixed(1)}% ` +
        `Trades=${performance.totalTrades} ` +
        `DD=${performance.maxDrawdownPercent.toFixed(2)}%`
      );
    }
    
    return champions;
  }
  
  /**
   * Calculate comprehensive performance metrics
   */
  private calculatePerformanceMetrics(result: Phase2Result): ChampionResult['performance'] {
    const trades = result.trades;
    const capital = this.INITIAL_CAPITAL;
    
    // Basic metrics
    const totalTrades = trades.length;
    const winningTrades = trades.filter(t => t.pnl > 0);
    const losingTrades = trades.filter(t => t.pnl < 0);
    const winRate = totalTrades > 0 ? winningTrades.length / totalTrades : 0;
    
    // P&L calculations
    const totalPnL = trades.reduce((sum, t) => sum + (t.pnl * capital), 0);
    const netROI = result.netROI;
    const netROIPercent = netROI * 100;
    
    // Win/Loss statistics
    const avgWin = winningTrades.length > 0
      ? winningTrades.reduce((sum, t) => sum + t.pnl, 0) / winningTrades.length
      : 0;
    const avgLoss = losingTrades.length > 0
      ? Math.abs(losingTrades.reduce((sum, t) => sum + t.pnl, 0) / losingTrades.length)
      : 0;
    
    const totalWins = winningTrades.reduce((sum, t) => sum + t.pnl, 0);
    const totalLosses = Math.abs(losingTrades.reduce((sum, t) => sum + t.pnl, 0));
    const profitFactor = totalLosses > 0 ? totalWins / totalLosses : totalWins > 0 ? Infinity : 0;
    
    // Best and worst trades
    const bestTrade = trades.length > 0 
      ? Math.max(...trades.map(t => t.pnl))
      : 0;
    const worstTrade = trades.length > 0
      ? Math.min(...trades.map(t => t.pnl))
      : 0;
    
    // Drawdown calculation
    const { maxDrawdown, maxDrawdownPercent } = this.calculateMaxDrawdown(trades, capital);
    
    // Trade duration
    const avgTradeDuration = this.calculateAvgTradeDuration(result);
    
    // Consecutive wins/losses
    const { maxConsecutiveWins, maxConsecutiveLosses } = this.calculateConsecutiveStats(trades);
    
    // Sharpe Ratio (optional - simplified version)
    const sharpeRatio = this.calculateSharpeRatio(trades);
    
    return {
      netROI,
      netROIPercent,
      winRate,
      totalTrades,
      maxDrawdown,
      maxDrawdownPercent,
      profitFactor,
      sharpeRatio,
      avgTradeDuration,
      totalPnL,
      avgWin,
      avgLoss,
      bestTrade,
      worstTrade,
      consecutiveWins: maxConsecutiveWins,
      consecutiveLosses: maxConsecutiveLosses
    };
  }
  
  /**
   * Calculate maximum drawdown
   */
  private calculateMaxDrawdown(
    trades: any[],
    capital: number
  ): { maxDrawdown: number; maxDrawdownPercent: number } {
    if (trades.length === 0) {
      return { maxDrawdown: 0, maxDrawdownPercent: 0 };
    }
    
    let equity = capital;
    let peak = capital;
    let maxDrawdown = 0;
    let maxDrawdownPercent = 0;
    
    for (const trade of trades) {
      equity += trade.pnl * capital;
      
      if (equity > peak) {
        peak = equity;
      }
      
      const drawdown = peak - equity;
      const drawdownPercent = (drawdown / peak) * 100;
      
      if (drawdown > maxDrawdown) {
        maxDrawdown = drawdown;
        maxDrawdownPercent = drawdownPercent;
      }
    }
    
    return { maxDrawdown, maxDrawdownPercent };
  }
  
  /**
   * Calculate average trade duration in milliseconds
   */
  private calculateAvgTradeDuration(result: Phase2Result): number {
    const trades = result.trades;
    if (trades.length === 0) return 0;
    
    const timeframe = result.combo.timeframe;
    const tfMs = this.getTimeframeMs(timeframe);
    
    const totalBars = trades.reduce((sum, t) => sum + (t.exitBar - t.entryBar), 0);
    const avgBars = totalBars / trades.length;
    
    return avgBars * tfMs;
  }
  
  /**
   * Calculate consecutive wins and losses
   */
  private calculateConsecutiveStats(
    trades: any[]
  ): { maxConsecutiveWins: number; maxConsecutiveLosses: number } {
    let maxConsecutiveWins = 0;
    let maxConsecutiveLosses = 0;
    let currentWins = 0;
    let currentLosses = 0;
    
    for (const trade of trades) {
      if (trade.pnl > 0) {
        currentWins++;
        currentLosses = 0;
        maxConsecutiveWins = Math.max(maxConsecutiveWins, currentWins);
      } else if (trade.pnl < 0) {
        currentLosses++;
        currentWins = 0;
        maxConsecutiveLosses = Math.max(maxConsecutiveLosses, currentLosses);
      }
    }
    
    return { maxConsecutiveWins, maxConsecutiveLosses };
  }
  
  /**
   * Calculate Sharpe Ratio (simplified - no risk-free rate)
   */
  private calculateSharpeRatio(trades: any[]): number | null {
    if (trades.length < 2) return null;
    
    const returns = trades.map(t => t.pnl);
    const avgReturn = returns.reduce((sum, r) => sum + r, 0) / returns.length;
    
    const variance = returns.reduce((sum, r) => sum + Math.pow(r - avgReturn, 2), 0) / returns.length;
    const stdDev = Math.sqrt(variance);
    
    if (stdDev === 0) return null;
    
    // Simplified Sharpe (no risk-free rate)
    // Annualized assuming daily returns and 252 trading days
    const sharpe = (avgReturn / stdDev) * Math.sqrt(252);
    
    return isFinite(sharpe) ? sharpe : null;
  }
  
  /**
   * Get timeframe in milliseconds
   */
  private getTimeframeMs(timeframe: string): number {
    const map: Record<string, number> = {
      '3m': 3 * 60 * 1000,
      '5m': 5 * 60 * 1000,
      '15m': 15 * 60 * 1000,
      '1h': 60 * 60 * 1000,
      '4h': 4 * 60 * 60 * 1000,
      '1d': 24 * 60 * 60 * 1000
    };
    return map[timeframe] || 5 * 60 * 1000;
  }
  
  /**
   * Rank champions by performance
   */
  public rankChampions(
    champions: Record<string, ChampionResult>,
    metric: keyof ChampionResult['performance'] = 'netROIPercent'
  ): ChampionResult[] {
    return Object.values(champions)
      .sort((a, b) => {
        const aVal = a.performance[metric] as number || 0;
        const bVal = b.performance[metric] as number || 0;
        return bVal - aVal;
      });
  }
}
