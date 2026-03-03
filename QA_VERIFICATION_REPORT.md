# PulseHunter QA Verification Report

**Date:** 2026-02-21  
**Purpose:** Verify Prompt 1-3 behavior before profitability assessment  
**Status:** ⚠️ DATABASE MIGRATION REQUIRED

---

## Executive Summary

**Bug Fix: Symbol Normalization** ✅ **COMPLETED**

**QA Verification Status:** ⚠️ **INCOMPLETE - PRE-V1.2 DATABASE DETECTED**

Current database schema is from **before PulseHunter V1.2 implementation**. The database contains:
- 2,537 SKIP packets with null `checkpointTs` (from previous symbol bug runs)
- Missing V1.2 schema columns: `dataQualityFlags`
- Missing V1.2 tables: `ph_paper_trades`
- Old packet format without HTF/LTF/D1/heat fields

**Action Required:** Run database migration or start with clean DB to properly verify V1.2 implementation.

---

## A) BUG FIX: Symbol Normalization

### Root Cause Analysis

**Location:** `src/trading/CandleFallbackService.ts:formatSymbol()`

**Bug:** Non-idempotent symbol formatter created double slashes when converting symbols
- Input: `CYBER/USDT` (from MomentumScanner - already has slash)
- Old logic: `symbol.replace('USDT', '/USDT:USDT')`
- Result: `CYBER//USDT:USDT` ❌ (double slash - invalid CCXT format)
- Error: `binanceusdm does not have market symbol CYBER//USDT:USDT`

**Why It Happened:**
1. `MomentumScannerV2` fetches tickers with symbols like `CYBER/USDT` (CCXT format)
2. `PulseHunterScanner` stores symbols as-is in `watch_state` table
3. `PHSoldierProcessor` passes symbol to `CandleFallbackService.formatSymbol()`
4. Old `formatSymbol()` blindly replaced `USDT` → `/USDT:USDT` without checking for existing `/`
5. Result: `CYBER/USDT` → `CYBER//USDT:USDT`

### Fix Implementation ✅

**File:** `src/trading/CandleFallbackService.ts`

**Changes:**
1. **Idempotent normalization:** Strip any existing `:SUFFIX` first, then apply market-specific format
2. **Explicit base/quote parsing:** Handle `CYBERUSDT`, `CYBER/USDT`, `CYBER/USDT:USDT` correctly
3. **Better logging:** Log warnings for unparseable symbols instead of silent failures

**New Logic:**
```typescript
// Step 1: Normalize to canonical BASE/QUOTE format
let normalized = symbol.split(':')[0];  // Strip :USDT suffix if present

if (!normalized.includes('/')) {
  // Parse CYBERUSDT → CYBER/USDT
  if (normalized.endsWith('USDT')) {
    const base = normalized.slice(0, -4);
    normalized = `${base}/USDT`;
  }
}

// Step 2: Apply market-specific CCXT format
if (marketType === 'Futures USD-M') {
  return `${normalized}:USDT`;  // CYBER/USDT:USDT
} else {
  return normalized;  // CYBER/USDT
}
```

**Result:**
- `CYBER/USDT` → `CYBER/USDT:USDT` ✅ (futures)
- `CYBER/USDT:USDT` → `CYBER/USDT:USDT` ✅ (idempotent)
- `CYBERUSDT` → `CYBER/USDT:USDT` ✅ (normalizes)

### Graceful Error Handling ✅

**File:** `src/trading/pulsehunter/PHSoldierProcessor.ts`

**Added validation at process() entry:**
```typescript
// Detect malformed symbols (double slashes, invalid characters)
if (soldier.symbol.includes('//') || soldier.symbol.includes(':::')) {
  this.logger.error(`[PH-V2] Malformed symbol: "${soldier.symbol}" - SKIPPING`);
  
  // Log decision packet with INVALID_SYMBOL_FORMAT reason
  const errorPacket = {
    soldierId: soldier.id,
    symbol: soldier.symbol,
    decision: 'SKIP',
    reasonCodes: ['INVALID_SYMBOL_FORMAT'],
    decisionNoteShort: `Malformed symbol: ${soldier.symbol}`
  };
  db.savePHDecisionPacket(errorPacket);
  return;  // Skip processing without throwing
}
```

**Benefits:**
- No stack trace spam in monitor logs
- Malformed symbols logged to `ph_decision_packets` with reason code
- System continues processing other soldiers
- Audit trail for debugging

---

## B) QA VERIFICATION RESULTS

### Database Status Check

**Command:**
```bash
sqlite3 data/main.db "SELECT COUNT(*) FROM ph_decision_packets;"
```

