export type PHExecutionSkipReason =
  | 'BLOCK_NO_FREE_RUNNER'
  | 'GAP_TOO_LARGE'
  | 'INVALIDATED'
  | 'POSITION_ALREADY_OPEN'
  | 'NO_SIGNAL';

export interface PHExecutionOutcome {
  taken: boolean;
  queued: boolean;
  skipReason?: PHExecutionSkipReason;
  runnerId?: string | null;
  queueDepth: number;
}

interface QueueTicket {
  soldierId: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  signalPrice: number;
  checkpointTs: number;
  signalStrength: number;
  createdTs: number;
  lastSeenTs: number;
  lastPrice: number;
  gapPct: number;
}

interface PHRunnerPoolConfig {
  runnerCount: number;
  maxGapPct: number;
}

export class PHRunnerPool {
  private static instance: PHRunnerPool | null = null;

  private readonly runnerCount: number;
  private readonly maxGapPct: number;

  private readonly soldierAssignments = new Map<string, string>();
  private readonly runnerAssignments = new Map<string, string>();
  private readonly queue = new Map<string, QueueTicket>();

  private constructor(config: PHRunnerPoolConfig) {
    this.runnerCount = Math.max(1, Math.floor(config.runnerCount));
    this.maxGapPct = Math.max(0.1, config.maxGapPct);
  }

  public static getInstance(config: PHRunnerPoolConfig): PHRunnerPool {
    if (!PHRunnerPool.instance) {
      PHRunnerPool.instance = new PHRunnerPool(config);
    }
    return PHRunnerPool.instance;
  }

  public reset(): void {
    this.soldierAssignments.clear();
    this.runnerAssignments.clear();
    this.queue.clear();
  }

  public ensureRunnerForOpenPosition(soldierId: string): string | null {
    const existing = this.soldierAssignments.get(soldierId);
    if (existing) {
      return existing;
    }

    const freeRunner = this.findFreeRunner();
    if (!freeRunner) {
      return null;
    }

    this.assignRunner(soldierId, freeRunner);
    return freeRunner;
  }

  public releaseRunner(soldierId: string): void {
    const runnerId = this.soldierAssignments.get(soldierId);
    if (!runnerId) {
      return;
    }

    this.soldierAssignments.delete(soldierId);
    this.runnerAssignments.delete(runnerId);
  }

  public cancelQueuedTicket(soldierId: string): void {
    this.queue.delete(soldierId);
  }

  public getQueueDepth(): number {
    return this.queue.size;
  }

  public requestEntry(params: {
    soldierId: string;
    symbol: string;
    side: 'LONG' | 'SHORT';
    checkpointTs: number;
    signalPrice: number;
    currentPrice: number;
    signalStrength: number;
  }): PHExecutionOutcome {
    const existingRunner = this.soldierAssignments.get(params.soldierId);
    if (existingRunner) {
      return {
        taken: true,
        queued: false,
        runnerId: existingRunner,
        queueDepth: this.queue.size
      };
    }

    const gapPct = this.computeGapPct(params.signalPrice, params.currentPrice);
    if (gapPct > this.maxGapPct) {
      this.queue.delete(params.soldierId);
      return {
        taken: false,
        queued: false,
        skipReason: 'GAP_TOO_LARGE',
        queueDepth: this.queue.size
      };
    }

    this.queue.set(params.soldierId, {
      soldierId: params.soldierId,
      symbol: params.symbol,
      side: params.side,
      signalPrice: params.signalPrice,
      checkpointTs: params.checkpointTs,
      signalStrength: params.signalStrength,
      createdTs: this.queue.get(params.soldierId)?.createdTs ?? Date.now(),
      lastSeenTs: Date.now(),
      lastPrice: params.currentPrice,
      gapPct
    });

    const freeRunner = this.findFreeRunner();
    if (!freeRunner) {
      return {
        taken: false,
        queued: true,
        skipReason: 'BLOCK_NO_FREE_RUNNER',
        queueDepth: this.queue.size
      };
    }

    const bestTicket = this.pickBestTicket();
    if (!bestTicket || bestTicket.soldierId !== params.soldierId) {
      return {
        taken: false,
        queued: true,
        skipReason: 'BLOCK_NO_FREE_RUNNER',
        queueDepth: this.queue.size
      };
    }

    this.assignRunner(params.soldierId, freeRunner);
    this.queue.delete(params.soldierId);
    return {
      taken: true,
      queued: false,
      runnerId: freeRunner,
      queueDepth: this.queue.size
    };
  }

  private assignRunner(soldierId: string, runnerId: string): void {
    this.soldierAssignments.set(soldierId, runnerId);
    this.runnerAssignments.set(runnerId, soldierId);
  }

  private findFreeRunner(): string | null {
    for (let i = 1; i <= this.runnerCount; i++) {
      const runnerId = `RUNNER_${i}`;
      if (!this.runnerAssignments.has(runnerId)) {
        return runnerId;
      }
    }
    return null;
  }

  private pickBestTicket(): QueueTicket | null {
    const validTickets = Array.from(this.queue.values())
      .filter((ticket) => ticket.gapPct <= this.maxGapPct)
      .sort((a, b) => {
        if (a.gapPct !== b.gapPct) {
          return a.gapPct - b.gapPct;
        }
        if (a.signalStrength !== b.signalStrength) {
          return b.signalStrength - a.signalStrength;
        }
        return a.createdTs - b.createdTs;
      });

    return validTickets[0] || null;
  }

  private computeGapPct(signalPrice: number, currentPrice: number): number {
    const signal = Number(signalPrice);
    const current = Number(currentPrice);
    if (!Number.isFinite(signal) || !Number.isFinite(current) || signal <= 0) {
      return Number.POSITIVE_INFINITY;
    }
    return Math.abs(current - signal) / signal * 100;
  }
}

