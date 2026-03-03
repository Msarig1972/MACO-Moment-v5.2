import React, { createContext, useContext, useMemo } from 'react'
import { create } from 'zustand'

export type Account = { id: string; name: string; exchange: string }
export type Metrics = {
  accountId: string
  totalEquity: number
  roi24h: number
  winRate: number
  ddPercent: number
}
export type Soldier = {
  id: string
  accountId: string
  symbol: string
  direction?: 'long' | 'short'
  entryTime?: number
  entryPrice?: number
  currentPrice?: number
  pnl: number
  pnlPercent?: number
  capitalU: number
  goalU?: number
  reinvestPercent?: number
  champion?: string | {
    maType: string
    fast: number
    slow: number
    timeframe: string
    exitMode?: string
    direction?: string
    adxFilter?: string
  }
  status: 'idle' | 'active' | 'paused' | 'stopped' | 'ready'
  leverage?: number
  createdAt?: string
  startedAt?: string
  deployedAt?: string
  initialCapitalU?: number
  tradesCount?: number
  strategyType?: 'ma' | 'confluence' | 'trend-hunter'
  confluenceState?: any
}
export type Trade = {
  id: string
  accountId: string
  symbol: string
  direction: 'long' | 'short'
  entryTime: number
  exitTime?: number
  entryPrice: number
  exitPrice?: number
  pnlCurrency: number
  pnlPercent: number
  status: 'open' | 'closed'
  exitReason?: string
}

export type BacktestTrade = Trade & {
  fees?: number
}

export type ChampionCombo = {
  id: string
  symbol: string
  maType: string
  timeframe: string
  fastPeriod: number
  slowPeriod: number
  backtestStart: number
  backtestEnd: number
  roi: number
  winRate: number
  drawdown: number
  profitFactor: number
  tradesCount: number
  trades?: BacktestTrade[]
}

export interface DashboardState {
  accounts: Array<{ id: string; name: string; exchange: string }>
  selectedAccountId: string
  metrics: Record<string, Metrics>
  soldiers: Record<string, Soldier[]>  // Keyed by accountId -> array of soldiers // key by accountId
  trades: Trade[]
  backtestResults: ChampionCombo[]
  selectedBacktestId: string | null
  paused: boolean
  paperMode: boolean

  // Derived selectors
  getActiveMetrics(): Metrics | null
  getFilteredSoldiers(): Soldier[]
  getTradesForSelectedAccount(): Trade[]
  getSelectedBacktest(): ChampionCombo | null

  // Actions
  setAccounts: (accounts: Account[]) => void
  setSelectedAccount: (id: string | 'all') => void
  upsertMetrics: (m: Metrics) => void
  setSoldiers: (accountId: string, soldiers: Soldier[]) => void
  updateSoldier: (soldierId: string, updates: Partial<Soldier>) => void
  addSoldierSignalLogEntry: (soldierId: string, entry: any) => void
  removeSoldier: (soldierId: string) => void
  clearReadySoldiers: () => void
  addTrade: (t: Trade) => void
  upsertTrade: (t: Trade) => void
  setTrades: (trades: Trade[]) => void
  setBacktestResults: (results: ChampionCombo[]) => void
  addBacktestResult: (result: ChampionCombo) => void
  setSelectedBacktest: (id: string | null) => void
  setPaused: (v: boolean) => void
  setPaperMode: (v: boolean) => void
}

