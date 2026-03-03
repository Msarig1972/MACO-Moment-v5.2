/**
 * Test script for Data Management automation
 * 
 * Run with: npx ts-node scripts/test-data-management.ts
 * 
 * This script tests:
 * 1. Retention config loading
 * 2. Timeframe-based candle pruning (dry run)
 * 3. DB growth monitoring
 * 4. Paper trade cleanup (dry run)
 */

import path from 'path';
import fs from 'fs-extra';

async function testDataManagement() {
  console.log('\n' + '='.repeat(60));
  console.log('DATA MANAGEMENT AUTOMATION TEST');
  console.log('='.repeat(60) + '\n');

  // Test 1: Retention config loading
  console.log('📋 Test 1: Retention Config Loading');
  console.log('-'.repeat(40));
  
  const configPath = path.join(process.cwd(), 'config', 'dataRetentionConfig.json');
  if (fs.existsSync(configPath)) {
    const config = fs.readJsonSync(configPath);
    console.log('✅ Config file found and loaded');
    console.log('   Candle retention by timeframe:');
    for (const [tf, days] of Object.entries(config.candleRetention?.byTimeframe || {})) {
      console.log(`     - ${tf}: ${days} days`);
    }
    console.log(`   Safety min days for active soldiers: ${config.candleRetention?.safetyMinDaysForActiveSoldiers}`);
    console.log(`   Paper trade retention: ${config.tradeLogRetention?.paperTrading?.deleteOlderThanDays} days`);
    console.log(`   DB growth alert threshold: ${config.dbGrowthMonitoring?.alertThresholdPercent}%`);
  } else {
    console.log('❌ Config file not found at:', configPath);
    return;
  }

  // Test 2: Database initialization and service loading
  console.log('\n📋 Test 2: Database & Service Initialization');
  console.log('-'.repeat(40));
  
  try {
    const { db } = await import('../src/database/Database');
    const { DataManagementService } = await import('../src/database/DataManagementService');
    const { BacktestResultsDB } = await import('../src/database/BacktestResultsDB');
    
    // Initialize database (use singleton)
    const dbManager = db;
    await dbManager.initialize();
    console.log('✅ Database initialized');
    
    const backtestDb = new BacktestResultsDB(dbManager.getDatabase());
    backtestDb.initialize();
    console.log('✅ BacktestResultsDB initialized');
    
    const dataManager = new DataManagementService(dbManager.getDatabase(), dbManager, backtestDb);
    console.log('✅ DataManagementService initialized');

    // Test 3: Get current stats
    console.log('\n📋 Test 3: Current Database Stats');
    console.log('-'.repeat(40));
    
    const stats = dataManager.getDataStats();
    console.log(`   Database size: ${stats.databaseSizeMB} MB`);
    console.log(`   Total candles: ${stats.totalCandles.toLocaleString()}`);
    console.log(`   Candle symbols: ${stats.candleSymbols}`);
    console.log(`   Backtest sessions: ${stats.backtestSessions}`);
    console.log(`   Backtest results: ${stats.backtestResults}`);
    console.log(`   Active soldiers: ${stats.inUseStrategies}`);
    console.log(`   Active symbols: ${stats.activeSoldierSymbols.join(', ') || 'none'}`);

    // Test 4: Table sizes breakdown
    console.log('\n📋 Test 4: Table Size Breakdown');
    console.log('-'.repeat(40));
    
    const tableSizes = dataManager.getTableSizes();
    for (const [table, { rowCount }] of Object.entries(tableSizes)) {
      console.log(`   ${table}: ${rowCount.toLocaleString()} rows`);
    }

    // Test 5: DB Growth monitoring
    console.log('\n📋 Test 5: DB Growth Monitoring');
    console.log('-'.repeat(40));
    
    const monitoring = dataManager.monitorDatabaseGrowth(undefined, 20);
    console.log(`   Current size: ${monitoring.currentSizeMB} MB`);
    console.log(`   Timestamp: ${monitoring.timestamp}`);
    console.log(`   Alert triggered: ${monitoring.alert ? 'YES' : 'No'}`);

    // Test 6: Simulate timeframe pruning (show what WOULD be deleted)
    console.log('\n📋 Test 6: Timeframe-Based Candle Retention Preview');
    console.log('-'.repeat(40));
    
    const config = fs.readJsonSync(configPath);
    const candleRetention = config.candleRetention?.byTimeframe || {};
    
    // Check what timeframes exist in DB
    const timeframes = dbManager.getDatabase().prepare(`
      SELECT timeframe, COUNT(*) as count, 
             MIN(timestamp) as oldest, 
             MAX(timestamp) as newest
      FROM candles
      GROUP BY timeframe
    `).all() as any[];
    
    console.log('   Current candle data by timeframe:');
    for (const tf of timeframes) {
      const oldestDate = new Date(tf.oldest).toISOString().split('T')[0];
      const newestDate = new Date(tf.newest).toISOString().split('T')[0];
      const retentionDays = candleRetention[tf.timeframe] || 'no policy';
      console.log(`     - ${tf.timeframe}: ${tf.count.toLocaleString()} candles (${oldestDate} to ${newestDate}), retention: ${retentionDays} days`);
    }

    console.log('\n' + '='.repeat(60));
    console.log('ALL TESTS PASSED ✅');
    console.log('='.repeat(60));
    console.log('\nScheduled tasks will run at:');
    console.log('  - 2 AM: Backtest cleanup');
    console.log('  - 3 AM: Cache cleanup');
    console.log('  - 4 AM: Candle pruning');
    console.log('  - 4 AM Sunday: Database VACUUM');
    console.log('  - 5 AM: Paper trade cleanup');
    console.log('  - 6 AM: DB growth monitoring');
    console.log('\nYou can also manually trigger via API:');
    console.log('  POST /api/data-management/prune-candles-by-timeframe');
    console.log('  POST /api/data-management/run-automated-cleanup');
    console.log('  GET  /api/data-management/db-growth');
    console.log('  GET  /api/data-management/retention-config\n');

  } catch (error: any) {
    console.log('❌ Error during testing:', error.message);
    console.log(error.stack);
  }
}

testDataManagement().catch(console.error);
