import { useStore } from '../state/store'
import { SoldierCard } from './SoldierCard'
import { useEffect, useState, useMemo } from 'react'
import type { Soldier } from '../state/store'

export function SoldiersGrid() {
  const store = useStore()
  const [isLoading, setIsLoading] = useState(true)
  
  // DEBUG: Log render count
  console.log('[SoldiersGrid] Component rendered at', new Date().toLocaleTimeString())
  
  // Get soldiers and error state - computed from store, no state updates during render
  const { soldiers, error } = useMemo(() => {
    console.log('[SoldiersGrid] Recalculating soldiers from store')
    try {
      const result = store.getFilteredSoldiers()
      if (Array.isArray(result)) {
        return { soldiers: result, error: null }
      } else {
        console.error('[SoldiersGrid] Expected soldiers to be an array, got:', typeof result, result)
        return { soldiers: [], error: 'Invalid data format received' }
      }
    } catch (e) {
      console.error('[SoldiersGrid] Error getting soldiers:', e)
      return { soldiers: [], error: 'Error loading soldiers' }
    }
  }, [store.soldiers, store.selectedAccountId]) // Only recalculate when these change

  // Track loading state
  useEffect(() => {
    console.log('[SoldiersGrid] Setting loading timer')
    const timer = setTimeout(() => {
      console.log('[SoldiersGrid] Loading complete')
      setIsLoading(false)
    }, 2000) // Consider loaded after 2s
    
    return () => clearTimeout(timer)
  }, [])

  // Show error state if there's an error
  if (error) {
    return (
      <div className="card p-6 text-center">
        <div className="text-red-400 mb-2">⚠️ Error</div>
        <p className="text-neutral-400">{error}</p>
        <p className="text-neutral-500 text-sm mt-2">Check console for details</p>
      </div>
    )
  }
  
  // Show loading state initially
  if (isLoading && soldiers.length === 0) {
    return (
      <div className="card p-8 text-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500 mx-auto mb-4"></div>
        <p className="text-neutral-400">Waiting for first optimization...</p>
        <p className="text-neutral-500 text-sm mt-2">This may take a few moments</p>
      </div>
    )
  }

  // Show empty state after loading
  if (soldiers.length === 0) {
    return (
      <div className="card p-6 text-center text-neutral-500">
        <p>No active soldiers yet</p>
        <p className="text-sm mt-2">Soldiers will appear here once optimization completes</p>
      </div>
    )
  }

  // Render soldiers grid with error boundary for each card
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      {soldiers.map((soldier) => {
        // Validate soldier data
        if (!soldier || !soldier.id) {
          console.warn('[SoldiersGrid] Invalid soldier data:', soldier)
          return null
        }
        
        return (
          <div key={soldier.id}>
            <SoldierCard
              symbol={soldier.symbol || 'Unknown'}
              pnl={typeof soldier.pnl === 'number' ? soldier.pnl : 0}
              capitalU={typeof soldier.capitalU === 'number' ? soldier.capitalU : 0}
              champion={soldier.champion || 'N/A'}
            />
          </div>
        )
      })}
    </div>
  )
}