export const useDashboardStore = create<DashboardState>((set, get) => ({
  accounts: [],
  selectedAccountId: 'all',
  metrics: {},
  soldiers: {},
  trades: [],
  backtestResults: [],
  selectedBacktestId: null,
  paused: false,
  paperMode: false,

  getActiveMetrics: () => {
    try {
      const s = get()
      if (!s.metrics || typeof s.metrics !== 'object') {
        console.warn('[Store] metrics is not an object:', s.metrics)
        return null
      }
      if (s.selectedAccountId === 'all') {
        // Aggregate metrics (simple average for demo)
        const vals = Object.values(s.metrics).filter(m => 
          m && typeof m === 'object' && 
          typeof m.totalEquity === 'number' &&
          typeof m.roi24h === 'number' &&
          typeof m.winRate === 'number' &&
          typeof m.ddPercent === 'number'
        )
        if (!vals.length) return null
        const agg = vals.reduce((acc, m) => ({
          accountId: 'all',
          totalEquity: acc.totalEquity + (m.totalEquity || 0),
          roi24h: acc.roi24h + (m.roi24h || 0),
          winRate: acc.winRate + (m.winRate || 0),
          ddPercent: Math.max(acc.ddPercent, m.ddPercent || 0),
        }), { accountId: 'all', totalEquity: 0, roi24h: 0, winRate: 0, ddPercent: 0 })
        const n = vals.length
        return { ...agg, roi24h: agg.roi24h / n, winRate: agg.winRate / n }
      }
      const metric = s.metrics[s.selectedAccountId]
      if (metric && typeof metric === 'object') {
        return metric
      }
      return null
    } catch (e) {
      console.error('[Store] Error in getActiveMetrics:', e)
      return null
    }
  },

  getFilteredSoldiers: () => {
    try {
      const s = get()
      // Ensure soldiers is an object
      if (!s.soldiers || typeof s.soldiers !== 'object') {
        console.warn('[Store] soldiers is not an object, initializing as empty:', s.soldiers)
        return []
      }
      
      // Handle 'all' accounts - flatten all arrays
      if (s.selectedAccountId === 'all') {
        const allSoldiers = Object.values(s.soldiers)
        // Ensure all values are arrays before flattening
        const validArrays = allSoldiers.filter(arr => Array.isArray(arr))
        if (validArrays.length !== allSoldiers.length) {
          console.warn('[Store] Some soldier arrays are invalid:', {
            total: allSoldiers.length,
            valid: validArrays.length
          })
        }
        return validArrays.flat()
      }
      
      // Get soldiers for specific account
      const accountSoldiers = s.soldiers[s.selectedAccountId]
      if (!accountSoldiers) {
        // No soldiers for this account yet
        return []
      }
      if (!Array.isArray(accountSoldiers)) {
        console.error('[Store] Soldiers for account not an array:', s.selectedAccountId, accountSoldiers)
        return []
      }
      return accountSoldiers
    } catch (e) {
      console.error('[Store] Error in getFilteredSoldiers:', e)
      return []
    }
  },

  getTradesForSelectedAccount: () => {
    const s = get()
    if (s.selectedAccountId === 'all') return s.trades
    return s.trades.filter(t => t.accountId === s.selectedAccountId)
  },

  getSelectedBacktest: () => {
    const s = get()
    if (!s.selectedBacktestId) return null
    return s.backtestResults.find(b => b.id === s.selectedBacktestId) || null
  },

  setAccounts: (accounts) => set({ accounts }),
  setSelectedAccount: (id) => set({ selectedAccountId: id }),
  upsertMetrics: (m) => set((st) => ({ metrics: { ...st.metrics, [m.accountId]: m } })),
  setSoldiers: (accountId, soldiers) => set((st) => ({ soldiers: { ...st.soldiers, [accountId]: soldiers } })),
  updateSoldier: (soldierId, updates) => set((st) => {
    const newSoldiers: Record<string, Soldier[]> = {}
    Object.entries(st.soldiers).forEach(([accId, soldierList]) => {
      if (Array.isArray(soldierList)) {
        newSoldiers[accId] = soldierList.map(s => 
          s.id === soldierId ? { ...s, ...updates } : s
        )
      } else {
        console.error('[Store] Invalid soldier list for account:', accId, soldierList)
        newSoldiers[accId] = []
      }
    })
    return { soldiers: newSoldiers }
  }),
  addSoldierSignalLogEntry: (soldierId, entry) => set((st) => {
    const newSoldiers: Record<string, Soldier[]> = {}
    Object.entries(st.soldiers).forEach(([accId, soldierList]) => {
      if (Array.isArray(soldierList)) {
        newSoldiers[accId] = soldierList.map(s => {
          if (s.id === soldierId) {
            const currentLog = s.signalLog || []
            // Prevent duplicates by checking candleTimestamp
            const isDuplicate = currentLog.some(
              (existing: any) => existing.candleTimestamp === entry.candleTimestamp
            )
            if (isDuplicate) return s
            // Prepend new entry and limit to 500
            return { 
              ...s, 
              signalLog: [entry, ...currentLog].slice(0, 500) 
            }
          }
          return s
        })
      } else {
        newSoldiers[accId] = []
      }
    })
    return { soldiers: newSoldiers }
  }),
  removeSoldier: (soldierId) => set((st) => {
    const newSoldiers: Record<string, Soldier[]> = {}
    Object.entries(st.soldiers).forEach(([accId, soldierList]) => {
      if (Array.isArray(soldierList)) {
        newSoldiers[accId] = soldierList.filter(s => s.id !== soldierId)
      } else {
        newSoldiers[accId] = []
      }
    })
    return { soldiers: newSoldiers }
  }),
  clearReadySoldiers: () => set((st) => {
    const newSoldiers: Record<string, Soldier[]> = {}
    Object.entries(st.soldiers).forEach(([accId, soldierList]) => {
      if (Array.isArray(soldierList)) {
        // Keep only non-ready soldiers
        newSoldiers[accId] = soldierList.filter(s => s.status !== 'ready')
      } else {
        newSoldiers[accId] = []
      }
    })
    console.log('🧹 Cleared all READY soldiers before re-optimization')
    return { soldiers: newSoldiers }
  }),
  addTrade: (t) => set((st) => ({ trades: [t, ...st.trades].slice(0, 1000) })),
  upsertTrade: (t) => set((st) => {
    const idx = st.trades.findIndex(x => x.id === t.id)
    if (idx === -1) return { trades: [t, ...st.trades].slice(0, 1000) }
    const next = st.trades.slice()
    next[idx] = { ...next[idx], ...t }
    return { trades: next }
  }),
  setTrades: (trades) => set({ trades }),
  setBacktestResults: (results) => set({ backtestResults: results }),
  addBacktestResult: (result) => set((st) => ({ 
    backtestResults: [...st.backtestResults, result] 
  })),
  setSelectedBacktest: (id) => set({ selectedBacktestId: id }),
  setPaused: (v) => set({ paused: v }),
  setPaperMode: (v) => set({ paperMode: v }),
}))

const StoreContext = createContext<typeof useDashboardStore | null>(null)

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const store = useMemo(() => useDashboardStore, [])
  return (
    <StoreContext.Provider value={store}>{children}</StoreContext.Provider>
  )
}

export function useStore() {
  const ctx = useContext(StoreContext)
  if (!ctx) throw new Error('StoreProvider missing')
  return ctx()
}
