import { StrategyConfig, ValidationRule, ValidationResult, ValidationError } from './ConfigTypes';
import { AccountFileSchema } from '../accounts/AccountTypes';
import Ajv from 'ajv';
import fs from 'fs-extra';
import path from 'path';

export class ConfigValidator {
  private ajv: any;
  private strategySchema: any;
  private accountSchema: any;
  
  constructor() {
    this.ajv = new Ajv({ allErrors: true, verbose: true });
    this.loadSchemas();
  }
  
  private loadSchemas(): void {
    // Load strategy schema
    const strategySchemaPath = path.join(process.cwd(), 'config', 'schemas', 'strategyConfig.schema.json');
    if (fs.existsSync(strategySchemaPath)) {
      this.strategySchema = fs.readJsonSync(strategySchemaPath);
    }
    
    // Load account schema
    const accountSchemaPath = path.join(process.cwd(), 'config', 'schemas', 'accountConfig.schema.json');
    if (fs.existsSync(accountSchemaPath)) {
      this.accountSchema = fs.readJsonSync(accountSchemaPath);
    }
  }
  
  /**
   * Validate strategy configuration
   */
  public validateStrategy(config: StrategyConfig): ValidationResult {
    const errors: ValidationError[] = [];
    const warnings: string[] = [];
    
    // Business logic validations
    const rules: ValidationRule[] = [
      {
        field: 'periods',
        validator: (value) => value.fast < value.slow,
        message: 'Fast period must be less than slow period'
      },
      {
        field: 'trading.leverage',
        validator: (value) => value >= 1 && value <= 50,
        message: 'Leverage must be between 1 and 50'
      },
      {
        field: 'scanner.topN',
        validator: (value) => value >= 1 && value <= 100,
        message: 'Top N must be between 1 and 100'
      },
      {
        field: 'risk.maxDrawdownPercent',
        validator: (value) => value > 0 && value <= 100,
        message: 'Max drawdown must be between 0 and 100'
      },
      {
        field: 'soldiers',
        validator: (value) => {
          if (value.type === 'uniform') {
            return value.count >= 1 && value.count <= 100;
          }
          if (value.type === 'custom') {
            return value.soldiers.length >= 1 && value.soldiers.length <= 100;
          }
          return false;
        },
        message: 'Soldiers count must be between 1 and 100'
      },
      {
        field: 'soldiers',
        validator: (value) => {
          const soldiers = value.type === 'uniform' 
            ? [{ initialCapitalU: value.initialCapitalU, goalTarget: value.goalTarget }]
            : value.soldiers;
          
          return soldiers.every((s: any) => s.goalTarget > s.initialCapitalU);
        },
        message: 'Goal target must be greater than initial capital for all soldiers'
      }
    ];
    
    // Run validation rules
    for (const rule of rules) {
      const value = this.getNestedValue(config, rule.field);
      if (!rule.validator(value, config)) {
        errors.push({
          field: rule.field,
          value,
          message: rule.message
        });
      }
    }
    
    // Schema validation if available
    if (this.strategySchema) {
      const validate = this.ajv.compile(this.strategySchema);
      if (!validate(config)) {
        validate.errors?.forEach(err => {
          errors.push({
            field: err.instancePath || err.schemaPath || 'unknown',
            value: err.data,
            message: err.message || 'Schema validation failed'
          });
        });
      }
    }
    
    // Warnings
    if (config.trading.leverage > 20) {
      warnings.push('High leverage (>20x) increases liquidation risk');
    }
    
    if (config.scanner.topN > 20) {
      warnings.push('Scanning >20 coins may impact performance');
    }
    
    if (config.periods.timeframe === '3m' && config.periods.slow > 100) {
      warnings.push('3m timeframe with slow period >100 requires significant historical data');
    }
    
    return {
      valid: errors.length === 0,
      errors,
      warnings
    };
  }
  
  /**
   * Validate account configuration
   */
  public validateAccounts(config: AccountFileSchema): ValidationResult {
    const errors: ValidationError[] = [];
    const warnings: string[] = [];
    
    // Check for duplicate account IDs
    const accountIds = config.accounts.map(a => a.AccountID);
    const duplicates = accountIds.filter((id, idx) => accountIds.indexOf(id) !== idx);
    if (duplicates.length > 0) {
      errors.push({
        field: 'accounts',
        value: duplicates,
        message: `Duplicate account IDs found: ${duplicates.join(', ')}`
      });
    }
    
    // Check all profiles are referenced
    const referencedProfiles = new Set(config.accounts.map(a => a.RiskProfileLink));
    const definedProfiles = new Set(Object.keys(config.profiles || {}));
    
    referencedProfiles.forEach(profile => {
      if (!definedProfiles.has(profile)) {
        errors.push({
          field: 'profiles',
          value: profile,
          message: `Referenced profile '${profile}' not found in profiles`
        });
      }
    });
    
    // Schema validation if available
    if (this.accountSchema) {
      const validate = this.ajv.compile(this.accountSchema);
      if (!validate(config)) {
        validate.errors?.forEach(err => {
          errors.push({
            field: err.instancePath || err.schemaPath || 'unknown',
            value: err.data,
            message: err.message || 'Schema validation failed'
          });
        });
      }
    }
    
    // Warnings
    if (config.accounts.length > 10) {
      warnings.push('Running >10 accounts simultaneously may impact performance');
    }
    
    return {
      valid: errors.length === 0,
      errors,
      warnings
    };
  }
  
  /**
   * Helper to get nested object value by path
   */
  private getNestedValue(obj: any, path: string): any {
    return path.split('.').reduce((curr, prop) => curr?.[prop], obj);
  }
}
