import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  Area,
  ComposedChart,
  ReferenceLine
} from 'recharts'
import { format } from 'date-fns'

interface ProfitCurveData {
  date: string
  equity: number
  drawdown: number
  benchmark?: number
}

interface Props {
  data: ProfitCurveData[]
  showDrawdown?: boolean
  showBenchmark?: boolean
  height?: number
}

export function ProfitCurveChart({ 
  data, 
  showDrawdown = true, 
  showBenchmark = false,
  height = 400 
}: Props) {
  if (!data || data.length === 0) {
    return (
      <div className="flex items-center justify-center h-64 text-neutral-500">
        No data available
      </div>
    )
  }

  // Calculate statistics
  const initialEquity = data[0]?.equity || 0
  const finalEquity = data[data.length - 1]?.equity || 0
  const maxEquity = Math.max(...data.map(d => d.equity))
  const maxDrawdown = Math.max(...data.map(d => Math.abs(d.drawdown)))
  const totalReturn = ((finalEquity - initialEquity) / initialEquity) * 100

  // Format data for chart
  const chartData = data.map(item => ({
    ...item,
    date: format(new Date(item.date), 'MMM dd'),
    drawdownAbs: Math.abs(item.drawdown)
  }))

  const CustomTooltip = ({ active, payload, label }: any) => {
    if (!active || !payload || !payload.length) return null

    return (
      <div className="bg-neutral-900 border border-neutral-700 rounded-lg p-3 text-sm">
        <div className="font-medium text-neutral-300 mb-2">{label}</div>
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-4">
            <span className="text-neutral-500">Equity:</span>
            <span className="text-emerald-400 font-mono">
              ${payload[0]?.value?.toFixed(2)}
            </span>
          </div>
          {showDrawdown && payload[1] && (
            <div className="flex items-center justify-between gap-4">
              <span className="text-neutral-500">Drawdown:</span>
              <span className="text-red-400 font-mono">
                -{payload[1]?.value?.toFixed(2)}%
              </span>
            </div>
          )}
          {showBenchmark && payload[2] && (
            <div className="flex items-center justify-between gap-4">
              <span className="text-neutral-500">Benchmark:</span>
              <span className="text-blue-400 font-mono">
                ${payload[2]?.value?.toFixed(2)}
              </span>
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Statistics Bar */}
      <div className="grid grid-cols-4 gap-4 text-sm">
        <div>
          <span className="text-neutral-500">Total Return</span>
          <div className={`text-lg font-semibold ${totalReturn >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
            {totalReturn >= 0 ? '+' : ''}{totalReturn.toFixed(2)}%
          </div>
        </div>
        <div>
          <span className="text-neutral-500">Final Equity</span>
          <div className="text-lg font-semibold text-neutral-300">
            ${finalEquity.toFixed(2)}
          </div>
        </div>
        <div>
          <span className="text-neutral-500">Max Equity</span>
          <div className="text-lg font-semibold text-neutral-300">
            ${maxEquity.toFixed(2)}
          </div>
        </div>
        <div>
          <span className="text-neutral-500">Max Drawdown</span>
          <div className="text-lg font-semibold text-red-400">
            -{maxDrawdown.toFixed(2)}%
          </div>
        </div>
      </div>

      {/* Chart */}
      <ResponsiveContainer width="100%" height={height}>
        <ComposedChart data={chartData}>
          <defs>
            <linearGradient id="equityGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
              <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
            </linearGradient>
            <linearGradient id="drawdownGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#ef4444" stopOpacity={0.3} />
              <stop offset="95%" stopColor="#ef4444" stopOpacity={0} />
            </linearGradient>
          </defs>

          <CartesianGrid strokeDasharray="3 3" stroke="#262626" />
          
          <XAxis 
            dataKey="date" 
            stroke="#737373"
            tick={{ fill: '#737373', fontSize: 12 }}
          />
          
          <YAxis 
            yAxisId="equity"
            orientation="left"
            stroke="#737373"
            tick={{ fill: '#737373', fontSize: 12 }}
            domain={['dataMin * 0.95', 'dataMax * 1.05']}
            tickFormatter={(value) => `$${value}`}
          />
          
          {showDrawdown && (
            <YAxis 
              yAxisId="drawdown"
              orientation="right"
              stroke="#737373"
              tick={{ fill: '#737373', fontSize: 12 }}
              domain={[0, 'dataMax * 1.2']}
              tickFormatter={(value) => `${value}%`}
            />
          )}

          <Tooltip content={<CustomTooltip />} />
          
          <Legend 
            wrapperStyle={{ paddingTop: '20px' }}
            iconType="line"
            formatter={(value) => (
              <span className="text-neutral-400 text-sm">{value}</span>
            )}
          />

          {/* Reference line at initial equity */}
          <ReferenceLine 
            yAxisId="equity"
            y={initialEquity} 
            stroke="#525252" 
            strokeDasharray="3 3"
            label={{ value: "Initial", fill: '#737373', fontSize: 11 }}
          />

          {/* Equity Area */}
          <Area
            yAxisId="equity"
            type="monotone"
            dataKey="equity"
            stroke="#10b981"
            fill="url(#equityGradient)"
            strokeWidth={0}
            name="Equity"
          />

          {/* Equity Line */}
          <Line
            yAxisId="equity"
            type="monotone"
            dataKey="equity"
            stroke="#10b981"
            strokeWidth={2}
            dot={false}
            name="Equity"
            activeDot={{ r: 4, fill: '#10b981' }}
          />

          {/* Drawdown Area */}
          {showDrawdown && (
            <Area
              yAxisId="drawdown"
              type="monotone"
              dataKey="drawdownAbs"
              stroke="#ef4444"
              fill="url(#drawdownGradient)"
              strokeWidth={1}
              name="Drawdown %"
            />
          )}

          {/* Benchmark Line */}
          {showBenchmark && (
            <Line
              yAxisId="equity"
              type="monotone"
              dataKey="benchmark"
              stroke="#3b82f6"
              strokeWidth={1}
              strokeDasharray="5 5"
              dot={false}
              name="Benchmark"
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>

      {/* Legend */}
      <div className="flex items-center justify-center gap-6 text-xs">
        <div className="flex items-center gap-2">
          <div className="w-3 h-0.5 bg-emerald-400"></div>
          <span className="text-neutral-400">Equity</span>
        </div>
        {showDrawdown && (
          <div className="flex items-center gap-2">
            <div className="w-3 h-0.5 bg-red-400"></div>
            <span className="text-neutral-400">Drawdown</span>
          </div>
        )}
        {showBenchmark && (
          <div className="flex items-center gap-2">
            <div className="w-3 h-0.5 border-b border-dashed border-blue-400"></div>
            <span className="text-neutral-400">Benchmark</span>
          </div>
        )}
      </div>
    </div>
  )
}
