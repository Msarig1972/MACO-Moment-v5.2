import React, { createContext, useCallback, useContext, useEffect, useRef, useState, useMemo } from 'react'
import { useStore } from '../state/store'
import { io, Socket } from 'socket.io-client'

// Global flag to control candle logging - set to false to suppress candle logs
const LOG_CANDLES = false // Toggle this to true to see candle logs
const LOG_DEBUG = true   // Toggle this to control general debug logs

interface WebSocketContextValue {
  isConnected: boolean
  status: 'connecting' | 'open' | 'closed' | 'error'
  send: (msgOrEvent: any, data?: any) => void
  lastMessage: any
}

const WebSocketContext = createContext<WebSocketContextValue>({
  isConnected: false,
  status: 'closed',
  send: () => {},
  lastMessage: null
})

export function WebSocketProvider({ url, children }: { url: string; children: React.ReactNode }) {
  const store = useStore()
  const [isConnected, setIsConnected] = useState(false)
  const [status, setStatus] = useState<'connecting' | 'open' | 'closed' | 'error'>('connecting')
  const [lastMessage, setLastMessage] = useState<any>(null)
  const socketRef = useRef<Socket | null>(null)
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null)

  useEffect(() => {
    // Prevent multiple simultaneous connections
    if (socketRef.current?.connected) {
      console.log('[WebSocket] Already connected, skipping reconnection')
      return
    }
    
    const socket = io(url.replace('ws://', 'http://'), {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 2000,
      reconnectionDelayMax: 10000,
      timeout: 20000
    })
    
    socketRef.current = socket
    
    socket.on('connect', () => {
      if (LOG_DEBUG) console.log('✅ WebSocket connected')
      setIsConnected(true)
      setStatus('open')
    })

    socket.on('disconnect', () => {
      if (LOG_DEBUG) console.log('❌ WebSocket disconnected')
      setIsConnected(false)
      setStatus('closed')
    })

    socket.on('connect_error', () => {
      setStatus('error')
    })

    // Handle initial state with validation
    socket.on('initial-state', (data: any) => {
      try {
        if (LOG_DEBUG) console.log('Received initial state:', data)
        
        if (data.accounts && Array.isArray(data.accounts)) {
          store.setAccounts(data.accounts)
        }
        
        if (data.soldiers && typeof data.soldiers === 'object') {
          // Validate soldiers structure before setting
          Object.entries(data.soldiers).forEach(([accountId, soldiers]) => {
            if (Array.isArray(soldiers)) {
              store.setSoldiers(accountId, soldiers)
            } else {
              console.error('[WebSocket] Invalid soldiers data for account:', accountId, soldiers)
            }
          })
        }
        
        if (data.metrics && typeof data.metrics === 'object') {
          Object.values(data.metrics).forEach((metric: any) => {
            if (metric && typeof metric === 'object' && metric.accountId) {
              store.upsertMetrics(metric)
            }
          })
        }
      } catch (error) {
        console.error('[WebSocket] Error processing initial state:', error)
      }
    })

    // Handle state updates with validation
    socket.on('state-update', (data: any) => {
      try {
        if (LOG_DEBUG) console.log('State update:', data)
        
        if (data.soldiers && typeof data.soldiers === 'object') {
          Object.entries(data.soldiers).forEach(([accountId, soldiers]) => {
            if (Array.isArray(soldiers)) {
              store.setSoldiers(accountId, soldiers)
            } else {
              console.error('[WebSocket] Invalid soldiers update for account:', accountId)
            }
          })
        }
        
        if (data.metrics && typeof data.metrics === 'object') {
          Object.values(data.metrics).forEach((metric: any) => {
            if (metric && typeof metric === 'object' && metric.accountId) {
              store.upsertMetrics(metric)
            }
          })
        }
        
        setLastMessage(data)
      } catch (error) {
        console.error('[WebSocket] Error processing state update:', error)
      }
    })

    // Handle individual soldier updates
    socket.on('soldier-update', (soldier: any) => {
      if (LOG_DEBUG) console.log('Soldier update:', soldier)
      store.updateSoldier(soldier.id, soldier)
      setLastMessage({ type: 'soldier-update', data: soldier })
    })

    // Handle soldier deletion - remove from store immediately
    socket.on('soldier-deleted', (data: { id: string }) => {
      console.log('🗑️ [WebSocket] Soldier deleted:', data.id)
      store.removeSoldier(data.id)
      setLastMessage({ type: 'soldier-deleted', data })
    })

    // Handle candle updates (suppress these logs by default)
    socket.on('candle-update', (candle: any) => {
      if (LOG_CANDLES) console.log('Candle update:', candle)
      // Process candle data without logging
      setLastMessage({ type: 'candle-update', data: candle })
    })

    // Handle trade updates (includes Confluence entry/exit events)
    socket.on('trade-update', (trade: any) => {
      // Log Confluence trades prominently
      if (trade.strategyType === 'confluence') {
        const emoji = trade.eventType === 'confluenceEntry' ? '🎯' : trade.pnlPercent >= 0 ? '✅' : '❌'
        console.log(`${emoji} [WS] Confluence ${trade.eventType}: ${trade.symbol} ${trade.direction?.toUpperCase()} @ $${trade.entryPrice || trade.exitPrice}${trade.pnlPercent !== undefined ? ` | PnL: ${trade.pnlPercent >= 0 ? '+' : ''}${trade.pnlPercent.toFixed(2)}%` : ''}`)
      } else if (LOG_DEBUG) {
        console.log('Trade update:', trade)
      }
      
      // Update trade store
      store.upsertTrade(trade)
      setLastMessage({ type: 'trade-update', data: trade })
    })

    // Handle backtest results
    socket.on('backtest-results', (results: any) => {
      if (LOG_DEBUG) console.log('Backtest results:', results)
      store.setBacktestResults(results)
      setLastMessage({ type: 'backtest-results', data: results })
    })

    // Handle real-time signal log updates
    socket.on('soldierSignalLogUpdate', (data: { soldierId: string; newEntry: any }) => {
      if (LOG_DEBUG) console.log('📋 Signal log update:', data.soldierId, data.newEntry?.action)
      store.addSoldierSignalLogEntry(data.soldierId, data.newEntry)
      setLastMessage({ type: 'soldierSignalLogUpdate', data })
    })

    // Handle soldier state updates (e.g., after gap-fill) - refresh full soldier state
    socket.on('soldierStateUpdate', (data: { soldierId: string; soldier: any; reason: string; backfilledCount?: number }) => {
      if (LOG_DEBUG) console.log(`🔄 Soldier state update: ${data.soldierId.slice(-8)} | Reason: ${data.reason} | Backfilled: ${data.backfilledCount || 0}`)
      // Update the full soldier state in the store (includes new signal log entries)
      store.updateSoldier(data.soldierId, data.soldier)
      setLastMessage({ type: 'soldierStateUpdate', data })
    })

    return () => {
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current)
      }
      socket.disconnect()
      socketRef.current = null
    }
  }, [url, store])

  // Backward-compatible send: support send(event, data) and send({ type, data })
  const send = useCallback((msgOrEvent: any, data?: any) => {
    const socket = socketRef.current
    if (!socket || !socket.connected) return
    
    if (typeof msgOrEvent === 'string') {
      socket.emit(msgOrEvent, data)
      return
    }
    if (msgOrEvent && typeof msgOrEvent === 'object' && typeof msgOrEvent.type === 'string') {
      socket.emit(msgOrEvent.type, msgOrEvent.data)
      return
    }
  }, [])

  const value = useMemo(() => ({ 
    isConnected,
    status,
    send, 
    lastMessage 
  }), [isConnected, status, send, lastMessage])

  return (
    <WebSocketContext.Provider value={value}>
      {children}
    </WebSocketContext.Provider>
  )
}

export function useWebSocket() {
  const ctx = useContext(WebSocketContext)
  if (!ctx) throw new Error('WebSocketProvider missing')
  return ctx
}

// Backward-compatible hook expected by existing components
export function useWS() {
  const ctx = useContext(WebSocketContext)
  if (!ctx) throw new Error('WebSocketProvider missing')
  // Expose soldiers array for convenience
  const storeState = useStore()
  const soldiersObj = storeState?.soldiers
  const soldiers = useMemo(() => {
    if (!soldiersObj || typeof soldiersObj !== 'object') return [] as any[]
    const vals = Object.values(soldiersObj as any)
    return vals.filter(Array.isArray).flat() as any[]
  }, [soldiersObj])

  return {
    status: ctx.status,
    isConnected: ctx.isConnected,
    send: ctx.send,
    lastMessage: ctx.lastMessage,
    soldiers,
  }
}
