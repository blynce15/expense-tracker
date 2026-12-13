import { fetchAccountsWithBalances } from './balances'
import { fetchAll } from './fetchAll'
import { fetchRecurring } from './recurring'
import { supabase } from './supabase'
import { buildAnalytics, shiftMonth, shiftPeriod, worthHistory } from './rules/analytics.js'

export { shiftMonth, monthShort, currentPeriod, shiftPeriod, periodLabel, prevLabel, isCurrentPeriod, buildAnalytics, placesFrom, verdictOf, noticings, creepOf, incomeSources, worthHistory } from './rules/analytics.js'

// ---------- Loading ----------

// Loads what the page needs for `p`: the period itself, the one before it (to compare), and the
// 12 months up to the period's end (trends, averages). Transactions after that are loaded too,
// because net worth in the past is worked out backwards from today's balances.
// The last answer for each period (shown at once next time, while a fresh one loads)
const lastAnalytics = new Map()
const periodId = (p) => `${p.kind}:${p.key}`
export function cachedAnalytics(p) {
  const a = lastAnalytics.get(periodId(p))
  return a ? { ...a, period: p } : null
}

export async function fetchAnalytics(p) {
  const prev = shiftPeriod(p, -1)
  const endMonth = p.kind === 'year' ? `${p.key}-12` : p.key
  const prevStart = prev.kind === 'year' ? `${prev.key}-01` : prev.key
  const twelveBack = shiftMonth(endMonth, -12) // the 12 months shown + the same month last year
  const from = prevStart < twelveBack ? prevStart : twelveBack

  const [accounts, recurring, tx] = await Promise.all([
    fetchAccountsWithBalances(),
    fetchRecurring().catch(() => []),
    // In pages of 1.000, so a long history is never cut short
    fetchAll(() =>
      supabase
        .from('transactions')
        .select('type, amount_cents, date, account_id, to_account_id, category_id, note, goal_id')
        .gte('date', `${from}-01`),
    ),
  ])
  const a = buildAnalytics(p, accounts, recurring, tx)
  lastAnalytics.set(periodId(p), a)
  return a
}

// Every transaction there is (only the columns net worth needs), in pages of 1.000
export async function fetchWorthHistory() {
  const [accounts, rows] = await Promise.all([
    fetchAccountsWithBalances(),
    fetchAll(() => supabase.from('transactions').select('type, amount_cents, date, account_id, to_account_id')),
  ])
  return worthHistory(accounts, rows)
}