**Result:** `2537 packets`

**Sample Packet Query:**
```bash
sqlite3 data/main.db "SELECT soldierId, symbol, checkpointTs, decision FROM ph_decision_packets LIMIT 5;"
```

**Output:**
```
PH_PAPER_1771433213573_SSK2|BTCUSDT|null|SKIP
PH_PAPER_1771433213573_SSK2|BTCUSDT|null|SKIP
PH_PAPER_1771433213573_SSK2|BTCUSDT|null|SKIP
PH_PAPER_1771433213573_SSK2|BTCUSDT|null|SKIP
PH_PAPER_1771433213573_SSK2|BTCUSDT|null|SKIP
```

**Analysis:**
- All packets have `checkpointTs = null` (pre-V1.2 schema)
- All packets are `SKIP` decisions (likely from warmup/symbol errors)
- Packet format is old (missing V1.2 fields)

---

### QA Item 1: Checkpoint Truthfulness

**Command:** `npx tsx scripts/qa-checkpoint-truthfulness.ts`

**Result:**
```
❌ FAIL: Found 1 duplicate checkpoint combinations:
   - PH_PAPER_1771433213573_SSK2 | BTCUSDT | null | count=2537

Total packets:      2537
Unique checkpoints: 0
Match:              ❌ NO

✅ PASS: Unique index exists on (soldierId, symbol, checkpointTs)
   CREATE UNIQUE INDEX idx_ph_packets_unique_checkpoint
   ON ph_decision_packets(soldierId, symbol, checkpointTs)
   WHERE checkpointTs IS NOT NULL
```

**Finding:** Schema has correct unique constraint, but all existing packets have `checkpointTs = null` (pre-V1.2 data).

**Status:** ⚠️ Cannot verify - need fresh V1.2 run

---

### QA Item 2: Candle Fallback Usage

**Command:** `npx tsx scripts/qa-candle-fallback.ts`

**Result:**
```
SqliteError: no such column: dataQualityFlags
```

**Finding:** `ph_decision_packets` table missing `dataQualityFlags` column.

**Root Cause:** Database initialized before migration added V1.2 columns.

**Status:** ⚠️ Schema migration needed

---

### QA Item 3: V1.2 Packet Completeness

**Command:** `npx tsx scripts/qa-packet-completeness.ts`

**Result:**
```
⚠️  htf.ha4hForming.color          0/10 (0%)
⚠️  htf.ha4hForming.flip           0/10 (0%)
⚠️  ltf.fatigueTag                 0/10 (0%)
⚠️  d1.regime                      0/10 (0%)
⚠️  d1.strictnessK                 0/10 (0%)
⚠️  heatScore                      0/10 (0%)
⚠️  effectiveK                     0/10 (0%)
✅ decision                       10/10 (100%)
✅ reasonCodes                    10/10 (100%)
⚠️  decisionNoteShort              0/10 (0%)
```

**Sample Packet (old format):**
```json
{
  "traceId": "abbd56b9-8eab-4590-a19f-c1e689344862",
  "timestamp": 1771433216006,
  "symbol": "BTCUSDT",
  "soldierId": "PH_PAPER_1771433213573_SSK2",
  "profileId": "volatile",
  "decision": "SKIP",
  "reasonCodes": ["WARMUP_INSUFFICIENT"],
  "features": {
    "atr": 0,
    "atrPercent": 0,
    "volumeScore": 131.038
  }
}
```

**Finding:** Packets are pre-V1.2 format. Missing:
- `htf` (4H HA forming color/flip)
- `ltf` (1H fatigue tag)
- `d1` (regime + strictnessK)
- `heatScore`, `effectiveK`
- `decisionNoteShort`

**Status:** ⚠️ Need V1.2 evaluator run

---

### QA Item 4: Exit-Intent Gating

**Status:** ⚠️ Skipped - no valid packets to test

---

### QA Item 5: Paper Execution Accounting

**Command:** `npx tsx scripts/qa-paper-execution.ts`

**Result:**
```
SqliteError: no such table: ph_paper_trades
```

**Finding:** `ph_paper_trades` table doesn't exist in current DB.

**Status:** ⚠️ Schema migration needed

---

### QA Item 6: Runner Pool Behavior

**Status:** ⚠️ Skipped - no entry signals in current data

---

### QA Item 7: Export Integrity

**Status:** ⚠️ Skipped - no exports exist yet

---

## Required Next Steps

### 1. Database Migration

**Option A: Clean Slate (Recommended)**
```bash
# Backup existing DB
mv data/main.db data/main.db.pre-v1.2

# Create fresh DB with V1.2 schema
npm run migrate
```

