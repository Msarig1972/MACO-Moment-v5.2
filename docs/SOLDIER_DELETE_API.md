# Soldier DELETE API Documentation

## Overview
This document describes the DELETE endpoint for removing soldiers and the UUID consistency implementation.

## DELETE /api/soldiers/:id

### Endpoint
```
DELETE /api/soldiers/:id
```

### Description
Safely deletes a soldier from the system, including:
- Removal from in-memory store
- Deletion from persistent `soldiers.json` file
- Cleanup of associated backtest logs in `./cache/backtests/`

### Request
- **Method**: DELETE
- **URL Parameter**: `id` - The soldier ID (format: `soldier_{uuid}`)
- **Headers**: `Content-Type: application/json`

### Response

#### Success (200 OK)
```json
{
  "success": true,
  "message": "Soldier deleted successfully",
  "deletedLogs": 3  // Number of backtest logs removed
}
```

#### Error Responses

**404 Not Found** - Soldier doesn't exist
```json
{
  "success": false,
  "error": "Soldier not found"
}
```

**400 Bad Request** - Soldier is active
```json
{
  "success": false,
  "error": "Cannot delete active soldier. Stop it first."
}
```

**500 Internal Server Error** - Server error
```json
{
  "success": false,
  "error": "Error message here"
}
```

### Validation Rules
1. Soldier must exist in the system
2. Soldier status must be `ready` or `paused` (not `active`, `idle`, or `stopped`)
3. Only soldiers that are not actively trading can be deleted

## Soldier ID Format

### Consistent UUID Format
All soldiers now use a consistent ID format: `soldier_{uuid}`

**Examples:**
- `soldier_a1b2c3d4-e5f6-7890-abcd-ef1234567890`
- `soldier_f47ac10b-58cc-4372-a567-0e02b2c3d479`

### ID Generation Locations

1. **Server (src/server.ts)**
```typescript
const soldierId = `soldier_${uuidv4()}`;
```

2. **Soldier Class (src/trading/Soldier.ts)**
```typescript
this.id = config.id || `soldier_${uuidv4()}`;
```

3. **Phase2Optimizer (src/backtest/Phase2Optimizer.ts)**
```typescript
const soldierId = `soldier_${uuidv4()}`;
```

## Frontend Error Handling

### SoldierOpsCard.tsx Improvements

1. **JSON/Text Response Parsing**
   - Automatically detects content type
   - Handles both JSON and HTML error responses
   - Limits error text to 200 characters for display

2. **User-Friendly Error Messages**
   - HTML errors → "Server error. Please try again."
   - Network failures → "Cannot connect to server. Please check if the backend is running."
   - Connection errors → "Network connection failed. Please check your internet."

3. **Success Feedback**
   - Console log confirmation
   - Local state update via `removeSoldier()`
   - WebSocket notification broadcast

## Testing

### Test Script
Use `test-delete-soldier.js` to verify the endpoint:

```bash
node test-delete-soldier.js
```

This tests:
- Valid soldier deletion
- Non-existent soldier handling
- Old ID format compatibility
- Error response formatting

## Migration from Old IDs

### Old Format
Previously: `sol_{accountId}_{timestamp}_{index}`
Example: `sol_binance-1764287877315_1764288568692_0`

### New Format
Now: `soldier_{uuid}`
Example: `soldier_f47ac10b-58cc-4372-a567-0e02b2c3d479`

### Compatibility
The DELETE endpoint handles both formats, but new soldiers always use the UUID format.

## File Cleanup

When a soldier is deleted, the following files are removed:
1. Entry in `soldiers.json`
2. Backtest logs: `./cache/backtests/soldier_{id}_*.json`
3. Any associated cached data

## Security Considerations

1. **Status Validation**: Prevents deletion of active trading soldiers
2. **Confirmation Dialog**: UI requires user confirmation before deletion
3. **Transaction Safety**: All deletions are atomic (all-or-nothing)
4. **Audit Logging**: All deletions are logged with timestamp and ID

## Error Recovery

If deletion fails:
1. No partial state changes occur
2. Error message is displayed to user
3. Soldier remains in original state
4. Logs are preserved for debugging

## Implementation Files

- **Backend**: `src/server.ts` - DELETE endpoint
- **Frontend**: `webapp/src/components/SoldierOpsCard.tsx` - Delete button & error handling
- **Logging**: `src/logging/BacktestLogManager.ts` - Log cleanup
- **Soldier**: `src/trading/Soldier.ts` - UUID generation
- **Optimizer**: `src/backtest/Phase2Optimizer.ts` - Backtest ID generation
