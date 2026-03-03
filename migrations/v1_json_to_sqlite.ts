/**
 * Migration v1: JSON Files → SQLite Database
 * 
 * This script migrates existing JSON configuration files to SQLite:
 * - *_soldiers.json → soldiers table + trade_logs + signal_logs
 * - accountConfig.json → accounts + profiles tables
 * - strategyConfig.json → strategies table
 * 
 * Features:
 * - Creates backup of all JSON files before migration
 * - Idempotent: Can be run multiple times safely
 * - Preserves all data structures
 * 
 * Run: npx ts-node --transpile-only migrations/v1_json_to_sqlite.ts
 */

import fs from 'fs';
import path from 'path';
import { db } from '../src/database/Database';

const CONFIG_DIR = path.join(process.cwd(), 'config');
const BACKUP_DIR = path.join(CONFIG_DIR, 'json_backup_v1');
const MIGRATION_NAME = 'v1_json_to_sqlite';

interface MigrationStats {
  accounts: number;
  profiles: number;
  strategies: number;
  soldiers: number;
  tradeLogs: number;
  signalLogs: number;
  errors: string[];
}

async function backupJsonFiles(): Promise<string[]> {
  const backedUp: string[] = [];
  
  // Create backup directory
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }
  
  // Get all JSON files in config directory
  const files = fs.readdirSync(CONFIG_DIR).filter(f => f.endsWith('.json'));
  
  for (const file of files) {
    const sourcePath = path.join(CONFIG_DIR, file);
    const backupPath = path.join(BACKUP_DIR, file);
    
    // Skip if already backed up
    if (fs.existsSync(backupPath)) {
      console.log(`  ⏭️  Backup exists: ${file}`);
      continue;
    }
    
    try {
      fs.copyFileSync(sourcePath, backupPath);
      backedUp.push(file);
      console.log(`  ✅ Backed up: ${file}`);
    } catch (err) {
      console.error(`  ❌ Failed to backup ${file}:`, err);
    }
  }
  
  return backedUp;
}

async function migrateAccountConfig(stats: MigrationStats): Promise<void> {
  const configPaths = [
    path.join(CONFIG_DIR, 'accountConfig.json'),
    path.join(CONFIG_DIR, 'accountConfig.json.json')
  ];
  
  let configPath: string | null = null;
  for (const p of configPaths) {
    if (fs.existsSync(p)) {
      configPath = p;
      break;
    }
  }
  
  if (!configPath) {
    console.log('  ⏭️  No accountConfig.json found');
    return;
  }
  
  try {
    const content = fs.readFileSync(configPath, 'utf-8');
    const config = JSON.parse(content);
    
    // Handle array format (legacy) or object format
    if (Array.isArray(config)) {
      // Legacy format: array of accounts (also current format)
      for (const account of config) {
        const accountId = account.id || account.AccountID || account.accountId;
        if (!accountId) {
          console.log(`  ⚠️ Skipping account without ID`);
          continue;
        }
        db.saveAccount({
          id: accountId,
          accountId: accountId,
          exchange: account.exchange || account.Exchange || 'binance',
          apiKey: account.apiKey || account.APIKey || '',
          apiSecret: account.apiSecret || account.APISecret || '',
          password: account.password || account.Password,
          subAccount: account.subAccount || account.SubAccount,
          riskProfileLink: account.riskProfile || account.RiskProfileLink || account.riskProfileLink || 'default'
        });
        stats.accounts++;
      }
    } else if (config.accounts) {
      // Nested format: { accounts: [], profiles: {} }
      for (const account of config.accounts) {
        const accountId = account.id || account.AccountID || account.accountId;
        if (!accountId) {
          console.log(`  ⚠️ Skipping account without ID`);
          continue;
        }
        db.saveAccount({
          id: accountId,
          accountId: accountId,
          exchange: account.exchange || account.Exchange || 'binance',
          apiKey: account.apiKey || account.APIKey || '',
          apiSecret: account.apiSecret || account.APISecret || '',
          password: account.password || account.Password,
          subAccount: account.subAccount || account.SubAccount,
          riskProfileLink: account.riskProfile || account.RiskProfileLink || account.riskProfileLink || 'default'
        });
        stats.accounts++;
      }
      
      // Migrate profiles
      if (config.profiles) {
        for (const [profileKey, profile] of Object.entries(config.profiles)) {
          const p = profile as any;
          db.saveProfile({
            name: p.Name || p.name || profileKey,
            profileKey: profileKey,
            soldiers: p.Soldiers || p.soldiers || 5,
            initialCapitalU: p.InitialCapitalU || p.initialCapitalU || 10,
            goalTarget: p.GoalTarget || p.goalTarget || 100,
            reinvestPercent: p.ReinvestPercent || p.reinvestPercent || 100,
            leverage: p.Leverage || p.leverage || 6,
            direction: p.Direction || p.direction || 'both'
          });
          stats.profiles++;
        }
      }
    }
    
    console.log(`  ✅ Migrated accountConfig: ${stats.accounts} accounts, ${stats.profiles} profiles`);
  } catch (err) {
    const errorMsg = `Failed to migrate accountConfig: ${err}`;
    stats.errors.push(errorMsg);
    console.error(`  ❌ ${errorMsg}`);
  }
}