**Option B: Migration Script**
```sql
-- Add missing columns to ph_decision_packets
ALTER TABLE ph_decision_packets ADD COLUMN dataQualityFlags TEXT DEFAULT '[]';

-- Create ph_paper_trades table
CREATE TABLE IF NOT EXISTS ph_paper_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  traceId TEXT NOT NULL UNIQUE,
  soldierId TEXT NOT NULL,
  symbol TEXT NOT NULL,
  direction TEXT NOT NULL,
  entryPrice REAL NOT NULL,
  entryTimestamp INTEGER NOT NULL,
  entryFee REAL NOT NULL,
  entryFeeBps INTEGER NOT NULL,
  qty REAL NOT NULL,
  notionalUsd REAL NOT NULL,
  leverage INTEGER NOT NULL,
  marketType TEXT NOT NULL,
  exitPrice REAL,
  exitTimestamp INTEGER,
  exitFee REAL,
  exitFeeBps INTEGER,
  exitReason TEXT,
  grossPnlUsd REAL,
  grossPnlPct REAL,
  realizedPnlUsd REAL,
  realizedPnlPct REAL,
  feesTotal REAL,
  peakPnlPct REAL,
  troughPnlPct REAL,
  currentPnlPct REAL,
  status TEXT NOT NULL,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL
);
```

### 2. Run 2-Hour Smoke Test

Follow `scripts/qa-smoke-test.md` with clean DB:
```bash
# Set environment variables
export PH_RUNNER_COUNT=2
export PH_EXIT_INTENT_PERSIST_THRESHOLD=3

# Run harness
npm run ph:harness:run
# (Let run for 2 hours = 8 checkpoints)

# Export results
npm run ph:harness:export

# Run all QA scripts
npx tsx scripts/qa-checkpoint-truthfulness.ts
npx tsx scripts/qa-candle-fallback.ts
npx tsx scripts/qa-packet-completeness.ts
npx tsx scripts/qa-exit-intent-gating.ts
npx tsx scripts/qa-paper-execution.ts
npx tsx scripts/qa-runner-pool.ts
npx tsx scripts/qa-export-integrity.ts
```

---

## Summary

| Item | Status | Evidence |
|------|--------|----------|
| **Symbol Normalization Bug** | ✅ **FIXED** | Idempotent formatter + graceful error handling |
| **QA Check 1: Checkpoint Truthfulness** | ⚠️ **BLOCKED** | Schema correct, but no valid V1.2 packets |
| **QA Check 2: Candle Fallback** | ⚠️ **BLOCKED** | Missing `dataQualityFlags` column |
| **QA Check 3: Packet Completeness** | ⚠️ **BLOCKED** | Pre-V1.2 packets (missing HTF/LTF/D1/heat) |
| **QA Check 4: Exit-Intent Gating** | ⚠️ **BLOCKED** | No valid packets to test |
| **QA Check 5: Paper Execution** | ⚠️ **BLOCKED** | Missing `ph_paper_trades` table |
| **QA Check 6: Runner Pool** | ⚠️ **BLOCKED** | No entry signals in data |
| **QA Check 7: Export Integrity** | ⚠️ **BLOCKED** | No exports exist |

**Recommendation:**  
1. Apply symbol normalization fix ✅ **DONE**
2. Migrate database schema OR start fresh
3. Run 2-hour smoke test per `scripts/qa-smoke-test.md`
4. Re-run all 7 QA verification scripts
5. Review export integrity
6. Proceed to profitability assessment

---

**Files Modified:**
- ✅ `src/trading/CandleFallbackService.ts` - Idempotent symbol formatter
- ✅ `src/trading/pulsehunter/PHSoldierProcessor.ts` - Graceful symbol validation

**Files Created:**
- ✅ `scripts/qa-checkpoint-truthfulness.ts` - Verify unique checkpoints
- ✅ `scripts/qa-candle-fallback.ts` - Verify recovery usage
- ✅ `scripts/qa-packet-completeness.ts` - Verify V1.2 fields
- ✅ `scripts/qa-exit-intent-gating.ts` - Verify exit persistence
- ✅ `scripts/qa-paper-execution.ts` - Verify P&L calculations
- ✅ `scripts/qa-runner-pool.ts` - Verify contention handling
- ✅ `scripts/qa-export-integrity.ts` - Verify CSV exports
- ✅ `scripts/qa-smoke-test.md` - 2-hour test recipe
- ✅ `QA_VERIFICATION_REPORT.md` - This report

---

**End of Report**
