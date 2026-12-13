import { todayISO } from './dates.js'

// Calculations for Investments → Portfolio, from api/getquin.js's answer (all amounts in cents, euros).
// Kept free of React and the database so they can be tested (tests/portfolio.test.js).

// Chart buttons → getquin periods
export const PERIODS = [
  { key: '1D', series: 'intraday', label: 'today' },
  { key: '1M', series: 'month', label: 'this month' },
  { key: 'YTD', series: 'ytd', label: 'this year' },
  { key: '1Y', series: 'year', label: 'in 1 year' },
  { key: 'ALL', series: 'all', label: 'all time' },
]

// "2026-11-06": a point's day where the owner lives
export const lisbonDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Europe/Lisbon' })

// The points to draw for a period, ending at today's value (getquin's last point can be a little older)
export function seriesFor(portfolio, key) {
  const period = PERIODS.find((p) => p.key === key)
  const points = portfolio?.series?.[period?.series]
  if (!points?.length) return null
  if (key === '1D') return points
  return [...points, [portfolio.updated_at ?? new Date().toISOString(), portfolio.value_cents]]
}

// Gain over a period = value now − value at its start − money put in during it (buys − sales).
// ALL = getquin's own gain (value − what the positions cost). Rate = gain ÷ (start value + money put in).
export function periodChange(portfolio, key, today = todayISO()) {
  if (!portfolio) return null
  if (key === 'ALL') {
    const cents = portfolio.value_cents - portfolio.invested_cents
    return { cents, rate: portfolio.invested_cents ? cents / portfolio.invested_cents : 0 }
  }
  const points = seriesFor(portfolio, key)
  if (!points) return null
  const start = points[0][1]
  const from = lisbonDay(points[0][0])
  const put = (portfolio.days ?? []).filter((d) => (key === '1D' ? d.date === today : d.date > from && d.date <= today)).reduce((s, d) => s + d.cents, 0)
  const cents = portfolio.value_cents - start - put
  const base = start + Math.max(0, put)
  return { cents, rate: base > 0 ? cents / base : 0 }
}

// Today's move: the total, and the 3 best and 3 worst positions by % (a position can be in both lists only
// when there are fewer than 6)
export function todayMoves(positions = []) {
  const cents = positions.reduce((s, p) => s + (p.day_cents ?? 0), 0)
  const before = positions.reduce((s, p) => s + p.value_cents - (p.day_cents ?? 0), 0)
  const sorted = [...positions].sort((a, b) => (b.day_rate ?? 0) - (a.day_rate ?? 0))
  return { cents, rate: before > 0 ? cents / before : 0, best: sorted.slice(0, 3), worst: sorted.slice(-3).reverse() }
}

// Allocation by kind of investment, biggest first; cash at the brokers is its own slice
export const KIND_LABELS = { etf: 'ETFs', stock: 'Stocks', crypto: 'Crypto', bond: 'Bonds', fund: 'Funds', other: 'Other', cash: 'Cash' }
export function allocation(positions = [], cashCents = 0) {
  const groups = new Map()
  for (const p of positions) {
    const kind = KIND_LABELS[p.kind] && p.kind !== 'cash' ? p.kind : 'other'
    if (!groups.has(kind)) groups.set(kind, { kind, label: KIND_LABELS[kind], cents: 0, positions: [] })
    const g = groups.get(kind)
    g.cents += p.value_cents
    g.positions.push(p)
  }
  const list = [...groups.values()].sort((a, b) => b.cents - a.cents)
  if (cashCents > 0) list.push({ kind: 'cash', label: 'Cash', cents: cashCents, positions: [] })
  const total = list.reduce((s, g) => s + g.cents, 0)
  return list.map((g) => ({ ...g, share: total > 0 ? g.cents / total : 0, positions: g.positions.sort((a, b) => b.value_cents - a.value_cents) }))
}

