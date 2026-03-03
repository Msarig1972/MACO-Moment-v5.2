import { ConfigValidator } from '../config/ConfigValidator';
import { StrategyConfig } from '../config/ConfigTypes';
import { AccountFileSchema } from '../accounts/AccountTypes';

describe('ConfigValidator', () => {
  const validator = new ConfigValidator();
  
  describe('Strategy Config Validation', () => {
    it('should validate a valid uniform soldier config', () => {
      const config: StrategyConfig = {
        scanner: {
          topN: 10,
          minVolume24h: 1000000,
          excludeStablecoins: true,
          updateIntervalMinutes: 5
        },
        periods: {
          fast: 2,
          slow: 50,
          timeframe: '5m'
        },
        trading: {
          leverage: 10,
          direction: 'both'
        },
        soldiers: {
          type: 'uniform',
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
      
      const result = validator.validateStrategy(config);
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });
    
    it('should validate a valid custom soldier config', () => {
      const config: StrategyConfig = {
        scanner: {
          topN: 5,
          minVolume24h: 500000,
          excludeStablecoins: false,
          updateIntervalMinutes: 10
        },
        periods: {
          fast: 3,
          slow: 21,
          timeframe: '3m'
        },
        trading: {
          leverage: 5,
          direction: 'long'
        },
        soldiers: {
          type: 'custom',
          soldiers: [
            { id: 's1', initialCapitalU: 10, goalTarget: 50, reinvestPercent: 100 },
            { id: 's2', initialCapitalU: 20, goalTarget: 100, reinvestPercent: 50 }
          ]
        },
        risk: {
          maxDrawdownPercent: 15,
          maxDailyLossPercent: 8,
          cooldownMinutes: 30
        }
      };
      
      const result = validator.validateStrategy(config);
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });
    
    it('should fail when fast period >= slow period', () => {
      const config: StrategyConfig = {
        scanner: {
          topN: 10,
          minVolume24h: 1000000,
          excludeStablecoins: true,
          updateIntervalMinutes: 5
        },
        periods: {
          fast: 50,
          slow: 50,
          timeframe: '5m'
        },
        trading: {
          leverage: 10,
          direction: 'both'
        },
        soldiers: {
          type: 'uniform',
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
      
      const result = validator.validateStrategy(config);
      expect(result.valid).toBe(false);
      expect(result.errors).toContainEqual(
        expect.objectContaining({
          field: 'periods',
          message: 'Fast period must be less than slow period'
        })
      );
    });
    
    it('should fail when leverage > 50', () => {
      const config: StrategyConfig = {
        scanner: {
          topN: 10,
          minVolume24h: 1000000,
          excludeStablecoins: true,
          updateIntervalMinutes: 5
        },
        periods: {
          fast: 2,
          slow: 50,
          timeframe: '5m'
        },
        trading: {
          leverage: 51,
          direction: 'both'
        },
        soldiers: {
          type: 'uniform',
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
      
      const result = validator.validateStrategy(config);
      expect(result.valid).toBe(false);
      expect(result.errors).toContainEqual(
        expect.objectContaining({
          field: 'trading.leverage',
          message: 'Leverage must be between 1 and 50'
        })
      );
    });
    
    it('should fail when goal target <= initial capital', () => {
      const config: StrategyConfig = {
        scanner: {
          topN: 10,
          minVolume24h: 1000000,
          excludeStablecoins: true,
          updateIntervalMinutes: 5
        },
        periods: {
          fast: 2,
          slow: 50,
          timeframe: '5m'
        },
        trading: {
          leverage: 10,
          direction: 'both'
        },
        soldiers: {
          type: 'uniform',
          count: 5,
          initialCapitalU: 100,
          goalTarget: 100,
          reinvestPercent: 100
        },
        risk: {
          maxDrawdownPercent: 20,
          maxDailyLossPercent: 10,
          cooldownMinutes: 60
        }
      };
      
      const result = validator.validateStrategy(config);
      expect(result.valid).toBe(false);
      expect(result.errors).toContainEqual(
        expect.objectContaining({
          field: 'soldiers',
          message: 'Goal target must be greater than initial capital for all soldiers'
        })
      );
    });
    
    it('should generate warnings for high risk settings', () => {
      const config: StrategyConfig = {
        scanner: {
          topN: 30,
          minVolume24h: 1000000,
          excludeStablecoins: true,
          updateIntervalMinutes: 5
        },
        periods: {
          fast: 2,
          slow: 150,
          timeframe: '3m'
        },
        trading: {
          leverage: 25,
          direction: 'both'
        },
        soldiers: {
          type: 'uniform',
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
      
      const result = validator.validateStrategy(config);
      expect(result.valid).toBe(true);
      expect(result.warnings).toContain('High leverage (>20x) increases liquidation risk');
      expect(result.warnings).toContain('Scanning >20 coins may impact performance');
      expect(result.warnings).toContain('3m timeframe with slow period >100 requires significant historical data');
    });
  });
  
  describe('Account Config Validation', () => {
    it('should validate a valid account config', () => {
      const config: AccountFileSchema = {
        accounts: [
          {
            AccountID: 'acc1',
            Exchange: 'binance',
            APIKey: 'key1',
            APISecret: 'secret1',
            RiskProfileLink: 'profile1'
          },
          {
            AccountID: 'acc2',
            Exchange: 'bybit',
            APIKey: 'key2',
            APISecret: 'secret2',
            RiskProfileLink: 'profile1'
          }
        ],
        profiles: {
          profile1: {
            Name: 'Default',
            Soldiers: 5,
            InitialCapitalU: 10,
            GoalTarget: 100,
            ReinvestPercent: 100,
            Leverage: 10,
            Direction: 'both'
          }
        }
      };
      
      const result = validator.validateAccounts(config);
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });
    
    it('should fail with duplicate account IDs', () => {
      const config: AccountFileSchema = {
        accounts: [
          {
            AccountID: 'acc1',
            Exchange: 'binance',
            APIKey: 'key1',
            APISecret: 'secret1',
            RiskProfileLink: 'profile1'
          },
          {
            AccountID: 'acc1',
            Exchange: 'bybit',
            APIKey: 'key2',
            APISecret: 'secret2',
            RiskProfileLink: 'profile1'
          }
        ],
        profiles: {
          profile1: {
            Name: 'Default',
            Soldiers: 5,
            InitialCapitalU: 10,
            GoalTarget: 100,
            ReinvestPercent: 100,
            Leverage: 10,
            Direction: 'both'
          }
        }
      };
      
      const result = validator.validateAccounts(config);
      expect(result.valid).toBe(false);
      expect(result.errors).toContainEqual(
        expect.objectContaining({
          field: 'accounts',
          message: expect.stringContaining('Duplicate account IDs')
        })
      );
    });
    
    it('should fail with missing profile reference', () => {
      const config: AccountFileSchema = {
        accounts: [
          {
            AccountID: 'acc1',
            Exchange: 'binance',
            APIKey: 'key1',
            APISecret: 'secret1',
            RiskProfileLink: 'missing_profile'
          }
        ],
        profiles: {
          profile1: {
            Name: 'Default',
            Soldiers: 5,
            InitialCapitalU: 10,
            GoalTarget: 100,
            ReinvestPercent: 100,
            Leverage: 10,
            Direction: 'both'
          }
        }
      };
      
      const result = validator.validateAccounts(config);
      expect(result.valid).toBe(false);
      expect(result.errors).toContainEqual(
        expect.objectContaining({
          field: 'profiles',
          message: expect.stringContaining('Referenced profile \'missing_profile\' not found')
        })
      );
    });
  });
});
