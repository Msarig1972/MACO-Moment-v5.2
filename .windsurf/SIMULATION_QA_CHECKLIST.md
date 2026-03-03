# Simulation Quality Assurance Checklist

## Purpose
This checklist ensures simulations accurately replicate live trading behavior and catch all issues before deployment. Every item must pass before trusting simulation results.

---

## ✅ Pre-Flight Checks (Before Running)

### 1. Date Range Validation
- [ ] All dates are **historical** (no future dates)
- [ ] Discovery period has complete candle data available
- [ ] Locked execution period is entirely within historical data
- [ ] Test: `discovery_end + locked_duration < Date.now()`

### 2. Search Space Configuration
- [ ] Includes **single-TF strategies** (`1h`, `4h`, `1d`)
- [ ] Includes **multi-TF strategies** (`1h+4h`, `4h+1d`, `1h+4h+1d`)
- [ ] Check intervals match Manual BT: `['15m', '1h']`
- [ ] SL/TP options match Manual BT: `['atr1x', 'atr2x', 'atr3x', 'none']` / `['none', '2x', '3x', '4x', '5x']`
- [ ] Smoothing range: `[1-10]`
- [ ] Test periods: `[1, 3]` days
- [ ] Total combinations: **9,600** (verify in logs)

### 3. Risk Threshold Verification
- [ ] If testing marginal strategies: thresholds are relaxed
- [ ] If testing production-ready: thresholds match live filters
- [ ] Document which thresholds are active in simulation report

### 4. Price Sanity Implementation
- [ ] `verifyPriceSanityOrBlock()` accepts `historicalTimestamp` parameter
- [ ] Simulation-aware logic skips live ticker check for historical data
- [ ] Both entry and exit calls pass `eventTimestamp`

### 5. Mode & Direction Settings
- [ ] Soldier mode is `paper` (not `live`)
- [ ] Direction setting matches test intent (BOTH/LONG/SHORT)
- [ ] Auto-optimization is disabled (`optimizationFrequency: 'never'`)

---

## ✅ Runtime Validation (During Execution)

### 6. Discovery Phase Checks
- [ ] Grid search completes all combinations
- [ ] Safe strategies count > 0 (if 0, investigate risk filters)
- [ ] Top strategy has expected characteristics (TF, MACD, etc.)
- [ ] ROI matches or exceeds Manual BT for same period
- [ ] Log shows: `"✅ [REBACKTEST-LAF] Completed X combinations, Y passed risk filters"`

### 7. Strategy Lock Confirmation
- [ ] `simulationStrategyLock.isLocked = true` set at discovery end
- [ ] `simulationStrategyLock.lockedAt` timestamp matches discovery end
- [ ] Locked combo details logged with full parameters
- [ ] No further confluence backtests during locked phase
- [ ] No strategy timeline entries during locked phase

### 8. Gap Recovery Validation
- [ ] HTFBarBuilder seeded with warmup candles
- [ ] Gap recovery fetches correct candle count for each block
- [ ] **Price sanity check DOES NOT block historical trades**
- [ ] Look for: `"🧾 [SIMULATION MODE] ... Historical replay detected ... skipping live ticker check"`
- [ ] Trades execute during locked phase when signals trigger

### 9. Trade Execution Fidelity
- [ ] Entry/exit prices from historical candles (not live ticker)
- [ ] Slippage & fees applied correctly
- [ ] OCO orders placed in paper mode
- [ ] Position tracking accurate (flat/long/short transitions)
- [ ] No "ENTRY/EXIT FAILED" errors during valid signals

---

## ✅ Post-Flight Analysis (After Completion)

### 10. Output Report Validation
- [ ] JSON report generated at specified path
- [ ] `lockedCombo` section contains full strategy details
- [ ] Discovery trade log matches expected trade count
- [ ] Locked execution trade log shows trades if signals occurred
- [ ] Combined ROI reflects both phases
- [ ] Event timeline shows no rebacktests during locked phase

### 11. Performance Cross-Check
- [ ] Compare discovery ROI against Manual BT for same period
- [ ] Variance < 5% (accounts for minor calculation differences)
- [ ] If variance > 5%, investigate:
   - Different candle data source?
   - Different fee/slippage assumptions?
   - LAF engine discrepancies?
   - Risk filter rejection?

### 12. Inspector Findings Review
- [ ] No critical findings (data integrity issues)
- [ ] Warning findings are explainable
- [ ] Candle continuity verified (no gaps in critical periods)
- [ ] Trade P&L validation passes

---

## 🚨 Red Flags (Auto-Fail Indicators)

**Immediate investigation required if:**
- ❌ "Discovery phase produced no safe strategy combo to lock"
- ❌ "PRICE SANITY ... BLOCKED" during locked execution
- ❌ "ENTRY/EXIT FAILED" with valid signals
- ❌ Zero trades during locked phase when Manual BT shows trades
- ❌ ROI variance > 10% from Manual BT
- ❌ Future date warnings (candles not available)
- ❌ Price deviation errors (candidate vs ticker > ±20%)

---

## 🔧 Known Issues & Workarounds

### Issue: No candles available for future dates
**Symptom:** `"⚠️ 1h: No candles available"` during locked phase
**Cause:** Locked execution end date is in the future
**Fix:** Adjust `SIMULATION_END_ISO` to be < `Date.now()`

### Issue: All strategies rejected during discovery
**Symptom:** `"Discovery phase produced no safe strategy combo to lock"`
**Cause:** Risk filters too strict for test period
**Fix:** Lower thresholds in `src/backtest/RiskAdjustedScoring.ts` (document changes in report)

### Issue: Price sanity blocking historical trades
**Symptom:** `"❌ [PRICE SANITY] ... BLOCKED: candidate=0.07 vs ticker=0.115"`
**Cause:** `verifyPriceSanityOrBlock` not receiving `historicalTimestamp`
**Fix:** Verify all entry/exit calls pass `eventTimestamp` parameter

---

## 📊 Success Criteria

**Simulation is valid only if:**
1. ✅ Finds profitable strategy on discovery period
2. ✅ Strategy matches Manual BT characteristics (TF, MACD, etc.)
3. ✅ ROI within ±5% of Manual BT
4. ✅ Executes trades during locked phase (if signals present)
5. ✅ No price sanity blocks on valid historical data
6. ✅ No critical inspector findings
7. ✅ Report confirms strategy lock with zero rebacktests in locked phase

**If any criterion fails, simulation results are INVALID for live deployment.**

---

## 📝 Mandatory Documentation

After each simulation run, document:
- Date range tested
- Risk thresholds used (default or relaxed)
- Locked strategy details
- Any deviations from checklist
- Cross-validation against Manual BT
- Decision: PASS (safe for live) or FAIL (needs fixes)

