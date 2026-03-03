# PulseHunter V1 Progress

## Completed
- Naming standardized to 'pulsehunter' 
- Warmup validator created
- SoldierMonitor routes phState soldiers to V2 processor

## Next (smaller increments)
1. Complete PHEvaluatorV1.ts (regime/bias/pulse logic)
2. Update PHSoldierProcessor to use evaluator + warmup
3. Add paper execution with traceId
4. UI Signal Log tab
5. Verification guide

## Commands
```bash
# Create soldier
curl -X POST http://localhost:3000/api/soldiers/pulsehunter/create-v2 \
  -H "Content-Type: application/json" \
  -d '{"symbol":"BTCUSDT","profileId":"volatile","capital":1000,"mode":"paper"}'

# Get packets
curl http://localhost:3000/api/soldiers/{id}/ph-packets
```
