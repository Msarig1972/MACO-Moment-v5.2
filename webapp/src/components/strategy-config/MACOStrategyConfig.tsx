/**
 * MACOStrategyConfig.tsx
 * Strategy-specific configuration component for MACO (Moving Average Crossover) soldiers
 */

import React from 'react';
import { Settings, Info } from 'lucide-react';

interface MACOConfig {
  fastMA: number;
  slowMA: number;
  maType: string;
  timeframe: string;
  slType: string;
  slPercent: number;
  tpType: string;
  tpPercent: number;
  useAdxFilter: boolean;
  adxThreshold: number;
  adxPeriod: number;
  exitMode: string;
}

interface MACOStrategyConfigProps {
  config: MACOConfig;
  onChange: (config: MACOConfig) => void;
  onSave: () => void;
  saving: boolean;
  saveError: string | null;
  readOnly?: boolean;
}

const MA_TYPE_OPTIONS = ['EMA', 'SMA', 'WMA', 'DEMA', 'TEMA'];
const TIMEFRAME_OPTIONS = ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d'];
const SL_TYPE_OPTIONS = ['fixed', 'atr', 'trailing', 'none'];
const TP_TYPE_OPTIONS = ['fixed', 'rr_ratio', 'trailing', 'none'];
const EXIT_MODE_OPTIONS = ['ma_cross', 'sl_tp_only', 'hybrid'];

