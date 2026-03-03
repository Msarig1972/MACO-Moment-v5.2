import { cn } from '../lib/ui'

type Props = {
  symbol: string
  pnl: number
  capitalU: number
  champion: string | Record<string, any> // Allow object temporarily
}

export function SoldierCard({ symbol, pnl, capitalU, champion }: Props) {
  const pnlColor = pnl > 0 ? 'text-emerald-400' : pnl < 0 ? 'text-red-400' : 'text-neutral-300'

  // Safely convert champion to string
  let championDisplay = 'Unknown'
  if (typeof champion === 'string') {
    championDisplay = champion
  } else if (champion && typeof champion === 'object') {
    // If it's an object (e.g., { fast: 75, slow: 500, ... }), summarize it
    championDisplay = 'Champion Loaded'
  }

  return (
    <div className="card p-4 flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <div className="text-lg font-semibold">{symbol}</div>
        <div className={cn('text-sm', pnlColor)}>{pnl >= 0 ? '+' : ''}{pnl.toFixed(2)}%</div>
      </div>
      <div className="text-sm text-neutral-400">$U: ${capitalU.toFixed(2)}</div>
      <div className="text-xs text-neutral-500">Champion: {championDisplay}</div>
    </div>
  )
}