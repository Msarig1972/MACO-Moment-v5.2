// @ts-nocheck
/* eslint-disable no-console */

/**
 * Inspect the actual database file being used by the harness
 */

import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

async function inspectSchema(): Promise<void> {
  // Find the most recent QA database
  const dataDir = path.join(process.cwd(), 'data');
  const files = fs.readdirSync(dataDir);
  const qaFiles = files.filter(f => f.startsWith('main-qa-2026') && f.endsWith('.db'));
  qaFiles.sort().reverse();
  
  if (qaFiles.length === 0) {
    console.log('No QA database files found');
    return;
  }
  
  const dbPath = path.join(dataDir, qaFiles[0]);
  console.log(`Inspecting: ${dbPath}\n`);
  
  const db = new Database(dbPath, { readonly: true });
  
  // Get schema
  const schema = db.prepare(`PRAGMA table_info(ph_decision_packets)`).all();
  
  console.log('ph_decision_packets schema:');
  console.log('='.repeat(80));
  schema.forEach((col: any, idx: number) => {
    console.log(`${idx + 1}. ${col.name.padEnd(20)} ${col.type.padEnd(10)} ${col.notnull ? 'NOT NULL' : 'NULL    '} ${col.pk ? 'PK' : '  '} default=${col.dflt_value}`);
  });
  console.log('='.repeat(80));
  console.log(`\nTotal columns: ${schema.length}`);
  console.log(`Expected INSERT column count (excluding id): ${schema.length - 1}`);
  
  // List the column names for INSERT
  const insertCols = schema.filter((c: any) => c.name !== 'id').map((c: any) => c.name);
  console.log(`\nColumn names for INSERT:\n${insertCols.join(', ')}\n`);
  
  db.close();
}

inspectSchema().catch((err: any) => {
  console.error('Error:', err.message);
  process.exit(1);
});
