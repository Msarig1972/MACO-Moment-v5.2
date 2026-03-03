import React, { createContext, useContext, useMemo } from 'react'
import { create } from 'zustand'

export type Account = { id: string; name: string }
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
  champion: string
  status: 'active' | 'idle' | 'paused'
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

export type DashboardState = {
  accounts: Account[]
  selectedAccountId: string | 'all'
  metrics: Record<string, Metrics>
  soldiers: Record<string, Soldier[]> // key by accountId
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
    const s = get()
    if (s.selectedAccountId === 'all') {
      // Aggregate metrics (simple average for demo)
      const vals = Object.values(s.metrics)
      if (!vals.length) return null
      const agg = vals.reduce((acc, m) => ({
        accountId: 'all',
        totalEquity: acc.totalEquity + m.totalEquity,
        roi24h: acc.roi24h + m.roi24h,
        winRate: acc.winRate + m.winRate,
        ddPercent: Math.max(acc.ddPercent, m.ddPercent),
      }), { accountId: 'all', totalEquity: 0, roi24h: 0, winRate: 0, ddPercent: 0 })
      const n = vals.length
      return { ...agg, roi24h: agg.roi24h / n, winRate: agg.winRate / n }
    }
    return get().metrics[s.selectedAccountId] || null
  },

  getFilteredSoldiers: () => {
    const s = get()
    if (s.selectedAccountId === 'all') {
      return Object.values(s.soldiers).flat()
    }
    return s.soldiers[s.selectedAccountId] || []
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
  updateSoldier: (soldierId, updates) => set((st) => ({
    soldiers: Object.fromEntries(
      Object.entries(st.soldiers).map(([accId, soldierList]) => [
        accId,
        soldierList.map(s => s.id === soldierId ? { ...s, ...updates } : s)
      ])
    )
  })),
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
