import { EventEmitter } from 'events';
import fs from 'fs-extra';
import path from 'path';
import chokidar from 'chokidar';
import { Logger } from '../utils/Logger';
import { ConfigValidator } from './ConfigValidator';
import { 
  StrategyConfig, 
  SystemConfig, 
  ConfigChangeEvent, 
  ConfigWatcherOptions,
  ValidationResult 
} from './ConfigTypes';
import { AccountFileSchema } from '../accounts/AccountTypes';

export class EnhancedConfigManager extends EventEmitter {
  private static instance: EnhancedConfigManager;
  private logger = Logger.getInstance();
  private validator = new ConfigValidator();
  
  private strategyConfig?: StrategyConfig;
  private accountConfig?: AccountFileSchema;
  private systemConfig?: any;
  
  private watchers: Map<string, chokidar.FSWatcher> = new Map();
  private watcherOptions: ConfigWatcherOptions;
  private reloadDebounceTimers: Map<string, NodeJS.Timeout> = new Map();
  
  private readonly CONFIG_PATHS = {
    strategy: path.join(process.cwd(), 'config', 'strategyConfig.json'),
    account: path.join(process.cwd(), 'config', 'accountConfig.json'),
    system: path.join(process.cwd(), 'config', 'systemConfig.json')
  };
  
  private constructor(options: ConfigWatcherOptions = {}) {
    super();
    this.watcherOptions = {
      debounceMs: options.debounceMs || 1000,
      validateOnReload: options.validateOnReload !== false,
      backupOnChange: options.backupOnChange !== false
    };
  }
  
  public static getInstance(options?: ConfigWatcherOptions): EnhancedConfigManager {
    if (!EnhancedConfigManager.instance) {
      EnhancedConfigManager.instance = new EnhancedConfigManager(options);
    }
    return EnhancedConfigManager.instance;
  }
  
  /**
   * Initialize and load all configurations
   */
  public async initialize(): Promise<void> {
    this.logger.info('Initializing enhanced config manager...');
    
    // Load configs
    await this.loadStrategyConfig();
    await this.loadAccountConfig();
    await this.loadSystemConfig();
    
    // Start watching for changes
    this.startWatching();
    
    this.logger.info('Config manager initialized with hot-reload enabled');
  }
  
  /**
   * Load strategy configuration with validation
   */
  private async loadStrategyConfig(): Promise<void> {
    try {
      if (!await fs.pathExists(this.CONFIG_PATHS.strategy)) {
        this.logger.warn('Strategy config not found, using defaults');
        this.strategyConfig = this.getDefaultStrategyConfig();
        await this.saveStrategyConfig(this.strategyConfig);
        return;
      }
      
      const config = await fs.readJson(this.CONFIG_PATHS.strategy);
      
      if (this.watcherOptions.validateOnReload) {
        const validation = this.validator.validateStrategy(config);
        if (!validation.valid) {
          const errorMessages = validation.errors.map(e => e.message).join(', ');
          this.logger.error('Strategy config validation failed', new Error(JSON.stringify(validation.errors)));
          throw new Error(`Invalid strategy config: ${errorMessages}`);
        }
        
        validation.warnings.forEach(w => this.logger.warn(`Config warning: ${w}`));
      }
      
      const oldConfig = this.strategyConfig;
      this.strategyConfig = config;
      
      if (oldConfig) {
        this.emitConfigChange('strategy', oldConfig, config);
      }
      
      this.logger.info('Strategy config loaded successfully');
    } catch (error: any) {
      this.logger.error('Failed to load strategy config', error);
      throw error;
    }
  }
  
  /**
   * Load account configuration with validation
   */
  private async loadAccountConfig(): Promise<void> {
    try {
      if (!await fs.pathExists(this.CONFIG_PATHS.account)) {
        this.logger.warn('Account config not found');
        return;
      }
      
      const config = await fs.readJson(this.CONFIG_PATHS.account);
      
      if (this.watcherOptions.validateOnReload) {
        const validation = this.validator.validateAccounts(config);
        if (!validation.valid) {
          const errorMessages = validation.errors.map(e => e.message).join(', ');
          this.logger.error('Account config validation failed', new Error(JSON.stringify(validation.errors)));
          throw new Error(`Invalid account config: ${errorMessages}`);
        }
        
        validation.warnings.forEach(w => this.logger.warn(`Config warning: ${w}`));
      }
      
      const oldConfig = this.accountConfig;
      this.accountConfig = config;
      
      if (oldConfig) {
        this.emitConfigChange('account', oldConfig, config);
      }
      
      this.logger.info('Account config loaded successfully');
    } catch (error: any) {
      this.logger.error('Failed to load account config', error);
      throw error;
    }
  }
  
  /**
   * Load system configuration
   */
  private async loadSystemConfig(): Promise<void> {
    try {
      if (!await fs.pathExists(this.CONFIG_PATHS.system)) {
        this.logger.info('System config not found, using environment variables');
        this.systemConfig = this.getSystemConfigFromEnv();
        return;
      }
      
      this.systemConfig = await fs.readJson(this.CONFIG_PATHS.system);
      this.logger.info('System config loaded successfully');
    } catch (error: any) {
      this.logger.error('Failed to load system config', error);
      this.systemConfig = this.getSystemConfigFromEnv();
    }
  }
  
