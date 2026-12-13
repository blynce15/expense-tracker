import { fetchAll } from '../../src/lib/fetchAll.js'
import { buildAnalytics, shiftMonth, shiftPeriod } from '../../src/lib/rules/index.js'
import { fetchPortfolio } from './getquin.js'
import { usdRate } from './rate.js'

const NOT_LINKED = "getquin isn't linked"
const UNREACHABLE = "investments not included: getquin couldn't be reached"

// What net worth, the portfolio, broker cash and the pension need beyond the core context: the profile's
// answers, the pension entries, the getquin portfolio (fetched live; skipped with { portfolio: false }) and the
// dollar rate (only looked up when there is dollar cash). A getquin problem never throws: portfolio is null and
// portfolioNote says why.
export async function loadExtras(db, ctx, { portfolio = true } = {}) {
  const [profile, pensionRes] = await Promise.all([
    db.from('user_settings').select('answers').maybeSingle(),
    db.from('pension_entries').select('*').order('date'),
  ])
  if (profile.error) throw new Error(profile.error.message)
  if (pensionRes.error) throw new Error(pensionRes.error.message)
  const answers = profile.data?.answers ?? {}
  const cash = answers.brokerCash ?? []
  const link = answers.getquinUrl ?? null
  const since = answers.getquinSince ?? null

  const rateReq = cash.some((e) => e.currency === 'USD') ? usdRate() : Promise.resolve(null)
  const portfolioReq = portfolio && link ? fetchPortfolio(link).catch(() => null) : Promise.resolve(null)
  const [rate, fetched] = await Promise.all([rateReq, portfolioReq])
  let portfolioNote = null
  if (portfolio) portfolioNote = !link ? NOT_LINKED : fetched ? null : UNREACHABLE

  return {
    answers,
    pension: { fund: answers.pension ?? null, entries: pensionRes.data ?? [] },
    cash,
    rate: rate?.rate ?? null,
    rateDate: rate?.date ?? null,
    portfolio: fetched,
    since,
    linked: !!link,
    portfolioNote,
  }
}

// The same transactions the Analytics pages load (fetchAnalytics in src/lib/analytics.js): the period, the one
// before and the 12 months shown, paged so a long history is never cut short.
export async function loadAnalytics(db, ctx, period) {
  const prev = shiftPeriod(period, -1)
  const endMonth = period.kind === 'year' ? `${period.key}-12` : period.key
  const prevStart = prev.kind === 'year' ? `${prev.key}-01` : prev.key
  const twelveBack = shiftMonth(endMonth, -12)
  const from = prevStart < twelveBack ? prevStart : twelveBack
  const rows = await fetchAll(() =>
    db
      .from('transactions')
      .select('type, amount_cents, date, account_id, to_account_id, category_id, note, goal_id')
      .gte('date', `${from}-01`),
  )
  return buildAnalytics(period, ctx.accounts, ctx.recurring ?? [], rows)
}

// Every transaction there is, only the columns net worth needs (fetchWorthHistory in src/lib/analytics.js)
export const loadAllRows = (db) =>
  fetchAll(() => db.from('transactions').select('type, amount_cents, date, account_id, to_account_id'))