// "2026-10" style month keys
export function shiftMonth(key, delta) {
  const [y, m] = key.split('-').map(Number)
  const d = new Date(y, m - 1 + delta, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

// Money put into investments per month, the last `count` months (oldest first):
// getquin's trades before `since` (the day getquin was first connected), your Invest − Take out transactions
// from that day on, plus your own money put into the pension fund (each entry's put_in_cents, not the company's;
// not the starting one, which
// is everything before LynxOS). fromGetquin: the whole month's portfolio money came from getquin.
export function putInMonths({ portfolio, since, own = [], pension = [], count = 12, today = todayISO() }) {
  const thisMonth = today.slice(0, 7)
  const sinceMonth = since ? since.slice(0, 7) : null
  const portfolioIn = new Map()
  const pensionIn = new Map()
  const add = (map, key, cents) => map.set(key, (map.get(key) ?? 0) + cents)
  if (since) {
    if (portfolio?.days) {
      for (const d of portfolio.days) if (d.date < since) add(portfolioIn, d.date.slice(0, 7), d.cents)
    } else if (portfolio?.months) {
      // An older answer without days: whole months before the one getquin was connected in
      for (const m of portfolio.months) if (m.key < sinceMonth) add(portfolioIn, m.key, m.cents)
    }
    for (const t of own) if (t.date >= since) add(portfolioIn, t.date.slice(0, 7), t.type === 'invest' ? t.amount_cents : -t.amount_cents)
  }
  const sorted = [...pension].sort((a, b) => (a.date < b.date ? -1 : 1))
  for (const e of sorted.slice(1)) add(pensionIn, e.date.slice(0, 7), e.put_in_cents)
  return Array.from({ length: count }, (_, i) => {
    const key = shiftMonth(thisMonth, i - (count - 1))
    const p = portfolioIn.get(key) ?? 0
    const q = pensionIn.get(key) ?? 0
    return { key, portfolio: p, pension: q, cents: p + q, partial: key === thisMonth, fromGetquin: !!sinceMonth && key < sinceMonth }
  })
}

// One position's page: its numbers in the currency it was bought in. A dollar position (and a known dollar
// rate, euros per dollar) shows in dollars: the average paid from the buys' own dollar prices, today's price
// = getquin's euro price ÷ the rate. Everything else stays in getquin's euros. All amounts in cents.
// trades = the portfolio's activity (every trade, newest first); this keeps the position's own.
export function positionView(p, trades = [], eurPerUsd = null) {
  const own = trades.filter((t) => t.isin && t.isin === p.isin)
  const units = p.units ?? 0
  const buys = own.filter((t) => t.type === 'buy' && t.units > 0)
  const boughtUnits = buys.reduce((s, t) => s + t.units, 0)
  const usd = p.currency === 'USD' && eurPerUsd > 0 && boughtUnits > 0 && units > 0
  const count = (type) => own.filter((t) => t.type === type).length
  const base = { currency: usd ? 'USD' : 'EUR', units, buyCount: count('buy'), dividendCount: count('dividend'), dayRate: p.day_rate ?? null }

  if (!usd) {
    const priceEach = (t) => (!t.units ? null : t.currency === 'EUR' ? Math.round(t.price * 100) : Math.round(t.cents / t.units))
    return {
      ...base,
      value: p.value_cents,
      invested: p.invested_cents,
      gain: p.gain_cents,
      rate: p.gain_rate,
      avg: units ? Math.round(p.invested_cents / units) : null,
      price: units ? Math.round(p.value_cents / units) : null,
      day: p.day_cents ?? 0,
      dividends: own.filter((t) => t.type === 'dividend').reduce((s, t) => s + t.cents, 0),
      rows: own.map((t) => ({ ...t, amount: t.cents, each: priceEach(t) })),
      euro: null,
    }
  }

  const avg = buys.reduce((s, t) => s + t.units * t.price, 0) / boughtUnits // dollars a share
  const price = p.value_cents / units / eurPerUsd // cents a share
  const value = Math.round(price * units)
  const invested = Math.round(avg * 100 * units)
  const rate = p.day_rate ?? 0
  const dollars = (t) => Math.round((t.units ? t.units * t.price : t.price) * 100)
  return {
    ...base,
    value,
    invested,
    gain: value - invested,
    rate: invested ? (value - invested) / invested : 0,
    avg: Math.round(avg * 100),
    price: Math.round(price),
    day: Math.round(value - value / (1 + rate)),
    dividends: own.filter((t) => t.type === 'dividend').reduce((s, t) => s + dollars(t), 0),
    rows: own.map((t) => ({ ...t, amount: dollars(t), each: t.units ? Math.round(t.price * 100) : null })),
    euro: { value: p.value_cents, gain: p.gain_cents, rate: p.gain_rate },
  }
}
