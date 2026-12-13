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
