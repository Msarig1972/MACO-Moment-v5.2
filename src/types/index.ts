export interface OHLCV {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface CandleData {
  symbol: string;
  timeframe: string;
  candles: OHLCV[];
  lastUpdate: number;
}

export interface ExchangeConfig {
  exchange: 'binance' | 'bybit' | 'kucoinfutures';
  apiKey: string;
  apiSecret: string;
  password?: string; // For exchanges that require it
  testnet?: boolean;
  enableWebSocket?: boolean; // Set to false for manual sniper mode (REST only)
  options?: Record<string, any>;
}

export interface RateLimitConfig {
  maxRequestsPerSecond: number;
  maxRequestsPerMinute: number;
  burstCapacity: number;
}

export interface CacheConfig {
  type: 'redis' | 'disk';
  redisUrl?: string;
  diskPath?: string;
  ttlHours: number;
  maxCandlesPerSymbol?: number; // Default: 2 × maxSlowMA + 1000 (approx 2500)
}

export type Timeframe = '3m' | '5m' | '15m' | '1h' | '4h' | '1d';

export interface OrderParams {
  symbol: string;
  type: 'limit' | 'market';
  side: 'buy' | 'sell';
  amount: number;
  price?: number;
  stopLoss?: number;
  takeProfit?: number;
  params?: Record<string, any>;
}

export interface WebSocketMessage {
  type: 'trade' | 'orderbook' | 'ticker' | 'ohlcv';
  symbol: string;
  data: any;
  timestamp: number;
}

export enum LogLevel {
  ERROR = 'error',
  WARN = 'warn',
  INFO = 'info',
  DEBUG = 'debug'
}
