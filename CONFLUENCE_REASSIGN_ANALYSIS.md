# COMPREHENSIVE CONFLUENCE REASSIGN SYSTEM ANALYSIS
**Date:** Feb 9, 2026  
**Scope:** Full reassign pipeline, cross-module integration, issues, recommendations

---

## EXECUTIVE SUMMARY

| Aspect | Status | Confidence |
|--------|--------|------------|
| API & Trigger | ✅ CORRECT | 98% |
| Active Trade Management | ✅ CORRECT | 97% |
| Coin Transition & Data Isolation | ✅ CORRECT | 98% |
| Trend Start Guard | ✅ CORRECT | 98% |
| Live/Paper Order Management | ✅ CORRECT | 96% |
| Error Handling | ✅ CORRECT | 95% |
| **Backtest Engine Consistency** | ⚠️ **CRITICAL ISSUE** | **40%** |
| **Parameter Consistency** | ⚠️ **CRITICAL ISSUE** | **50%** |
| **Fee/Slippage Handling** | ⚠️ **ISSUE** | **60%** |

**Overall Reassign System Confidence: 72%**

### CRITICAL FINDING
> **The reassign function uses the OLD `ConfluenceBacktestEngine` (non-LAF) while Manual BT and ReBackTest both use `ConfluenceBacktestEngineLAF`.** This creates fundamental methodology divergence — the reassign optimization produces results that are NOT comparable to Manual BT or ReBackTest results. This is the single biggest inconsistency in the entire system.

---

## 1. REASSIGN TRIGGER & INITIATION

### API Endpoint
```
POST /api/soldiers/confluence/:id/reassign
```
**Location:** `index.ts:2945`

### Request Parameters
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `newSymbol` | string | *required* | Target coin (e.g., `ETHUSDT`) |
| `reassignMode` | `'wait_exit'` \| `'force_close'` | `'wait_exit'` | How to handle open positions |
| `retestMode` | `'none'` \| `'quick'` \| `'full'` | `'none'` | Backtest depth for new coin |

### Validation
1. `newSymbol` required (string, non-empty) — returns 400 if missing
2. `reassignMode` must be `wait_exit` or `force_close` — returns 400 if invalid
3. `retestMode` must be `none`, `quick`, or `full` — returns 400 if invalid
4. Soldier must exist — returns 404
5. Soldier must be `strategyType === 'confluence'` — returns 400
6. `newSymbol` must differ from current symbol — returns 400
7. **Market validation:** Checks Binance futures markets for symbol support (soft-fail: logs warning if check fails)

### Initiation Flow
```
API Request
  → Validate params
  → Normalize symbol (trim + uppercase)
  → Market validation (optional, soft-fail)
  → Create PendingConfluenceReassign object
  → Set initial stage based on position:
      - If position open + wait_exit → stage: WAITING_EXIT
      - If position open + force_close → stage: FORCE_CLOSING
      - If position flat → stage: BACKTESTING
  → Set reassignStatusText on confluenceState
  → Save to DB
  → Update in-memory SoldierMonitor copy
  → Return success response
```

### Concurrency Protection
- `reassigningSet: Set<string>` prevents concurrent reassign processing per soldier (`SoldierMonitor.ts:531`)
- Checked at `startConfluenceReassignBacktestAndApply()` entry (line 798)

---

## 2. ACTIVE TRADE MANAGEMENT

### Stage: `WAITING_EXIT` (reassignMode = 'wait_exit')
**Location:** `SoldierMonitor.ts:5960-5982`

- **Behavior:** Soldier continues normal trading on OLD coin
- Normal Confluence exit signals (HA reversal, MACD decline, SL/TP) still processed
- When position becomes flat naturally → transitions to `BACKTESTING` stage
- **24-hour timeout:** If position not closed within 24h (`closeTimeoutAt`), stage transitions to `FAILED`
- **No forced exit** — waits for organic signal

### Stage: `FORCE_CLOSING` (reassignMode = 'force_close')
**Location:** `SoldierMonitor.ts:5984-6027`

- **Behavior:** Immediately exits current position at market
- Creates signal log entry with reason `REASSIGN_FORCE_CLOSE`
- Calls `executeConfluenceExit(soldier, currentPrice, 'REASSIGN_FORCE_CLOSE')`
- **For live mode:** Places real Binance market exit order, cancels SL/TP orders
- **For paper mode:** Simulates exit with slippage
- After flat → transitions to `BACKTESTING` stage

