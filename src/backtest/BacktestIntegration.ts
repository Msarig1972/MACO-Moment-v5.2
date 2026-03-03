/**
 * Integration example showing how to run Phase 1 and Phase 2 together
 */

import { CandleCache } from '../CandleCache';
import { MomentumScanner } from '../scanner/MomentumScanner';
import { Phase1Optimizer, PhaseOneOptions } from './Phase1Optimizer';
import { Phase2Optimizer, Phase2Options } from './Phase2Optimizer';
import { ChampionSelector } from './ChampionSelector';
import { BacktestReporter } from './BacktestReporter';
import { Logger } from '../utils/Logger';
import { ExchangeConfig } from '../types';
import { RateLimiter } from '../RateLimiter';

export interface BacktestPipeline {
  phase1Options: PhaseOneOptions;
  phase2Options?: Phase2Options;
  runPhase2?: boolean;
}

export class BacktestIntegration {
  private logger = Logger.getInstance();
  private cache: CandleCache;
  private scanner: MomentumScanner;
  private phase1: Phase1Optimizer;
  private phase2: Phase2Optimizer;
  private championSelector: ChampionSelector;
  private reporter: BacktestReporter;
  
  constructor(
    cache: CandleCache,
    exchangeConfigs: Map<string, ExchangeConfig>,
    rateLimiter: RateLimiter
  ) {
    this.cache = cache;
    this.scanner = new MomentumScanner(exchangeConfigs, cache, rateLimiter);
    this.phase1 = new Phase1Optimizer(cache, this.scanner);
    this.phase2 = new Phase2Optimizer(cache);
    this.championSelector = new ChampionSelector();
    this.reporter = new BacktestReporter();
  }
  
  /**
   * Run complete backtesting pipeline with champion selection and reporting
   */
  public async runPipeline(options: BacktestPipeline): Promise<{
    phase1Results: Record<string, any[]>;
    phase2Results?: Record<string, any>;
    champions?: Record<string, any>;
    report?: any;
  }> {
    this.logger.info('Starting backtesting pipeline');
    
    // Phase 1: Test all MA combinations
    this.logger.info('Running Phase 1 optimization...');
    const phase1Results = await this.phase1.optimize(options.phase1Options);
    
    this.logger.info(`Phase 1 complete. Found top combos for ${Object.keys(phase1Results).length} symbols`);
    
    // Log Phase 1 summary
    for (const [symbol, combos] of Object.entries(phase1Results)) {
      if (combos.length > 0) {
        const best = combos[0];
        this.logger.info(
          `${symbol}: Best combo - ${best.maType}(${best.fast}/${best.slow}) ` +
          `${best.timeframe} ${best.window.label} ROI=${best.roi.toFixed(4)}`
        );
      }
    }
    
    // Phase 2: Test risk configurations (if enabled)
    let phase2Results;
    let champions;
    let report;
    
    if (options.runPhase2) {
      this.logger.info('Running Phase 2 optimization...');
      
      const phase2Options = options.phase2Options || {
        backtestDays: 7,
        stabilityThreshold: 0.3,
        requirePositiveROI: true,
        maxTradesPerDay: 4,
        adxPeriod: 14,
        adxThreshold: 20,
        atrPeriod: 14
      };
      
      phase2Results = await this.phase2.optimize(
        phase1Results,
        options.phase1Options.feeModel,
        phase2Options
      );
      
      this.logger.info(`Phase 2 complete. Found results for ${Object.keys(phase2Results).length} symbols`);
      
      // Select champions (best combo per symbol)
      this.logger.info('Selecting champions...');
      champions = this.championSelector.selectChampions(phase2Results, true); // gainersOnly = true
      
      this.logger.info(`Selected ${Object.keys(champions).length} champions`);
      
      // Generate comprehensive report
      this.logger.info('Generating backtest report...');
      report = this.reporter.generateReport(
        champions,
        options.phase1Options.feeModel,
        phase2Options
      );
      
      // Log champion summary
      for (const [symbol, champion] of Object.entries(champions)) {
        const champ = champion as any;
        this.logger.info(
          `${symbol} Champion: ${champ.combo?.maType}(${champ.combo?.fast}/${champ.combo?.slow}) ` +
          `${champ.combo?.timeframe} ${champ.combo?.window} ` +
          `ADX=${champ.riskConfig?.useADX ? 'ON' : 'OFF'} ` +
          `ROI=${champ.performance?.netROIPercent?.toFixed(2) || 0}% ` +
          `WinRate=${((champ.performance?.winRate || 0) * 100).toFixed(1)}% ` +
          `Trades=${champ.performance?.totalTrades || 0}`
        );
      }
    }
    
    return {
      phase1Results,
      phase2Results,
      champions,
      report
    };
  }
  
