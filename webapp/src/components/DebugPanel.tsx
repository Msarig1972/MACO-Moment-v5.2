import { useStore } from '../state/store'
import { useWS } from '../ws/WebSocketManager'
import { useState, useEffect } from 'react'

export function DebugPanel() {
  const store = useStore()
  const { isConnected, status } = useWS()
  const [showDebug, setShowDebug] = useState(false)
  
  // Get soldiers using the store's method
  let soldiers: any[] = []
  let dataStructureInfo = { type: 'unknown', accountKeys: [] as string[], totalSoldiers: 0 }
  
  try {
    // Use the store's method
    soldiers = store.getFilteredSoldiers()
    
    // Analyze the raw structure
    const rawSoldiers = store.soldiers || {}
    if (typeof rawSoldiers === 'object' && !Array.isArray(rawSoldiers)) {
      dataStructureInfo = {
        type: 'object',
        accountKeys: Object.keys(rawSoldiers),
        totalSoldiers: Object.values(rawSoldiers).reduce((sum: number, arr: any) => 
          sum + (Array.isArray(arr) ? arr.length : 0), 0
        )
      }
    } else if (Array.isArray(rawSoldiers)) {
      dataStructureInfo = {
        type: 'array',
        accountKeys: [],
        totalSoldiers: rawSoldiers.length
      }
    }
  } catch (e) {
    console.error('[DebugPanel] Error getting soldiers:', e)
  }
  
  // Log state changes
  useEffect(() => {
    console.log('[DebugPanel] Store state updated:', {
      accounts: store.accounts,
      selectedAccountId: store.selectedAccountId,
      soldiersRaw: store.soldiers,
      soldierCount: soldiers.length,
      wsConnected: isConnected,
      wsStatus: status
    })
  }, [store.soldiers, store.accounts, store.selectedAccountId, isConnected])
  
  if (!showDebug) {
    return (
      <button
        onClick={() => setShowDebug(true)}
        className="fixed bottom-4 right-4 bg-blue-600 text-white px-3 py-1 rounded text-xs z-50"
      >
        Show Debug
      </button>
    )
  }
  
  return (
    <div className="fixed bottom-4 right-4 bg-neutral-900 border border-neutral-700 rounded-lg p-4 max-w-md max-h-96 overflow-auto z-50">
      <div className="flex justify-between items-center mb-3">
        <h3 className="text-sm font-semibold">Debug Panel</h3>
        <button onClick={() => setShowDebug(false)} className="text-neutral-400 hover:text-white">×</button>
      </div>
      
      <div className="space-y-2 text-xs">
        <div className="border-b border-neutral-800 pb-2">
          <div className="text-neutral-400">WebSocket</div>
          <div>Status: <span className={isConnected ? 'text-green-400' : 'text-red-400'}>{status}</span></div>
        </div>
        
        <div className="border-b border-neutral-800 pb-2">
          <div className="text-neutral-400">Account</div>
          <div>Selected: {store.selectedAccountId || 'None'}</div>
          <div>Total Accounts: {store.accounts?.length || 0}</div>
        </div>
        
        <div className="border-b border-neutral-800 pb-2">
          <div className="text-neutral-400">Soldiers ({soldiers.length} total)</div>
          {Object.entries(
            soldiers.reduce((acc: any, s) => {
              acc[s.status || 'unknown'] = (acc[s.status || 'unknown'] || 0) + 1
              return acc
            }, {})
          ).map(([status, count]) => (
            <div key={status}>
              {status}: {String(count)}
            </div>
          ))}
        </div>
        
        <div className="border-b border-neutral-800 pb-2">
          <div className="text-neutral-400">Data Structure</div>
          <div className="text-[10px] space-y-1">
            <div>Type: <span className="text-yellow-400">{dataStructureInfo.type}</span></div>
            <div>Account Keys: {dataStructureInfo.accountKeys.join(', ') || 'None'}</div>
            <div>Total Soldiers (all accounts): {dataStructureInfo.totalSoldiers}</div>
            <div>Filtered (current view): {soldiers.length}</div>
          </div>
        </div>
        
        <div className="border-b border-neutral-800 pb-2">
          <div className="text-neutral-400">Connection Health</div>
          <div className="text-[10px] space-y-1">
            <div>Last Update: {new Date().toLocaleTimeString()}</div>
            <div>Data Valid: {Array.isArray(soldiers) ? '✅' : '❌'}</div>
          </div>
        </div>
        
        <div className="text-[10px] text-neutral-500">
          Check console for detailed logs
        </div>
      </div>
    </div>
  )
}
