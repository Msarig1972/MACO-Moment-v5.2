import { useStore } from '../state/store'
import { SoldierOpsCard } from './SoldierOpsCard'
import { AccountFilter } from './AccountFilter'
import { SignalEngineDashboard } from './SignalEngineDashboard'
import { Info } from 'lucide-react'

export function SoldierOps() {
  const store = useStore()
  
  // Use the store's getFilteredSoldiers method which handles the data structure properly
  // Filter to only show MA soldiers (exclude confluence and trend-hunter)
  let soldiers: any[] = []
  try {
    const allSoldiers = store.getFilteredSoldiers() || []
    if (!Array.isArray(allSoldiers)) {
      console.error('[SoldierOps] getFilteredSoldiers did not return an array:', allSoldiers)
      soldiers = []
    } else {
      // Only show MA soldiers - explicitly exclude confluence and trend-hunter
      soldiers = allSoldiers.filter(s => s?.strategyType !== 'confluence' && s?.strategyType !== 'trend-hunter')
    }
  } catch (error) {
    console.error('[SoldierOps] Error getting soldiers:', error)
    soldiers = []
  }
  
  // DEBUG: Log soldiers array to diagnose rendering issues
  console.log('[SoldierOps] Total soldiers:', soldiers.length)
  console.log('[SoldierOps] Raw store.soldiers structure:', store.soldiers)
  console.log('[SoldierOps] Selected account:', store.selectedAccountId)
  console.log('[SoldierOps] Soldiers by status:', {
    ready: soldiers.filter(s => s?.status === 'ready').length,
    active: soldiers.filter(s => s?.status === 'active').length,
    idle: soldiers.filter(s => s?.status === 'idle').length,
    paused: soldiers.filter(s => s?.status === 'paused').length,
    stopped: soldiers.filter(s => s?.status === 'stopped').length
  })
  
  // Group soldiers by status - INCLUDING READY STATUS
  const readySoldiers = soldiers.filter(s => s?.status === 'ready')
  const activeSoldiers = soldiers.filter(s => s?.status === 'active')
  const idleSoldiers = soldiers.filter(s => s?.status === 'idle')
  const pausedSoldiers = soldiers.filter(s => s?.status === 'paused')
  const stoppedSoldiers = soldiers.filter(s => s?.status === 'stopped')
  
  // Start all ready soldiers with validation (removed to enforce individual start)
  // Each soldier must be started individually to ensure proper validation
  // This prevents accidental mass-starting with invalid configurations

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 backdrop-blur supports-[backdrop-filter]:bg-neutral-950/60 border-b border-neutral-800">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="text-lg font-semibold">Soldier Operations</div>
            <div className="flex gap-2 text-sm">
              <span className="text-blue-400">{readySoldiers.length} Ready</span>
              <span className="text-emerald-400">• {activeSoldiers.length} Active</span>
              <span className="text-neutral-400">• {idleSoldiers.length} Idle</span>
              <span className="text-yellow-400">• {pausedSoldiers.length} Paused</span>
              {stoppedSoldiers.length > 0 && (
                <span className="text-red-400">• {stoppedSoldiers.length} Stopped</span>
              )}
            </div>
          </div>
          <AccountFilter />
        </div>
      </header>

      {/* Signal Engine Dashboard - Unified Configuration & Backtesting */}
      <SignalEngineDashboard />

      <main className="max-w-7xl mx-auto px-4 py-6 space-y-6">
        {/* Ready Soldiers section HIDDEN as per user request */}

        {/* Active Soldiers */}
        {activeSoldiers.length > 0 && (
          <section>
            <h2 className="text-sm uppercase tracking-wide text-neutral-400 mb-3">Active Positions</h2>
            <div className="grid gap-4">
              {activeSoldiers.map((soldier) => (
                <SoldierOpsCard key={soldier.id} soldier={soldier} />
              ))}
            </div>
          </section>
        )}

        {/* Idle Soldiers */}
        {idleSoldiers.length > 0 && (
          <section>
            <h2 className="text-sm uppercase tracking-wide text-neutral-400 mb-3">Idle Soldiers</h2>
            <div className="grid gap-4">
              {idleSoldiers.map((soldier) => (
                <SoldierOpsCard key={soldier.id} soldier={soldier} />
              ))}
            </div>
          </section>
        )}

        {/* Paused Soldiers */}
        {pausedSoldiers.length > 0 && (
          <section>
            <h2 className="text-sm uppercase tracking-wide text-yellow-400 mb-3">Paused Soldiers</h2>
            <div className="grid gap-4">
              {pausedSoldiers.map((soldier) => (
                <SoldierOpsCard key={soldier.id} soldier={soldier} />
              ))}
            </div>
          </section>
        )}

        {/* Stopped Soldiers */}
        {stoppedSoldiers.length > 0 && (
          <section>
            <h2 className="text-sm uppercase tracking-wide text-red-400 mb-3">Stopped Soldiers</h2>
            <div className="grid gap-4">
              {stoppedSoldiers.map((soldier) => (
                <SoldierOpsCard key={soldier.id} soldier={soldier} />
              ))}
            </div>
          </section>
        )}

        {soldiers.length === 0 && (
          <div className="text-center py-12 text-neutral-500">
            No soldiers found for the selected account.
            <br />
            <span className="text-sm">Deploy soldiers using the Strategy Configuration Panel above.</span>
          </div>
        )}
      </main>
    </div>
  )
}