  /**
   * Start watching config files for changes
   */
  private startWatching(): void {
    Object.entries(this.CONFIG_PATHS).forEach(([type, filePath]) => {
      if (fs.existsSync(filePath)) {
        const watcher = chokidar.watch(filePath, {
          persistent: true,
          ignoreInitial: true
        });
        
        watcher.on('change', () => {
          this.handleFileChange(type, filePath);
        });
        
        this.watchers.set(type, watcher);
        this.logger.info(`Watching ${type} config for changes: ${filePath}`);
      }
    });
  }
  
  /**
   * Handle config file change with debouncing
   */
  private handleFileChange(type: string, filePath: string): void {
    // Clear existing debounce timer
    const existingTimer = this.reloadDebounceTimers.get(type);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    
    // Set new debounce timer
    const timer = setTimeout(async () => {
      this.logger.info(`Config file changed: ${type}`);
      
      // Backup old config if enabled
      if (this.watcherOptions.backupOnChange) {
        await this.backupConfig(type, filePath);
      }
      
      // Reload the specific config
      try {
        switch (type) {
          case 'strategy':
            await this.loadStrategyConfig();
            break;
          case 'account':
            await this.loadAccountConfig();
            break;
          case 'system':
            await this.loadSystemConfig();
            break;
        }
        
        this.logger.info(`Successfully reloaded ${type} config`);
      } catch (error: any) {
        this.logger.error(`Failed to reload ${type} config`, error);
        this.emit('config:error', { type, error: error.message });
      }
      
      this.reloadDebounceTimers.delete(type);
    }, this.watcherOptions.debounceMs);
    
    this.reloadDebounceTimers.set(type, timer);
  }
  
  /**
   * Backup config file before reload
   */
  private async backupConfig(type: string, filePath: string): Promise<void> {
    try {
      const backupDir = path.join(process.cwd(), 'config', 'backups');
      await fs.ensureDir(backupDir);
      
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.join(backupDir, `${type}_${timestamp}.json`);
      
      await fs.copy(filePath, backupPath);
      this.logger.info(`Backed up ${type} config to ${backupPath}`);
    } catch (error: any) {
      this.logger.warn(`Failed to backup ${type} config`, error);
    }
  }
  
  /**
   * Emit config change event
   */
  private emitConfigChange(type: 'strategy' | 'account', oldConfig: any, newConfig: any): void {
    const event: ConfigChangeEvent = {
      type,
      path: this.CONFIG_PATHS[type],
      oldConfig,
      newConfig,
      timestamp: Date.now()
    };
    
    this.emit('config:changed', event);
    this.emit(`config:${type}:changed`, event);
  }
  
  /**
   * Get default strategy configuration
   */
  private getDefaultStrategyConfig(): StrategyConfig {
    return {
      scanner: {
        topN: 10,
        minVolume24h: 1000000,
        excludeStablecoins: true,
        updateIntervalMinutes: 5
      },
      periods: {
        fast: 2,
        slow: 50,
        timeframe: '5m'
      },
      trading: {
        leverage: 10,
        direction: 'both',
        stopLossPercent: 5,
        takeProfitPercent: 10
      },
      soldiers: {
        type: 'uniform',
        count: 5,
        initialCapitalU: 10,
        goalTarget: 100,
        reinvestPercent: 100
      },
      risk: {
        maxDrawdownPercent: 20,
        maxDailyLossPercent: 10,
        cooldownMinutes: 60
      }
    };
  }
  
  /**
   * Get system config from environment variables
   */
  private getSystemConfigFromEnv(): any {
    return {
      port: parseInt(process.env.PORT || '9000'),
      logLevel: process.env.LOG_LEVEL || 'info',
      cache: {
        type: (process.env.CACHE_TYPE || 'disk') as 'redis' | 'disk',
        redisUrl: process.env.REDIS_URL,
        diskPath: process.env.CACHE_DISK_PATH,
        ttlHours: parseInt(process.env.CACHE_TTL_HOURS || '24')
      }
    };
  }
  
  /**
   * Save strategy configuration
   */
  public async saveStrategyConfig(config: StrategyConfig): Promise<void> {
    await fs.ensureDir(path.dirname(this.CONFIG_PATHS.strategy));
    await fs.writeJson(this.CONFIG_PATHS.strategy, config, { spaces: 2 });
  }
  
  /**
   * Validate configuration without loading
   */
  public validateConfig(type: 'strategy' | 'account', config: any): ValidationResult {
    if (type === 'strategy') {
      return this.validator.validateStrategy(config);
    } else {
      return this.validator.validateAccounts(config);
    }
  }
  
  /**
   * Stop watching config files
   */
  public async stopWatching(): Promise<void> {
    for (const [type, watcher] of this.watchers) {
      await watcher.close();
      this.logger.info(`Stopped watching ${type} config`);
    }
    
    for (const timer of this.reloadDebounceTimers.values()) {
      clearTimeout(timer);
    }
    
    this.watchers.clear();
    this.reloadDebounceTimers.clear();
  }
  
  // Getters
  public getStrategyConfig(): StrategyConfig | undefined {
    return this.strategyConfig;
  }
  
  public getAccountConfig(): AccountFileSchema | undefined {
    return this.accountConfig;
  }
  
  public getSystemConfig(): any {
    return this.systemConfig;
  }
  
  public getFullConfig(): SystemConfig {
    return {
      strategy: this.strategyConfig || this.getDefaultStrategyConfig(),
      accounts: this.accountConfig,
      system: this.systemConfig || this.getSystemConfigFromEnv()
    };
  }
}
