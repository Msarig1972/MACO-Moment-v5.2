/**
 * QA Harness Runner - Uses dedicated QA database
 * Runs PulseHunter harness with fresh DB for QA verification
 */

import path from 'path';
import fs from 'fs';
import { db } from '../src/database/Database';
import { PulseHunterScanner } from '../src/scanner/PulseHunterScanner';
import { SoldierMonitor } from '../src/trading/SoldierMonitor';
import { Logger } from '../src/utils/Logger';

const logger = Logger.getInstance();

// Override DB path for QA
const QA_DB_PATH = path.join(process.cwd(), 'data', 'main-qa.db');

async function main() {
  // Parse args
  const durationMinutes = parseInt(process.env.PH_HARNESS_DURATION_MINUTES || '120');
  const topN = parseInt(process.env.PH_HARNESS_TOPN || '2');
  const runnerCount = parseInt(process.env.PH_RUNNER_COUNT || '2');

  logger.info(`[QA Harness] Starting with QA database: ${QA_DB_PATH}`);
  logger.info(`[QA Harness] Duration: ${durationMinutes} minutes`);
  logger.info(`[QA Harness] TopN gainers: ${topN}`);
  logger.info(`[QA Harness] Runner count: ${runnerCount}`);

  // Remove existing QA DB if present
  if (fs.existsSync(QA_DB_PATH)) {
    logger.warn(`[QA Harness] Removing existing QA database`);
    fs.unlinkSync(QA_DB_PATH);
  }

  // Override DB path in DatabaseManager
  (db as any).dbPath = QA_DB_PATH;

  // Initialize fresh DB
  await db.initialize();
  logger.info(`[QA Harness] Fresh QA database initialized`);

  // Initialize components
  const scanner = new PulseHunterScanner({ topN });
  const monitor = new SoldierMonitor();

  logger.info(`[QA Harness] Starting harness loop...`);

  const startTime = Date.now();
  const endTime = startTime + (durationMinutes * 60 * 1000);
  let checkpointCount = 0;

  while (Date.now() < endTime) {
    const elapsed = Math.floor((Date.now() - startTime) / 60000);
    const remaining = Math.floor((endTime - Date.now()) / 60000);

    logger.info(`[QA Harness] ⏱️  Elapsed: ${elapsed}m | Remaining: ${remaining}m | Checkpoints: ${checkpointCount}`);

    try {
      // Scan for top gainers
      await scanner.scan();

      // Process PulseHunter soldiers
      await monitor.monitorPulseHunterSoldiers();

      checkpointCount++;

      // Wait 15 minutes before next checkpoint
      const nextCheckpoint = Date.now() + (15 * 60 * 1000);
      while (Date.now() < nextCheckpoint && Date.now() < endTime) {
        await new Promise(resolve => setTimeout(resolve, 10000)); // Check every 10s
      }
    } catch (error: any) {
      logger.error(`[QA Harness] Error during checkpoint ${checkpointCount}:`, error);
      // Continue to next checkpoint
    }
  }

  logger.info(`[QA Harness] ✅ Completed ${checkpointCount} checkpoints`);
  logger.info(`[QA Harness] QA database: ${QA_DB_PATH}`);
  
  // Show quick stats
  const database = db.getDatabase();
  const packetCount = database.prepare('SELECT COUNT(*) as count FROM ph_decision_packets').get() as any;
  const tradeCount = database.prepare('SELECT COUNT(*) as count FROM ph_paper_trades WHERE status = "closed"').get() as any;

  logger.info(`[QA Harness] 📊 Stats:`);
  logger.info(`  - Decision packets: ${packetCount?.count || 0}`);
  logger.info(`  - Closed trades: ${tradeCount?.count || 0}`);
}

main().catch(error => {
  logger.error('[QA Harness] Fatal error:', error);
  process.exit(1);
});
