// @ts-nocheck
/* eslint-disable no-console */

/**
 * Check progress of running QA harness
 */

import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

async function checkProgress(): Promise<void> {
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
  console.log(`Checking: ${dbPath}\n`);
  
  const db = new Database(dbPath, { readonly: true });
  
  // Check packets
  const packetCount = db.prepare('SELECT COUNT(*) as count FROM ph_decision_packets').get() as any;
  console.log(`✅ Decision packets written: ${packetCount.count}`);
  
  // Check unique checkpoints
  const checkpoints = db.prepare(`
    SELECT COUNT(DISTINCT checkpointTs) as count 
    FROM ph_decision_packets 
    WHERE checkpointTs IS NOT NULL
  `).get() as any;
  console.log(`✅ Unique checkpoints: ${checkpoints.count}`);
  
  // Check symbols
  const symbols = db.prepare(`
    SELECT DISTINCT symbol FROM ph_decision_packets
  `).all() as any[];
  console.log(`✅ Symbols processed: ${symbols.map(s => s.symbol).join(', ')}`);
  
  // Check decisions
  const decisions = db.prepare(`
    SELECT decision, COUNT(*) as count 
    FROM ph_decision_packets 
    GROUP BY decision
  `).all() as any[];
  console.log('\n✅ Decision breakdown:');
  decisions.forEach(d => console.log(`   ${d.decision}: ${d.count}`));
  
  // Check latest packet
  const latest = db.prepare(`
    SELECT symbol, decision, checkpointTs, timestamp
    FROM ph_decision_packets 
    ORDER BY timestamp DESC 
    LIMIT 1
  `).get() as any;
  
  if (latest) {
    console.log(`\n✅ Latest packet: ${latest.symbol} @ ${new Date(latest.timestamp).toISOString()}`);
    console.log(`   Decision: ${latest.decision}`);
    console.log(`   Checkpoint: ${latest.checkpointTs ? new Date(latest.checkpointTs).toISOString() : 'N/A'}`);
  }
  
  db.close();
}

checkProgress().catch((err: any) => {
  console.error('Error:', err.message);
  process.exit(1);
});
