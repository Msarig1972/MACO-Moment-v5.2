import { fork, ChildProcess } from 'child_process';
import path from 'path';
import { ConfigManager } from '../config/ConfigManager';
import { Logger } from '../utils/Logger';
import { AccountFileSchema, AccountRuntimeState, WorkerOutboundMessage, WorkerStartPayload, StrategyProfile, AccountConfigEntry } from './AccountTypes';
import fs from 'fs-extra';

export class AccountManager {
  private static instance: AccountManager;
  private logger = Logger.getInstance();
  private config = ConfigManager.getInstance();

  private workers: Map<string, ChildProcess> = new Map();
  private states: Map<string, AccountRuntimeState> = new Map();
  private profiles: Record<string, StrategyProfile> = {};

  private constructor() {}

  public static getInstance(): AccountManager {
    if (!AccountManager.instance) AccountManager.instance = new AccountManager();
    return AccountManager.instance;
  }

  /**
   * Load accountConfig.json and start workers per account
   */
  public async startAll(configPath?: string): Promise<void> {
    const accountConfig = await this.loadAccountFile(configPath);

    // Load profiles
    this.profiles = accountConfig.profiles || {};

    // Start each account as an isolated process
    for (const acc of accountConfig.accounts) {
      await this.startAccount(acc);
    }
  }

  public async stopAll(): Promise<void> {
    const ids = Array.from(this.workers.keys());
    await Promise.all(ids.map((id) => this.stopAccount(id)));
  }

  public async restartAccount(accountId: string, configPath?: string): Promise<void> {
    await this.stopAccount(accountId);
    const accountConfig = await this.loadAccountFile(configPath);
    const acc = accountConfig.accounts.find(a => a.AccountID === accountId);
    if (!acc) throw new Error(`Account ${accountId} not found in config`);
    await this.startAccount(acc);
  }

  public async startAccount(acc: AccountConfigEntry): Promise<void> {
    if (this.workers.has(acc.AccountID)) {
      this.logger.warn(`Account ${acc.AccountID} already running`);
      return;
    }

    const profile = this.profiles[acc.RiskProfileLink];
    if (!profile) throw new Error(`Profile ${acc.RiskProfileLink} not found for account ${acc.AccountID}`);

    // Build ExchangeConfig for worker
    const exchangeConfig = {
      exchange: acc.Exchange,
      apiKey: acc.APIKey,
      apiSecret: acc.APISecret,
      password: acc.Password,
      testnet: process.env.USE_TESTNET === 'true',
      options: { defaultType: 'future' }
    } as const;

    const cacheConfig = this.config.getCacheConfig();

    // Spawn worker process
    // Resolve worker path: use TS in tests, JS in production
    const useTsWorker = process.env.TS_WORKER === 'true' || process.env.JEST_WORKER === 'true';
    const workerTsPath = path.resolve(process.cwd(), 'src', 'accounts', 'account.worker.ts');
    const workerJsPath = path.resolve(process.cwd(), 'dist', 'accounts', 'account.worker.js');
    const workerPath = useTsWorker ? workerTsPath : workerJsPath;

    const env = {
      ...process.env,
      // Ensure hard isolation
      ACCOUNT_ID: acc.AccountID,
      LOG_LEVEL: process.env.LOG_LEVEL || 'info',
      DRY_RUN: process.env.DRY_RUN || 'true', // default dry run to avoid live calls in dev/tests
    };

    const child = fork(workerPath, [], {
      env,
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
      execArgv: useTsWorker ? ['-r', 'ts-node/register/transpile-only'] : []
    });

    // Initialize runtime state
    this.states.set(acc.AccountID, {
      accountId: acc.AccountID,
      pid: child.pid,
      status: 'starting',
      soldiers: profile.Soldiers,
      uSample: profile.InitialCapitalU,
      startedAt: Date.now(),
      lastUpdate: Date.now()
    });

    // Wire events
    child.on('message', (msg: WorkerOutboundMessage) => {
      if (msg.type === 'started') {
        const st = this.states.get(acc.AccountID);
        if (st) {
          st.status = 'running';
          st.pid = msg.payload.pid;
          st.lastUpdate = Date.now();
        }
      } else if (msg.type === 'status') {
        this.states.set(acc.AccountID, msg.payload);
      } else if (msg.type === 'tradeUpdate') {
        const st = this.states.get(acc.AccountID);
        if (st) {
          st.uSample = msg.payload.uSample;
          st.lastUpdate = Date.now();
        }
      } else if (msg.type === 'error') {
        const st = this.states.get(acc.AccountID);
        if (st) {
          st.status = 'error';
          st.error = msg.payload.error;
          st.lastUpdate = Date.now();
        }
      } else if (msg.type === 'stopped') {
        const st = this.states.get(acc.AccountID);
        if (st) {
          st.status = 'stopped';
          st.lastUpdate = Date.now();
        }
      }
    });

    child.on('exit', (code) => {
      const st = this.states.get(acc.AccountID);
      if (st) {
        st.status = 'stopped';
        st.lastUpdate = Date.now();
      }
      this.workers.delete(acc.AccountID);
      this.logger.warn(`Worker for ${acc.AccountID} exited with code ${code}`);
    });

    // Send start payload
    const payload: WorkerStartPayload = {
      accountId: acc.AccountID,
      exchangeConfig: exchangeConfig as any,
      strategyProfile: profile,
      cacheConfig
    };

    child.send({ type: 'start', payload });
    this.workers.set(acc.AccountID, child);
  }

