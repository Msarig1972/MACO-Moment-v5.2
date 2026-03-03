import { describe, it, expect, beforeEach } from '@jest/globals';

/**
 * Unit Tests for FIFO-based Signal Assignment with Exclusivity
 */

interface MockSoldier {
  id: string;
  symbol: string | null;
  status: 'ready' | 'idle' | 'active' | 'paused' | 'stopped';
  deployedAt: Date;
  idleSince?: Date;
  capitalU: number;
}

interface MockSignal {
  symbol: string;
  price: number;
  direction: 'long' | 'short';
  isReversal: boolean;
}

class FIFOSignalAssigner {
  private soldiers: Map<string, MockSoldier> = new Map();
  private lastSignalTime: Map<string, number> = new Map();
  private readonly COOLDOWN_MS = 4 * 60 * 60 * 1000; // 4 hours

  addSoldier(soldier: MockSoldier) {
    this.soldiers.set(soldier.id, soldier);
  }

  assignSignal(signal: MockSignal): MockSoldier | null {
    // Step 1: Check exclusivity - is any soldier already active on this symbol?
    const activeSoldierOnSymbol = Array.from(this.soldiers.values()).find(s => 
      s.symbol === signal.symbol && s.status === 'active'
    );
    
    if (activeSoldierOnSymbol) {
      return null; // Exclusivity: only 1 soldier per coin
    }
    
    // Step 2: Check cooldown (unless it's a reversal signal)
    const lastTradeTime = this.lastSignalTime.get(signal.symbol) || 0;
    const timeSinceLastTrade = Date.now() - lastTradeTime;
    
    if (!signal.isReversal && timeSinceLastTrade < this.COOLDOWN_MS) {
      return null; // Cooldown active
    }
    
    // Step 3: Find idle soldiers, sorted by FIFO (oldest idle first)
    const idleSoldiers = Array.from(this.soldiers.values())
      .filter(s => s.status === 'idle')
      .sort((a, b) => {
        // Sort by idleSince (oldest first) or deployedAt if idleSince not set
        const aTime = a.idleSince?.getTime() || a.deployedAt?.getTime() || 0;
        const bTime = b.idleSince?.getTime() || b.deployedAt?.getTime() || 0;
        return aTime - bTime; // Ascending order (oldest first)
      });
    
    if (idleSoldiers.length === 0) {
      return null; // No idle soldiers available
    }
    
    // Step 4: Assign the oldest idle soldier to this signal
    const soldier = idleSoldiers[0];
    soldier.symbol = signal.symbol;
    soldier.status = 'active';
    soldier.idleSince = undefined;
    
    return soldier;
  }

  exitSoldier(soldierId: string): void {
    const soldier = this.soldiers.get(soldierId);
    if (soldier && soldier.status === 'active') {
      soldier.status = 'idle';
      soldier.idleSince = new Date();
      
      // Record exit time for cooldown tracking
      if (soldier.symbol) {
        this.lastSignalTime.set(soldier.symbol, Date.now());
      }
    }
  }

  getSoldiers(): MockSoldier[] {
    return Array.from(this.soldiers.values());
  }
}

