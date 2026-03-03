// @ts-nocheck
/* eslint-disable no-console */

/**
 * Debug script to inspect ph_decision_packets table schema
 */

import path from 'path';
import { db } from '../src/database/Database';

const TEST_DB_PATH = path.join(process.cwd(), 'data', `schema-test-${Date.now()}.db`);

async function debugSchema(): Promise<void> {
  console.log('Debugging ph_decision_packets schema...\n');

  try {
    // Override DB path
    (db as any).dbPath = TEST_DB_PATH;
    
    // Initialize
    await db.initialize();
    console.log('✅ Database initialized\n');

    // Get schema
    const database = db.getDatabase();
    const schema = database.prepare(`PRAGMA table_info(ph_decision_packets)`).all();
    
    console.log('ph_decision_packets table schema:');
    console.log('='.repeat(80));
    schema.forEach((col: any, idx: number) => {
      console.log(`${idx + 1}. ${col.name} (${col.type}) - ${col.notnull ? 'NOT NULL' : 'NULL'} ${col.pk ? 'PRIMARY KEY' : ''}`);
    });
    console.log('='.repeat(80));
    console.log(`\nTotal columns: ${schema.length}`);
    console.log(`Columns to INSERT (excluding id): ${schema.length - 1}\n`);

  } catch (err: any) {
    console.error('\n❌ ERROR:');
    console.error(`   ${err.message}\n`);
    process.exit(1);
  }
}

debugSchema().catch((err: any) => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
