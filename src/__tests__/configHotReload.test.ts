import { EnhancedConfigManager } from '../config/ConfigManager.enhanced';
import fs from 'fs-extra';
import path from 'path';

describe('Config Hot Reload', () => {
  const configPath = path.join(process.cwd(), 'config', 'test-strategy.json');
  let manager: EnhancedConfigManager;
  
  const testConfig = {
    scanner: {
      topN: 10,
      minVolume24h: 1000000,
      excludeStablecoins: true,
      updateIntervalMinutes: 5
    },
    periods: {
      fast: 2,
      slow: 50,
      timeframe: '5m' as const
    },
    trading: {
      leverage: 10,
      direction: 'both' as const
    },
    soldiers: {
      type: 'uniform' as const,
      count: 5,
      initialCapitalU: 10,
      goalTarget: 100,
      reinvestPercent: 100
    },
    risk: {
      maxDrawdownPercent: 20,
      maxDailyLossPercent: 10,
      cooldownMinutes: 60
    }
  };
  
  beforeEach(async () => {
    // Clean up test config
    await fs.remove(configPath);
    await fs.ensureDir(path.dirname(configPath));
    
    // Create manager with short debounce for testing
    manager = EnhancedConfigManager.getInstance({ 
      debounceMs: 100,
      validateOnReload: true,
      backupOnChange: false 
    });
  });
  
  afterEach(async () => {
    await manager.stopWatching();
    await fs.remove(configPath);
  });
  
  it('should emit config:changed event when config file changes', async () => {
    // Write initial config
    await fs.writeJson(configPath, testConfig);
    
    // Track config change events
    let changeEventFired = false;
    let changedConfig: any = null;
    
    manager.on('config:strategy:changed', (event) => {
      changeEventFired = true;
      changedConfig = event.newConfig;
    });
    
    // Initialize manager (starts watching)
    await manager.initialize();
    
    // Modify config
    const modifiedConfig = { ...testConfig, periods: { ...testConfig.periods, fast: 3 } };
    await fs.writeJson(configPath, modifiedConfig);
    
    // Wait for debounce and processing
    await new Promise(resolve => setTimeout(resolve, 300));
    
    expect(changeEventFired).toBe(true);
    expect(changedConfig?.periods?.fast).toBe(3);
  });
  
  it('should validate config on reload and reject invalid changes', async () => {
    // Write initial valid config
    await fs.writeJson(configPath, testConfig);
    
    let errorEventFired = false;
    let errorMessage = '';
    
    manager.on('config:error', (event) => {
      errorEventFired = true;
      errorMessage = event.error;
    });
    
    await manager.initialize();
    
    // Write invalid config (fast >= slow)
    const invalidConfig = { 
      ...testConfig, 
      periods: { ...testConfig.periods, fast: 60, slow: 50 } 
    };
    await fs.writeJson(configPath, invalidConfig);
    
    // Wait for debounce and processing
    await new Promise(resolve => setTimeout(resolve, 300));
    
    expect(errorEventFired).toBe(true);
    expect(errorMessage).toContain('Fast period must be less than slow period');
  });
  
  it('should debounce rapid config changes', async () => {
    await fs.writeJson(configPath, testConfig);
    
    let changeCount = 0;
    manager.on('config:strategy:changed', () => {
      changeCount++;
    });
    
    await manager.initialize();
    
    // Make rapid changes
    for (let i = 1; i <= 5; i++) {
      const config = { ...testConfig, scanner: { ...testConfig.scanner, topN: i } };
      await fs.writeJson(configPath, config);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    
    // Wait for debounce to complete
    await new Promise(resolve => setTimeout(resolve, 300));
    
    // Should only fire once due to debouncing
    expect(changeCount).toBe(1);
  });
  
  it('should support uniform and custom soldier templates', () => {
    const uniformResult = manager.validateConfig('strategy', testConfig);
    expect(uniformResult.valid).toBe(true);
    
    const customConfig = {
      ...testConfig,
      soldiers: {
        type: 'custom' as const,
        soldiers: [
          { id: 's1', initialCapitalU: 5, goalTarget: 50, reinvestPercent: 100 },
          { id: 's2', initialCapitalU: 10, goalTarget: 100, reinvestPercent: 75 },
          { id: 's3', initialCapitalU: 20, goalTarget: 200, reinvestPercent: 50 }
        ]
      }
    };
    
    const customResult = manager.validateConfig('strategy', customConfig);
    expect(customResult.valid).toBe(true);
  });
  
  it('should enforce validation rules', () => {
    // Test leverage limit
    const highLeverageConfig = { ...testConfig, trading: { ...testConfig.trading, leverage: 51 } };
    const leverageResult = manager.validateConfig('strategy', highLeverageConfig);
    expect(leverageResult.valid).toBe(false);
    expect(leverageResult.errors[0].message).toContain('Leverage must be between 1 and 50');
    
    // Test Top N limit
    const highTopNConfig = { ...testConfig, scanner: { ...testConfig.scanner, topN: 101 } };
    const topNResult = manager.validateConfig('strategy', highTopNConfig);
    expect(topNResult.valid).toBe(false);
    expect(topNResult.errors[0].message).toContain('Top N must be between 1 and 100');
    
    // Test goal > initial capital
    const badGoalConfig = {
      ...testConfig,
      soldiers: {
        ...testConfig.soldiers,
        initialCapitalU: 100,
        goalTarget: 50
      }
    };
    const goalResult = manager.validateConfig('strategy', badGoalConfig);
    expect(goalResult.valid).toBe(false);
    expect(goalResult.errors[0].message).toContain('Goal target must be greater than initial capital');
  });
});