  /**
   * Export results to JSON
   */
  public exportResults(
    results: {
      phase1Results: Record<string, any[]>;
      phase2Results?: Record<string, any>;
    },
    filename: string = 'backtest-results.json'
  ): void {
    const fs = require('fs-extra');
    const path = require('path');
    
    const outputPath = path.join(process.cwd(), 'results', filename);
    fs.ensureDirSync(path.dirname(outputPath));
    
    const exportData = {
      timestamp: new Date().toISOString(),
      phase1: results.phase1Results,
      phase2: results.phase2Results || {},
      summary: this.generateSummary(results)
    };
    
    fs.writeJsonSync(outputPath, exportData, { spaces: 2 });
    this.logger.info(`Results exported to ${outputPath}`);
  }
  
  /**
   * Generate summary statistics
   */
  private generateSummary(results: {
    phase1Results: Record<string, any[]>;
    phase2Results?: Record<string, any>;
  }): any {
    const summary: any = {
      totalSymbols: Object.keys(results.phase1Results).length,
      phase1: {
        avgROI: 0,
        bestSymbol: '',
        bestROI: -Infinity
      }
    };
    
    // Phase 1 summary
    let totalROI = 0;
    let count = 0;
    
    for (const [symbol, combos] of Object.entries(results.phase1Results)) {
      if (combos.length > 0) {
        const bestROI = combos[0].roi;
        totalROI += bestROI;
        count++;
        
        if (bestROI > summary.phase1.bestROI) {
          summary.phase1.bestROI = bestROI;
          summary.phase1.bestSymbol = symbol;
        }
      }
    }
    
    summary.phase1.avgROI = count > 0 ? totalROI / count : 0;
    
    // Phase 2 summary
    if (results.phase2Results) {
      summary.phase2 = {
        championsFound: Object.keys(results.phase2Results).length,
        avgROI: 0,
        bestSymbol: '',
        bestROI: -Infinity,
        avgTradesPerDay: 0
      };
      
      totalROI = 0;
      let totalTPD = 0;
      count = 0;
      
      for (const [symbol, champion] of Object.entries(results.phase2Results)) {
        totalROI += champion.netROI;
        totalTPD += champion.tradesPerDay;
        count++;
        
        if (champion.netROI > summary.phase2.bestROI) {
          summary.phase2.bestROI = champion.netROI;
          summary.phase2.bestSymbol = symbol;
        }
      }
      
      if (count > 0) {
        summary.phase2.avgROI = totalROI / count;
        summary.phase2.avgTradesPerDay = totalTPD / count;
      }
    }
    
    return summary;
  }
}

/**
 * Example usage
 */
export async function runBacktestExample(): Promise<void> {
  // Initialize components
  const cache = new CandleCache({
    type: 'disk',
    ttlHours: 24,
    diskPath: './cache/candles'
  });
  await cache.initialize();
  
  const rateLimiter = new RateLimiter();
  
  // Setup exchange configs
  const exchangeConfigs = new Map<string, ExchangeConfig>();
  exchangeConfigs.set('binance', {
    exchange: 'binance',
    apiKey: process.env.BINANCE_API_KEY || 'test',
    apiSecret: process.env.BINANCE_API_SECRET || 'test',
    testnet: true
  });
  
  // Create integration
  const backtest = new BacktestIntegration(cache, exchangeConfigs, rateLimiter);
  
  // Run pipeline
  const results = await backtest.runPipeline({
    phase1Options: {
      topN: 10,
      minVolume24h: 1_000_000,
      excludeStablecoins: true,
      exchanges: ['binance'],
      timeframes: ['3m', '5m', '15m'],
      windows: [
        { label: '1D', durationMs: 24 * 60 * 60 * 1000 },
        { label: '3D', durationMs: 3 * 24 * 60 * 60 * 1000 },
        { label: '7D', durationMs: 7 * 24 * 60 * 60 * 1000 }
      ],
      maTypes: ['SMA', 'EMA', 'WMA', 'HMA'],
      feeModel: { feeBps: 10, slippageBps: 5 }
    },
    phase2Options: {
      backtestDays: 7,
      stabilityThreshold: 0.3,
      requirePositiveROI: true,
      maxTradesPerDay: 4,
      adxPeriod: 14,
      adxThreshold: 20,
      atrPeriod: 14
    },
    runPhase2: true
  });
  
  // Export results
  backtest.exportResults(results);
  
  // Cleanup
  await cache.close();
}
