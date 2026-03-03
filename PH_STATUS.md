# PulseHunter V1 Status

## Complete
- Naming: 'pulsehunter' canonical
- DB: ph_decision_packets table
- Routing: SoldierMonitor → PHSoldierProcessor
- API: create + fetch endpoints
- Warmup validator ready
- Build passing

## Next
Complete evaluator logic in smaller files, then update processor.

## Test
```bash
curl -X POST http://localhost:3000/api/soldiers/pulsehunter/create-v2 \
  -H "Content-Type: application/json" \
  -d '{"symbol":"BTCUSDT","profileId":"volatile","capital":1000}'
```
