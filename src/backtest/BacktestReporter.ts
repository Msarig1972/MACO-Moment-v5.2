import { ChampionResult } from './ChampionSelector';
import { FeeModel } from './Phase1Optimizer';
import { Logger } from '../utils/Logger';
import fs from 'fs-extra';
import path from 'path';

export interface TradeLog {
  id: string;
  symbol: string;
  exchange: string;
  direction: 'long' | 'short' | 'LONG' | 'SHORT';
  entryTime: string;       // ISO timestamp
  exitTime: string;        // ISO timestamp
  entryPrice: number;
  exitPrice: number;
  quantity: number;        // Position size
  capital: number;         // Capital allocated
  stopLoss: number;
  takeProfit: number;
  exitReason: 'SL' | 'TP' | 'MA' | 'EOD' | 'MA_Cross' | 'End_Of_Data';
  fees: {
    entry: number;
    exit: number;
    total: number;
  };
  slippage: {
    entry: number;
    exit: number;
    total: number;
  };
  pnl: {
    gross: number;       // Gross P&L
    net: number;         // Net P&L after fees
    percent: number;     // Net P&L as percentage
  };
  roi: number;            // Return on investment
  duration: {
    bars: number;        // Number of bars
    milliseconds: number;
  };
  indicators: {
    entryFastMA: number;
    entrySlowMA: number;
    entryADX?: number | null;
    entryATR: number;
  };
  // Enhanced ADX filter audit fields
  adxFilter?: {
    threshold: number;
    passed: boolean;
    wasBlocked: boolean;
    blockReason?: 'ADX_WEAK' | null;
  };
  // SL/TP distances
  distances?: {
    slDistance: number;
    tpDistance: number;
    exitDistanceToSL: number;
    exitDistanceToTP: number;
  };
  // What-if analysis (for blocked trades)
  whatIf?: {
    hypotheticalEntry: number;
    hypotheticalExit: number;
    hypotheticalExitTime: string;
    hypotheticalExitReason: string;
    hypotheticalPnl: number;
    filterDecisionCorrect: boolean;
    savedLoss?: number;
  };
}

export interface BacktestReport {
  metadata: {
    generatedAt: string;
    version: string;
    parameters: {
      initialCapital: number;
      feeModel: FeeModel;
      maxTradesPerDay: number;
      adxThreshold: number;
    };
  };
  summary: {
    totalSymbols: number;
    championsFound: number;
    totalTrades: number;
    overallROI: number;
    overallWinRate: number;
    bestSymbol: string;
    worstSymbol: string;
    avgTradeDuration: number;
    totalPnL: number;
  };
  champions: Record<string, {
    config: ChampionResult;
    tradeLogs: TradeLog[];
    equityCurve: number[];
    dailyReturns: number[];
  }>;
  rankings: {
    byROI: Array<{ symbol: string; roi: number }>;
    byWinRate: Array<{ symbol: string; winRate: number }>;
    byProfitFactor: Array<{ symbol: string; profitFactor: number }>;
    bySharpe: Array<{ symbol: string; sharpe: number }>;
  };
}

export class BacktestReporter {
  private logger = Logger.getInstance();
  private readonly INITIAL_CAPITAL = 1000;
  
  /**
   * Generate comprehensive backtest report
   */
  public generateReport(
    champions: Record<string, ChampionResult>,
    feeModel: FeeModel,
    options: {
      maxTradesPerDay: number;
      adxThreshold: number;
      adxPeriod: number;
      atrPeriod: number;
    }
  ): BacktestReport {
    const report: BacktestReport = {
      metadata: {
        generatedAt: new Date().toISOString(),
        version: '1.0.0',
        parameters: {
          initialCapital: this.INITIAL_CAPITAL,
          feeModel,
          maxTradesPerDay: options.maxTradesPerDay,
          adxThreshold: options.adxThreshold
        }
      },
      summary: this.generateSummary(champions),
      champions: this.generateDetailedChampions(champions, feeModel),
      rankings: this.generateRankings(champions)
    };
    
    return report;
  }
  
