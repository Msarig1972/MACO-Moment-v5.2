import { ExchangeConfig } from "../types";

export interface AccountConfigEntry {
  AccountID: string;
  Exchange: 'binance' | 'bybit' | 'kucoinfutures';
  APIKey: string;
  APISecret: string;
  Password?: string;
  SubAccount?: string;
  RiskProfileLink: string; // Links to profiles[RiskProfileLink]
}

export interface AccountProfiles {
  [profileName: string]: StrategyProfile;
}

export interface StrategyProfile {
  Name: string;
  Soldiers: number;
  InitialCapitalU: number; // starting $U per Soldier
  GoalTarget: number;
  ReinvestPercent: number; // 0..100
  Leverage: number; // used for position sizing
  Direction: 'long' | 'short' | 'both';
}

export interface AccountFileSchema {
  accounts: AccountConfigEntry[];
  profiles: AccountProfiles;
}

export type AccountStatus = 'starting' | 'running' | 'stopped' | 'error';

export interface AccountRuntimeState {
  accountId: string;
  pid?: number;
  status: AccountStatus;
  startedAt?: number;
  lastUpdate?: number;
  error?: string;
  // Minimal stats for isolation tests
  soldiers: number;
  uSample: number; // a sample soldier U maintained in worker to prove isolation
}

export interface WorkerStartPayload {
  accountId: string;
  exchangeConfig: ExchangeConfig;
  strategyProfile: StrategyProfile;
  cacheConfig: {
    type: 'redis' | 'disk';
    redisUrl?: string;
    diskPath?: string;
    ttlHours: number;
  };
}

export type WorkerInboundMessage =
  | { type: 'start'; payload: WorkerStartPayload }
  | { type: 'simulateTrade'; payload: { deltaU: number } }
  | { type: 'status' }
  | { type: 'shutdown' };

export type WorkerOutboundMessage =
  | { type: 'started'; payload: { accountId: string; pid: number } }
  | { type: 'status'; payload: AccountRuntimeState }
  | { type: 'tradeUpdate'; payload: { accountId: string; uSample: number } }
  | { type: 'error'; payload: { accountId: string; error: string } }
  | { type: 'stopped'; payload: { accountId: string } };
