import { useMemo, useRef, useState } from 'react'
import Segmented from './Segmented'
import { formatIn } from '../lib/cash'
import { todayISO } from '../lib/dates'

// One position's price over 1M · 6M · 1Y (getquin's daily prices, ending at today's price), with your buys as
// rings on the line (bigger = more money), a lane underneath with a bar per buy and a green dot per dividend,
// and your average price dashed. Drag to read a day; touch a ring to read that buy.
// view = positionView() from src/lib/portfolio.js (amounts in cents, in view.currency).

const DAY = 864e5
const RANGES = [
  { value: 30, label: '1M' },
  { value: 182, label: '6M' },
  { value: 365, label: '1Y' },
]
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const W = 354
const H = 196
const TOP = 14
const LANE = 34
const BOTTOM = H - LANE - 16 // where the price area ends
const LANE_TOP = H - LANE
const LANE_H = LANE - 12
const ms = (iso) => Date.parse(`${iso}T12:00:00Z`)
const label = (t, year) => {
  const d = new Date(t)
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${year ? ` ${d.getUTCFullYear()}` : ''}`
}
const units = (n) => Number(n).toLocaleString('de-DE', { maximumFractionDigits: 4 })
const signedIn = (cents, cur) => `${cents < 0 ? '−' : '+'}${formatIn(Math.abs(cents), cur)}`

export default function PositionChart({ view, prices, failed }) {
  const [range, setRange] = useState(365)
  const [read, setRead] = useState(null) // { t, buy }
  const box = useRef(null)
  const cur = view.currency
  const money = (cents) => formatIn(cents, cur)

  const chart = useMemo(() => {
    const t1 = ms(todayISO())
    const from = t1 - range * DAY
    const line = (prices ?? []).map(([d, v]) => [ms(d), v * 100]).filter(([t]) => t >= from && t < t1)
    if (view.price != null && line.length) line.push([t1, view.price])
    const t0 = line.length ? line[0][0] : from
    const X = (t) => 8 + ((t - t0) / (t1 - t0 || 1)) * (W - 16)
    const vals = line.map((p) => p[1]).concat(view.avg ?? [])
    const lo = Math.min(...vals) * 0.985
    const hi = Math.max(...vals) * 1.01
    const Y = (v) => TOP + (1 - (v - lo) / (hi - lo || 1)) * (BOTTOM - TOP)
    const at = (t) => {
      let v = line[0]?.[1]
      for (const p of line) {
        if (p[0] > t) break
        v = p[1]
      }
      return v
    }
    const inRange = (r) => ms(r.date) >= t0 && ms(r.date) <= t1
    const buys = view.rows.filter((r) => r.type === 'buy' && inRange(r))
    const most = Math.max(1, ...buys.map((r) => r.amount))
    const rings = line.length
      ? buys.map((r) => ({ r, t: ms(r.date), x: X(ms(r.date)), y: Y(at(ms(r.date))), size: 4.5 + Math.sqrt(r.amount / most) * 3.5 }))
      : []
    const bars = buys.map((r) => ({ x: X(ms(r.date)), h: Math.max(3, (r.amount / most) * LANE_H) }))
    const divs = view.rows.filter((r) => r.type === 'dividend' && inRange(r)).map((r) => X(ms(r.date)))
    const path = line.map(([t, v], i) => `${i ? 'L' : 'M'}${X(t).toFixed(1)},${Y(v).toFixed(1)}`).join('')

    // Month names under the chart (every 3rd month on 1Y), or three weekly dates on 1M
    const ticks = []
    if (range > 60) {
      const m = new Date(t0)
      m.setUTCDate(1)
      m.setUTCMonth(m.getUTCMonth() + 1)
      for (; m.getTime() < t1; m.setUTCMonth(m.getUTCMonth() + (range > 200 ? 3 : 1))) ticks.push([X(m.getTime()), MONTHS[m.getUTCMonth()]])
    } else {
      for (let k = 3; k >= 1; k--) ticks.push([X(t1 - k * 7 * DAY), label(t1 - k * 7 * DAY)])
    }
    return { line, t0, t1, X, Y, at, path, rings, bars, divs, ticks: ticks.filter(([x]) => x > 22 && x < W - 22) }
  }, [prices, range, view])

  const hasLine = chart.line.length > 1
  const pick = (e) => {
    if (!hasLine) return
    const r = box.current.getBoundingClientRect()
    const x = ((e.clientX - r.left) / r.width) * W
    const near = chart.rings.find((o) => Math.abs(o.x - x) < o.size + 4)
    const t = chart.t0 + ((Math.min(Math.max(x, 8), W - 8) - 8) / (W - 16)) * (chart.t1 - chart.t0)
    setRead(near ? { t: near.t, buy: near.r } : { t })
  }
  const stop = () => setRead(null)
  const cx = read ? chart.X(read.t) : null
  const cy = read ? chart.Y(chart.at(read.t)) : null
  const avgY = view.avg != null && hasLine ? chart.Y(view.avg) : null

  return (
    <>
      <p className="tabular flex h-9 items-end truncate text-[13px] font-semibold text-muted">
        {read?.buy ? (
          <span className="truncate">
            <span className="text-ink">{label(read.t, true)}</span> · bought {units(read.buy.units)} for{' '}
            <b className="text-cobalt">{money(read.buy.amount)}</b> at {money(read.buy.each)}
          </span>
        ) : read ? (
          <span>
            <span className="text-ink">{label(read.t, true)}</span> · <b className="font-display text-[15px] text-ink">{money(Math.round(chart.at(read.t)))}</b> a share
          </span>
        ) : (
          <span>
            {view.dayRate != null && <span className={view.day < 0 ? 'text-loss' : 'text-gain'}>{signedIn(view.day, cur)} today · </span>}
            {view.price != null && `${money(view.price)} a share`}
          </span>
        )}
      </p>

      <div
        ref={box}
        className="relative -mx-4 mt-1 touch-none select-none"
        onPointerDown={pick}
        onPointerMove={(e) => (e.pointerType === 'mouse' && e.buttons === 0 ? null : pick(e))}
        onPointerUp={stop}
        onPointerLeave={stop}
        onPointerCancel={stop}
      >
        {prices === undefined && !failed ? (
          <div className="skeleton mx-4 rounded-2xl" style={{ height: BOTTOM - 4, marginBottom: H - BOTTOM + 4 }} />
        ) : (
          <svg key={range} viewBox={`0 0 ${W} ${H}`} className="draw-wipe block w-full overflow-visible" role="img" aria-label="Price over time with your buys">
            <defs>
              <linearGradient id="pos-fill" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0" stopColor="var(--color-cobalt)" stopOpacity=".16" />
                <stop offset="1" stopColor="var(--color-cobalt)" stopOpacity="0" />
              </linearGradient>
            </defs>
            {hasLine ? (
              <>
                <path d={`${chart.path}L${chart.X(chart.t1)},${BOTTOM}L${chart.X(chart.t0)},${BOTTOM}Z`} fill="url(#pos-fill)" />
                {avgY != null && (
                  <>
                    <line x1="8" x2={W - 8} y1={avgY} y2={avgY} stroke="#f08c00" strokeWidth="1.6" strokeDasharray="4 4" />
                    <text x="10" y={avgY < TOP + 16 ? avgY + 14 : avgY - 6} fontSize="10.5" fontWeight="800" fill="#f08c00" paintOrder="stroke" stroke="var(--color-card)" strokeWidth="3">
                      avg {money(view.avg).replace(/,\d\d$/, '')}
                    </text>
                  </>
                )}
                <path d={chart.path} fill="none" stroke="var(--color-cobalt)" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
                <circle cx={chart.X(chart.t1)} cy={chart.Y(chart.line.at(-1)[1])} r="4.5" fill="var(--color-cobalt)" stroke="var(--color-card)" strokeWidth="2" />
                {chart.rings.map((o) => (
                  <circle key={o.r.date + o.r.amount} cx={o.x} cy={o.y} r={o.size} fill="var(--color-card)" stroke="var(--color-cobalt)" strokeWidth="2.6" />
                ))}
                {read && (
                  <g>
                    <line x1={cx} x2={cx} y1={TOP - 6} y2={LANE_TOP + LANE_H} stroke="var(--color-ink)" strokeOpacity=".25" strokeWidth="1.5" />
                    <circle cx={cx} cy={cy} r="5" fill="var(--color-cobalt)" stroke="var(--color-card)" strokeWidth="2.5" />
                  </g>
                )}
              </>
            ) : (
              <text x={W / 2} y={BOTTOM / 2 + 4} textAnchor="middle" fontSize="12.5" fontWeight="600" fill="var(--color-muted)">
                Price history unavailable
              </text>
            )}
            <line x1="8" x2={W - 8} y1={LANE_TOP + LANE_H + 0.5} y2={LANE_TOP + LANE_H + 0.5} stroke="var(--color-line)" />
            {chart.bars.map((b, i) => (
              <rect key={i} x={b.x - 2.5} y={LANE_TOP + LANE_H - b.h} width="5" height={b.h} rx="2.5" fill="var(--color-cobalt)" fillOpacity=".28" />
            ))}
            {chart.divs.map((x, i) => (
              <circle key={i} cx={x} cy={LANE_TOP + LANE_H - 3.5} r="4" fill="var(--color-gain)" />
            ))}
            {!chart.bars.length && (
              <text x={W / 2} y={LANE_TOP + LANE_H - 4} textAnchor="middle" fontSize="11" fontWeight="600" fill="var(--color-muted)" opacity=".7">
                No buys in this period
              </text>
            )}
            {chart.ticks.map(([x, text]) => (
              <text key={text + x} x={x} y={H - 1} textAnchor="middle" fontSize="10.5" fontWeight="600" fill="var(--color-muted)" opacity=".75">
                {text}
              </text>
            ))}
          </svg>
        )}
      </div>

      <Segmented tone="paper" size="sm" className="mt-2" options={RANGES} value={range} onChange={setRange} label="Chart period" />
      <div className="mt-3 flex flex-wrap justify-center gap-x-3.5 gap-y-1 text-xs font-semibold text-muted">
        <span className="flex items-center gap-1.5">
          <i className="size-2.5 rounded-full border-[2.5px] border-cobalt bg-card" />
          You bought
        </span>
        {view.dividendCount > 0 && (
          <span className="flex items-center gap-1.5">
            <i className="size-2 rounded-full bg-gain" />
            Dividend
          </span>
        )}
        {view.avg != null && (
          <span className="flex items-center gap-1.5">
            <i className="w-3.5 border-t-2 border-dashed border-[#f08c00]" />
            Your average
          </span>
        )}
      </div>
    </>
  )
}
