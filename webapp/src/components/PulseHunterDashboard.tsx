import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CreatePulseHunterModal, type PulseHunterCreatePayload } from './CreatePulseHunterModal';

interface WatchState {
  symbol: string;
  state: 'ACTIVE' | 'WARM' | 'DORMANT' | 'ARCHIVE';
  strategyMode: string;
  claimedBy: string | null;
  setupScore: number;
  cyclePhase: string | null;
  lastTradeTimestamp: number | null;
  lastUpdateTimestamp: number;
}

interface AttentionEvent {
  symbol: string;
  eventType: string;
  timestamp: number;
  change24h?: number;
  volumeRatio?: number;
}

interface WatchlistStats {
  total: number;
  active: number;
  warm: number;
  dormant: number;
  claimed: number;
}

interface ScannerStatus {
  active: boolean;
  lastScanTime: number;
  message?: string;
}

export function PulseHunterDashboard() {
  const navigate = useNavigate();
  const [watchlist, setWatchlist] = useState<WatchState[]>([]);
  const [events, setEvents] = useState<AttentionEvent[]>([]);
  const [stats, setStats] = useState<WatchlistStats | null>(null);
  const [scannerStatus, setScannerStatus] = useState<ScannerStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [adminToken, setAdminToken] = useState<string>(
    localStorage.getItem('pulsehunter_admin_token') || ''
  );
  const [actionLoading, setActionLoading] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);

  const fetchData = async () => {
    try {
      setLoading(true);
      
      // Fetch watchlist
      const watchlistRes = await fetch('http://localhost:9000/api/pulsehunter/watchlist');
      const watchlistData = await watchlistRes.json();
      setWatchlist(watchlistData.watchlist || []);
      setStats(watchlistData.stats);

      // Fetch events
      const eventsRes = await fetch('http://localhost:9000/api/pulsehunter/events?limit=30');
      const eventsData = await eventsRes.json();
      setEvents(eventsData.events || []);

      // Fetch scanner status
      const statusRes = await fetch('http://localhost:9000/api/pulsehunter/scanner-status');
      const statusData = await statusRes.json();
      setScannerStatus(statusData);

      setError(null);
    } catch (err: any) {
      setError(err.message || 'Failed to fetch PulseHunter data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
    const interval = setInterval(fetchData, 30000); // Refresh every 30 seconds
    return () => clearInterval(interval);
  }, []);

  const handleTokenChange = (value: string) => {
    setAdminToken(value);
    localStorage.setItem('pulsehunter_admin_token', value);
  };

  const handleStartScanner = async () => {
    if (!adminToken) {
      setError('Admin token required to start scanner');
      return;
    }

    try {
      setActionLoading(true);
      setError(null);

      const response = await fetch('http://localhost:9000/api/pulsehunter/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-token': adminToken,
        },
        body: JSON.stringify({
          topN: 10,
          minVolumeUsd: 1000000,
          scanIntervalMs: 300000,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Failed to start scanner');
      }

      await fetchData();
    } catch (err: any) {
      setError(err.message || 'Failed to start scanner');
    } finally {
      setActionLoading(false);
    }
  };

  const handleStopScanner = async () => {
    if (!adminToken) {
      setError('Admin token required to stop scanner');
      return;
    }

    try {
      setActionLoading(true);
      setError(null);

      const response = await fetch('http://localhost:9000/api/pulsehunter/stop', {
        method: 'POST',
        headers: {
          'x-admin-token': adminToken,
        },
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Failed to stop scanner');
      }

      await fetchData();
    } catch (err: any) {
      setError(err.message || 'Failed to stop scanner');
    } finally {
      setActionLoading(false);
    }
  };

  const handleScanOnce = async () => {
    if (!adminToken) {
      setError('Admin token required to run scan');
      return;
    }

    try {
      setActionLoading(true);
      setError(null);

      const response = await fetch('http://localhost:9000/api/pulsehunter/scan-once', {
        method: 'POST',
        headers: {
          'x-admin-token': adminToken,
        },
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Failed to run scan');
      }

      await fetchData();
    } catch (err: any) {
      setError(err.message || 'Failed to run scan');
    } finally {
      setActionLoading(false);
    }
  };

  const formatTimestamp = (ts: number) => {
    return new Date(ts).toLocaleString();
  };

  const formatTimeAgo = (ts: number) => {
    const seconds = Math.floor((Date.now() - ts) / 1000);
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  };

  if (loading && !watchlist.length) {
    return (
      <div className="max-w-7xl mx-auto px-4 py-6">
        <div className="flex items-center justify-center h-64">
          <div className="text-neutral-400">Loading PulseHunter data...</div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 py-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            ⚡ PulseHunter Strategy
            <span className="text-sm font-normal px-2 py-1 bg-amber-500/20 text-amber-400 rounded">
              DRY-RUN MODE
            </span>
          </h1>
          <p className="text-sm text-neutral-400 mt-1">
            Event-driven top gainer reversal strategy (Phase 1 - Scanning only)
          </p>
        </div>
        <button
          onClick={fetchData}
          className="px-4 py-2 bg-cyan-600 hover:bg-cyan-700 text-white rounded text-sm transition-colors"
        >
          Refresh
        </button>
      </div>

      {/* Admin Controls */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-lg p-4">
        <h2 className="text-lg font-semibold text-white mb-3">Scanner Controls</h2>
        <div className="flex items-center gap-3">
          <div className="flex-1">
            <label className="block text-xs text-neutral-400 mb-1">Admin Token</label>
            <input
              type="password"
              value={adminToken}
              onChange={(e) => handleTokenChange(e.target.value)}
              placeholder="Enter admin token"
              className="w-full px-3 py-2 bg-neutral-800 border border-neutral-700 rounded text-sm text-white placeholder-neutral-500 focus:outline-none focus:border-cyan-500"
            />
          </div>
          <div className="flex gap-2 pt-5">
            {scannerStatus?.active ? (
              <button
                onClick={handleStopScanner}
                disabled={actionLoading || !adminToken}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:bg-neutral-700 disabled:text-neutral-500 text-white rounded text-sm transition-colors"
              >
                {actionLoading ? 'Stopping...' : 'Stop Scanner'}
              </button>
            ) : (
              <button
                onClick={handleStartScanner}
                disabled={actionLoading || !adminToken}
                className="px-4 py-2 bg-green-600 hover:bg-green-700 disabled:bg-neutral-700 disabled:text-neutral-500 text-white rounded text-sm transition-colors"
              >
                {actionLoading ? 'Starting...' : 'Start Scanner'}
              </button>
            )}
            <button
              onClick={handleScanOnce}
              disabled={actionLoading || !adminToken}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-700 disabled:bg-neutral-700 disabled:text-neutral-500 text-white rounded text-sm transition-colors"
            >
              {actionLoading ? 'Scanning...' : 'Scan Once'}
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="bg-red-500/10 border border-red-500/20 rounded p-4 text-red-400 text-sm">
          {error}
        </div>
      )}

      {/* Scanner Status */}
      {scannerStatus && (
        <div className="bg-neutral-900 border border-neutral-800 rounded-lg p-4">
          <h2 className="text-lg font-semibold text-white mb-3">Scanner Status</h2>
          <div className="grid grid-cols-3 gap-4">
            <div>
              <div className="text-xs text-neutral-400 mb-1">Status</div>
              <div className={`text-sm font-medium ${scannerStatus.active ? 'text-green-400' : 'text-red-400'}`}>
                {scannerStatus.active ? '🟢 Active' : '🔴 Inactive'}
              </div>
            </div>
            <div>
              <div className="text-xs text-neutral-400 mb-1">Last Scan</div>
              <div className="text-sm text-neutral-200">
                {scannerStatus.lastScanTime > 0 ? formatTimeAgo(scannerStatus.lastScanTime) : 'Never'}
              </div>
            </div>
            <div>
              <div className="text-xs text-neutral-400 mb-1">Message</div>
              <div className="text-xs text-neutral-300">
                {scannerStatus.message || 'Operating normally'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Stats Cards */}
      {stats && (
        <div className="grid grid-cols-5 gap-4">
          <div className="bg-neutral-900 border border-neutral-800 rounded-lg p-4">
            <div className="text-xs text-neutral-400 mb-1">Total Symbols</div>
            <div className="text-2xl font-bold text-white">{stats.total}</div>
          </div>
          <div className="bg-neutral-900 border border-green-800/50 rounded-lg p-4">
            <div className="text-xs text-neutral-400 mb-1">Active</div>
            <div className="text-2xl font-bold text-green-400">{stats.active}</div>
          </div>
          <div className="bg-neutral-900 border border-amber-800/50 rounded-lg p-4">
            <div className="text-xs text-neutral-400 mb-1">Warm</div>
            <div className="text-2xl font-bold text-amber-400">{stats.warm}</div>
          </div>
          <div className="bg-neutral-900 border border-neutral-700 rounded-lg p-4">
            <div className="text-xs text-neutral-400 mb-1">Dormant</div>
            <div className="text-2xl font-bold text-neutral-400">{stats.dormant}</div>
          </div>
          <div className="bg-neutral-900 border border-cyan-800/50 rounded-lg p-4">
            <div className="text-xs text-neutral-400 mb-1">Claimed</div>
            <div className="text-2xl font-bold text-cyan-400">{stats.claimed}</div>
          </div>
        </div>
      )}

      {/* Watchlist Table */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-neutral-800">
          <h2 className="text-lg font-semibold text-white">Active Watchlist</h2>
          <p className="text-xs text-neutral-400 mt-1">
            Symbols detected by scanner ranked by setupScore
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-neutral-800/50">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-medium text-neutral-400">Symbol</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-neutral-400">State</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-neutral-400">Setup Score</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-neutral-400">Claimed By</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-neutral-400">Cycle Phase</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-neutral-400">Last Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800">
              {watchlist.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-neutral-500">
                    No symbols in watchlist. Scanner may be disabled.
                  </td>
                </tr>
              ) : (
                watchlist.map((ws) => (
                  <tr key={ws.symbol} className="hover:bg-neutral-800/30">
                    <td className="px-4 py-3">
                      <span className="font-mono text-sm text-white">{ws.symbol}</span>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-1 text-xs rounded ${
                        ws.state === 'ACTIVE' ? 'bg-green-500/20 text-green-400' :
                        ws.state === 'WARM' ? 'bg-amber-500/20 text-amber-400' :
                        ws.state === 'DORMANT' ? 'bg-neutral-700 text-neutral-400' :
                        'bg-neutral-800 text-neutral-500'
                      }`}>
                        {ws.state}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <div className="w-16 bg-neutral-800 rounded-full h-2">
                          <div
                            className="bg-cyan-500 h-2 rounded-full"
                            style={{ width: `${ws.setupScore}%` }}
                          />
                        </div>
                        <span className="text-sm text-neutral-300">{ws.setupScore}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {ws.claimedBy ? (
                        <span className="text-xs font-mono text-cyan-400">{ws.claimedBy.slice(-8)}</span>
                      ) : (
                        <span className="text-xs text-neutral-500">Unclaimed</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className="text-xs text-neutral-400">{ws.cyclePhase || '-'}</span>
                    </td>
                    <td className="px-4 py-3 text-xs text-neutral-400">
                      {formatTimeAgo(ws.lastUpdateTimestamp)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent Events */}
      <div className="bg-neutral-900 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="p-4 border-b border-neutral-800">
          <h2 className="text-lg font-semibold text-white">Recent Attention Events</h2>
          <p className="text-xs text-neutral-400 mt-1">
            Top gainers and market anomalies detected by scanner
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-neutral-800/50">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-medium text-neutral-400">Timestamp</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-neutral-400">Symbol</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-neutral-400">Event Type</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-neutral-400">24h Change</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-neutral-400">Volume Ratio</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800">
              {events.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-neutral-500">
                    No recent events. Scanner may not have run yet.
                  </td>
                </tr>
              ) : (
                events.map((event, idx) => (
                  <tr key={`${event.symbol}-${event.timestamp}-${idx}`} className="hover:bg-neutral-800/30">
                    <td className="px-4 py-3 text-xs text-neutral-400">
                      {formatTimestamp(event.timestamp)}
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-mono text-sm text-white">{event.symbol}</span>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-1 text-xs rounded ${
                        event.eventType === 'TOP_GAINER' ? 'bg-green-500/20 text-green-400' :
                        event.eventType === 'VOLUME_SPIKE' ? 'bg-amber-500/20 text-amber-400' :
                        'bg-neutral-700 text-neutral-400'
                      }`}>
                        {event.eventType}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {event.change24h !== undefined ? (
                        <span className="text-sm font-medium text-green-400">
                          +{event.change24h.toFixed(2)}%
                        </span>
                      ) : (
                        <span className="text-xs text-neutral-500">-</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {event.volumeRatio !== undefined ? (
                        <span className="text-sm text-neutral-300">
                          {event.volumeRatio.toFixed(2)}x
                        </span>
                      ) : (
                        <span className="text-xs text-neutral-500">-</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