### Protective Order Handling During Exit
- `executeConfluenceExit()` cancels pending SL and TP orders before exit
- SL retry state cleaned up
- Both live and paper modes handled correctly

---

## 3. COIN TRANSITION PROCESS

### Symbol Switch
**Location:** `startConfluenceReassignBacktestAndApply()` at line 876-888

After backtest completes and settings are applied:
```typescript
soldier.symbol = p.newSymbol;                    // Switch to new coin
state.tf1h = null;                               // Clear 1h indicator state
state.tf4h = null;                               // Clear 4h indicator state  
state.tf1d = null;                               // Clear 1d indicator state
state.lastCheckTimestamp = null;                  // Reset check timestamp
soldier.lastProcessedCandleTimestamp = null;      // Reset candle tracking

state.hasSeenFirstReversal = false;              // Activate Trend Start Guard
state.guardActivatedAt = Date.now();             // Start 48h auto-unlock timer
state.lastTrackedSymbol = p.newSymbol;           // Track new symbol
state.prevHAColors = undefined;                  // Clear reversal detection state
state.prevMACDDirections = undefined;            // Clear MACD direction tracking
```

### Data Isolation ✅
- **Indicator state:** Completely cleared (tf1h/tf4h/tf1d = null)
- **Candle timestamps:** Reset to null (forces fresh fetch)
- **Trade log:** Preserved (old coin trades remain in `soldier.tradeLog` with their symbol)
- **Signal log:** Preserved (rolling buffer, old entries have old symbol)
- **Equity:** Preserved (continuous P&L tracking across coins)
- **Capital:** Preserved (no reset)

### What IS NOT Reset
- `soldier.tradeLog` — historical trades preserved ✅ (correct behavior)
- `soldier.signalLog` — historical signals preserved ✅
- `soldier.equity` — equity continuity preserved ✅
- `soldier.totalTrades` / `soldier.winningTrades` — cumulative counters ✅

---

## 4. STRATEGY RE-OPTIMIZATION

### ⚠️ CRITICAL ISSUE: Wrong Backtest Engine

**Reassign uses:** `ConfluenceBacktestEngine` (OLD engine)  
**Manual BT uses:** `ConfluenceBacktestEngineLAF`  
**ReBackTest uses:** `ConfluenceBacktestEngineLAF`

The `runConfluenceOptimization()` method at line 685-791 calls:
```typescript
const engine = new ConfluenceBacktestEngine();        // ← OLD ENGINE
const result = engine.runMultiOptionTest(candles1h, candles4h, candles1d, config);
```

While ReBackTest's `runConfluenceAutoOptimization()` at line 1199 calls:
```typescript
const engine = new ConfluenceBacktestEngineLAF();     // ← LAF ENGINE
const result = engine.runBacktestFast(periodWarmup, periodLtf, { ... });
```

### Key Differences Between Engines

| Aspect | Old Engine (Reassign) | LAF Engine (Manual BT / ReBackTest) |
|--------|----------------------|-------------------------------------|
| **Lookahead** | ⚠️ Pre-calculates ALL indicators upfront (potential lookahead) | ✅ Incremental indicator calculation (lookahead-free) |
| **HTF Bar Building** | ⚠️ Uses pre-existing native candles with timestamp alignment | ✅ Progressive HTF bar construction from LTF candles |
| **Forming Bar Logic** | ❌ None — only uses closed bar indicators | ✅ `getIndicatorsWithFormingBar()` — matches live trading |
| **Data Source** | `fetchCandlesWithFallback()` — direct exchange fetch | `CandleCacheService` — cached + exchange with proper `since` |
| **Warmup** | Simple candle count limit (e.g., 1000) | 60-day native HTF warmup with proper seeding |
| **SL/TP Trigger** | ⚠️ Uses `candle.close` only | ✅ Uses candle `LOW`/`HIGH` (realistic intrabar triggers) |
| **Exit Logic** | ⚠️ Exits on ANY TF reversal (all 3 checked) | ✅ Exits on LOWEST active TF reversal only |
| **Data Validation** | ❌ None | ✅ `validateTimestampAlignment()`, `detectDataGaps()`, `validateOHLC()` |
| **applyTop3Penalties** | ❌ NOT applied | ✅ Applied after `computeRiskScore()` |
| **1d Synthesis Fallback** | ✅ `synthesize1dFrom4h()` when < 30 candles | ❌ Not needed (proper warmup) |

