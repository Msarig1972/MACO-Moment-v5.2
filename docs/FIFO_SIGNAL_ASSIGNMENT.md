# FIFO-Based Multi-Coin Signal Hunt with Exclusivity

## Overview
This document describes the implementation of the FIFO-based signal assignment system that enables soldiers to dynamically hunt across all Top N coins while maintaining strict exclusivity (max 1 soldier per coin).

## Key Changes

### 1. Soldier Deployment (No Pre-Assigned Coins)
**File:** `src/server.ts` (Lines 358-391)
- Soldiers are deployed with `symbol: null`
- Status set to `ready` (requires manual start)
- `deployedAt` timestamp tracked for FIFO ordering

```typescript
const soldier: SoldierState = {
  id: `soldier_${uuidv4()}`,
  accountId: accountId,
  symbol: null,  // No pre-assigned coin
  status: 'ready',
  deployedAt: now,
  // ...
};
```

### 2. Global Signal Generation
**File:** `src/trading/SignalHunter.ts` (Lines 133-149)
- SignalHunter emits signals for ALL Top N coins
- No filtering by soldier assignment
- Server handles exclusivity and FIFO logic

```typescript
// Emit all valid signals for FIFO processing by server
for (const signal of validSignals) {
  this.emit('signal', {
    symbol: signal.symbol,
    type: 'entry',
    price: signal.currentPrice,
    // ...
  });
}
```

### 3. FIFO Signal Assignment with Exclusivity
**File:** `src/server.ts` (Lines 1200-1285)

#### Assignment Logic:
1. **Check Exclusivity:** Reject if any soldier already active on symbol
2. **Check Cooldown:** 4-hour cooldown (bypassed for reversals)
3. **Find Idle Soldiers:** Sort by `idleSince` (FIFO order)
4. **Assign Oldest:** Give signal to longest-waiting soldier
5. **Load Champion:** Fetch pre-computed champion for that coin

```typescript
private async handleTradingSignal(signal: any): Promise<void> {
  // Step 1: Check exclusivity
  const activeSoldierOnSymbol = Array.from(this.soldiers.values())
    .find(s => s.symbol === signal.symbol && s.status === 'active');
    
  if (activeSoldierOnSymbol) {
    return; // Only 1 soldier per coin
  }
  
  // Step 2: Check cooldown
  const COOLDOWN_MS = 4 * 60 * 60 * 1000; // 4 hours
  if (!signal.isReversal && timeSinceLastTrade < COOLDOWN_MS) {
    return;
  }
  
  // Step 3: FIFO selection
  const idleSoldiers = Array.from(this.soldiers.values())
    .filter(s => s.status === 'idle')
    .sort((a, b) => {
      const aTime = a.idleSince?.getTime() || a.deployedAt?.getTime() || 0;
      const bTime = b.idleSince?.getTime() || b.deployedAt?.getTime() || 0;
      return aTime - bTime; // Oldest first
    });
    
  // Step 4: Assign to oldest idle soldier
  const soldier = idleSoldiers[0];
  soldier.symbol = signal.symbol;
  soldier.champion = this.champions.get(signal.symbol);
  // ...
}
```

### 4. Post-Exit Behavior
**File:** `src/server.ts` (Lines 1287-1323)
- On exit: Set `status = 'idle'`, track `idleSince`
- Symbol remains assigned (for potential reversals)
- Record exit time for cooldown tracking

```typescript
if (trade.type === 'exit') {
  soldier.status = 'idle';
  soldier.idleSince = new Date(); // Track for FIFO
  this.lastSignalTime.set(soldier.symbol, Date.now()); // For cooldown
  // soldier.symbol remains unchanged
}
```

### 5. Champion Storage
**File:** `src/server.ts` (Lines 114, 992-995)
- Champions stored in `Map<string, Champion>`
- Updated via TradingSystem events
- Loaded when soldier assigned to symbol

## State Management

### SoldierState Interface Updates
```typescript
interface SoldierState {
  symbol: string | null;        // Nullable - assigned dynamically
  champion: ChampionCombo | null; // Loaded on assignment
  deployedAt: Date;             // For FIFO ordering
  idleSince?: Date;             // Track idle duration
  // ...
}
```

### Tracking Maps
- `champions: Map<string, any>` - Symbol → Champion mapping
- `lastSignalTime: Map<string, number>` - Symbol → Exit timestamp
- `activeSymbols: Set<string>` - Currently subscribed symbols

## Guardrails Enforced

| Rule | Implementation | Location |
|------|---------------|----------|
| **Max 1 soldier/coin** | Exclusivity check before assignment | server.ts:1203-1211 |
| **FIFO fairness** | Sort by `idleSince` ascending | server.ts:1224-1231 |
| **4h cooldown** | Check time since last trade | server.ts:1213-1221 |
| **Reversal bypass** | Skip cooldown if `isReversal` | server.ts:1218 |
| **Manual start** | Status `ready` → `idle` on start | server.ts:412-425 |

## Testing

### Unit Tests
**File:** `src/__tests__/fifoSignalAssignment.test.ts`

Test coverage includes:
- ✅ FIFO ordering (oldest idle soldier gets signal)
- ✅ Exclusivity blocking (2nd signal on same coin rejected)
- ✅ Multi-coin assignment (different coins to different soldiers)
- ✅ Post-exit reassignment to new coin
- ✅ 4h cooldown enforcement
- ✅ Reversal bypass for cooldown
- ✅ All soldiers busy scenario
- ✅ FIFO order after multiple exits

### Running Tests
```bash
npm test -- fifoSignalAssignment
```

## Flow Diagram

```
1. SignalHunter scans Top N coins
       ↓
2. Emits signals for ALL coins
       ↓
3. Server receives signal
       ↓
4. Check exclusivity (1 per coin)
   ├─ Active → Reject
   └─ Free → Continue
       ↓
5. Check cooldown (4h)
   ├─ Cooldown & !reversal → Reject
   └─ No cooldown OR reversal → Continue
       ↓
6. Find idle soldiers (FIFO sort)
   ├─ None idle → Reject
   └─ Have idle → Continue
       ↓
7. Assign to oldest idle
   - Set symbol
   - Load champion
   - Subscribe to feed
   - Enter position
       ↓
8. On exit
   - Set idle + track time
   - Keep symbol assigned
   - Ready for next signal
```

## Benefits

1. **True Multi-Coin Hunting:** Soldiers dynamically switch between coins
2. **Fairness:** FIFO ensures equal opportunity for all soldiers
3. **Capital Efficiency:** No idle capital locked to inactive coins
4. **Flexibility:** Soldiers can chase best opportunities
5. **Simplicity:** Clear rules, predictable behavior

## Migration Notes

### From Old System
- Old: Soldiers locked to coin at deployment
- New: Soldiers hunt all Top N dynamically

### Backward Compatibility
- Existing soldiers with assigned symbols continue to work
- New deployments use dynamic assignment
- Champions indexed by symbol for lookup

## Configuration

No configuration changes required. System uses:
- `topNScan`: Number of coins to monitor (default: 5)
- Cooldown: 4 hours (hardcoded)
- FIFO: Always enabled

## Monitoring

### Key Metrics
- Idle soldier count
- Active positions per coin
- Average idle duration
- Signal rejection reasons
- Reassignment frequency

### Logs
```
🎯 Soldier sol_123 entered long position on BTC/USDT at 50000
  → FIFO: Was idle for 23 minutes
  
📡 Emitted bullish signal for ETH/USDT at 3000

🏁 Soldier sol_456 exited SOL/USDT at 102, PnL: 2.00 (2.00%)
  → Soldier is now idle and available for next signal
```