export function MACOStrategyConfig({
  config,
  onChange,
  onSave,
  saving,
  saveError,
  readOnly = false
}: MACOStrategyConfigProps) {
  
  const updateConfig = (key: keyof MACOConfig, value: any) => {
    onChange({ ...config, [key]: value });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Settings className="text-emerald-400" size={20} />
          <h3 className="text-lg font-semibold text-white">MACO Strategy Configuration</h3>
        </div>
        {!readOnly && (
          <button
            onClick={onSave}
            disabled={saving}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:bg-neutral-600 text-white rounded-lg transition-colors"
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

      {/* Moving Average Settings */}
      <div className="bg-neutral-800/50 rounded-lg p-4">
        <h4 className="text-sm font-medium text-white mb-3 flex items-center gap-2">
          📈 Moving Average Settings
        </h4>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <label className="text-xs text-neutral-400 block mb-1">Fast MA Period</label>
            <input
              type="number"
              value={config.fastMA}
              onChange={(e) => updateConfig('fastMA', parseInt(e.target.value) || 7)}
              disabled={readOnly}
              min={2}
              max={100}
              className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
            />
            <p className="text-xs text-neutral-500 mt-1">Signal line period</p>
          </div>
          <div>
            <label className="text-xs text-neutral-400 block mb-1">Slow MA Period</label>
            <input
              type="number"
              value={config.slowMA}
              onChange={(e) => updateConfig('slowMA', parseInt(e.target.value) || 21)}
              disabled={readOnly}
              min={5}
              max={500}
              className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
            />
            <p className="text-xs text-neutral-500 mt-1">Trend line period</p>
          </div>
          <div>
            <label className="text-xs text-neutral-400 block mb-1">MA Type</label>
            <select
              value={config.maType}
              onChange={(e) => updateConfig('maType', e.target.value)}
              disabled={readOnly}
              className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
            >
              {MA_TYPE_OPTIONS.map(opt => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </select>
            <p className="text-xs text-neutral-500 mt-1">Moving average type</p>
          </div>
        </div>
        <div className="mt-4">
          <label className="text-xs text-neutral-400 block mb-1">Timeframe</label>
          <select
            value={config.timeframe}
            onChange={(e) => updateConfig('timeframe', e.target.value)}
            disabled={readOnly}
            className="w-48 bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
          >
            {TIMEFRAME_OPTIONS.map(opt => (
              <option key={opt} value={opt}>{opt}</option>
            ))}
          </select>
          <p className="text-xs text-neutral-500 mt-1">Chart timeframe for MA calculation</p>
        </div>
      </div>

      {/* Stop Loss Settings */}
      <div className="bg-neutral-800/50 rounded-lg p-4">
        <h4 className="text-sm font-medium text-white mb-3 flex items-center gap-2">
          🛡️ Stop Loss Settings
        </h4>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="text-xs text-neutral-400 block mb-1">SL Type</label>
            <select
              value={config.slType}
              onChange={(e) => updateConfig('slType', e.target.value)}
              disabled={readOnly}
              className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
            >
              {SL_TYPE_OPTIONS.map(opt => (
                <option key={opt} value={opt}>{opt.charAt(0).toUpperCase() + opt.slice(1)}</option>
              ))}
            </select>
          </div>
          {config.slType !== 'none' && (
            <div>
              <label className="text-xs text-neutral-400 block mb-1">
                {config.slType === 'atr' ? 'ATR Multiplier' : 'SL Percent (%)'}
              </label>
              <input
                type="number"
                step={config.slType === 'atr' ? '0.1' : '0.5'}
                value={config.slPercent}
                onChange={(e) => updateConfig('slPercent', parseFloat(e.target.value) || 2)}
                disabled={readOnly}
                min={0.1}
                max={config.slType === 'atr' ? 10 : 50}
                className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
              />
            </div>
          )}
        </div>
      </div>

      {/* Take Profit Settings */}
      <div className="bg-neutral-800/50 rounded-lg p-4">
        <h4 className="text-sm font-medium text-white mb-3 flex items-center gap-2">
          🎯 Take Profit Settings
        </h4>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="text-xs text-neutral-400 block mb-1">TP Type</label>
            <select
              value={config.tpType}
              onChange={(e) => updateConfig('tpType', e.target.value)}
              disabled={readOnly}
              className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
            >
              {TP_TYPE_OPTIONS.map(opt => (
                <option key={opt} value={opt}>
                  {opt === 'rr_ratio' ? 'Risk:Reward Ratio' : opt.charAt(0).toUpperCase() + opt.slice(1)}
                </option>
              ))}
            </select>
          </div>
          {config.tpType !== 'none' && (
            <div>
              <label className="text-xs text-neutral-400 block mb-1">
                {config.tpType === 'rr_ratio' ? 'R:R Multiplier' : 'TP Percent (%)'}
              </label>
              <input
                type="number"
                step="0.5"
                value={config.tpPercent}
                onChange={(e) => updateConfig('tpPercent', parseFloat(e.target.value) || 4)}
                disabled={readOnly}
                min={0.5}
                max={100}
                className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
              />
            </div>
          )}
        </div>
      </div>

      {/* ADX Filter */}
      <div className="bg-neutral-800/50 rounded-lg p-4">
        <h4 className="text-sm font-medium text-white mb-3 flex items-center gap-2">
          📊 ADX Trend Filter
        </h4>
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-sm text-neutral-300">Enable ADX Filter</span>
              <div className="group relative">
                <Info size={14} className="text-neutral-500 cursor-help" />
                <div className="absolute bottom-full left-0 mb-2 hidden group-hover:block bg-neutral-800 border border-neutral-600 rounded p-2 text-xs text-neutral-300 w-48 z-10">
                  Only enter trades when ADX is above threshold, indicating strong trend.
                </div>
              </div>
            </div>
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={config.useAdxFilter}
                onChange={(e) => updateConfig('useAdxFilter', e.target.checked)}
                disabled={readOnly}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-neutral-600 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600"></div>
            </label>
          </div>

          {config.useAdxFilter && (
            <div className="grid grid-cols-2 gap-4 pt-2">
              <div>
                <label className="text-xs text-neutral-400 block mb-1">ADX Period</label>
                <input
                  type="number"
                  value={config.adxPeriod}
                  onChange={(e) => updateConfig('adxPeriod', parseInt(e.target.value) || 14)}
                  disabled={readOnly}
                  min={5}
                  max={50}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
                />
              </div>
              <div>
                <label className="text-xs text-neutral-400 block mb-1">ADX Threshold</label>
                <input
                  type="number"
                  value={config.adxThreshold}
                  onChange={(e) => updateConfig('adxThreshold', parseInt(e.target.value) || 25)}
                  disabled={readOnly}
                  min={10}
                  max={50}
                  className="w-full bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
                />
                <p className="text-xs text-neutral-500 mt-1">Min ADX for entry (10-50)</p>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Exit Mode */}
      <div className="bg-neutral-800/50 rounded-lg p-4">
        <h4 className="text-sm font-medium text-white mb-3 flex items-center gap-2">
          🚪 Exit Mode
        </h4>
        <div>
          <label className="text-xs text-neutral-400 block mb-1">Exit Strategy</label>
          <select
            value={config.exitMode}
            onChange={(e) => updateConfig('exitMode', e.target.value)}
            disabled={readOnly}
            className="w-64 bg-neutral-700 border border-neutral-600 rounded-lg px-3 py-2 text-white disabled:opacity-50"
          >
            {EXIT_MODE_OPTIONS.map(opt => (
              <option key={opt} value={opt}>
                {opt === 'ma_cross' ? 'MA Cross (signal reversal)' :
                 opt === 'sl_tp_only' ? 'SL/TP Only' :
                 'Hybrid (MA cross + SL/TP)'}
              </option>
            ))}
          </select>
          <p className="text-xs text-neutral-500 mt-1">
            {config.exitMode === 'ma_cross' ? 'Exit when MA crosses opposite direction' :
             config.exitMode === 'sl_tp_only' ? 'Exit only on SL or TP hit' :
             'Exit on MA cross, SL, or TP - whichever comes first'}
          </p>
        </div>
      </div>
    </div>
  );
}

export default MACOStrategyConfig;
