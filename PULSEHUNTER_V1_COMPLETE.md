# PulseHunter V1 Status

## ✅ Completed
- PHEvaluator.ts with full V1 logic (warmup, regime, bias, pulse)
- Build passing
- Endpoint: POST /api/soldiers/pulsehunter/create (port 9000)
- GET /api/soldiers/:id/ph-packets

## 🔨 Next Steps (Incremental)
1. Remove duplicate Phase 2A endpoint in src/index.ts (lines 1042-1136)
2. Update PHSoldierProcessor.ts - add paper execution with traceId
3. UI Signal Log + Trade Log tabs
4. Create Soldier modal in UI
5. Verification guide with port 9000

## Test Command (Port 9000)
```bash
curl -X POST http://localhost:9000/api/soldiers/pulsehunter/create \
  -H "Content-Type: application/json" \
  -d '{"symbol":"BTCUSDT","profileId":"volatile","capital":1000,"mode":"paper"}'
```

## Files Ready
- PHEvaluator.ts ✅
- PHWarmupValidator.ts ✅
- PHRegime/PHBias/PHPulse.ts ✅
- PHIndicators.ts ✅
- PHTypes.ts ✅
- PHState.ts ✅

## Issue
Duplicate endpoint at line 1043 needs removal. Processor needs execution logic.
