#!/usr/bin/env ts-node
/**
 * Migration Script: Fix double .json.json extension issue
 */

import * as fs from 'fs-extra';
import * as path from 'path';

async function migrateConfigs() {
  console.log('🔧 Starting config migration...\n');
  
  const projectRoot = path.resolve(__dirname, '..');
  const configDir = path.join(projectRoot, 'config');
  
  // Files to migrate
  const migrations = [
    {
      old: 'accountConfig.json.json',
      new: 'accountConfig.json',
      description: 'Account configuration'
    },
    {
      old: 'strategyConfig.json.json', 
      new: 'strategyConfig.json',
      description: 'Strategy configuration'
    }
  ];
  
  for (const migration of migrations) {
    const oldPath = path.join(configDir, migration.old);
    const newPath = path.join(configDir, migration.new);
    
    console.log(`📁 Checking ${migration.description}...`);
    
    if (await fs.pathExists(oldPath)) {
      try {
        // Read the old file
        const data = await fs.readJson(oldPath);
        
        // Check if new file already exists
        if (await fs.pathExists(newPath)) {
          // Backup the existing new file
          const backupPath = `${newPath}.backup-${Date.now()}`;
          await fs.copy(newPath, backupPath);
          console.log(`  ⚠️  Backed up existing ${migration.new} to ${path.basename(backupPath)}`);
        }
        
        // Write to new location
        await fs.writeJson(newPath, data, { spaces: 2 });
        console.log(`  ✅ Migrated ${migration.old} → ${migration.new}`);
        
        // Keep the old file for now (don't delete)
        console.log(`  ℹ️  Keeping ${migration.old} for backward compatibility`);
        
      } catch (error: any) {
        console.error(`  ❌ Failed to migrate ${migration.old}: ${error.message}`);
      }
    } else if (await fs.pathExists(newPath)) {
      console.log(`  ✅ Already using correct filename: ${migration.new}`);
    } else {
      console.log(`  ⚠️  No config file found for ${migration.description}`);
    }
  }
  
  console.log('\n✅ Migration complete!');
  console.log('ℹ️  The system now uses the standard .json extension');
  console.log('ℹ️  Old .json.json files are kept for backward compatibility\n');
}

// Run migration
migrateConfigs().catch(error => {
  console.error('Migration failed:', error);
  process.exit(1);
});
