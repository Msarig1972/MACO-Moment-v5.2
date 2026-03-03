/**
 * Configuration types for MACO Moment v5.2
 * Supports Soldier templates, strategy parameters, and validation
 */

// Soldier Template Types
export type SoldierTemplateType = 'uniform' | 'custom';

export interface UniformSoldierTemplate {
  type: 'uniform';
  count: number;
  initialCapitalU: number;
  goalTarget: number;
  reinvestPercent: number; // 0-100
}

export interface CustomSoldierTemplate {
  type: 'custom';
  soldiers: SoldierConfig[];
}

export interface SoldierConfig {
  id: string;
  initialCapitalU: number;
  goalTarget: number;
  reinvestPercent: number; // 0-100
}

export type SoldierTemplate = UniformSoldierTemplate | CustomSoldierTemplate;

// Strategy Configuration
export interface StrategyConfig {
  // Top N Scanner
  scanner: {
    topN: number; // Top N gainers to scan (e.g., 10)
    minVolume24h: number; // Minimum 24h volume in USDT
    excludeStablecoins: boolean;
    updateIntervalMinutes: number;
  };
  
  // MA Periods
  periods: {
    fast: number; // Fast MA period (e.g., 2)
    slow: number; // Slow MA period (e.g., 50)
    timeframe: '3m' | '5m' | '15m';
  };
  
  // Trading Parameters
  trading: {
    leverage: number; // Max leverage (1-50)
    direction: 'long' | 'short' | 'both';
    stopLossPercent?: number; // Optional SL %
    takeProfitPercent?: number; // Optional TP %
    trailingStopPercent?: number; // Optional trailing stop
  };
  
  // Soldier Configuration
  soldiers: SoldierTemplate;
  
  // Risk Management
  risk: {
    maxDrawdownPercent: number; // Max DD before pause
    maxDailyLossPercent: number; // Max daily loss
    cooldownMinutes: number; // Cooldown after max loss
  };
  
  // Backtesting
  backtest?: {
    enabled: boolean;
    startDate?: string; // ISO date
    endDate?: string; // ISO date
    slippage?: number; // Slippage in bps
  };
}

// Validation Rules
export interface ValidationRule {
  field: string;
  validator: (value: any, config?: any) => boolean;
  message: string;
}

// Config Change Event
export interface ConfigChangeEvent {
  type: 'strategy' | 'account';
  path: string;
  oldConfig: any;
  newConfig: any;
  timestamp: number;
}

// Config Watcher Options
export interface ConfigWatcherOptions {
  debounceMs?: number; // Debounce file changes
  validateOnReload?: boolean; // Validate before applying
  backupOnChange?: boolean; // Backup old config
}

// Config Validation Result
export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
  warnings: string[];
}

export interface ValidationError {
  field: string;
  value: any;
  message: string;
}

// Full System Configuration
export interface SystemConfig {
  strategy: StrategyConfig;
  accounts: any; // From AccountTypes
  system: {
    port: number;
    logLevel: string;
    cache: {
      type: 'redis' | 'disk';
      redisUrl?: string;
      diskPath?: string;
      ttlHours: number;
    };
  };
}
