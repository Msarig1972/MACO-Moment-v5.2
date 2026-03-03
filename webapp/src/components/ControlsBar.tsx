import { useWS } from '../ws/WebSocketManager'
import { useStore } from '../state/store'
import { Pause, Play, Rocket, Beaker } from 'lucide-react'

export function ControlsBar() {
  const { send, status } = useWS()
  const paused = useStore((s) => s.paused)
  const paperMode = useStore((s) => s.paperMode)

  const togglePause = () => send({ type: 'control', data: { action: paused ? 'resumeAll' : 'pauseAll' } })
  const reoptimize = () => send({ type: 'control', data: { action: 'reoptimize' } })
  const togglePaper = () => send({ type: 'control', data: { action: 'paperMode', value: !paperMode } })

  return (
    <div className="card p-3 flex items-center gap-3">
      <button className="btn" onClick={togglePause}>
        {paused ? <Play size={16} /> : <Pause size={16} />} {paused ? 'Resume All' : 'Pause All'}
      </button>
      <button className="btn" onClick={reoptimize}>
        <Rocket size={16} /> Re-Optimize Now
      </button>
      <button className={`btn ${paperMode ? 'ring-2 ring-sky-500' : ''}`} onClick={togglePaper}>
        <Beaker size={16} /> {paperMode ? 'Paper Mode: ON' : 'Paper Mode'}
      </button>
      <div className="ml-auto text-xs text-neutral-400">WS: {status}</div>
    </div>
  )
}