### ⚠️ Impact Assessment
These differences mean:
1. **Reassign optimization may select different "best" strategies** than Manual BT or ReBackTest would for the same coin
2. **SL/TP hit detection is less accurate** (close-only vs. low/high)
3. **Exit signals fire differently** (any-TF vs. lowest-TF reversal)
4. **Risk scoring is less refined** (no `applyTop3Penalties`)
5. **Results are not comparable** across systems

### Backtest Modes

| retestMode | Behavior |
|------------|----------|
| `'none'` | **No backtest** — keeps existing strategy settings, just switches symbol |
| `'quick'` | Tests over `[7]` day period (7 days of data) |
| `'full'` | Tests over `[7, 14, 30]` day periods |

### Parameter Handling During Reassign

| Parameter | Source | Correct? |
|-----------|--------|----------|
| `testSlTypes` | `reoptimizeConfig` → defaults to `['atr1x', 'atr2x', 'atr3x', 'none']` | ⚠️ Does NOT use `originalBTConfig` |
| `testTpTypes` | `reoptimizeConfig` → defaults to `['none', '2x', '3x', '4x', '5x']` | ⚠️ Does NOT use `originalBTConfig` |
| `testSmoothingLengths` | `reoptimizeConfig` → defaults to `[1-10]` | ⚠️ Does NOT use `originalBTConfig` |
| `testMacdOptions` | `reoptimizeConfig` → defaults to `[true, false]` | ⚠️ Does NOT use `originalBTConfig` |
| `testTfCombinations` | `reoptimizeConfig` → defaults to `['1h+4h+1d', '1h+4h', '1h+1d', '4h+1d']` | ⚠️ Does NOT use `originalBTConfig` |
| `testCheckIntervals` | Single value from `state.checkIntervalTf` | ⚠️ Not from `originalBTConfig` |
| `fees` | **Hardcoded `0.04`** | ⚠️ Does NOT use `originalBTConfig.fees` |
| `slippage` | **Hardcoded `0.02`** | ⚠️ Does NOT use `originalBTConfig.slippage` |

**Compare to ReBackTest (`runConfluenceAutoOptimization`):**
```
fees = origConfig?.fees ?? 0.04           // ← Uses originalBTConfig
slippage = origConfig?.slippage ?? 0.02   // ← Uses originalBTConfig
testSlTypes = origConfig?.testSlTypes || reoptConfig.testSlTypes || [deployedSlType]
```

---

## 5. TREND START GUARD APPLICATION ✅

### Guard Activation After Reassign
**Location:** `startConfluenceReassignBacktestAndApply()` line 884-888

```typescript
state.hasSeenFirstReversal = false;     // Guard activated
state.guardActivatedAt = Date.now();     // Start 48h timer
state.lastTrackedSymbol = p.newSymbol;   // Track new symbol
state.prevHAColors = undefined;          // Clear reversal tracking
state.prevMACDDirections = undefined;    // Clear MACD tracking
```

### Guard Behavior After Reassign
1. **Stage:** `WAITING_TREND_START` (line 890)
2. **Reversal detection:** Monitors HA color changes + MACD direction changes on active TFs
3. **48-hour auto-unlock:** `GUARD_MAX_DURATION_MS = 48 * 60 * 60 * 1000` (line 6433)
4. **Early entry bypass:** Checks `recentBacktestEntries` for price-matched signals
5. **No-reversal alert:** After 48h without reversal, logs warning (line 6485-6488)

### Guard to READY Transition
**Location:** Line 6561-6566
```typescript
if (pendingReassign && pendingReassign.stage === 'WAITING_TREND_START' && state.hasSeenFirstReversal) {
  pendingReassign.stage = 'READY';
  pendingReassign.stageStartedAt = Date.now();
  this.setConfluenceReassignStatus(soldier, `READY TO TRADE ${symbol}`, symbol);
  soldier.pendingReassign = undefined;  // Clear pending reassign
}
```

### Recent Backtest Entries for Early Entry
**Location:** Lines 856-873

When reassign backtest finds a winner:
```typescript
soldier.recentBacktestEntries = best.tradeLog
  .slice(-5)
  .map(trade => ({
    timestamp: new Date(trade.entryTime).getTime(),
    price: trade.entryPrice,
    direction: trade.direction,
    tfCombination: best.tfCombination,
    smoothingLength: best.smoothingLength,
    useMacd: best.useMacdFilter,
    source: 'reassignment' as const
  }));
```

