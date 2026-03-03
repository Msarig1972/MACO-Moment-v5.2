/**
 * QA Script 7: Verify Export Integrity
 * 
 * Checks:
 * - exports/YYYY-MM-DD folder contains all required CSVs
 * - Counts are consistent between DB and CSVs
 */

import * as fs from 'fs';
import * as path from 'path';
import { db } from '../src/database/Database';

async function main() {
  console.log('='.repeat(80));
  console.log('QA CHECK 7: EXPORT INTEGRITY');
  console.log('='.repeat(80));

  const exportsDir = path.join(process.cwd(), 'exports');

  // Check if exports directory exists
  console.log('\n[1] Checking exports directory...\n');
  
  if (!fs.existsSync(exportsDir)) {
    console.log('⚠️  WARNING: exports/ directory does not exist');
    console.log('   Run ph:harness:export to create exports\n');
    return;
  }

  // List all export folders
  const exportFolders = fs.readdirSync(exportsDir)
    .filter(name => {
      const fullPath = path.join(exportsDir, name);
      return fs.statSync(fullPath).isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(name);
    })
    .sort()
    .reverse();

  if (exportFolders.length === 0) {
    console.log('⚠️  No export folders found in exports/');
    console.log('   Run ph:harness:export to create exports\n');
    return;
  }

  console.log(`Found ${exportFolders.length} export folder(s):`);
  exportFolders.forEach(folder => console.log(`  - ${folder}`));

  // Check the most recent export
  const latestExport = exportFolders[0];
  const latestExportPath = path.join(exportsDir, latestExport);

  console.log(`\n[2] Analyzing latest export: ${latestExport}\n`);

  const requiredFiles = [
    'packets.csv',
    'packets.ndjson',
    'trades.csv',
    'daily_summary.csv',
    'reason_breakdown.csv',
    'data_recovery_usage.csv'
  ];

  const filesPresent: Record<string, boolean> = {};
  const fileSizes: Record<string, number> = {};

  requiredFiles.forEach(filename => {
    const filepath = path.join(latestExportPath, filename);
    const exists = fs.existsSync(filepath);
    filesPresent[filename] = exists;
    if (exists) {
      const stats = fs.statSync(filepath);
      fileSizes[filename] = stats.size;
    } else {
      fileSizes[filename] = 0;
    }
  });

  // Print file check results
  console.log('Required files:');
  requiredFiles.forEach(filename => {
    const status = filesPresent[filename] ? '✅' : '❌';
    const size = fileSizes[filename];
    const sizeStr = size > 0 ? `${(size / 1024).toFixed(1)} KB` : 'N/A';
    console.log(`  ${status} ${filename.padEnd(25)} ${sizeStr}`);
  });

  const allPresent = requiredFiles.every(f => filesPresent[f]);
  if (allPresent) {
    console.log('\n✅ PASS: All required files present');
  } else {
    console.log('\n❌ FAIL: Some required files missing');
  }

  // Check consistency between DB and exports
  console.log('\n[3] Checking DB vs export consistency...\n');

  const database = db.getDatabase();

  // Count packets in DB
  const dbPacketCount = database.prepare(`
    SELECT COUNT(*) as count FROM ph_decision_packets
  `).get() as any;

  // Count lines in packets.csv (minus header)
  if (filesPresent['packets.csv']) {
    const packetsPath = path.join(latestExportPath, 'packets.csv');
    const packetsCsv = fs.readFileSync(packetsPath, 'utf-8');
    const packetsCsvLines = packetsCsv.split('\n').filter(line => line.trim().length > 0);
    const csvPacketCount = packetsCsvLines.length - 1; // Minus header

    console.log(`Packets in DB:        ${dbPacketCount.count}`);
    console.log(`Packets in CSV:       ${csvPacketCount}`);
    console.log(`Match:                ${dbPacketCount.count === csvPacketCount ? '✅ YES' : '⚠️  NO (partial export?)'}`);
  }

  // Count trades in DB
  const dbTradeCount = database.prepare(`
    SELECT COUNT(*) as count FROM ph_paper_trades WHERE status = 'closed'
  `).get() as any;

  // Count lines in trades.csv
  if (filesPresent['trades.csv']) {
    const tradesPath = path.join(latestExportPath, 'trades.csv');
    const tradesCsv = fs.readFileSync(tradesPath, 'utf-8');
    const tradesCsvLines = tradesCsv.split('\n').filter(line => line.trim().length > 0);
    const csvTradeCount = tradesCsvLines.length - 1;

    console.log(`\nTrades in DB:         ${dbTradeCount.count}`);
    console.log(`Trades in CSV:        ${csvTradeCount}`);
    console.log(`Match:                ${dbTradeCount.count === csvTradeCount ? '✅ YES' : '⚠️  NO (partial export?)'}`);
  }

  // Show sample lines from each file
  console.log('\n[4] Sample data from exports...\n');

  requiredFiles.forEach(filename => {
    if (filesPresent[filename]) {
      const filepath = path.join(latestExportPath, filename);
      const content = fs.readFileSync(filepath, 'utf-8');
      const lines = content.split('\n').filter(l => l.trim().length > 0);
      
      console.log(`${filename}:`);
      console.log(`  Total lines: ${lines.length}`);
      if (lines.length > 1) {
        console.log(`  Header:      ${lines[0].substring(0, 80)}${lines[0].length > 80 ? '...' : ''}`);
        console.log(`  First row:   ${lines[1].substring(0, 80)}${lines[1].length > 80 ? '...' : ''}`);
      }
      console.log('');
    }
  });

  console.log('='.repeat(80));
  console.log('QA CHECK 7 COMPLETE');
  console.log('='.repeat(80) + '\n');
}

main().catch(console.error);
