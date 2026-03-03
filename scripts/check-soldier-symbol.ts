/**
 * Check soldier record to diagnose symbol normalization bug
 */

import { db } from '../src/database/Database';

async function main() {
  await db.initialize();
  const database = db.getDatabase();

  const soldierId = 'PH_PAPER_1771433213573_SSK2';
  
  console.log('Checking soldier:', soldierId);
  console.log('='.repeat(80));

  const soldier = database.prepare(`
    SELECT id, symbol, strategyType, status, mode, phStateJson
    FROM soldiers
    WHERE id = ?
  `).get(soldierId) as any;

  if (!soldier) {
    console.log('❌ Soldier not found');
    return;
  }

  console.log('\nSoldier Record:');
  console.log(`  ID:           ${soldier.id}`);
  console.log(`  Symbol:       "${soldier.symbol}"`);
  console.log(`  Strategy:     ${soldier.strategyType}`);
  console.log(`  Status:       ${soldier.status}`);
  console.log(`  Mode:         ${soldier.mode}`);
  
  // Check for malformed patterns
  const hasDualSlash = soldier.symbol.includes('//');
  const hasTripleColon = soldier.symbol.includes(':::');
  const hasColon = soldier.symbol.includes(':');
  
  console.log('\nSymbol Analysis:');
  console.log(`  Contains //   : ${hasDualSlash ? '❌ YES' : '✅ NO'}`);
  console.log(`  Contains :::  : ${hasTripleColon ? '❌ YES' : '✅ NO'}`);
  console.log(`  Contains :    : ${hasColon ? '⚠️  YES' : '✅ NO'}`);
  console.log(`  Length:       ${soldier.symbol.length}`);
  
  // Show hex bytes to see invisible characters
  const bytes = Buffer.from(soldier.symbol).toString('hex');
  console.log(`  Hex bytes:    ${bytes}`);
  
  // Expected normalized format
  const normalized = soldier.symbol.replace('//', '/').replace(':::', ':').split(':')[0];
  console.log(`  Normalized:   "${normalized}"`);
  
  console.log('\n' + '='.repeat(80));
  console.log('DIAGNOSIS:');
  
  if (hasDualSlash || hasTripleColon) {
    console.log('❌ BAD SYMBOL STORED IN DATABASE');
    console.log('   The soldier record itself contains malformed symbol.');
    console.log('   This likely came from CCXT market data or manual creation.');
  } else if (hasColon) {
    console.log('⚠️  CCXT UNIFIED FORMAT STORED');
    console.log('   Symbol uses CCXT unified format (BASE/QUOTE:SETTLE).');
    console.log('   Needs normalization before exchange API calls.');
  } else {
    console.log('✅ SYMBOL FORMAT OK IN DATABASE');
    console.log('   Issue must be runtime conversion adding slashes/colons.');
  }
  
  console.log('\n' + '='.repeat(80));
}

main().catch(console.error);
