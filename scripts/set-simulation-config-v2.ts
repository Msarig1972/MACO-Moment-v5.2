/* eslint-disable no-console */
import { db } from '../src/database/Database';

const SOLDIER_ID = 'MSFB_FUT_3X_BO_160226_02_PP';

async function main(): Promise<void> {
  await db.initialize();

  const soldier = db.getSoldier(SOLDIER_ID);
  if (!soldier) {
    throw new Error(`Soldier not found: ${SOLDIER_ID}`);
  }

  const previous = soldier.originalBTConfig || {};

  soldier.originalBTConfig = {
    testPeriods: [1, 3],
    testTfCombinations: ['4h+1d'],
    testCheckIntervals: ['15m', '1h'],
    testSlTypes: ['atr1x', 'atr2x', 'atr3x', 'none'],
    testTpTypes: ['none', '2x', '3x', '4x', '5x'],
    testSmoothingLengths: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    testMacdOptions: [true, false],
    fees: previous.fees ?? 0.04,
    slippage: previous.slippage ?? 0.02,
    createdAt: Date.now(),
    source: 'manual_bt',
  };

  db.saveSoldier(soldier);

  console.log('[SIM-V2] Updated originalBTConfig for soldier:', SOLDIER_ID);
  console.log(JSON.stringify(soldier.originalBTConfig, null, 2));
}

main().catch((err: any) => {
  console.error('[SIM-V2] Failed to update config:', err?.message || err);
  process.exit(1);
});