  public async stopAccount(accountId: string): Promise<void> {
    const child = this.workers.get(accountId);
    if (!child) return;

    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => resolve(), 3000);
      child.once('exit', () => {
        clearTimeout(timeout);
        resolve();
      });
      child.send({ type: 'shutdown' });
    });

    this.workers.delete(accountId);
  }

  public async simulateTrade(accountId: string, deltaU: number): Promise<void> {
    const child = this.workers.get(accountId);
    if (!child) throw new Error(`Account ${accountId} not running`);
    child.send({ type: 'simulateTrade', payload: { deltaU } });
  }

  public getState(accountId: string): AccountRuntimeState | undefined {
    return this.states.get(accountId);
  }

  public getAllStates(): AccountRuntimeState[] {
    return Array.from(this.states.values());
  }

  private async loadAccountFile(configPath?: string): Promise<AccountFileSchema> {
    const p = configPath || await this.resolveConfigPath('accountConfig');
    if (!await fs.pathExists(p)) {
      throw new Error(`Account config not found at ${p}. Expected ./config/accountConfig.json`);
    }

    const raw = await fs.readJson(p);

    // Accept either top-level array or { accounts, profiles }
    let accountsInput: any[] = [];
    let profilesInput: Record<string, StrategyProfile> | undefined;

    if (Array.isArray(raw)) {
      accountsInput = raw;
    } else if (raw && Array.isArray(raw.accounts)) {
      accountsInput = raw.accounts;
      profilesInput = raw.profiles;
    } else {
      throw new Error('Invalid account config: expected an array or an object with {accounts, profiles}')
    }

    // Normalize account fields (support lowercase keys)
    const accounts = accountsInput.map((a) => {
      const AccountID = a.AccountID ?? a.accountID ?? a.accountId ?? a.id;
      const Exchange = (a.Exchange ?? a.exchange)?.toLowerCase();
      const APIKey = a.APIKey ?? a.apiKey;
      const APISecret = a.APISecret ?? a.apiSecret;
      const Password = a.Password ?? a.password;
      const SubAccount = a.SubAccount ?? a.subAccount;
      const RiskProfileLink = a.RiskProfileLink ?? a.riskProfileLink ?? 'default';

      if (!AccountID || !Exchange || !APIKey || !APISecret) {
        throw new Error(`Invalid account entry: missing required fields (accountID, exchange, apiKey, apiSecret). Entry: ${JSON.stringify(a)}`);
      }

      return {
        AccountID,
        Exchange,
        APIKey,
        APISecret,
        Password,
        SubAccount,
        RiskProfileLink,
      } as AccountConfigEntry;
    });

    // Build profiles: use provided or synthesize from strategy config (v5.2)
    const profiles: Record<string, StrategyProfile> = { ...(profilesInput || {}) };
    const neededProfiles = new Set(accounts.map(a => a.RiskProfileLink));

    for (const name of neededProfiles) {
      if (!profiles[name]) {
        profiles[name] = await this.loadDefaultStrategyProfile(name);
      }
    }

    return { accounts, profiles } as AccountFileSchema;
  }

  /**
   * Resolve config path, supporting accidental .json.json filenames with a warning
   */
  private async resolveConfigPath(baseName: string): Promise<string> {
    const expected = path.join(process.cwd(), 'config', `${baseName}.json`);
    if (await fs.pathExists(expected)) return expected;
    const alt = path.join(process.cwd(), 'config', `${baseName}.json.json`);
    if (await fs.pathExists(alt)) {
      this.logger.warn(`Found ${baseName}.json.json. Please rename to ${baseName}.json`);
      return alt;
    }
    return expected;
  }

  /**
   * Load v5.2 strategy config and synthesize a default StrategyProfile
   */
  private async loadDefaultStrategyProfile(name: string = 'default'): Promise<StrategyProfile> {
    try {
      const p = await this.resolveConfigPath('strategyConfig');
      if (!await fs.pathExists(p)) {
        // Sensible defaults
        return {
          Name: name,
          Soldiers: 3,
          InitialCapitalU: 10,
          GoalTarget: 100,
          ReinvestPercent: 100,
          Leverage: 6,
          Direction: 'both',
        };
      }

      const sc = await fs.readJson(p);
      const soldiers = sc.soldiers || {};
      const risk = sc.riskControls || {};

      return {
        Name: name,
        Soldiers: Number(soldiers.count ?? 3),
        InitialCapitalU: Number(soldiers.initialCapitalU ?? 10),
        GoalTarget: Number(soldiers.goalTarget ?? 100),
        ReinvestPercent: Number(soldiers.reinvestPercent ?? 100),
        Leverage: Number(risk.leverage ?? 6),
        Direction: (risk.direction ?? 'both'),
      } as StrategyProfile;
    } catch (e) {
      this.logger.error('Failed to load strategy config for default profile, using safe defaults', e as Error);
      return {
        Name: name,
        Soldiers: 3,
        InitialCapitalU: 10,
        GoalTarget: 100,
        ReinvestPercent: 100,
        Leverage: 6,
        Direction: 'both',
      };
    }
  }
}

export default AccountManager;
