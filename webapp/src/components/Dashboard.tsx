import { AccountFilter } from './AccountFilter'
import { MetricsBar } from './MetricsBar'
import { SoldiersGrid } from './SoldiersGrid'
import { ControlsBar } from './ControlsBar'
import { ErrorBoundary } from './ErrorBoundary'

export function Dashboard() {
  return (
    <ErrorBoundary componentName="Dashboard" fallback="Dashboard failed to load. Please refresh the page.">
      <div className="min-h-screen">
        <header className="sticky top-0 z-10 backdrop-blur supports-[backdrop-filter]:bg-neutral-950/60 border-b border-neutral-800">
          <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between">
            <div className="text-lg font-semibold">MACO Dashboard</div>
            <ErrorBoundary componentName="AccountFilter">
              <AccountFilter />
            </ErrorBoundary>
          </div>
        </header>

        <main className="max-w-7xl mx-auto px-4 py-6 space-y-6">
          <ErrorBoundary componentName="MetricsBar">
            <MetricsBar />
          </ErrorBoundary>
          <ErrorBoundary componentName="ControlsBar">
            <ControlsBar />
          </ErrorBoundary>
          <ErrorBoundary componentName="SoldiersGrid">
            <SoldiersGrid />
          </ErrorBoundary>
        </main>
      </div>
    </ErrorBoundary>
  )
}
