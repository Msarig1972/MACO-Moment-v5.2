import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs-extra';
import { ExchangeConfig, CacheConfig } from '../types';
import { Logger } from '../utils/Logger';

export interface SystemConfig {
  port: number;
  env: 'development' | 'production' | 'test';
  logLevel: string;
  exchanges: Map<string, ExchangeConfig>;
  cache: CacheConfig;
}

export class ConfigManager {
  private static instance: ConfigManager;
  private config: SystemConfig;
  private logger: Logger;

  private constructor() {
    this.logger = Logger.getInstance();
    
    // Load environment variables
    dotenv.config();
    
    this.config = this.loadConfiguration();
  }

  public static getInstance(): ConfigManager {
    if (!ConfigManager.instance) {
      ConfigManager.instance = new ConfigManager();
    }
    return ConfigManager.instance;
  }

  private loadConfiguration(): SystemConfig {
    const config: SystemConfig = {
      port: parseInt(process.env.PORT || '9000', 10),
      env: (process.env.NODE_ENV as any) || 'development',
      logLevel: process.env.LOG_LEVEL || 'info',
      exchanges: new Map(),
      cache: {
        type: (process.env.CACHE_TYPE as 'redis' | 'disk') || 'disk',
        redisUrl: process.env.REDIS_URL,
        diskPath: process.env.DISK_CACHE_PATH || './cache/candles',
        ttlHours: parseInt(process.env.CACHE_TTL_HOURS || '24', 10)
      }
    };

    // Load exchange configurations
    this.loadExchangeConfigs(config.exchanges);

    return config;
  }

  private loadExchangeConfigs(exchanges: Map<string, ExchangeConfig>): void {
    const useTestnet = process.env.USE_TESTNET === 'true';

    // Note: defaultType will be overridden in server.ts based on strategy config
    // This is just a fallback for initial setup
    const defaultType = 'spot';

    // Check for account config file first
    try {
      // Try multiple possible paths
      const configPaths = [
        path.join(path.resolve(__dirname, '..', '..'), 'config', 'accountConfig.json.json'),
        path.join(path.resolve(__dirname, '..', '..'), 'config', 'accountConfig.json'),
        path.join(process.cwd(), 'config', 'accountConfig.json'),
        path.join(process.cwd(), 'accountConfig.json')
      ];
      
      const accountConfigPath = configPaths.find(p => fs.existsSync(p));
      
      if (accountConfigPath) {
        const accountConfigs = fs.readJsonSync(accountConfigPath);
        
        if (Array.isArray(accountConfigs)) {
          for (const account of accountConfigs) {
            if (account.exchange === 'binance' && account.apiKey && account.apiSecret) {
              exchanges.set('binance', {
                exchange: 'binance',
                apiKey: account.apiKey,
                apiSecret: account.apiSecret,
                testnet: useTestnet,
                options: {
                  defaultType: defaultType,
                  adjustForTimeDifference: true,
                  recvWindow: 60000
                }
              });
              this.logger.info('Loaded Binance config from accountConfig.json.json');
              break; // Use first Binance account found
            }
          }
        }
      }
    } catch (error) {
      this.logger.warn('Could not load from accountConfig.json.json, falling back to env vars');
    }

    // Fallback to environment variables if not loaded from file
    if (!exchanges.has('binance') && process.env.BINANCE_API_KEY && process.env.BINANCE_API_SECRET) {
      exchanges.set('binance', {
        exchange: 'binance',
        apiKey: process.env.BINANCE_API_KEY,
        apiSecret: process.env.BINANCE_API_SECRET,
        testnet: useTestnet,
        options: {
          defaultType: defaultType,
          adjustForTimeDifference: true,
          recvWindow: 60000
        }
      });
    }

    // Bybit
    if (process.env.BYBIT_API_KEY && process.env.BYBIT_API_SECRET) {
      exchanges.set('bybit', {
        exchange: 'bybit',
        apiKey: process.env.BYBIT_API_KEY,
        apiSecret: process.env.BYBIT_API_SECRET,
        testnet: useTestnet,
        options: {
          defaultType: 'future'
        }
      });
    }

    // KuCoin Futures
    if (process.env.KUCOIN_API_KEY && process.env.KUCOIN_API_SECRET) {
      exchanges.set('kucoinfutures', {
        exchange: 'kucoinfutures',
        apiKey: process.env.KUCOIN_API_KEY,
        apiSecret: process.env.KUCOIN_API_SECRET,
        password: process.env.KUCOIN_PASSWORD,
        testnet: useTestnet,
        options: {
          defaultType: 'future'
        }
      });
    }

    this.logger.info(`Loaded ${exchanges.size} exchange configurations`);
  }

