import { todayISO } from './dates'
import { supabase } from './supabase'
import { shared } from './shared'
import { nextDueAfter, isIncome, monthlyCents } from './rules/recurring.js'

export { nextDueAfter, isIncome, monthlyCents, recurringChanges } from './rules/recurring.js'

export const FREQUENCIES = [
  { value: 'weekly', label: 'Weekly', per: 'week' },
  { value: 'monthly', label: 'Monthly', per: 'month' },
  { value: 'yearly', label: 'Yearly', per: 'year' },
]

// Whole days from today until `iso` (negative = in the past)
export function daysUntil(iso) {
  const [ty, tm, td] = todayISO().split('-').map(Number)
  const [y, m, d] = iso.split('-').map(Number)
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86400000)
}

// "Due today" / "Tomorrow" / "5 days left" / "2 days late"
export function dueLabel(iso) {
  const n = daysUntil(iso)
  if (n === 0) return 'Due today'
  if (n === 1) return 'Tomorrow'
  if (n > 1) return `${n} days left`
  return n === -1 ? '1 day late' : `${-n} days late`
}

export const fetchRecurring = shared(async function fetchRecurring() {
  const { data, error } = await supabase.from('recurring_payments').select('*').order('next_due').order('name')
  if (error) throw error
  return data
})

// Records one payment as an expense (income for income entries) and moves the due date forward, both in one step
// (database function from migrations 010/011). The expense is dated on the due date, or today if paying early.
// goalId: the savings goal it comes out of when paid from a savings account (null = General savings).
export async function recordPayment(p, { amountCents, accountId, goalId = null }) {
  const today = todayISO()
  const date = p.next_due < today ? p.next_due : today
  const nextDue = nextDueAfter(p.next_due, p.start_date, p.frequency)
  const { error: rpcError } = await supabase.rpc('record_recurring_payment', {
    p_payment_id: p.id,
    p_due: p.next_due,
    p_amount_cents: amountCents,
    p_account_id: accountId,
    p_date: date,
    p_next_due: nextDue,
    p_goal_id: goalId,
  })
  if (rpcError) throw rpcError
}

// The days of month `key` ('2026-11') a recurring entry falls on, for the Analytics calendar.
// Weekly: every 7 days in step with next_due. Due this month: its due date. Otherwise monthly: the start date's day (the 31st becomes the month's last day).
// Yearly: that day, only in the start date's month. Nothing before the start date.
export function dueDaysInMonth(p, key) {
  const [y, m] = key.split('-').map(Number)
  const last = new Date(y, m, 0).getDate()
  const start = p.start_date || p.next_due
  if (!start || start.slice(0, 7) > key) return []
  const startDay = Number(start.slice(8, 10))
  const fromDay = start.slice(0, 7) === key ? startDay : 1
  if (p.frequency === 'weekly') {
    const [ny, nm, nd] = p.next_due.split('-').map(Number)
    const base = Date.UTC(ny, nm - 1, nd)
    const days = []
    for (let d = fromDay; d <= last; d++) if (((((Date.UTC(y, m - 1, d) - base) / 86400000) % 7) + 7) % 7 === 0) days.push(d)
    return days
  }
  // Due this month: its actual due date
  if (p.next_due?.slice(0, 7) === key) return [Number(p.next_due.slice(8, 10))]
  if (p.frequency === 'yearly' && Number(start.slice(5, 7)) !== m) return []
  return [Math.min(startDay, last)]
}