async function migrateStrategyConfigs(stats: MigrationStats): Promise<void> {
  // Find all strategy config files
  const files = fs.readdirSync(CONFIG_DIR).filter(f => 
    f.includes('strategyConfig') && f.endsWith('.json') && !f.includes('.example') && !f.includes('.schema')
  );
  
  for (const file of files) {
    try {
      const filePath = path.join(CONFIG_DIR, file);
      const content = fs.readFileSync(filePath, 'utf-8');
      const config = JSON.parse(content);
      
      // Determine account ID from filename
      let accountId = '__global__';
      if (file !== 'strategyConfig.json' && file !== 'strategyConfig.json.json') {
        // Format: {accountId}_strategyConfig.json
        accountId = file.replace('_strategyConfig.json.json', '').replace('_strategyConfig.json', '');
      }
      
      db.saveStrategyConfig(accountId, config);
      stats.strategies++;
      console.log(`  ✅ Migrated strategy config: ${file} → ${accountId}`);
    } catch (err) {
      const errorMsg = `Failed to migrate ${file}: ${err}`;
      stats.errors.push(errorMsg);
      console.error(`  ❌ ${errorMsg}`);
    }
  }
}

async function migrateSoldierFiles(stats: MigrationStats): Promise<void> {
  // Find all soldier files
  const files = fs.readdirSync(CONFIG_DIR).filter(f => 
    f.endsWith('_soldiers.json') && !f.includes('_backup')
  );
  
  for (const file of files) {
    try {
      const filePath = path.join(CONFIG_DIR, file);
      const content = fs.readFileSync(filePath, 'utf-8');
      const soldiers = JSON.parse(content);
      
      if (!Array.isArray(soldiers)) {
        console.log(`  ⏭️  ${file}: Not an array, skipping`);
        continue;
      }
      
      for (const soldier of soldiers) {
        // Save soldier record
        db.saveSoldier({
          id: soldier.id,
          accountId: soldier.accountId,
          symbol: soldier.symbol,
          mode: soldier.mode || 'paper',
          status: soldier.status || 'paused',
          direction: soldier.direction || 'both',
          capital: soldier.capital || 0,
          leverage: soldier.leverage || 1,
          timeframe: soldier.timeframe || '3m',
          marketType: soldier.marketType,
          strategy: soldier.strategy || {},
          position: soldier.position || 'flat',
          entryPrice: soldier.entryPrice,
          entryTime: soldier.entryTime,
          equity: soldier.equity ?? 1.0,
          totalTrades: soldier.totalTrades || 0,
          winningTrades: soldier.winningTrades || 0,
          lastProcessedCandleTimestamp: soldier.lastProcessedCandleTimestamp,
          prevFastMA: soldier.prevFastMA,
          prevSlowMA: soldier.prevSlowMA,
          currentFastMA: soldier.currentFastMA,
          currentSlowMA: soldier.currentSlowMA,
          reinvestmentRate: soldier.reinvestmentRate ?? 0.5,
          initialCapital: soldier.initialCapital || soldier.capital || 0,
          lastReconfigTimestamp: soldier.lastReconfigTimestamp,
          pendingReconfigure: soldier.pendingReconfigure,
          autoOptimize: soldier.autoOptimize || false,
          autoOptimizeBacktestDays: soldier.autoOptimizeBacktestDays || 2,
          lastReoptimizeTimestamp: soldier.lastReoptimizeTimestamp,
          reoptimizeCount: soldier.reoptimizeCount || 0,
          createdAt: soldier.createdAt
        });
        stats.soldiers++;
        
        // Migrate trade logs
        if (soldier.tradeLog && Array.isArray(soldier.tradeLog)) {
          db.replaceTradeLogs(soldier.id, soldier.tradeLog);
          stats.tradeLogs += soldier.tradeLog.length;
        }
        
        // Migrate signal logs
        if (soldier.signalLog && Array.isArray(soldier.signalLog)) {
          db.replaceSignalLogs(soldier.id, soldier.signalLog);
          stats.signalLogs += soldier.signalLog.length;
        }
      }
      
      console.log(`  ✅ Migrated ${file}: ${soldiers.length} soldiers`);
    } catch (err) {
      const errorMsg = `Failed to migrate ${file}: ${err}`;
      stats.errors.push(errorMsg);
      console.error(`  ❌ ${errorMsg}`);
    }
  }
}

