/**
 * Database Module - SQLite storage for MACO Moment v5.2
 * 
 * Usage:
 *   import { db } from './database';
 *   await db.initialize();
 *   
 * Performance targets:
 *   - Soldier save: < 10ms
 *   - Soldier list: < 100ms
 */

export { db, DatabaseManager } from './Database';
export type { 
  AccountRecord, 
  ProfileRecord, 
  StrategyConfigRecord, 
  SoldierRecord 
} from './Database';
