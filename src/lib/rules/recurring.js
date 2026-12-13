const pad = (n) => String(n).padStart(2, '0')
const toISO = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`
const daysIn = (y, m) => new Date(y, m, 0).getDate() // m is 1-12

// The due date after `due`, keeping the start date's day of the month
// (a payment on the 31st falls on the 30th in 30-day months, 28th/29th in February)
export function nextDueAfter(due, startDate, frequency) {
  const [y, m, d] = due.split('-').map(Number)
  if (frequency === 'weekly') {
    const date = new Date(y, m - 1, d + 7)
    return toISO(date.getFullYear(), date.getMonth() + 1, date.getDate())
  }
  const anchorDay = Number(startDate.slice(8))
  if (frequency === 'yearly') return toISO(y + 1, m, Math.min(anchorDay, daysIn(y + 1, m)))
  const ny = m === 12 ? y + 1 : y
  const nm = m === 12 ? 1 : m + 1
  return toISO(ny, nm, Math.min(anchorDay, daysIn(ny, nm)))
}

// A recurring entry is a payment (expense) or income (salary, meal card…), migration 012
export const isIncome = (p) => p.type === 'income'

// Cost per month in cents: weekly × 52 / 12, yearly / 12
export function monthlyCents(p) {
  if (p.frequency === 'weekly') return Math.round((p.amount_cents * 52) / 12)
  if (p.frequency === 'yearly') return Math.round(p.amount_cents / 12)
  return p.amount_cents
}

// Analytics → Recurring → What changed: payments (not income) added in the last 12 months, paused ones, and
// price rises (the latest expense named like the payment vs the most recent different amount). `a` = buildAnalytics.
// Newest first: [{ id, r, tag: 'Paused' | 'Added' | 'Price up', from, to (cents or null), cents (per month), date }]
export function recurringChanges(a) {
  const start = a.last12[0]
  const list = []
  for (const r of a.recurring ?? []) {
    if (r.type === 'income') continue
    const created = (r.created_at ?? '').slice(0, 10)
    if (!r.active) {
      list.push({ id: `p${r.id}`, r, tag: 'Paused', from: r.amount_cents, to: null, cents: -monthlyCents(r), date: '' })
      continue
    }
    if (created.slice(0, 7) >= start) list.push({ id: `n${r.id}`, r, tag: 'Added', from: null, to: r.amount_cents, cents: monthlyCents(r), date: created })
    const hist = [...(a.fixedHistory.get(r.name.trim().toLowerCase()) ?? [])].sort((x, y) => (x.date < y.date ? -1 : 1))
    if (hist.length < 2) continue
    const lastPaid = hist.at(-1)
    const earlier = [...hist].reverse().find((h) => h.cents !== lastPaid.cents)
    if (earlier && lastPaid.cents > earlier.cents && lastPaid.date.slice(0, 7) >= start) {
      list.push({ id: `u${r.id}`, r, tag: 'Price up', from: earlier.cents, to: lastPaid.cents, cents: lastPaid.cents - earlier.cents, date: lastPaid.date })
    }
  }
  return list.sort((x, y) => (x.date < y.date ? 1 : -1))
}
