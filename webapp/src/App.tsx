import { useState } from 'react'
import { WebSocketProvider } from './ws/WebSocketManager'
import { Dashboard } from './components/Dashboard'
import { SoldierOps } from './components/SoldierOps'
import { TrendHunterOps } from './components/TrendHunterOps'
import ConfluenceOps from './components/ConfluenceOps'
import { TradeHistory } from './components/TradeHistory'
import { BacktestResults } from './components/BacktestResults'
import { TradeDetailView } from './components/TradeDetailView'
import { AccountManager } from './components/AccountManager'
import { SoldierTemplateManager } from './components/SoldierTemplateManager'
import { DataManagementPanel } from './components/DataManagementPanel'
import { InspectorPanel } from './components/InspectorPanel'
import { PulseHunterDashboard } from './components/PulseHunterDashboard'
import { StoreProvider } from './state/store'
import { ErrorBoundary } from './components/ErrorBoundary'
import { DebugPanel } from './components/DebugPanel'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { SoldierDetails } from './pages/SoldierDetails'
import { TrendHunterSoldierDetails } from './pages/TrendHunterSoldierDetails'
import SoldierDetailsPage from './pages/SoldierDetailsPage'

export function App() {
  const [view, setView] = useState<'dashboard' | 'soldiers' | 'trendHunter' | 'confluence' | 'history' | 'backtest' | 'tradeDetail' | 'accounts' | 'templates' | 'dataManagement' | 'inspector' | 'pulsehunter'>('dashboard')
  
  return (
    <BrowserRouter>
      <ErrorBoundary 
        componentName="App" 
        fallback={
          <div className="min-h-screen flex items-center justify-center bg-neutral-950">
            <div className="text-center p-8">
              <h1 className="text-2xl font-bold text-red-500 mb-4">Application Error</h1>
              <p className="text-neutral-400 mb-4">The application encountered an error and needs to be refreshed.</p>
              <button 
                onClick={() => window.location.reload()} 
                className="px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600"
              >
                Refresh Page
              </button>
            </div>
          </div>
        }
      >
        <StoreProvider>
          <WebSocketProvider url="ws://localhost:9000">
            <Routes>
              <Route path="/" element={
                <div className="min-h-screen">
                  {/* Navigation */}
                  <nav className="bg-neutral-900 border-b border-neutral-800">
                    <div className="max-w-7xl mx-auto px-4">
                      <div className="flex gap-1">
                        <button
                          onClick={() => setView('dashboard')}
                          className={`px-4 py-3 text-sm font-medium transition-colors ${
                            view === 'dashboard' 
                              ? 'text-sky-400 border-b-2 border-sky-400' 
                              : 'text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          Dashboard
                        </button>
                        <button
                          onClick={() => setView('soldiers')}
                          className={`px-4 py-3 text-sm font-medium transition-colors ${
                            view === 'soldiers' 
                              ? 'text-sky-400 border-b-2 border-sky-400' 
                              : 'text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          Soldier Ops
                        </button>
                        <button
                          onClick={() => setView('trendHunter')}
                          className={`px-4 py-3 text-sm font-medium transition-colors ${
                            view === 'trendHunter' 
                              ? 'text-amber-400 border-b-2 border-amber-400' 
                              : 'text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          🎯 Trend Hunter
                        </button>
                        <button
                          onClick={() => setView('confluence')}
                          className={`px-4 py-3 text-sm font-medium transition-colors ${
                            view === 'confluence' 
                              ? 'text-purple-400 border-b-2 border-purple-400' 
                              : 'text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          🔀 Confluence
                        </button>
                        <button
                          onClick={() => setView('pulsehunter')}
                          className={`px-4 py-3 text-sm font-medium transition-colors ${
                            view === 'pulsehunter' 
                              ? 'text-cyan-400 border-b-2 border-cyan-400' 
                              : 'text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          ⚡ PulseHunter
                        </button>
                        <button
                          onClick={() => setView('history')}
                          className={`px-4 py-3 text-sm font-medium transition-colors ${
                            view === 'history' 
                              ? 'text-sky-400 border-b-2 border-sky-400' 
                              : 'text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          Trade History
                        </button>
                        <button
                          onClick={() => setView('backtest')}
                          className={`px-4 py-3 text-sm font-medium transition-colors ${
                            view === 'backtest' 
                              ? 'text-sky-400 border-b-2 border-sky-400' 
                              : 'text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          Backtest Results
                        </button>
                        <button
                          onClick={() => setView('accounts')}
                          className={`px-4 py-3 text-sm font-medium transition-colors ${
                            view === 'accounts' 
                              ? 'text-sky-400 border-b-2 border-sky-400' 
                              : 'text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          Accounts
                        </button>
                        <button
                          onClick={() => setView('templates')}
                          className={`px-4 py-3 text-sm font-medium transition-colors ${
                            view === 'templates' 
                              ? 'text-sky-400 border-b-2 border-sky-400' 
                              : 'text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          Templates
                        </button>
                        <button
                          onClick={() => setView('dataManagement')}
                          className={`px-4 py-3 text-sm font-medium transition-colors ${
                            view === 'dataManagement' 
                              ? 'text-emerald-400 border-b-2 border-emerald-400' 
                              : 'text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          🗄️ Data
                        </button>
                        <button
                          onClick={() => setView('inspector')}
                          className={`px-4 py-3 text-sm font-medium transition-colors ${
                            view === 'inspector' 
                              ? 'text-rose-400 border-b-2 border-rose-400' 
                              : 'text-neutral-400 hover:text-neutral-200'
                          }`}
                        >
                          🔍 Inspector
                        </button>
                      </div>
                    </div>
                  </nav>
                  
                  {/* View */}
                  {view === 'dashboard' && <Dashboard />}
                  {view === 'soldiers' && <SoldierOps />}
                  {view === 'trendHunter' && <TrendHunterOps />}
                  {view === 'confluence' && <ConfluenceOps />}
                  {view === 'pulsehunter' && <PulseHunterDashboard />}
                  {view === 'history' && <TradeHistory />}
                  {view === 'backtest' && <BacktestResults />}
                  {view === 'tradeDetail' && <TradeDetailView />}
                  {view === 'accounts' && <AccountManager />}
                  {view === 'templates' && <SoldierTemplateManager />}
                  {view === 'dataManagement' && (
                    <div className="max-w-7xl mx-auto px-4 py-6">
                      <DataManagementPanel />
                    </div>
                  )}
                  {view === 'inspector' && <InspectorPanel />}
                  
                  {/* Debug Panel for diagnosing state issues */}
                  <DebugPanel />
                </div>
              } />
              <Route path="/soldier/:id" element={<SoldierDetails />} />
              <Route path="/trend-hunter/:id" element={<TrendHunterSoldierDetails />} />
              <Route path="/soldiers/:id" element={<SoldierDetailsPage />} />
              <Route path="/trend-hunter/soldiers/:id" element={<TrendHunterSoldierDetails />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </WebSocketProvider>
        </StoreProvider>
      </ErrorBoundary>
    </BrowserRouter>
  )
}
