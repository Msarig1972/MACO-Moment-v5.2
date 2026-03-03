import { useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';

export interface PulseHunterCreatePayload {
  symbol: string;
  profileId: 'volatile' | 'majors';
  capital: number;
  mode: 'paper' | 'live';
  accountId: string;
}

interface PulseHunterAccountOption {
  id: string;
  label: string;
}

interface CreatePulseHunterModalProps {
  onClose: () => void;
  onSubmit: (config: PulseHunterCreatePayload) => Promise<void> | void;
  defaultSymbol?: string;
  symbolOptions?: string[];
  defaultAccountId?: string;
  accountOptions?: PulseHunterAccountOption[];
}

export function CreatePulseHunterModal({ onClose, onSubmit, defaultSymbol, symbolOptions = [], defaultAccountId, accountOptions = [] }: CreatePulseHunterModalProps) {
  const [symbol, setSymbol] = useState((defaultSymbol || 'BTCUSDT').toUpperCase());
  const [profileId, setProfileId] = useState<'volatile' | 'majors'>('volatile');
  const [capital, setCapital] = useState(1000);
  const [mode, setMode] = useState<'paper' | 'live'>('paper');
  const [accountId, setAccountId] = useState(defaultAccountId || '');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSubmit({ symbol, profileId, capital, mode, accountId });
  };

  return (
    <div className='fixed inset-0 bg-black/50 flex items-center justify-center z-50'>
      <div className='bg-neutral-900 rounded-lg p-6 w-full max-w-md border border-neutral-700'>
        <div className='flex items-center justify-between mb-4'>
          <h2 className='text-xl font-semibold'>Create PulseHunter Soldier</h2>
          <button onClick={onClose} className='text-neutral-400 hover:text-white'>
            <X size={20} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className='space-y-4'>
          <div>
            <label className='block text-sm font-medium mb-1'>Symbol</label>
            <input
              type='text'
              value={symbol}
              onChange={(e) => setSymbol(e.target.value.toUpperCase())}
              className='w-full bg-neutral-800 border border-neutral-700 rounded px-3 py-2'
              placeholder='BTCUSDT'
              required
            />
          </div>

          <div>
            <label className='block text-sm font-medium mb-1'>Profile</label>
            <select
              value={profileId}
              onChange={(e) => setProfileId(e.target.value as 'volatile' | 'majors')}
              className='w-full bg-neutral-800 border border-neutral-700 rounded px-3 py-2'
            >
              <option value='volatile'>Volatile (15m trigger)</option>
              <option value='majors'>Majors (1h trigger)</option>
            </select>
          </div>

          <div>
            <label className='block text-sm font-medium mb-1'>Capital (USDT)</label>
            <input
              type='number'
              value={capital}
              onChange={(e) => setCapital(Number(e.target.value))}
              className='w-full bg-neutral-800 border border-neutral-700 rounded px-3 py-2'
              min='100'
              required
            />
          </div>

          <div>
            <label className='block text-sm font-medium mb-1'>Mode</label>
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as 'paper' | 'live')}
              className='w-full bg-neutral-800 border border-neutral-700 rounded px-3 py-2'
            >
              <option value='paper'>Paper Trading</option>
              <option value='live' disabled>Live Trading (Coming Soon)</option>
            </select>
          </div>

          <div className='flex gap-3 pt-4'>
            <button
              type='button'
              onClick={onClose}
              className='flex-1 px-4 py-2 bg-neutral-800 hover:bg-neutral-700 rounded transition-colors'
            >
              Cancel
            </button>
            <button
              type='submit'
              className='flex-1 px-4 py-2 bg-purple-600 hover:bg-purple-700 rounded transition-colors'
            >
              Create Soldier
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