describe('FIFO Signal Assignment with Exclusivity', () => {
  let assigner: FIFOSignalAssigner;
  let soldiers: MockSoldier[];

  beforeEach(() => {
    assigner = new FIFOSignalAssigner();
    
    // Create 5 test soldiers with different deployment times
    const baseTime = Date.now();
    soldiers = [];
    for (let i = 0; i < 5; i++) {
      const soldier: MockSoldier = {
        id: `soldier_${i}`,
        symbol: null,
        status: 'idle',
        deployedAt: new Date(baseTime - (5 - i) * 60000), // Older soldiers have lower IDs
        idleSince: new Date(baseTime - (5 - i) * 60000),
        capitalU: 100
      };
      soldiers.push(soldier);
      assigner.addSoldier(soldier);
    }
  });

  it('should assign signal to oldest idle soldier (FIFO)', () => {
    const signal: MockSignal = {
      symbol: 'BTC/USDT',
      price: 50000,
      direction: 'long',
      isReversal: false
    };

    const assigned = assigner.assignSignal(signal);
    
    expect(assigned).toBeDefined();
    expect(assigned?.id).toBe('soldier_0'); // Oldest soldier
    expect(assigned?.symbol).toBe('BTC/USDT');
    expect(assigned?.status).toBe('active');
  });

  it('should block second signal on same coin (exclusivity)', () => {
    const signal1: MockSignal = {
      symbol: 'BTC/USDT',
      price: 50000,
      direction: 'long',
      isReversal: false
    };

    const signal2: MockSignal = {
      symbol: 'BTC/USDT',
      price: 51000,
      direction: 'long',
      isReversal: false
    };

    // First signal succeeds
    const assigned1 = assigner.assignSignal(signal1);
    expect(assigned1?.id).toBe('soldier_0');

    // Second signal on same coin should be blocked
    const assigned2 = assigner.assignSignal(signal2);
    expect(assigned2).toBeNull();
  });

  it('should allow different coins to be assigned to different soldiers', () => {
    const signalBTC: MockSignal = {
      symbol: 'BTC/USDT',
      price: 50000,
      direction: 'long',
      isReversal: false
    };

    const signalETH: MockSignal = {
      symbol: 'ETH/USDT',
      price: 3000,
      direction: 'long',
      isReversal: false
    };

    // Assign BTC to oldest soldier
    const assignedBTC = assigner.assignSignal(signalBTC);
    expect(assignedBTC?.id).toBe('soldier_0');

    // Assign ETH to next oldest soldier
    const assignedETH = assigner.assignSignal(signalETH);
    expect(assignedETH?.id).toBe('soldier_1');
  });

  it('should reassign soldier to new coin after exit', () => {
    const signalBTC: MockSignal = {
      symbol: 'BTC/USDT',
      price: 50000,
      direction: 'long',
      isReversal: false
    };

    // Assign and activate soldier_0
    const assigned1 = assigner.assignSignal(signalBTC);
    expect(assigned1?.id).toBe('soldier_0');
    expect(assigned1?.status).toBe('active');

    // Exit the position
    assigner.exitSoldier('soldier_0');
    const soldierAfterExit = assigner.getSoldiers().find(s => s.id === 'soldier_0');
    expect(soldierAfterExit?.status).toBe('idle');
    expect(soldierAfterExit?.symbol).toBe('BTC/USDT'); // Symbol retained

    // Wait to bypass cooldown
    const signalETH: MockSignal = {
      symbol: 'ETH/USDT',
      price: 3000,
      direction: 'long',
      isReversal: false
    };

    // Should be able to assign new coin to same soldier
    const assigned2 = assigner.assignSignal(signalETH);
    expect(assigned2?.id).toBe('soldier_0'); // Same soldier
    expect(assigned2?.symbol).toBe('ETH/USDT'); // New coin
  });

  it('should respect 4h cooldown for non-reversal trades', () => {
    const signal1: MockSignal = {
      symbol: 'BTC/USDT',
      price: 50000,
      direction: 'long',
      isReversal: false
    };

    // First trade
    const assigned1 = assigner.assignSignal(signal1);
    expect(assigned1?.id).toBe('soldier_0');

    // Exit position
    assigner.exitSoldier('soldier_0');

    // Immediate new signal on same coin (non-reversal)
    const signal2: MockSignal = {
      symbol: 'BTC/USDT',
      price: 51000,
      direction: 'long',
      isReversal: false
    };

    // Should be blocked by cooldown
    const assigned2 = assigner.assignSignal(signal2);
    expect(assigned2).toBeNull();
  });

  it('should bypass cooldown for reversal signals', () => {
    const signal1: MockSignal = {
      symbol: 'BTC/USDT',
      price: 50000,
      direction: 'long',
      isReversal: false
    };

    // First trade
    const assigned1 = assigner.assignSignal(signal1);
    expect(assigned1?.id).toBe('soldier_0');

    // Exit position
    assigner.exitSoldier('soldier_0');

    // Immediate reversal signal on same coin
    const signal2: MockSignal = {
      symbol: 'BTC/USDT',
      price: 49000,
      direction: 'short',
      isReversal: true // Reversal bypasses cooldown
    };

    // Should be allowed despite cooldown
    const assigned2 = assigner.assignSignal(signal2);
    expect(assigned2).toBeDefined();
    expect(assigned2?.id).toBe('soldier_0'); // Same soldier can reverse
    expect(assigned2?.symbol).toBe('BTC/USDT');
  });

  it('should handle all soldiers busy scenario', () => {
    // Activate all soldiers
    const coins = ['BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'DOGE/USDT', 'ADA/USDT'];
    
    coins.forEach((coin, i) => {
      const signal: MockSignal = {
        symbol: coin,
        price: 1000 + i,
        direction: 'long',
        isReversal: false
      };
      const assigned = assigner.assignSignal(signal);
      expect(assigned?.id).toBe(`soldier_${i}`);
    });

    // Try to assign one more signal
    const extraSignal: MockSignal = {
      symbol: 'XRP/USDT',
      price: 1.5,
      direction: 'long',
      isReversal: false
    };

    const assigned = assigner.assignSignal(extraSignal);
    expect(assigned).toBeNull(); // No idle soldiers available
  });

  it('should maintain FIFO order after multiple exits', () => {
    // Assign 3 soldiers
    const signals = [
      { symbol: 'BTC/USDT', price: 50000 },
      { symbol: 'ETH/USDT', price: 3000 },
      { symbol: 'SOL/USDT', price: 100 }
    ];

    signals.forEach((s, i) => {
      const signal: MockSignal = {
        symbol: s.symbol,
        price: s.price,
        direction: 'long',
        isReversal: false
      };
      const assigned = assigner.assignSignal(signal);
      expect(assigned?.id).toBe(`soldier_${i}`);
    });

    // Exit soldier_1 first, then soldier_2
    setTimeout(() => assigner.exitSoldier('soldier_1'), 100);
    setTimeout(() => assigner.exitSoldier('soldier_2'), 200);

    // Wait for exits to complete
    setTimeout(() => {
      // New signal should go to soldier_1 (exited first)
      const newSignal: MockSignal = {
        symbol: 'DOGE/USDT',
        price: 0.1,
        direction: 'long',
        isReversal: false
      };
      
      const assigned = assigner.assignSignal(newSignal);
      expect(assigned?.id).toBe('soldier_1'); // First to exit gets next signal
    }, 300);
  });

  it('should not assign signals to non-idle soldiers', () => {
    // Set some soldiers to different states
    soldiers[0].status = 'active';
    soldiers[1].status = 'paused';
    soldiers[2].status = 'stopped';
    soldiers[3].status = 'ready';
    // Only soldiers[4] remains 'idle'

    const signal: MockSignal = {
      symbol: 'BTC/USDT',
      price: 50000,
      direction: 'long',
      isReversal: false
    };

    const assigned = assigner.assignSignal(signal);
    expect(assigned?.id).toBe('soldier_4'); // Only idle soldier
  });
});

// Export for use in production code
export { FIFOSignalAssigner };