  /**
   * Generate summary statistics
   */
  private generateSummary(champions: Record<string, ChampionResult>): BacktestReport['summary'] {
    const symbols = Object.keys(champions);
    const allTrades = Object.values(champions).flatMap(c => c.trades);
    
    const totalROI = Object.values(champions).reduce(
      (sum, c) => sum + c.performance.netROI, 0
    );
    
    const avgROI = symbols.length > 0 ? totalROI / symbols.length : 0;
    
    const totalWins = allTrades.filter(t => t.pnl > 0).length;
    const overallWinRate = allTrades.length > 0 ? totalWins / allTrades.length : 0;
    
    const avgTradeDuration = Object.values(champions).reduce(
      (sum, c) => sum + c.performance.avgTradeDuration, 0
    ) / Math.max(1, symbols.length);
    
    const totalPnL = Object.values(champions).reduce(
      (sum, c) => sum + c.performance.totalPnL, 0
    );
    
    // Find best and worst symbols
    let bestSymbol = '';
    let worstSymbol = '';
    let bestROI = -Infinity;
    let worstROI = Infinity;
    
    for (const [symbol, champion] of Object.entries(champions)) {
      if (champion.performance.netROI > bestROI) {
        bestROI = champion.performance.netROI;
        bestSymbol = symbol;
      }
      if (champion.performance.netROI < worstROI) {
        worstROI = champion.performance.netROI;
        worstSymbol = symbol;
      }
    }
    
    return {
      totalSymbols: symbols.length,
      championsFound: symbols.length,
      totalTrades: allTrades.length,
      overallROI: avgROI,
      overallWinRate,
      bestSymbol,
      worstSymbol,
      avgTradeDuration,
      totalPnL
    };
  }
  
  /**
   * Generate detailed champions with trade logs
   */
  private generateDetailedChampions(
    champions: Record<string, ChampionResult>,
    feeModel: FeeModel
  ): BacktestReport['champions'] {
    const detailed: BacktestReport['champions'] = {};
    
    for (const [symbol, champion] of Object.entries(champions)) {
      const tradeLogs = this.generateTradeLogs(champion, feeModel);
      const equityCurve = this.calculateEquityCurve(champion.trades, this.INITIAL_CAPITAL);
      const dailyReturns = this.calculateDailyReturns(champion);
      
      detailed[symbol] = {
        config: champion,
        tradeLogs,
        equityCurve,
        dailyReturns
      };
    }
    
    return detailed;
  }
  
  /**
   * Generate detailed trade logs
   */
  private generateTradeLogs(
    champion: ChampionResult,
    feeModel: FeeModel
  ): TradeLog[] {
    const logs: TradeLog[] = [];
    const tfMs = this.getTimeframeMs(champion.combo.timeframe);
    const feePerSide = feeModel.feeBps / 10000;
    const slippagePerSide = feeModel.slippageBps / 10000;
    
    for (let i = 0; i < champion.trades.length; i++) {
      const trade = champion.trades[i];
      const quantity = this.INITIAL_CAPITAL / trade.entryPrice; // Simplified position sizing
      
      const entryFee = trade.entryPrice * quantity * feePerSide;
      const exitFee = trade.exitPrice * quantity * feePerSide;
      const entrySlippage = trade.entryPrice * quantity * slippagePerSide;
      const exitSlippage = trade.exitPrice * quantity * slippagePerSide;
      
      const grossPnL = trade.direction === 'long'
        ? (trade.exitPrice - trade.entryPrice) * quantity
        : (trade.entryPrice - trade.exitPrice) * quantity;
      
      const totalCost = entryFee + exitFee + entrySlippage + exitSlippage;
      const netPnL = grossPnL - totalCost;
      const roi = trade.pnl;  // Already calculated in Phase2
      
      const log: TradeLog = {
        id: `${champion.symbol}-${i + 1}`,
        symbol: champion.symbol,
        exchange: champion.exchange,
        direction: trade.direction,
        entryTime: new Date(Date.now() - (1000 - trade.entryBar) * tfMs).toISOString(),
        exitTime: new Date(Date.now() - (1000 - trade.exitBar) * tfMs).toISOString(),
        entryPrice: trade.entryPrice,
        exitPrice: trade.exitPrice,
        quantity,
        capital: this.INITIAL_CAPITAL,
        stopLoss: trade.stopLoss || 0,
        takeProfit: trade.takeProfit || 0,
        exitReason: trade.exitReason,
        fees: {
          entry: entryFee,
          exit: exitFee,
          total: entryFee + exitFee
        },
        slippage: {
          entry: entrySlippage,
          exit: exitSlippage,
          total: entrySlippage + exitSlippage
        },
        pnl: {
          gross: grossPnL,
          net: netPnL,
          percent: (netPnL / this.INITIAL_CAPITAL) * 100
        },
        roi,
        duration: {
          bars: trade.exitBar - trade.entryBar,
          milliseconds: (trade.exitBar - trade.entryBar) * tfMs
        },
        indicators: {
          entryFastMA: trade.entryFastMA || 0,
          entrySlowMA: trade.entrySlowMA || 0,
          entryADX: trade.entryADX,
          entryATR: trade.entryATR || 0
        },
        // Enhanced ADX filter audit
        adxFilter: trade.adxThreshold != null ? {
          threshold: trade.adxThreshold,
          passed: trade.adxPassed ?? true,
          wasBlocked: trade.wasBlocked ?? false,
          blockReason: trade.blockReason ?? null
        } : undefined,
        // SL/TP distances
        distances: trade.slDistance != null ? {
          slDistance: trade.slDistance,
          tpDistance: trade.tpDistance,
          exitDistanceToSL: trade.exitDistanceToSL || 0,
          exitDistanceToTP: trade.exitDistanceToTP || 0
        } : undefined,
        // What-if analysis for blocked trades
        whatIf: trade.wasBlocked && trade.hypotheticalPnl != null ? {
          hypotheticalEntry: trade.hypotheticalEntry,
          hypotheticalExit: trade.hypotheticalExit,
          hypotheticalExitTime: trade.hypotheticalExitTime,
          hypotheticalExitReason: trade.hypotheticalExitReason,
          hypotheticalPnl: trade.hypotheticalPnl,
          filterDecisionCorrect: trade.filterDecisionCorrect ?? false,
          savedLoss: trade.savedLoss
        } : undefined
      };
      
      logs.push(log);
    }
    
    return logs;
  }
  