async function runMigration(): Promise<void> {
  console.log('');
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('  📦 MACO Moment v5.2 - Migration v1: JSON → SQLite');
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('');
  
  const startTime = Date.now();
  
  // Initialize database
  console.log('📁 Initializing SQLite database...');
  await db.initialize();
  
  // Check if migration already run
  if (db.hasMigrationRun(MIGRATION_NAME)) {
    console.log('');
    console.log('⏭️  Migration already completed. Skipping.');
    console.log('   To re-run, delete the migration record from the database.');
    console.log('');
    
    const stats = db.getStats();
    console.log('📊 Current database stats:');
    console.log(`   - Soldiers: ${stats.soldiers}`);
    console.log(`   - Accounts: ${stats.accounts}`);
    console.log(`   - Trade logs: ${stats.tradeLogs}`);
    console.log(`   - Signal logs: ${stats.signalLogs}`);
    return;
  }
  
  const stats: MigrationStats = {
    accounts: 0,
    profiles: 0,
    strategies: 0,
    soldiers: 0,
    tradeLogs: 0,
    signalLogs: 0,
    errors: []
  };
  
  // Step 1: Backup JSON files
  console.log('');
  console.log('📋 Step 1: Backing up JSON files...');
  const backedUp = await backupJsonFiles();
  console.log(`   Backed up ${backedUp.length} new files to ${BACKUP_DIR}`);
  
  // Step 2: Migrate account configuration
  console.log('');
  console.log('👤 Step 2: Migrating account configuration...');
  await migrateAccountConfig(stats);
  
  // Step 3: Migrate strategy configurations
  console.log('');
  console.log('📈 Step 3: Migrating strategy configurations...');
  await migrateStrategyConfigs(stats);
  
  // Step 4: Migrate soldiers
  console.log('');
  console.log('🎖️  Step 4: Migrating soldiers...');
  await migrateSoldierFiles(stats);
  
  // Record migration as complete
  if (stats.errors.length === 0) {
    db.recordMigration(MIGRATION_NAME);
  }
  
  const duration = Date.now() - startTime;
  
  // Summary
  console.log('');
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('  📊 Migration Summary');
  console.log('═══════════════════════════════════════════════════════════════');
  console.log(`   ✅ Accounts migrated:    ${stats.accounts}`);
  console.log(`   ✅ Profiles migrated:    ${stats.profiles}`);
  console.log(`   ✅ Strategies migrated:  ${stats.strategies}`);
  console.log(`   ✅ Soldiers migrated:    ${stats.soldiers}`);
  console.log(`   ✅ Trade logs migrated:  ${stats.tradeLogs}`);
  console.log(`   ✅ Signal logs migrated: ${stats.signalLogs}`);
  console.log(`   ⏱️  Duration:            ${duration}ms`);
  
  if (stats.errors.length > 0) {
    console.log('');
    console.log('   ⚠️  Errors:');
    for (const err of stats.errors) {
      console.log(`      - ${err}`);
    }
  }
  
  console.log('');
  console.log('═══════════════════════════════════════════════════════════════');
  
  if (stats.errors.length === 0) {
    console.log('  ✅ Migration completed successfully!');
    console.log('');
    console.log('  📝 Note: Original JSON files preserved in:');
    console.log(`     ${BACKUP_DIR}`);
    console.log('');
    console.log('  🚀 The system will now use SQLite for all data operations.');
  } else {
    console.log('  ⚠️  Migration completed with errors. Check logs above.');
    console.log('     Migration NOT marked as complete - will retry on next run.');
  }
  
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('');
}

// Run migration if executed directly
if (require.main === module) {
  runMigration()
    .then(() => {
      process.exit(0);
    })
    .catch((err) => {
      console.error('Migration failed:', err);
      process.exit(1);
    });
}

export { runMigration, MigrationStats };