---

## 6. DATA FLOW DIAGRAM

```
┌──────────────────────────────────────────────────────────────────────┐
│                     REASSIGN PIPELINE STAGES                         │
├──────────────────────────────────────────────────────────────────────┤
│                                                                      │
│  API Request (/api/soldiers/confluence/:id/reassign)                │
│       │                                                              │
│       ▼                                                              │
│  ┌─────────────────────┐                                            │
│  │ VALIDATE & SCHEDULE  │ newSymbol, reassignMode, retestMode       │
│  │ Set pendingReassign  │                                            │
│  └─────────┬───────────┘                                            │
│            │                                                         │
│     ┌──────┴──────┐                                                  │
│     │ Has Open     │                                                 │
│     │ Position?    │                                                 │
│     └──────┬──────┘                                                  │
│       YES  │  NO                                                     │
│     ┌──────┴───┐                                                     │
│     │          │                                                     │
│     ▼          ▼                                                     │
│  ┌────────┐  ┌────────────┐                                         │
│  │WAITING │  │ BACKTESTING │◄──────────────────────────────┐        │
│  │_EXIT   │  │             │                                │        │
│  │  or    │  │ (OLD Engine │                                │        │
│  │FORCE_  │  │  ⚠️ )       │                                │        │
│  │CLOSING │  └──────┬─────┘                                 │        │
│  └───┬────┘         │                                       │        │
│      │              ▼                                       │        │
│      │        ┌────────────┐     FAIL                       │        │
│      │        │ APPLYING   │────────────────┐               │        │
│      │        │ _SETTINGS  │                │               │        │
│      │        └──────┬─────┘                ▼               │        │
│      │               │              ┌──────────────┐        │        │
│      │               ▼              │   FAILED     │        │        │
│      │        ┌────────────────┐    │ (3 attempts  │        │        │
│      │        │ SYMBOL SWITCH  │    │  exhausted)  │        │        │
│      │        │ Reset TF state │    │              │        │        │
│      │        │ Reset guard    │    │ Falls back   │        │        │
│      │        └──────┬─────────┘    │ to existing  │        │        │
│      │               │              │ settings     │        │        │
│ Position │           ▼              └──────────────┘        │        │
│ becomes  │    ┌────────────────┐                            │        │
│ flat     │    │ WAITING_TREND  │                            │        │
│          │    │ _START         │                            │        │
│          │    │ (48h max)      │                            │        │
│          ▼    └──────┬─────────┘                            │        │
│    ───────────►      │                                      │        │
│                      ▼                                      │        │
│               ┌────────────┐                                │        │
│               │   READY    │                                │        │
│               │ Clear      │                                │        │
│               │ pending    │                                │        │
│               │ reassign   │                                │        │
│               └────────────┘                                │        │
│                      │                                      │        │
│                      ▼                                      │        │
│               Normal Confluence                             │        │
│               trading on new coin                           │        │
│               (Live entry/exit,                             │        │
│                ReBackTest cycle)                            │        │
│                                                              │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 7. CROSS-MODULE INTEGRATION COMPARISON

### Engine Comparison Table

| Feature | Manual BT | ReBackTest | Reassign | Live Trading |
|---------|-----------|------------|----------|--------------|
| **Engine** | `ConfluenceBacktestEngineLAF` | `ConfluenceBacktestEngineLAF` | ⚠️ `ConfluenceBacktestEngine` (OLD) | N/A (real-time) |
| **Lookahead-free** | ✅ Yes | ✅ Yes | ❌ No | ✅ (real-time) |
| **Forming bar logic** | ✅ Yes | ✅ Yes | ❌ No | ✅ Yes |
| **SL/TP trigger** | ✅ Candle LOW/HIGH | ✅ Candle LOW/HIGH | ⚠️ Close only | ✅ Candle LOW/HIGH |
| **Exit logic** | ✅ Lowest active TF | ✅ Lowest active TF | ⚠️ Any TF reversal | ✅ Lowest active TF |
| **Data validation** | ✅ Full | ✅ Full | ❌ None | N/A |
| **Fees source** | Request body | `originalBTConfig` | ⚠️ Hardcoded 0.04% | `originalBTConfig` |
| **Slippage source** | Request body | `originalBTConfig` | ⚠️ Hardcoded 0.02% | `originalBTConfig` |
| **Risk scoring** | ✅ `computeRiskScore` + `applyTop3Penalties` | ✅ `computeRiskScore` + `applyTop3Penalties` | ⚠️ `computeRiskScore` only (no penalties) | N/A |
| **originalBTConfig** | N/A (creates it) | ✅ Uses it | ❌ Ignores it | ✅ Uses fees |
| **CandleCacheService** | ✅ Yes | ✅ Yes | ❌ No (direct fetch) | N/A |
| **1d fallback** | N/A (proper warmup) | N/A (proper warmup) | ✅ `synthesize1dFrom4h()` | N/A |
| **Market context** | ✅ From warmup candles | ✅ From warmup candles | ✅ From recent 1h | N/A |

### Parameter Source Comparison

| Parameter | Manual BT | ReBackTest | Reassign |
|-----------|-----------|------------|----------|
| testPeriods | Request body | `originalBTConfig` > `reoptConfig` > deployed | `[7]` or `[7,14,30]` (hardcoded) |
| testSlTypes | Request body | `originalBTConfig` > `reoptConfig` > deployed | `reoptConfig` > defaults |
| testTpTypes | Request body | `originalBTConfig` > `reoptConfig` > deployed | `reoptConfig` > defaults |
| testSmoothingLengths | Request body | `originalBTConfig` > `reoptConfig` > deployed | `reoptConfig` > defaults |
| testMacdOptions | Request body | `originalBTConfig` > `reoptConfig` > deployed | `reoptConfig` > defaults |
| testTfCombinations | Request body | `originalBTConfig` > `reoptConfig` > deployed | `reoptConfig` > defaults |
| testCheckIntervals | Request body | `originalBTConfig` > `reoptConfig` > deployed | Single value from state |
| fees | Request body | `originalBTConfig` > 0.04 | **Hardcoded 0.04** |
| slippage | Request body | `originalBTConfig` > 0.02 | **Hardcoded 0.02** |

---

## 8. ERROR HANDLING & FAILURES

### Backtest Failure Handling ✅
- **3 retry attempts** (`backtestAttempts >= 3` → FAILED stage, line 806)
- **Error logged** per attempt with `backtestLastError`
- **Fallback on FAILED:** Uses existing settings for new symbol (line 811)
- Symbol is still switched even on backtest failure (settings preserved from old coin)

### 24-Hour Timeout (WAITING_EXIT) ✅
- `closeTimeoutAt = now + 24h` (line 2999)
- If timeout reached → stage = `FAILED`, status = `REASSIGN TIMEOUT: Admin attention required`

### Network/API Failures ✅
- `fetchCandlesWithFallback()` — uses fallback service for candle fetching
- Minimum candle requirement: 50 for 1h and 4h (line 731)
- 1d insufficient → `synthesize1dFrom4h()` fallback (line 738)

### Concurrency Safety ✅
- `reassigningSet` prevents concurrent processing (line 798-799)
- Cleaned up in `finally` block (line 898-899)

---

## 9. TRADE LOGGING & MONITORING

### Trade Log During Reassign
- **Old coin trades:** Remain in `soldier.tradeLog` with their original symbol in `strategySnapshot`
- **Force close trade:** Logged with `exitReason: 'REASSIGN_FORCE_CLOSE'`
- **New coin trades:** Logged with new symbol after switch

### Coin Identification in Trades
- `soldier.symbol` changes at transition point
- Trade log entries do NOT have an explicit `symbol` field — they use the soldier's current symbol at time of recording
- **Gap:** Old coin trades are distinguishable by `entryTime`/`exitTime` but NOT by an explicit coin field in the trade entry itself

### Signal Log
- Rolling buffer of 5000 entries
- Each entry has `symbol` field — correctly tracks which coin generated the signal
- Force close signal logged with `reason: 'REASSIGN_FORCE_CLOSE'`

---

## 10. ISSUES SUMMARY

### 🔴 CRITICAL Issues

#### Issue #1: Wrong Backtest Engine
**Severity:** CRITICAL  
**Location:** `SoldierMonitor.ts:750` (`runConfluenceOptimization`)  
**Problem:** Uses `ConfluenceBacktestEngine` (OLD, non-LAF) instead of `ConfluenceBacktestEngineLAF`  
**Impact:**
- Lookahead bias in indicator calculations
- No forming-bar logic (diverges from live trading behavior)
- SL/TP triggers use close-only instead of candle LOW/HIGH
- Exit logic fires on ANY TF reversal instead of lowest active TF
- Results not comparable to Manual BT or ReBackTest
- Strategy selection may be suboptimal

#### Issue #2: Missing `applyTop3Penalties`
**Severity:** CRITICAL  
**Location:** `ConfluenceBacktestEngine.ts:748` (old engine's `runMultiOptionTest`)  
**Problem:** Uses `computeRiskScore()` but does NOT apply `applyTop3Penalties()`  
**Impact:** Risk scores are inflated compared to Manual BT and ReBackTest, potentially selecting riskier strategies

#### Issue #3: `originalBTConfig` Not Used
**Severity:** HIGH  
**Location:** `SoldierMonitor.ts:754-781` (`runConfluenceOptimization`)  
**Problem:** Parameter ranges come from `reoptimizeConfig` or hardcoded defaults, completely ignoring `originalBTConfig`  
**Impact:** Reassign may test different parameter combinations than what the user originally configured

### 🟡 MEDIUM Issues

#### Issue #4: Hardcoded Fees/Slippage
**Severity:** MEDIUM  
**Location:** `SoldierMonitor.ts:778-779`  
**Problem:** `fees: 0.04` and `slippage: 0.02` are hardcoded, not read from `originalBTConfig`  
**Impact:** If user has different fee tier, reassign optimization uses wrong cost assumptions

#### Issue #5: No Data Validation
**Severity:** MEDIUM  
**Location:** `runConfluenceOptimization()` (line 685-791)  
**Problem:** No `validateTimestampAlignment()`, `detectDataGaps()`, or `validateOHLC()` calls  
**Impact:** Bad data could produce unreliable backtest results

#### Issue #6: Single Check Interval
**Severity:** LOW  
**Location:** `SoldierMonitor.ts:757`  
**Problem:** `testCheckIntervals` only uses current `state.checkIntervalTf`, not the full range from `originalBTConfig`  
**Impact:** Reassign doesn't explore alternative check intervals that might be better for the new coin

### 🟢 LOW Issues

#### Issue #7: Trade Log Missing Coin Symbol
**Severity:** LOW  
**Problem:** Individual trade entries don't have explicit `symbol` field; they rely on `soldier.symbol` at recording time  
**Impact:** Harder to filter/analyze per-coin performance in trade history

---

## 11. RECOMMENDATIONS

### Priority 1: Replace Backtest Engine (CRITICAL)
Modify `runConfluenceOptimization()` to use `ConfluenceBacktestEngineLAF` instead of `ConfluenceBacktestEngine`. This requires:
1. Using `CandleCacheService` for candle fetching (with proper `since` parameter)
2. Separating warmup candles from LTF candles
3. Calling `engine.runBacktestFast()` with proper config including `backtestStartTime`/`backtestEndTime`
4. Applying `applyTop3Penalties()` after `computeRiskScore()`

### Priority 2: Use `originalBTConfig` Parameters (HIGH)
Follow the same priority chain as ReBackTest:
```
originalBTConfig > reoptimizeConfig > deployed_values
```
This ensures reassign tests the same parameter space the user originally configured.

### Priority 3: Dynamic Fees/Slippage (MEDIUM)
Replace hardcoded values:
```typescript
const btFees = soldier.originalBTConfig?.fees ?? 0.04;
const btSlippage = soldier.originalBTConfig?.slippage ?? 0.02;
```

### Priority 4: Add Data Validation (MEDIUM)
Add the same validation pipeline as the LAF engine.

---

## 12. CURRENT IMPLEMENTATION CONFIDENCE

| Component | Confidence | Notes |
|-----------|-----------|-------|
| API validation & routing | 98% | Solid input validation |
| Stage pipeline logic | 97% | Well-structured state machine |
| Force close execution | 96% | Proper live/paper handling |
| Trend Start Guard | 98% | Correctly activated + 48h auto-unlock |
| Early entry bypass | 95% | recentBacktestEntries populated |
| Symbol transition | 98% | Full indicator reset |
| Error handling | 95% | 3 retries, timeout, fallback |
| **Backtest engine** | **40%** | **Wrong engine — fundamental divergence** |
| **Parameter handling** | **50%** | **Ignores originalBTConfig** |
| **Fee/slippage** | **60%** | **Hardcoded values** |

**Overall: 72% — Functional but with critical methodology divergence from Manual BT and ReBackTest**

The pipeline mechanics (stages, trade handling, guard, error recovery) are solid. The critical issue is exclusively in the backtest/optimization layer — it uses a legacy engine that produces results inconsistent with the rest of the system.