  /**
   * Calculate equity curve
   */
  private calculateEquityCurve(trades: any[], initialCapital: number): number[] {
    const curve = [initialCapital];
    let equity = initialCapital;
    
    for (const trade of trades) {
      equity += trade.pnl * initialCapital;
      curve.push(equity);
    }
    
    return curve;
  }
  
  /**
   * Calculate daily returns
   */
  private calculateDailyReturns(champion: ChampionResult): number[] {
    // Simplified: group trades by day and calculate returns
    const tfMs = this.getTimeframeMs(champion.combo.timeframe);
    const dayMs = 24 * 60 * 60 * 1000;
    
    const tradesByDay: Record<number, number[]> = {};
    
    for (const trade of champion.trades) {
      const dayIndex = Math.floor((trade.entryBar * tfMs) / dayMs);
      if (!tradesByDay[dayIndex]) {
        tradesByDay[dayIndex] = [];
      }
      tradesByDay[dayIndex].push(trade.pnl);
    }
    
    const dailyReturns = Object.values(tradesByDay).map(
      trades => trades.reduce((sum, pnl) => sum + pnl, 0)
    );
    
    return dailyReturns;
  }
  
  /**
   * Generate rankings
   */
  private generateRankings(champions: Record<string, ChampionResult>): BacktestReport['rankings'] {
    const entries = Object.entries(champions);
    
    return {
      byROI: entries
        .map(([symbol, c]) => ({ symbol, roi: c.performance.netROIPercent }))
        .sort((a, b) => b.roi - a.roi),
      
      byWinRate: entries
        .map(([symbol, c]) => ({ symbol, winRate: c.performance.winRate * 100 }))
        .sort((a, b) => b.winRate - a.winRate),
      
      byProfitFactor: entries
        .map(([symbol, c]) => ({ symbol, profitFactor: c.performance.profitFactor }))
        .filter(x => isFinite(x.profitFactor))
        .sort((a, b) => b.profitFactor - a.profitFactor),
      
      bySharpe: entries
        .map(([symbol, c]) => ({ symbol, sharpe: c.performance.sharpeRatio || 0 }))
        .filter(x => x.sharpe !== 0)
        .sort((a, b) => b.sharpe - a.sharpe)
    };
  }
  
  /**
   * Export report to JSON file
   */
  public async exportToJSON(
    report: BacktestReport,
    filename: string = 'backtest-report.json'
  ): Promise<string> {
    const outputDir = path.join(process.cwd(), 'results');
    await fs.ensureDir(outputDir);
    
    const outputPath = path.join(outputDir, filename);
    await fs.writeJson(outputPath, report, { spaces: 2 });
    
    this.logger.info(`Report exported to ${outputPath}`);
    return outputPath;
  }
  
