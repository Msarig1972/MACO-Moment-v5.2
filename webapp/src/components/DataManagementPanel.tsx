import React, { useState, useEffect } from 'react';
import { Trash2, Database, Activity, AlertTriangle, CheckCircle, RefreshCw, HardDrive } from 'lucide-react';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:9000';

interface DataStats {
  backtestSessions: number;
  backtestResults: number;
  oldBacktestSessions: number;
  top10Sessions: number;
  inUseStrategies: number;
  candleSymbols: number;
  totalCandles: number;
  unusedCandleSymbols: number;
  activeSoldierSymbols: string[];
  databaseSizeBytes: number;
  databaseSizeMB: number;
}

interface CleanupResult {
  success: boolean;
  deleted: number;
  skipped: number;
  errors: string[];
  warnings: string[];
  details?: any;
}

export const DataManagementPanel: React.FC = () => {
  const [stats, setStats] = useState<DataStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [cleanupLoading, setCleanupLoading] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<{ type: string; result: CleanupResult } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchStats = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`${API_BASE}/api/data-management/stats`);
      const data = await response.json();
      if (data.success) {
        setStats(data.stats);
      } else {
        setError(data.error || 'Failed to fetch stats');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to connect to server');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchStats();
  }, []);

  const handleCleanupBacktests = async () => {
    if (!confirm(
      '⚠️ Clean Up Old Backtests\n\n' +
      'This will delete backtest sessions older than 24 hours.\n\n' +
      'PROTECTED DATA:\n' +
      '• Top 10 performing sessions (kept for 7 days)\n' +
      '• Strategies currently used by active soldiers\n\n' +
      'Continue?'
    )) return;

    setCleanupLoading('backtests');
    setLastResult(null);
    try {
      const response = await fetch(`${API_BASE}/api/data-management/cleanup-backtests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await response.json();
      setLastResult({ type: 'Backtest Cleanup', result: data.result });
      fetchStats();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setCleanupLoading(null);
    }
  };

  const handleCleanupCandles = async () => {
    if (!confirm(
      '⚠️ Clean Up Unused Candles\n\n' +
      'This will delete candle data for symbols not traded in the last 14 days.\n\n' +
      'PROTECTED DATA:\n' +
      '• Candles for symbols with active soldiers\n' +
      '• Recently traded symbols (last 14 days)\n\n' +
      'Continue?'
    )) return;

    setCleanupLoading('candles');
    setLastResult(null);
    try {
      const response = await fetch(`${API_BASE}/api/data-management/cleanup-candles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ daysThreshold: 14 })
      });
      const data = await response.json();
      setLastResult({ type: 'Candle Cleanup', result: data.result });
      fetchStats();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setCleanupLoading(null);
    }
  };

  const handleCleanupWarmup = async () => {
    if (!confirm(
      '⚠️ Clean Up Unused Warmup Data\n\n' +
      'This will delete warmup/indicator data for unused symbols.\n\n' +
      'PROTECTED DATA:\n' +
      '• Warmup data for active strategies\n' +
      '• Data referenced by any soldier\n\n' +
      'Continue?'
    )) return;

    setCleanupLoading('warmup');
    setLastResult(null);
    try {
      const response = await fetch(`${API_BASE}/api/data-management/cleanup-warmup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await response.json();
      setLastResult({ type: 'Warmup Cleanup', result: data.result });
      fetchStats();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setCleanupLoading(null);
    }
  };

  const handleFullMaintenance = async () => {
    if (!confirm(
      '🔧 Full Database Maintenance\n\n' +
      'This will run ALL cleanup operations:\n' +
      '• Clean old backtest results\n' +
      '• Clean unused candle data\n' +
      '• Clean unused warmup data\n' +
      '• Vacuum database to reclaim space\n\n' +
      'All safety checks will be applied.\n\n' +
      'Continue?'
    )) return;

    setCleanupLoading('full');
    setLastResult(null);
    try {
      const response = await fetch(`${API_BASE}/api/data-management/full-maintenance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await response.json();
      setLastResult({ 
        type: 'Full Maintenance', 
        result: {
          success: data.success,
          deleted: (data.result?.backtestCleanup?.deleted || 0) + 
                   (data.result?.candleCleanup?.deleted || 0) +
                   (data.result?.warmupCleanup?.deleted || 0),
          skipped: (data.result?.backtestCleanup?.skipped || 0) + 
                   (data.result?.candleCleanup?.skipped || 0) +
                   (data.result?.warmupCleanup?.skipped || 0),
          errors: [
            ...(data.result?.backtestCleanup?.errors || []),
            ...(data.result?.candleCleanup?.errors || []),
            ...(data.result?.warmupCleanup?.errors || [])
          ],
          warnings: [
            ...(data.result?.backtestCleanup?.warnings || []),
            ...(data.result?.candleCleanup?.warnings || []),
            ...(data.result?.warmupCleanup?.warnings || [])
          ],
          details: data.result
        }
      });
      fetchStats();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setCleanupLoading(null);
    }
  };

  return (
    <div className="bg-gray-800 rounded-lg p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Database className="w-6 h-6 text-blue-400" />
          <h2 className="text-xl font-semibold text-white">Data Management</h2>
        </div>
        <button
          onClick={fetchStats}
          disabled={loading}
          className="flex items-center gap-2 px-3 py-1.5 bg-gray-700 hover:bg-gray-600 rounded text-sm text-gray-300 transition-colors"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="bg-red-900/30 border border-red-500/50 rounded-lg p-4 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-red-400 flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-red-400 font-medium">Error</p>
            <p className="text-red-300 text-sm">{error}</p>
          </div>
        </div>
      )}

      {/* Statistics Grid */}
      {stats && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-gray-700/50 rounded-lg p-4">
            <div className="flex items-center gap-2 text-gray-400 text-sm mb-1">
              <HardDrive className="w-4 h-4" />
              Database Size
            </div>
            <p className="text-2xl font-bold text-white">{stats.databaseSizeMB} MB</p>
          </div>
          
          <div className="bg-gray-700/50 rounded-lg p-4">
            <div className="flex items-center gap-2 text-gray-400 text-sm mb-1">
              <Activity className="w-4 h-4" />
              Active Soldiers
            </div>
            <p className="text-2xl font-bold text-green-400">{stats.inUseStrategies}</p>
            <p className="text-xs text-gray-500 mt-1">
              {stats.activeSoldierSymbols.length > 0 
                ? stats.activeSoldierSymbols.slice(0, 3).join(', ') + (stats.activeSoldierSymbols.length > 3 ? '...' : '')
                : 'No active symbols'}
            </p>
          </div>
          
          <div className="bg-gray-700/50 rounded-lg p-4">
            <div className="text-gray-400 text-sm mb-1">Backtest Sessions</div>
            <p className="text-2xl font-bold text-white">{stats.backtestSessions}</p>
            <p className="text-xs text-gray-500 mt-1">
              {stats.oldBacktestSessions} old • {stats.top10Sessions} top-10 protected
            </p>
          </div>
          
          <div className="bg-gray-700/50 rounded-lg p-4">
            <div className="text-gray-400 text-sm mb-1">Candle Data</div>
            <p className="text-2xl font-bold text-white">{stats.totalCandles.toLocaleString()}</p>
            <p className="text-xs text-gray-500 mt-1">
              {stats.candleSymbols} symbols • {stats.unusedCandleSymbols} unused
            </p>
          </div>
        </div>
      )}

      {/* Cleanup Buttons */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          onClick={handleCleanupBacktests}
          disabled={cleanupLoading !== null}
          className="flex flex-col items-center gap-2 p-4 bg-gray-700 hover:bg-gray-600 disabled:bg-gray-700/50 disabled:cursor-not-allowed rounded-lg transition-colors group"
        >
          <div className="p-3 bg-orange-500/20 rounded-full group-hover:bg-orange-500/30 transition-colors">
            {cleanupLoading === 'backtests' ? (
              <RefreshCw className="w-6 h-6 text-orange-400 animate-spin" />
            ) : (
              <Trash2 className="w-6 h-6 text-orange-400" />
            )}
          </div>
          <span className="text-white font-medium">Clear Old Backtests</span>
          <span className="text-xs text-gray-400 text-center">
            Remove sessions &gt;24h old<br/>Keeps top 10 & in-use
          </span>
        </button>

        <button
          onClick={handleCleanupCandles}
          disabled={cleanupLoading !== null}
          className="flex flex-col items-center gap-2 p-4 bg-gray-700 hover:bg-gray-600 disabled:bg-gray-700/50 disabled:cursor-not-allowed rounded-lg transition-colors group"
        >
          <div className="p-3 bg-blue-500/20 rounded-full group-hover:bg-blue-500/30 transition-colors">
            {cleanupLoading === 'candles' ? (
              <RefreshCw className="w-6 h-6 text-blue-400 animate-spin" />
            ) : (
              <Trash2 className="w-6 h-6 text-blue-400" />
            )}
          </div>
          <span className="text-white font-medium">Clear Unused Candles</span>
          <span className="text-xs text-gray-400 text-center">
            Remove inactive symbols<br/>Preserves active soldiers
          </span>
        </button>

        <button
          onClick={handleCleanupWarmup}
          disabled={cleanupLoading !== null}
          className="flex flex-col items-center gap-2 p-4 bg-gray-700 hover:bg-gray-600 disabled:bg-gray-700/50 disabled:cursor-not-allowed rounded-lg transition-colors group"
        >
          <div className="p-3 bg-purple-500/20 rounded-full group-hover:bg-purple-500/30 transition-colors">
            {cleanupLoading === 'warmup' ? (
              <RefreshCw className="w-6 h-6 text-purple-400 animate-spin" />
            ) : (
              <Trash2 className="w-6 h-6 text-purple-400" />
            )}
          </div>
          <span className="text-white font-medium">Clear Unused Warmup</span>
          <span className="text-xs text-gray-400 text-center">
            Remove orphaned warmup data<br/>Keeps active references
          </span>
        </button>

        <button
          onClick={handleFullMaintenance}
          disabled={cleanupLoading !== null}
          className="flex flex-col items-center gap-2 p-4 bg-gradient-to-br from-gray-700 to-gray-800 hover:from-gray-600 hover:to-gray-700 disabled:from-gray-700/50 disabled:to-gray-800/50 disabled:cursor-not-allowed rounded-lg transition-colors group border border-gray-600"
        >
          <div className="p-3 bg-green-500/20 rounded-full group-hover:bg-green-500/30 transition-colors">
            {cleanupLoading === 'full' ? (
              <RefreshCw className="w-6 h-6 text-green-400 animate-spin" />
            ) : (
              <Database className="w-6 h-6 text-green-400" />
            )}
          </div>
          <span className="text-white font-medium">Full Maintenance</span>
          <span className="text-xs text-gray-400 text-center">
            All cleanups + vacuum<br/>Reclaim disk space
          </span>
        </button>
      </div>

      {/* Safety Notice */}
      <div className="bg-yellow-900/20 border border-yellow-500/30 rounded-lg p-4 flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 text-yellow-400 flex-shrink-0 mt-0.5" />
        <div className="text-sm">
          <p className="text-yellow-400 font-medium">Safety Guardrails Active</p>
          <p className="text-yellow-300/80 mt-1">
            All cleanup operations include automatic safety checks:
          </p>
          <ul className="text-yellow-300/70 mt-2 space-y-1 list-disc list-inside">
            <li>Never deletes data for active soldiers (live or paper)</li>
            <li>Preserves all real trade history forever</li>
            <li>Keeps top 10 performing backtest results for 7 days</li>
            <li>Maintains warmup data for all active strategies</li>
          </ul>
        </div>
      </div>

      {/* Last Result */}
      {lastResult && (
        <div className={`rounded-lg p-4 ${
          lastResult.result.success 
            ? 'bg-green-900/20 border border-green-500/30' 
            : 'bg-red-900/20 border border-red-500/30'
        }`}>
          <div className="flex items-center gap-2 mb-2">
            {lastResult.result.success ? (
              <CheckCircle className="w-5 h-5 text-green-400" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-red-400" />
            )}
            <span className={`font-medium ${lastResult.result.success ? 'text-green-400' : 'text-red-400'}`}>
              {lastResult.type} {lastResult.result.success ? 'Complete' : 'Failed'}
            </span>
          </div>
          
          <div className="grid grid-cols-2 gap-4 text-sm mt-3">
            <div>
              <span className="text-gray-400">Deleted:</span>
              <span className="text-white ml-2">{lastResult.result.deleted}</span>
            </div>
            <div>
              <span className="text-gray-400">Skipped (protected):</span>
              <span className="text-white ml-2">{lastResult.result.skipped}</span>
            </div>
          </div>
          
          {lastResult.result.warnings.length > 0 && (
            <div className="mt-3 text-sm">
              <p className="text-yellow-400">Warnings:</p>
              <ul className="text-yellow-300/70 mt-1 space-y-1">
                {lastResult.result.warnings.slice(0, 5).map((w, i) => (
                  <li key={i}>• {w}</li>
                ))}
                {lastResult.result.warnings.length > 5 && (
                  <li className="text-yellow-400">...and {lastResult.result.warnings.length - 5} more</li>
                )}
              </ul>
            </div>
          )}
          
          {lastResult.result.errors.length > 0 && (
            <div className="mt-3 text-sm">
              <p className="text-red-400">Errors:</p>
              <ul className="text-red-300/70 mt-1 space-y-1">
                {lastResult.result.errors.map((e, i) => (
                  <li key={i}>• {e}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default DataManagementPanel;
