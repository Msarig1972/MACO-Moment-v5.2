/**
 * ConfluenceStrategyConfig.tsx
 * Strategy-specific configuration component for Confluence soldiers
 */

import React from 'react';
import { Settings, Info } from 'lucide-react';

interface ConfluenceConfig {
  smoothingLength: number;
  ltfTimeframe: string;
  mtfTimeframe: string;
  htfTimeframe: string;
  checkInterval: string;
  atrPeriod: number;
  slMultiplier: number;
  tpMultiplier: number;
  useMacdFilter: boolean;
  requireAllTfAgree: boolean;
  maxTradeDuration: number;
  slType: string;
  tpType: string;
}

interface ConfluenceStrategyConfigProps {
  config: ConfluenceConfig;
  onChange: (config: ConfluenceConfig) => void;
  onSave: () => void;
  saving: boolean;
  saveError: string | null;
  readOnly?: boolean;
}

const LTF_OPTIONS = ['3m', '5m', '15m', 'None'];
const MTF_OPTIONS = ['15m', '30m', '1h', 'None'];
const HTF_OPTIONS = ['1h', '4h', '1d', '1w', 'None'];
const CHECK_INTERVAL_OPTIONS = ['3m', '15m', '1h'];
const SL_TYPE_OPTIONS = ['fixed', 'atr1x', 'atr2x', 'atr3x', 'none'];
const TP_TYPE_OPTIONS = ['none', '2x', '3x', '4x', '5x'];