  /**
   * Export to CSV for Excel analysis
   */
  public async exportToCSV(
    champions: Record<string, ChampionResult>,
    filename: string = 'backtest-trades.csv'
  ): Promise<string> {
    const outputDir = path.join(process.cwd(), 'results');
    await fs.ensureDir(outputDir);
    
    const outputPath = path.join(outputDir, filename);
    
    // Build CSV header
    const headers = [
      'Symbol', 'Exchange', 'Direction', 'Entry Time', 'Exit Time',
      'Entry Price', 'Exit Price', 'Exit Reason', 'Gross P&L', 'Net P&L',
      'ROI %', 'Duration (hrs)', 'Fast MA', 'Slow MA', 'MA Type'
    ];
    
    const rows: string[] = [headers.join(',')];
    
    // Add trade data
    for (const [symbol, champion] of Object.entries(champions)) {
      for (const trade of champion.trades) {
        const tfMs = this.getTimeframeMs(champion.combo.timeframe);
        const duration = ((trade.exitBar - trade.entryBar) * tfMs) / (60 * 60 * 1000);
        
        const row = [
          symbol,
          champion.exchange,
          trade.direction,
          new Date(Date.now() - (1000 - trade.entryBar) * tfMs).toISOString(),
          new Date(Date.now() - (1000 - trade.exitBar) * tfMs).toISOString(),
          trade.entryPrice.toFixed(4),
          trade.exitPrice.toFixed(4),
          trade.exitReason,
          (trade.pnl * this.INITIAL_CAPITAL).toFixed(2),
          ((trade.pnl - 0.002) * this.INITIAL_CAPITAL).toFixed(2), // Approximate net
          (trade.pnl * 100).toFixed(2),
          duration.toFixed(2),
          champion.combo.fast.toString(),
          champion.combo.slow.toString(),
          champion.combo.maType
        ];
        
        rows.push(row.join(','));
      }
    }
    
    await fs.writeFile(outputPath, rows.join('\n'));
    this.logger.info(`CSV exported to ${outputPath}`);
    
    return outputPath;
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
   * Generate UI-ready JSON format
   */
  public formatForUI(report: BacktestReport): any {
    return {
      timestamp: report.metadata.generatedAt,
      summary: {
        ...report.summary,
        overallROI: `${(report.summary.overallROI * 100).toFixed(2)}%`,
        overallWinRate: `${(report.summary.overallWinRate * 100).toFixed(1)}%`,
        avgTradeDuration: `${(report.summary.avgTradeDuration / (60 * 60 * 1000)).toFixed(1)} hrs`,
        totalPnL: `$${report.summary.totalPnL.toFixed(2)}`
      },
      champions: Object.entries(report.champions).map(([symbol, data]) => ({
        symbol,
        config: {
          strategy: `${data.config.combo.maType}(${data.config.combo.fast}/${data.config.combo.slow})`,
          timeframe: data.config.combo.timeframe,
          window: data.config.combo.window,
          risk: `SL: ${data.config.riskConfig.slMultiplier}xATR, TP: ${data.config.riskConfig.tpMultiplier}xSL`,
          adx: data.config.riskConfig.useADX ? 'ON' : 'OFF',
          exitMode: data.config.riskConfig.exitMode
        },
        performance: {
          roi: `${data.config.performance.netROIPercent.toFixed(2)}%`,
          winRate: `${(data.config.performance.winRate * 100).toFixed(1)}%`,
          trades: data.config.performance.totalTrades,
          drawdown: `${data.config.performance.maxDrawdownPercent.toFixed(2)}%`,
          profitFactor: data.config.performance.profitFactor.toFixed(2),
          sharpe: data.config.performance.sharpeRatio?.toFixed(2) || 'N/A'
        },
        trades: data.tradeLogs.map(t => ({
          id: t.id,
          direction: t.direction,
          entry: t.entryPrice.toFixed(4),
          exit: t.exitPrice.toFixed(4),
          pnl: `${t.pnl.percent.toFixed(2)}%`,
          reason: t.exitReason,
          duration: `${(t.duration.milliseconds / (60 * 60 * 1000)).toFixed(1)}h`
        }))
      })),
      rankings: report.rankings
    };
  }
}
