interface PHPacket {
  traceId: string;
  timestamp: number;
  decision: string;
  regime: string;
  bias: string;
  reasonCodes: string[];
  features: { pulseScore: number };
}

export function PulseHunterSignalLog({ packets }: { packets: PHPacket[] }) {
  return (
    <div className='overflow-x-auto'>
      <table className='w-full text-sm'>
        <thead>
          <tr className='border-b border-neutral-800 text-neutral-500 text-xs'>
            <th className='text-left py-2 px-3'>Timestamp</th>
            <th className='text-left py-2 px-3'>Decision</th>
            <th className='text-left py-2 px-3'>Regime</th>
            <th className='text-left py-2 px-3'>Bias</th>
            <th className='text-right py-2 px-3'>Pulse Score</th>
            <th className='text-left py-2 px-3'>Reason Codes</th>
            <th className='text-left py-2 px-3'>TraceID</th>
          </tr>
        </thead>
        <tbody>
          {packets.slice(-100).reverse().map((p, i) => {
            const decisionColor = p.decision.includes('ENTER') ? 'bg-emerald-500/20 text-emerald-400' :
                                  p.decision === 'EXIT' ? 'bg-rose-500/20 text-rose-400' :
                                  p.decision === 'SKIP' ? 'bg-neutral-700 text-neutral-400' :
                                  'bg-blue-500/20 text-blue-400';
            return (
              <tr 
                key={i} 
                className='border-b border-neutral-800/50 hover:bg-neutral-800/30 cursor-pointer'
                onClick={() => alert('Packet:\n\n' + JSON.stringify(p, null, 2))}
              >
                <td className='py-2 px-3 text-neutral-400 text-xs'>{new Date(p.timestamp).toLocaleString()}</td>
                <td className='py-2 px-3'>
                  <span className={`px-2 py-0.5 rounded text-xs ${decisionColor}`}>{p.decision}</span>
                </td>
                <td className='py-2 px-3 text-xs'>{p.regime}</td>
                <td className='py-2 px-3 text-xs'>{p.bias}</td>
                <td className='py-2 px-3 text-right font-mono'>{p.features?.pulseScore?.toFixed(2) || '0.00'}</td>
                <td className='py-2 px-3 text-xs text-neutral-400'>{p.reasonCodes?.join(', ') || '-'}</td>
                <td className='py-2 px-3 text-xs font-mono text-purple-400'>{p.traceId.slice(0, 8)}...</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
