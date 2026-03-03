/**
 * Safely disable or remove a soldier
 * Usage: npx tsx scripts/disable-soldier.ts <soldierId> [--delete]
 */

import { db } from '../src/database/Database';

async function main() {
  const args = process.argv.slice(2);
  const soldierId = args[0];
  const shouldDelete = args.includes('--delete');

  if (!soldierId) {
    console.error('Usage: npx tsx scripts/disable-soldier.ts <soldierId> [--delete]');
    console.error('');
    console.error('Options:');
    console.error('  --delete    Permanently delete soldier (default: pause)');
    process.exit(1);
  }

  await db.initialize();
  const database = db.getDatabase();

  // Check soldier exists
  const soldier = database.prepare(`
    SELECT id, symbol, strategyType, status, mode
    FROM soldiers
    WHERE id = ?
  `).get(soldierId) as any;

  if (!soldier) {
    console.error(`❌ Soldier not found: ${soldierId}`);
    process.exit(1);
  }

  console.log('Found soldier:');
  console.log(`  ID:       ${soldier.id}`);
  console.log(`  Symbol:   ${soldier.symbol}`);
  console.log(`  Strategy: ${soldier.strategyType}`);
  console.log(`  Status:   ${soldier.status}`);
  console.log(`  Mode:     ${soldier.mode}`);
  console.log('');

  if (shouldDelete) {
    // PERMANENT DELETE
    console.log('⚠️  WARNING: This will PERMANENTLY DELETE the soldier.');
    console.log('   Trade logs will be preserved (SET NULL due to ON DELETE SET NULL).');
    console.log('   Decision packets will be deleted (CASCADE).');
    console.log('');
    
    const result = database.prepare(`DELETE FROM soldiers WHERE id = ?`).run(soldierId);
    
    if (result.changes > 0) {
      console.log(`✅ Soldier ${soldierId} permanently deleted`);
      console.log('   Trade logs preserved with soldierId=NULL');
    } else {
      console.log(`❌ Failed to delete soldier`);
    }
  } else {
    // SAFE PAUSE (recommended)
    console.log('🛑 Pausing soldier (safe - can be re-enabled later)...');
    
    const result = database.prepare(`
      UPDATE soldiers 
      SET status = 'stopped'
      WHERE id = ?
    `).run(soldierId);
    
    if (result.changes > 0) {
      console.log(`✅ Soldier ${soldierId} stopped (will not be processed)`);
      console.log('   To re-enable: UPDATE soldiers SET status = "active" WHERE id = "${soldierId}"');
    } else {
      console.log(`❌ Failed to stop soldier`);
    }
  }
}

main().catch(console.error);
