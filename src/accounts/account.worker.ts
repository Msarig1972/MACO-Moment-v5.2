import { parentPort } from 'worker_threads';
import { CandleCache } from '../CandleCache';
import { ExchangeManager } from '../ExchangeManager';
import { RateLimiter } from '../RateLimiter';
import { Logger } from '../utils/Logger';
import { WorkerInboundMessage, WorkerOutboundMessage, WorkerStartPayload, AccountRuntimeState } from './AccountTypes';

// Note: worker is spawned via child_process.fork, so we use process.on('message')
const logger = Logger.getInstance();

let started = false;
let accountId = '';
let uSample = 0; // sample capital for isolation tests
let soldiers = 0;
let candleCache: CandleCache | null = null;
let rateLimiter: RateLimiter | null = null;
let exchangeManager: ExchangeManager | null = null;
let statusTimer: NodeJS.Timeout | null = null;

const DRY_RUN = (process.env.DRY_RUN || 'true') === 'true';

function post(message: WorkerOutboundMessage) {
  if (process.send) process.send(message);
}

async function handleStart(payload: WorkerStartPayload) {
  try {
    accountId = payload.accountId;
    uSample = payload.strategyProfile.InitialCapitalU;
    soldiers = payload.strategyProfile.Soldiers;

    // Init cache
    candleCache = new CandleCache({
      ...payload.cacheConfig,
      // Optional: namespace disk cache per account to avoid collisions
      diskPath: payload.cacheConfig.diskPath
        ? `${payload.cacheConfig.diskPath}/${accountId}`
        : undefined,
    });
    await candleCache.initialize();

    // Init per-account rate limiter
    rateLimiter = new RateLimiter();
    rateLimiter.initializeApiKey(payload.exchangeConfig.apiKey, payload.exchangeConfig.exchange);

    // Init exchange manager only if not in DRY_RUN
    if (!DRY_RUN) {
      exchangeManager = new ExchangeManager(payload.exchangeConfig as any, rateLimiter, candleCache);
      await exchangeManager.initialize();
    } else {
      logger.info(`[${accountId}] DRY_RUN enabled: skipping ExchangeManager.initialize()`);
    }

    started = true;
    post({ type: 'started', payload: { accountId, pid: process.pid } });

    // Periodic status heartbeat
    statusTimer = setInterval(() => {
      const state: AccountRuntimeState = {
        accountId,
        pid: process.pid,
        status: 'running',
        startedAt: Date.now(),
        lastUpdate: Date.now(),
        soldiers,
        uSample
      };
      post({ type: 'status', payload: state });
    }, 2000);
  } catch (err: any) {
    post({ type: 'error', payload: { accountId, error: err?.message || String(err) } });
  }
}

async function handleShutdown() {
  try {
    if (statusTimer) clearInterval(statusTimer);
    if (exchangeManager) await exchangeManager.close();
    if (candleCache) await candleCache.close();
    post({ type: 'stopped', payload: { accountId } });
    process.exit(0);
  } catch (err) {
    process.exit(1);
  }
}

function handleSimulateTrade(deltaU: number) {
  // Only mutate this worker's uSample
  uSample += deltaU;
  post({ type: 'tradeUpdate', payload: { accountId, uSample } });
}

process.on('message', async (msg: WorkerInboundMessage) => {
  if (msg.type === 'start') {
    await handleStart(msg.payload);
  } else if (msg.type === 'shutdown') {
    await handleShutdown();
  } else if (msg.type === 'simulateTrade') {
    handleSimulateTrade(msg.payload.deltaU);
  } else if (msg.type === 'status') {
    const state: AccountRuntimeState = {
      accountId,
      pid: process.pid,
      status: started ? 'running' : 'starting',
      startedAt: Date.now(),
      lastUpdate: Date.now(),
      soldiers,
      uSample
    };
    post({ type: 'status', payload: state });
  }
});
