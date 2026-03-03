import * as fs from 'fs'
import * as path from 'path'
import { v4 as uuidv4 } from 'uuid'

export interface BacktestLog {
  soldierId: string
  timestamp: string
  symbol: string
  champion: any
  trades: Array<{
    timestamp: string
    side: 'long' | 'short'
    entryPrice: number
    exitPrice: number
    size: number
    pnl: number
    roi: number
    exitReason: string
  }>
  summary: {
    totalTrades: number
    winCount: number
    lossCount: number
    totalPnl: number
    winRate: number
    avgWin: number
    avgLoss: number
    profitFactor: number
    maxDrawdown: number
    sharpeRatio: number
  }
}

export class BacktestLogManager {
  private cacheDir: string
  private maxAgeMs: number = 72 * 60 * 60 * 1000 // 72 hours

  constructor(cacheDir: string = './cache/backtests') {
    this.cacheDir = cacheDir
    this.ensureDirectoryExists()
    this.startCleanupSchedule()
  }

  private ensureDirectoryExists() {
    if (!fs.existsSync(this.cacheDir)) {
      fs.mkdirSync(this.cacheDir, { recursive: true })
      console.log(`Created backtest cache directory: ${this.cacheDir}`)
    }
  }

  /**
   * Save a backtest log for a soldier
   */
  saveBacktestLog(log: BacktestLog): string {
    const filename = `soldier_${log.soldierId}_${Date.now()}.json`
    const filepath = path.join(this.cacheDir, filename)
    
    try {
      fs.writeFileSync(filepath, JSON.stringify(log, null, 2))
      console.log(`💾 Saved backtest log: ${filename}`)
      return filename
    } catch (error) {
      console.error('Failed to save backtest log:', error)
      throw error
    }
  }

  /**
   * Get all backtest logs for a soldier
   */
  getSoldierLogs(soldierId: string): BacktestLog[] {
    const pattern = `soldier_${soldierId}_`
    const files = fs.readdirSync(this.cacheDir)
      .filter(f => f.startsWith(pattern) && f.endsWith('.json'))
      .sort((a, b) => b.localeCompare(a)) // Sort by timestamp desc

    const logs: BacktestLog[] = []
    
    for (const file of files) {
      try {
        const filepath = path.join(this.cacheDir, file)
        const content = fs.readFileSync(filepath, 'utf-8')
        logs.push(JSON.parse(content))
      } catch (error) {
        console.error(`Failed to read log ${file}:`, error)
      }
    }
    
    return logs
  }

  /**
   * Get the most recent backtest log for a soldier
   */
  getLatestLog(soldierId: string): BacktestLog | null {
    const logs = this.getSoldierLogs(soldierId)
    return logs.length > 0 ? logs[0] : null
  }

  /**
   * Clean up old logs (older than 72 hours)
   */
  cleanupOldLogs(): number {
    const now = Date.now()
    let deletedCount = 0
    
    try {
      const files = fs.readdirSync(this.cacheDir)
      
      for (const file of files) {
        if (!file.endsWith('.json')) continue
        
        const filepath = path.join(this.cacheDir, file)
        const stats = fs.statSync(filepath)
        const age = now - stats.mtimeMs
        
        if (age > this.maxAgeMs) {
          fs.unlinkSync(filepath)
          deletedCount++
          console.log(`🗑️ Deleted old backtest log: ${file}`)
        }
      }
      
      if (deletedCount > 0) {
        console.log(`Cleaned up ${deletedCount} old backtest logs`)
      }
    } catch (error) {
      console.error('Error during cleanup:', error)
    }
    
    return deletedCount
  }

  /**
   * Delete all logs for a specific soldier
   */
  deleteSoldierLogs(soldierId: string): number {
    const pattern = `soldier_${soldierId}_`
    const files = fs.readdirSync(this.cacheDir)
      .filter(f => f.startsWith(pattern) && f.endsWith('.json'))
    
    let deletedCount = 0
    
    for (const file of files) {
      try {
        const filepath = path.join(this.cacheDir, file)
        fs.unlinkSync(filepath)
        deletedCount++
      } catch (error) {
        console.error(`Failed to delete log ${file}:`, error)
      }
    }
    
    if (deletedCount > 0) {
      console.log(`Deleted ${deletedCount} logs for soldier ${soldierId}`)
    }
    
    return deletedCount
  }

  /**
   * Get cache statistics
   */
  getStats(): {
    totalLogs: number
    totalSizeKB: number
    oldestLog: Date | null
    newestLog: Date | null
    soldierCount: number
  } {
    const files = fs.readdirSync(this.cacheDir)
      .filter(f => f.endsWith('.json'))
    
    let totalSize = 0
    let oldestTime = Infinity
    let newestTime = 0
    const soldierIds = new Set<string>()
    
    for (const file of files) {
      const filepath = path.join(this.cacheDir, file)
      const stats = fs.statSync(filepath)
      totalSize += stats.size
      
      if (stats.mtimeMs < oldestTime) oldestTime = stats.mtimeMs
      if (stats.mtimeMs > newestTime) newestTime = stats.mtimeMs
      
      // Extract soldier ID from filename
      const match = file.match(/soldier_([^_]+)_/)
      if (match) {
        soldierIds.add(match[1])
      }
    }
    
    return {
      totalLogs: files.length,
      totalSizeKB: Math.round(totalSize / 1024),
      oldestLog: oldestTime === Infinity ? null : new Date(oldestTime),
      newestLog: newestTime === 0 ? null : new Date(newestTime),
      soldierCount: soldierIds.size
    }
  }

  /**
   * Start automatic cleanup schedule
   */
  private startCleanupSchedule() {
    // Run cleanup every hour
    setInterval(() => {
      console.log('Running scheduled backtest log cleanup...')
      this.cleanupOldLogs()
    }, 60 * 60 * 1000)
    
    // Run initial cleanup
    this.cleanupOldLogs()
  }

  /**
   * Save a compressed archive of all logs (for backup)
   */
  async createBackup(): Promise<string> {
    const archiver = require('archiver')
    const backupFile = `backtest_logs_${Date.now()}.zip`
    const output = fs.createWriteStream(backupFile)
    const archive = archiver('zip', { zlib: { level: 9 } })
    
    return new Promise((resolve, reject) => {
      output.on('close', () => {
        console.log(`Created backup: ${backupFile} (${archive.pointer()} bytes)`)
        resolve(backupFile)
      })
      
      archive.on('error', reject)
      archive.pipe(output)
      archive.directory(this.cacheDir, false)
      archive.finalize()
    })
  }
}