export function ConfluenceStrategyConfig({
  config,
  onChange,
  onSave,
  saving,
  saveError,
  readOnly = false
}: ConfluenceStrategyConfigProps) {
  
  const updateConfig = (key: keyof ConfluenceConfig, value: any) => {
    onChange({ ...config, [key]: value });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Settings className="text-cyan-400" size={20} />
          <h3 className="text-lg font-semibold text-white">Confluence Strategy Configuration</h3>
        </div>
        {!readOnly && (
          <button
            onClick={onSave}
            disabled={saving}
            className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 disabled:bg-neutral-600 text-white rounded-lg transition-colors"
          >
            {saving ? 'Saving...' : 'Save Configuration'}
          </button>
        )}
      </div>

      {saveError && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-3 text-red-400 text-sm">
          {saveError}
        </div>
      )}

      {/* HA Smoothing Settings */}
      <div className="bg-neutral-800/50 rounded-lg p-4">
        <h4 className="text-sm font-medium text-white mb-3 flex items-center gap-2">
          📊 Heikin-Ashi Smoothing
          <span className="text-xs text-neutral-500">(EMA-based)</span>
        </h4>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="text-xs text-neutral-400 block mb-1">Smoothing Length</label>
            <input
              type="number"
              value={config.smoothingLength}
              onChange={(e) => updateConfig('smoothingLength', parseInt(e.target.value) || 5)}
              disabled={readOnly}
              min={2}
              max={50}
              className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
            />
            <p className="text-xs text-neutral-500 mt-1">EMA period for HA smoothing (2-50)</p>
          </div>
        </div>
      </div>

      {/* Timeframe Configuration */}
      <div className="bg-neutral-800/50 rounded-lg p-4">
        <h4 className="text-sm font-medium text-white mb-3 flex items-center gap-2">
          ⏱️ Timeframe Configuration
        </h4>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <label className="text-xs text-neutral-400 block mb-1">LTF (Signal)</label>
            <select
              value={config.ltfTimeframe}
              onChange={(e) => updateConfig('ltfTimeframe', e.target.value)}
              disabled={readOnly}
              className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
            >
              {LTF_OPTIONS.map(opt => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
            <p className="text-xs text-neutral-500 mt-1">Entry signal timeframe</p>
          </div>
          <div>
            <label className="text-xs text-neutral-400 block mb-1">MTF (Confirm)</label>
            <select
              value={config.mtfTimeframe}
              onChange={(e) => updateConfig('mtfTimeframe', e.target.value)}
              disabled={readOnly}
              className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
            >
              {MTF_OPTIONS.map(opt => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
            <p className="text-xs text-neutral-500 mt-1">Confirmation timeframe</p>
          </div>
          <div>
            <label className="text-xs text-neutral-400 block mb-1">HTF (Trend)</label>
            <select
              value={config.htfTimeframe}
              onChange={(e) => updateConfig('htfTimeframe', e.target.value)}
              disabled={readOnly}
              className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
            >
              {HTF_OPTIONS.map(opt => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
            <p className="text-xs text-neutral-500 mt-1">Trend direction timeframe</p>
          </div>
        </div>
        <div className="mt-4">
          <label className="text-xs text-neutral-400 block mb-1">Check Interval</label>
          <select
            value={config.checkInterval}
            onChange={(e) => updateConfig('checkInterval', e.target.value)}
            disabled={readOnly}
            className="w-48 bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
          >
            {CHECK_INTERVAL_OPTIONS.map(opt => (
              <option key={opt} value={opt}>{opt}</option>
            ))}
          </select>
          <p className="text-xs text-neutral-500 mt-1">How often to check for signals</p>
        </div>
      </div>

      {/* SL/TP Settings */}
      <div className="bg-neutral-800/50 rounded-lg p-4">
        <h4 className="text-sm font-medium text-white mb-3 flex items-center gap-2">
          🎯 Stop Loss / Take Profit
        </h4>
        <div className="grid grid-cols-2 gap-4 mb-4">
          <div>
            <label className="text-xs text-neutral-400 block mb-1">SL Type</label>
            <select
              value={config.slType}
              onChange={(e) => updateConfig('slType', e.target.value)}
              disabled={readOnly}
              className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
            >
              {SL_TYPE_OPTIONS.map(opt => (
                <option key={opt} value={opt}>{opt === 'fixed' ? 'Fixed (3%)' : opt.toUpperCase()}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-xs text-neutral-400 block mb-1">TP Type</label>
            <select
              value={config.tpType}
              onChange={(e) => updateConfig('tpType', e.target.value)}
              disabled={readOnly}
              className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
            >
              {TP_TYPE_OPTIONS.map(opt => (
                <option key={opt} value={opt}>{opt === 'none' ? 'None (HA Exit)' : opt.toUpperCase()}</option>
              ))}
            </select>
          </div>
        </div>
        
        {/* ATR Settings (shown when using ATR-based SL/TP) */}
        {(config.slType.startsWith('atr') || config.tpType !== 'none') && (
          <div className="grid grid-cols-3 gap-4 pt-4 border-t border-neutral-700">
            <div>
              <label className="text-xs text-neutral-400 block mb-1">ATR Period</label>
              <input
                type="number"
                value={config.atrPeriod}
                onChange={(e) => updateConfig('atrPeriod', parseInt(e.target.value) || 14)}
                disabled={readOnly}
                min={5}
                max={50}
                className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
              />
            </div>
            <div>
              <label className="text-xs text-neutral-400 block mb-1">SL Multiplier</label>
              <input
                type="number"
                step="0.1"
                value={config.slMultiplier}
                onChange={(e) => updateConfig('slMultiplier', parseFloat(e.target.value) || 1.5)}
                disabled={readOnly}
                min={0.5}
                max={5}
                className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
              />
            </div>
            <div>
              <label className="text-xs text-neutral-400 block mb-1">TP Multiplier</label>
              <input
                type="number"
                step="0.1"
                value={config.tpMultiplier}
                onChange={(e) => updateConfig('tpMultiplier', parseFloat(e.target.value) || 3.0)}
                disabled={readOnly}
                min={1}
                max={10}
                className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
              />
            </div>
          </div>
        )}
      </div>

      {/* Trade Filters */}
      <div className="bg-neutral-800/50 rounded-lg p-4">
        <h4 className="text-sm font-medium text-white mb-3 flex items-center gap-2">
          🔧 Trade Filters
        </h4>
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-sm text-neutral-300">Enable MACD Histogram Filter</span>
              <div className="group relative">
                <Info size={14} className="text-neutral-500 cursor-help" />
                <div className="absolute bottom-full left-0 mb-2 hidden group-hover:block bg-neutral-800 border border-neutral-600 rounded p-2 text-xs text-neutral-300 w-48 z-10">
                  Uses MACD (12,26,9) histogram to filter entries. Entry only when histogram agrees with direction.
                </div>
              </div>
            </div>
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={config.useMacdFilter}
                onChange={(e) => updateConfig('useMacdFilter', e.target.checked)}
                disabled={readOnly}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-neutral-600 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-cyan-600"></div>
            </label>
          </div>

          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-sm text-neutral-300">Require All Timeframes to Agree</span>
              <div className="group relative">
                <Info size={14} className="text-neutral-500 cursor-help" />
                <div className="absolute bottom-full left-0 mb-2 hidden group-hover:block bg-neutral-800 border border-neutral-600 rounded p-2 text-xs text-neutral-300 w-48 z-10">
                  When enabled, all active timeframes must show same trend direction for entry. Unused timeframes auto-pass.
                </div>
              </div>
            </div>
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={config.requireAllTfAgree}
                onChange={(e) => updateConfig('requireAllTfAgree', e.target.checked)}
                disabled={readOnly}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-neutral-600 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-cyan-600"></div>
            </label>
          </div>

          <div>
            <label className="text-xs text-neutral-400 block mb-1">Max Trade Duration (hours)</label>
            <input
              type="number"
              value={config.maxTradeDuration}
              onChange={(e) => updateConfig('maxTradeDuration', parseInt(e.target.value) || 72)}
              disabled={readOnly}
              min={1}
              max={720}
              className="w-48 bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
            />
            <p className="text-xs text-neutral-500 mt-1">Force exit after this many hours (1-720)</p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default ConfluenceStrategyConfig;