  public getConfig(): SystemConfig {
    return this.config;
  }

  public getExchangeConfig(exchange: string): ExchangeConfig | undefined {
    return this.config.exchanges.get(exchange);
  }

  public getCacheConfig(): CacheConfig {
    return this.config.cache;
  }

  public getPort(): number {
    return this.config.port;
  }

  /**
   * Load account configuration from file
   */
  public async loadAccountConfig(filePath?: string): Promise<any> {
    const resolved = await this.resolveConfigPath(filePath, 'accountConfig.json');
    if (!resolved) {
      this.logger.warn('Account config file not found in config directory');
      return {};
    }
    try {
      const config = await fs.readJson(resolved);
      this.logger.info(`Loaded account configuration from ${resolved}`);
      return config;
    } catch (error) {
      this.logger.error('Error loading account configuration', error as Error);
      return {};
    }
  }

  /**
   * Load strategy configuration from file
   */
  public async loadStrategyConfig(filePath?: string): Promise<any> {
    const resolved = await this.resolveConfigPath(filePath, 'strategyConfig.json');
    if (!resolved) {
      this.logger.warn('Strategy config file not found in config directory');
      return this.getDefaultStrategyConfig();
    }
    try {
      const config = await fs.readJson(resolved);
      this.logger.info(`Loaded strategy configuration from ${resolved}`);
      return config;
    } catch (error) {
      this.logger.error('Error loading strategy configuration', error as Error);
      return this.getDefaultStrategyConfig();
    }
  }

  private getDefaultStrategyConfig(): any {
    return {
      soldiers: {
        count: 5,
        initialCapital: 10,
        goalTarget: 100,
        reinvestPercent: 100
      },
      optimization: {
        frequency: '1h',
        backtestPeriods: ['1d', '3d', '7d'],
        topNScan: 5
      },
      risk: {
        marketType: 'futures',
        leverage: 6,
        direction: 'both',
        exitMode: 'oco_plus_ma',
        maxTradesPerDay: 6,
        cooldownHours: 4
      },
      maParameters: {
        fastValues: [10, 20, 30, 40, 50, 75, 100, 125, 150, 175, 200, 250, 300],
        slowValues: [50, 75, 100, 125, 150, 175, 200, 250, 300, 350, 400, 450, 500, 550, 600, 650, 700, 750],
        types: ['SMA', 'EMA', 'WMA', 'HMA'],
        timeframes: ['3m', '5m', '15m']
      }
    };
  }

  private async resolveConfigPath(requestedPath: string | undefined, defaultFileName: string): Promise<string | null> {
    const projectRoot = path.resolve(__dirname, '..', '..');
    const configDir = path.join(projectRoot, 'config');
    const candidates: string[] = [];
    if (requestedPath) {
      candidates.push(requestedPath);
      if (requestedPath.endsWith('.json')) {
        candidates.push(`${requestedPath}.json`);
      }
    }
    const defaultPath = path.join(configDir, defaultFileName);
    candidates.push(defaultPath);
    if (defaultFileName.endsWith('.json')) {
      candidates.push(path.join(configDir, `${defaultFileName}.json`));
    }
    for (const p of candidates) {
      try {
        if (await fs.pathExists(p)) return p;
      } catch {}
    }
    return null;
  }
}
