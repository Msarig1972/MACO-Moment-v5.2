// @ts-nocheck
/**
 * Verification script to ensure MACO Moment v5.2 is properly configured
 */

import path from 'path';
import fs from 'fs-extra';
import { Logger } from '../src/utils/Logger';

async function verifySetup(): Promise<boolean> {
  const logger = Logger.getInstance();
  let allGood = true;
  
  console.log('\n' + '='.repeat(60));
  console.log('MACO Moment v5.2 - Setup Verification');
  console.log('='.repeat(60) + '\n');
  
  // 1. Check account config
  console.log('1. Checking account configuration...');
  const accountPath = path.resolve(__dirname, '..', 'config', 'accountConfig.json.json');
  if (!fs.existsSync(accountPath)) {
    console.error('   ❌ accountConfig.json.json not found!');
    allGood = false;
  } else {
    try {
      const accountConfig = await fs.readJson(accountPath);
      if (!Array.isArray(accountConfig) || accountConfig.length === 0) {
        console.error('   ❌ accountConfig.json.json is empty or invalid!');
        allGood = false;
      } else {
        const account = accountConfig[0];
        if (account.apiKey && account.apiSecret && account.exchange === 'binance') {
          console.log('   ✅ Binance API credentials found');
          console.log(`      Account ID: ${account.accountID || 'Binance-Primary'}`);
          console.log(`      API Key: ${account.apiKey.substring(0, 10)}...`);
        } else {
          console.error('   ❌ Invalid Binance configuration!');
          allGood = false;
        }
      }
    } catch (e) {
      console.error('   ❌ Error reading accountConfig.json.json:', e.message);
      allGood = false;
    }
  }
  
  // 2. Check strategy config
  console.log('\n2. Checking strategy configuration...');
  const strategyPath = path.resolve(__dirname, '..', 'config', 'strategyConfig.json.json');
  if (!fs.existsSync(strategyPath)) {
    console.error('   ❌ strategyConfig.json.json not found!');
    allGood = false;
  } else {
    try {
      const strategyConfig = await fs.readJson(strategyPath);
      const checks = [
        { field: 'topNScan', expected: 'number', actual: typeof strategyConfig.topNScan },
        { field: 'soldiers', expected: 'object', actual: typeof strategyConfig.soldiers },
        { field: 'timeframes', expected: 'array', actual: Array.isArray(strategyConfig.timeframes) ? 'array' : typeof strategyConfig.timeframes },
      ];
      
      let strategyValid = true;
      for (const check of checks) {
        if (check.actual !== check.expected) {
          console.error(`   ❌ ${check.field} is ${check.actual}, expected ${check.expected}`);
          strategyValid = false;
        }
      }
      
      if (strategyValid) {
        console.log('   ✅ Strategy configuration valid');
        console.log(`      Top N Scan: ${strategyConfig.topNScan}`);
        console.log(`      Soldiers: ${strategyConfig.soldiers?.count || 3}`);
        console.log(`      Timeframes: ${strategyConfig.timeframes?.join(', ') || 'not set'}`);
        console.log(`      Leverage: ${strategyConfig.riskControls?.leverage || 6}x`);
      } else {
        allGood = false;
      }
    } catch (e) {
      console.error('   ❌ Error reading strategyConfig.json.json:', e.message);
      allGood = false;
    }
  }
  
  // 3. Check dependencies
  console.log('\n3. Checking dependencies...');
  const packagePath = path.resolve(__dirname, '..', 'package.json');
  try {
    const pkg = await fs.readJson(packagePath);
    const requiredDeps = ['ccxt', 'ws', 'winston', 'express', 'socket.io'];
    let depsGood = true;
    
    for (const dep of requiredDeps) {
      if (!pkg.dependencies[dep]) {
        console.error(`   ❌ Missing dependency: ${dep}`);
        depsGood = false;
      }
    }
    
    if (depsGood) {
      console.log('   ✅ All required dependencies installed');
    } else {
      allGood = false;
      console.log('   Run: npm install');
    }
  } catch (e) {
    console.error('   ❌ Error checking dependencies:', e.message);
    allGood = false;
  }
  
  // 4. Check cache directory
  console.log('\n4. Checking cache directory...');
  const cacheDir = path.resolve(__dirname, '..', 'cache', 'candles');
  if (!fs.existsSync(cacheDir)) {
    console.log('   ⚠️  Cache directory not found, creating...');
    await fs.ensureDir(cacheDir);
    console.log('   ✅ Cache directory created');
  } else {
    const files = await fs.readdir(cacheDir);
    console.log(`   ✅ Cache directory exists (${files.length} files)`);
  }
  
  // 5. Check logs directory
  console.log('\n5. Checking logs directory...');
  const logsDir = path.resolve(__dirname, '..', 'logs');
  if (!fs.existsSync(logsDir)) {
    console.log('   ⚠️  Logs directory not found, creating...');
    await fs.ensureDir(logsDir);
    console.log('   ✅ Logs directory created');
  } else {
    console.log('   ✅ Logs directory exists');
  }
  
  // 6. Check webapp
  console.log('\n6. Checking webapp...');
  const webappPath = path.resolve(__dirname, '..', 'webapp');
  if (!fs.existsSync(webappPath)) {
    console.error('   ❌ Webapp directory not found!');
    allGood = false;
  } else {
    const webappPackage = path.join(webappPath, 'package.json');
    if (!fs.existsSync(webappPackage)) {
      console.error('   ❌ Webapp package.json not found!');
      allGood = false;
    } else {
      const nodeModules = path.join(webappPath, 'node_modules');
      if (!fs.existsSync(nodeModules)) {
        console.error('   ❌ Webapp dependencies not installed!');
        console.log('      Run: cd webapp && npm install');
        allGood = false;
      } else {
        console.log('   ✅ Webapp ready');
      }
    }
  }
  
  // Final summary
  console.log('\n' + '='.repeat(60));
  if (allGood) {
    console.log('✅ VERIFICATION COMPLETE - System is properly configured!');
    console.log('='.repeat(60));
    console.log('\nNext steps:');
    console.log('1. Run warmup: npm run warmup');
    console.log('2. Start backend: npm run dev');
    console.log('3. Start frontend: cd webapp && npm run dev');
    console.log('4. Open browser: http://localhost:5173');
  } else {
    console.log('❌ VERIFICATION FAILED - Please fix the issues above');
    console.log('='.repeat(60));
  }
  
  return allGood;
}

// Run verification
verifySetup().then(success => {
  process.exit(success ? 0 : 1);
}).catch(err => {
  console.error('Verification failed:', err);
  process.exit(1);
});
