import {
  GENERAL,
  allocation,
  cashTotal,
  creepOf,
  currentPeriod,
  formatCents,
  formatIn,
  goalHistory,
  holdings,
  incomeSources,
  isPensionDue,
  monthlyCents,
  monthShort,
  netWorthOf,
  noticings,
  pensionSummary,
  periodChange,
  periodLabel,
  placesFrom,
  prevLabel,
  PERIODS,
  putInMonths,
  shiftMonth,
  todayMoves,
  toEuroCents,
  updatedText,
  verdictOf,
  worthHistory,
  CURRENCIES,
} from '../../src/lib/rules/index.js'
import { loadAllRows, loadAnalytics, loadExtras } from './extras.js'
import { resolve } from './match.js'

// ---------- small helpers ----------

const e = formatCents
const sign = (cents) => (cents > 0 ? '+' : cents < 0 ? '−' : '') + formatCents(Math.abs(cents))
const pct = (x, digits = 0) => `${(x * 100).toFixed(digits).replace('.', ',')}%`
const spct = (x) => (x >= 0 ? '+' : '−') + pct(Math.abs(x))
const dateLabel = (iso) => `${Number(iso.slice(8))} ${monthShort(iso.slice(0, 7))} ${iso.slice(0, 4)}`
const monthLabel = (key) => `${monthShort(key)} ${key.slice(0, 4)}`
const plain = (n, max = 4) => Number(n).toLocaleString('de-DE', { maximumFractionDigits: max })
const extrasOf = (db, ctx, given, opts) => given ?? loadExtras(db, ctx, opts)
const investOf = (x) => (x.linked ? { portfolio: x.portfolio, since: x.since, cash: x.cash, rate: x.rate } : {})

function noteLines(x) {
  return x.portfolioNote ? ['', `Note: ${x.portfolioNote}.`] : []
}

// ---------- net worth ----------

export async function getNetWorth(db, ctx, { range = '12m', extras } = {}) {
  if (range !== '12m' && range !== 'all') return { error: 'range must be "12m" or "all".' }
  const x = await extrasOf(db, ctx, extras)
  let a = await loadAnalytics(db, ctx, currentPeriod('month'))
  if (range === 'all') {
    const history = worthHistory(ctx.accounts, await loadAllRows(db))
    a = { ...a, byMonth: history.byMonth, worth: { ...a.worth, line: history.line } }
  }
  const w = netWorthOf(a, investOf(x), x.pension.entries)
  const total = w.parts.accounts + w.parts.savings + w.parts.investments + w.parts.pension
  const lines = [
    `NET WORTH TODAY: ${e(total)}`,
    `- Accounts (bank, cash, meal card): ${e(w.parts.accounts)}`,
    `- Savings: ${e(w.parts.savings)}`,
    `- Investments (getquin positions + broker cash): ${e(w.parts.investments)}`,
    `- Pension: ${e(w.parts.pension)}`,
  ]
  if (w.line.length > 1) {
    const first = w.line[0]
    const last = w.line.at(-1)
    const start = first.cents
    const share = start >= 10000 ? ` (${spct(w.lineChange / start)})` : ''
    lines.push('', `CHANGE since ${monthLabel(first.key)}: ${sign(w.lineChange)}${share}`)
    if (w.partChange) lines.push(`By part: accounts ${sign(w.partChange.accounts)}, savings ${sign(w.partChange.savings)}, investments ${sign(w.partChange.investments)}, pension ${sign(w.partChange.pension)}.`)
    lines.push('', range === 'all' ? 'EVERY MONTH (end of month)' : 'LAST 12 MONTHS (end of month)')
    for (const pt of w.line) lines.push(`- ${monthLabel(pt.key)}: ${e(pt.cents)}${pt === last ? ' (today)' : ''}`)
  }
  lines.push(...noteLines(x))
  return lines.join('\n')
}

// ---------- portfolio ----------

export async function getPortfolio(db, ctx, { extras } = {}) {
  const x = await extrasOf(db, ctx, extras)
  const p = x.portfolio
  if (!p) return x.portfolioNote ? `No portfolio to show: ${x.portfolioNote}.` : 'No portfolio to show.'
  const cashCents = cashTotal(x.cash, x.rate)
  const total = p.value_cents + cashCents
  const gain = p.value_cents - p.invested_cents
  const lines = [
    `PORTFOLIO VALUE: ${e(total)} (positions ${e(p.value_cents)} + broker cash ${e(cashCents)})`,
    `Gain on positions: ${sign(gain)} (${spct(p.invested_cents ? gain / p.invested_cents : 0)}) on ${e(p.invested_cents)} invested`,
    `Dividends received: ${e(p.dividends_cents ?? 0)}`,
  ]
  if (p.realized_cents != null) lines.push(`Realized profit: ${sign(p.realized_cents)}`)

  lines.push('', 'CHANGE OVER TIME (gain leaves out money put in during the period)')
  for (const per of PERIODS) {
    const c = periodChange(p, per.key, ctx.today)
    lines.push(`- ${per.key}: ${c ? `${sign(c.cents)} (${spct(c.rate)})` : 'not available'}`)
  }

  const positions = p.positions ?? []
  lines.push('', `POSITIONS (${positions.length})`)
  for (const q of positions) {
    lines.push(`- ${q.name}${q.ticker ? ` (${q.ticker})` : ''} · ${q.kind || 'other'}: ${e(q.value_cents)} · gain ${sign(q.gain_cents)} (${spct(q.gain_rate ?? 0)}) · ${pct(total ? q.value_cents / total : 0, 1)} of portfolio`)
  }
  if (!positions.length) lines.push('None.')

  if (positions.length) {
    const m = todayMoves(positions)
    const line = (q) => `- ${q.name}: ${spct(q.day_rate ?? 0)} (${sign(q.day_cents ?? 0)})`
    lines.push('', `TODAY: ${sign(m.cents)} (${spct(m.rate)})`, 'Best:', ...m.best.map(line), 'Worst:', ...m.worst.map(line))
  }

  lines.push('', 'ALLOCATION')
  for (const g of allocation(positions, cashCents)) lines.push(`- ${g.label}: ${e(g.cents)} · ${pct(g.share)}`)

  const from = `${shiftMonth(ctx.today.slice(0, 7), -11)}-01`
  const own = await db.from('transactions').select('type, amount_cents, date').in('type', ['invest', 'divest']).gte('date', from)
  if (own.error) throw new Error(own.error.message)
  const months = putInMonths({ portfolio: p, since: x.since ?? ctx.today, own: own.data ?? [], pension: x.pension.entries, count: 12, today: ctx.today })
  const now = months.at(-1)
  lines.push('', `PUT IN THIS MONTH: ${e(now.portfolio)} into the portfolio`, 'LAST 12 MONTHS (portfolio, pension)')
  for (const m of months) lines.push(`- ${monthLabel(m.key)}: ${e(m.portfolio)}, ${e(m.pension)}`)
  lines.push(...noteLines(x))
  return lines.join('\n')
}

// ---------- broker cash ----------

export async function getBrokerCash(db, ctx, { extras } = {}) {
  const x = await extrasOf(db, ctx, extras, { portfolio: false })
  if (!x.cash.length) return 'No broker cash added. Add it in Investments → Cash.'
  const lines = ['BROKER CASH']
  let usdLeftOut = false
  for (const c of x.cash) {
    const label = c.name?.trim() || CURRENCIES[c.currency]?.label || c.currency
    const own = formatIn(c.cents, c.currency)
    let euros = ''
    if (c.currency === 'USD') {
      if (x.rate) euros = ` · ≈ ${e(toEuroCents(c.cents, 'USD', x.rate))}`
      else {
        euros = ' · not counted (no dollar rate)'
        usdLeftOut = true
      }
    }
    const upd = updatedText(c, ctx.today)
    lines.push(`- [${c.id}] ${label}: ${own}${euros}${upd ? ` · ${upd}` : ''}`)
  }
  lines.push('', `Total in euros: ${e(cashTotal(x.cash, x.rate))}`)
  if (usdLeftOut) lines.push('Note: no dollar rate could be found, so dollar cash is listed but left out of the total.')
  else if (x.rate) lines.push(`Dollar rate used: €${plain(x.rate, 4)} per $${x.rateDate ? ` (ECB, ${dateLabel(x.rateDate)})` : ''}.`)
  if (!x.linked) lines.push("Note: broker cash counts in net worth only while getquin is linked, and it isn't.")
  return lines.join('\n')
}

// ---------- pension ----------

export async function getPension(db, ctx, { extras } = {}) {
  const x = await extrasOf(db, ctx, extras, { portfolio: false })
  const { fund, entries } = x.pension
  if (!fund) return 'No pension set up — set it up in Investments → Pension.'
  const s = pensionSummary(entries, ctx.today)
  const name = `${fund.name}${fund.provider ? ` (${fund.provider})` : ''}`
  if (!s) return `PENSION: ${name}\nNo entries yet.`
  const due = isPensionDue(entries, ctx.today)
  const lines = [
    `PENSION: ${name}`,
    `Latest value: ${e(s.value)} (as of ${dateLabel(s.last.date)})`,
    `Put in so far: ${e(s.putIn)} (you ${e(s.you)}, company ${e(s.company)})`,
    `Growth: ${sign(s.gain)} (${spct(s.rate)})`,
    `This year: ${sign(s.year.cents)} (${spct(s.year.rate)})`,
    `Units: ${plain(s.units)}${s.perUnit != null ? ` · value per unit ${e(Math.round(s.perUnit))}` : ''}`,
    due ? `This month's update is due. Last updated ${dateLabel(s.last.date)}.` : "This month's update is done.",
    '',
    'HISTORY (newest first)',
  ]
  for (const h of s.history) {
    lines.push(`- [${h.id}] ${dateLabel(h.date)}${h.start ? ' (start)' : ''} · value ${e(h.value_cents)} · you ${e(h.put_in_cents)} · company ${e(h.company)} · units ${plain(Number(h.units) || 0)}`)
  }
  return lines.join('\n')
}

// ---------- one goal ----------

// Same as the Savings page: what to save per month to make the deadline
function paceOf(goal, money, today) {
  const left = goal.target_cents - money
  if (left <= 0) return 'Target reached.'
  if (!goal.deadline) return 'No deadline.'
  const [ty, tm, td] = today.split('-').map(Number)
  const [y, m, d] = goal.deadline.split('-').map(Number)
  let months = (y - ty) * 12 + (m - tm)
  if (d > td) months += 1
  if (months <= 0) return `Deadline passed (${dateLabel(goal.deadline)}).`
  return `${e(Math.ceil(left / months))} a month to reach it by ${dateLabel(goal.deadline)}.`
}

export function getGoal(ctx, goal) {
  const state = ctx.goalsState
  const input = String(goal ?? '').trim()
  let g = null
  if (/^general( savings)?$/i.test(input)) g = { ...GENERAL }
  else {
    const r = resolve(state.goals, input, 'goal')
    if (r.error) return { error: r.error.replace('Available: ', 'Available: General savings, ') }
    g = r.item
  }
  const money = holdings(state.accounts, state.transactions, state.moves).get(g.id ?? null) ?? 0
  const lines = [`${g.icon ? `${g.icon} ` : ''}${g.name}${g.id ? ` [${g.id}]` : ' (built in, no id)'}`, `Money: ${e(money)}`]
  if (g.target_cents) {
    lines.push(`Target: ${e(g.target_cents)} · ${Math.round((money / g.target_cents) * 100)}% there`, `Pace: ${paceOf(g, money, ctx.today)}`)
  } else if (g.id) lines.push('No target set.')
  if (g.deadline) lines.push(`Deadline: ${dateLabel(g.deadline)}`)
  const hist = goalHistory(state, g.id)
  lines.push('', `HISTORY (newest first${hist.length > 20 ? ', latest 20' : ''})`)
  for (const h of hist.slice(0, 20)) lines.push(`- ${dateLabel(h.date)} · ${sign(h.cents)} · ${h.label}`)
  if (!hist.length) lines.push('None.')
  if (!g.id) lines.push("(The savings accounts' starting balances are not listed.)")
  return lines.join('\n')
}

// ---------- analytics ----------

export const ANALYTICS_TOPICS = ['overview', 'spending', 'categories', 'saving', 'income', 'recurring', 'trends']

function parsePeriod(period) {
  if (period == null || period === '') return currentPeriod('month')
  const s = String(period).trim()
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) return { kind: 'month', key: s }
  if (/^\d{4}$/.test(s)) return { kind: 'year', key: s }
  return null
}

const iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10)

export async function getAnalytics(db, ctx, { topic = 'overview', period } = {}) {
  if (!ANALYTICS_TOPICS.includes(topic)) return { error: `topic must be one of: ${ANALYTICS_TOPICS.join(', ')}.` }
  const p = parsePeriod(period)
  if (!p) return { error: `"${period}" isn't a period. Use a month like 2026-12 or a year like 2026.` }
  const a = await loadAnalytics(db, ctx, p)
  const cats = ctx.allCategories ?? ctx.categories
  const catName = (id) => cats.find((c) => (c.id ?? null) === (id ?? null))?.name ?? 'No category'
  const head = `${periodLabel(p).toUpperCase()}${a.current ? ` (so far, day ${a.days.passed} of ${a.days.total})` : ''}`
  const body = { overview, spending, categories, saving, income, recurring, trends }[topic](a, ctx, catName)
  return [head, ...body].join('\n')
}

const change = (c) => (c === null || c === undefined ? '' : ` (${spct(c)})`)

function overview(a, ctx, catName) {
  const v = verdictOf(a)
  const lines = [
    v.sentence,
    `- Spending: ${e(v.spending.now)}${v.spending.usual != null ? ` vs usual ${e(v.spending.usual)}${change(v.spending.change)}` : ''}`,
    `- Income: ${e(v.income.now)}${v.income.usual != null ? ` vs usual ${e(v.income.usual)}${change(v.income.change)}` : ''}`,
    `- Kept: ${v.kept.rate != null ? pct(v.kept.rate) : 'n/a'} of income${v.kept.usual != null ? ` vs usual ${pct(v.kept.usual)}` : ''}`,
  ]
  const notes = noticings(a, (id) => ({ name: catName(id) }), e)
  if (notes.length) lines.push('', 'WORTH NOTICING', ...notes.map((n) => `- ${n.title} — ${n.sub}`))
  return lines
}

const daysWithoutSpending = (a) => {
  const { kind, key } = a.period
  const start = kind === 'year' ? [Number(key), 0, 1] : [Number(key.slice(0, 4)), Number(key.slice(5)) - 1, 1]
  let n = 0
  for (let i = 0; i < a.days.passed; i++) if (!a.spentByDay.has(iso(start[0], start[1], start[2] + i))) n += 1
  return n
}

function spending(a, ctx, catName) {
  const v = verdictOf(a)
  const total = a.totals.spent
  const lines = [
    `Spent: ${e(total)}${v.spending.usual != null ? ` · usual ${e(v.spending.usual)}${change(v.spending.change)}` : ''}`,
    `Per day: ${e(Math.round(a.spending.perDay))}`,
  ]
  if (a.spending.onTrack != null) lines.push(`On track for: ${e(a.spending.onTrack)} by the end`)
  lines.push(`No-spend days: ${daysWithoutSpending(a)}`)
  if (a.spending.biggestDay) lines.push(`Priciest day: ${dateLabel(a.spending.biggestDay.date)} (${e(a.spending.biggestDay.cents)})`)
  lines.push('', 'TOP CATEGORIES')
  for (const c of a.categories.slice(0, 5)) lines.push(`- ${catName(c.id)}: ${e(c.cents)} · ${pct(total ? c.cents / total : 0)}`)
  if (!a.categories.length) lines.push('None.')
  lines.push('', 'TOP PLACES')
  for (const pl of placesFrom(a.expenses, 5)) lines.push(`- ${pl.name}: ${e(pl.cents)} · ${pl.count}×`)
  if (!a.expenses.some((t) => t.note?.trim())) lines.push('None.')
  lines.push('', 'BIGGEST PURCHASES')
  for (const t of [...a.expenses].sort((x, y) => y.amount_cents - x.amount_cents).slice(0, 5)) {
    lines.push(`- ${e(t.amount_cents)} · ${t.note?.trim() || catName(t.category_id)} · ${dateLabel(t.date)}`)
  }
  if (!a.expenses.length) lines.push('None.')
  return lines
}

function categories(a, ctx, catName) {
  const total = a.totals.spent
  const year = a.period.kind === 'year'
  const share = a.current ? a.days.passed / a.days.total : 1
  const months = a.activeMonths.filter((k) => k !== a.period.key)
  const usualOf = (c) => {
    if (year) return c.prev
    if (!months.length) return null
    return Math.round((months.reduce((s, k) => s + (a.catBy.get(`${k}|${c.id}`) ?? 0), 0) / months.length) * share)
  }
  const lines = [`Spent: ${e(total)}`, '']
  for (const c of a.categories) {
    const usual = usualOf(c)
    const count = a.expenses.filter((t) => (t.category_id ?? null) === (c.id ?? null)).length
    const vs = usual > 0 ? `vs usual ${e(usual)} (${spct(c.cents / usual - 1)})` : 'new'
    lines.push(`- ${catName(c.id)}: ${e(c.cents)} · ${pct(total ? c.cents / total : 0)} · ${count}× · ${vs}`)
  }
  if (!a.categories.length) lines.push('No spending.')
  return lines
}

function saving(a, ctx) {
  const lines = [
    `Kept: ${e(a.saving.kept)}${a.saving.rate != null ? ` · ${pct(a.saving.rate)} of income` : ''}${a.saving.avgRate != null ? ` · usual rate ${pct(a.saving.avgRate)}` : ''}`,
    `Saved (into savings accounts): ${e(a.totals.saved)}`,
    `Invested (Invest − Take out): ${e(a.totals.invested)}`,
    `Income: ${e(a.totals.income)}`,
    `Kept in ${a.saving.year}: ${e(a.saving.yearKept)}`,
  ]
  if (a.saving.best) lines.push(`Best month: ${monthLabel(a.saving.best.key)} (${e(a.saving.best.cents)})`)
  lines.push('', 'WHERE IT WENT (money into savings, by goal)')
  const rows = [...a.flowByGoal].filter(([, c]) => c !== 0)
  for (const [id, cents] of rows) {
    const name = id === 'general' ? GENERAL.name : (ctx.goalsState.goals.find((g) => g.id === id)?.name ?? 'A goal')
    lines.push(`- ${name}: ${sign(cents)}`)
  }
  if (a.totals.invested) lines.push(`- Investments: ${sign(a.totals.invested)}`)
  if (!rows.length && !a.totals.invested) lines.push('None.')
  return lines
}

function income(a, ctx, catName) {
  const v = verdictOf(a)
  const src = incomeSources(a)
  const lines = [`Income: ${e(a.totals.income)}${v.income.usual != null ? ` · usual ${e(v.income.usual)}${change(v.income.change)}` : ''}`]
  lines.push(`Regular (named like a recurring income): ${e(src.regular)} · Extra: ${e(src.extra)}`, '', 'WHERE IT CAME FROM')
  for (const s of src.list) lines.push(`- ${catName(s.id)}: ${e(s.cents)} · ${pct(src.total ? s.cents / src.total : 0)}${s.regular ? ` · ${e(s.regular)} regular` : ''}`)
  if (!src.list.length) lines.push('None.')
  return lines
}

function recurring(a, ctx) {
  const active = (ctx.recurring ?? []).filter((r) => r.active)
  const pay = active.filter((r) => r.type !== 'income')
  const inc = active.filter((r) => r.type === 'income')
  const monthly = a.recurringMonthly
  const usualIncome = a.avgIn ?? (a.current ? null : a.totals.income)
  const lines = [
    `Recurring payments cost: ${e(monthly)} a month · ${e(monthly * 12)} a year${usualIncome ? ` · ${pct(monthly / usualIncome)} of income` : ''}`,
    `Recurring income: ${e(inc.reduce((s, r) => s + monthlyCents(r), 0))} a month`,
    '',
    `ACTIVE PAYMENTS (${pay.length})`,
    ...[...pay].sort((x, y) => monthlyCents(y) - monthlyCents(x)).map((r) => `- [${r.id}] ${r.name}: ${e(monthlyCents(r))}/month (${e(r.amount_cents)} ${r.frequency}) · next ${dateLabel(r.next_due)}`),
  ]
  if (!pay.length) lines.push('None.')
  if (inc.length) lines.push('', `ACTIVE INCOME (${inc.length})`, ...inc.map((r) => `- [${r.id}] ${r.name}: ${e(monthlyCents(r))}/month · next ${dateLabel(r.next_due)}`))

  const changes = []
  const cutoff = new Date(`${ctx.today}T12:00:00Z`)
  cutoff.setUTCDate(cutoff.getUTCDate() - 31)
  const since = cutoff.toISOString().slice(0, 10)
  for (const r of active) if ((r.created_at ?? '').slice(0, 10) >= since) changes.push(`Added: ${r.name} (${e(r.amount_cents)} ${r.frequency}) on ${dateLabel(r.created_at.slice(0, 10))}`)
  for (const [name, list] of a.fixedHistory) {
    const sorted = [...list].sort((x, y) => (x.date < y.date ? -1 : 1))
    const [before, now] = sorted.slice(-2)
    if (before && now.cents !== before.cents) changes.push(`Price ${now.cents > before.cents ? 'up' : 'down'}: ${name} ${e(before.cents)} → ${e(now.cents)} (${dateLabel(now.date)})`)
  }
  for (const r of (ctx.recurring ?? []).filter((x) => !x.active)) changes.push(`Paused: ${r.name}`)
  lines.push('', 'WHAT CHANGED', ...(changes.length ? changes.map((c) => `- ${c}`) : ['Nothing.']))
  return lines
}

function trends(a, ctx) {
  const lines = []
  const creep = creepOf(a)
  lines.push(
    creep
      ? `Is spending creeping up? ${creep.trend === 'up' ? 'Yes' : creep.trend === 'down' ? 'No, it is going down' : 'No, it is steady'}: the last ${creep.half} full months averaged ${e(Math.round(creep.recent))} against ${e(Math.round(creep.before))} before (${spct(creep.rise)}).`
      : 'Is spending creeping up? Not enough full months yet (need 4).',
  )
  const full = a.trend.filter((t) => !t.partial && !t.future && (t.income || t.spent))
  if (full.length >= 2) {
    const kept = (t) => (a.byMonth.get(t.key)?.saved ?? 0) + (a.byMonth.get(t.key)?.invested ?? 0)
    const by = (f, dir) => [...full].sort((x, y) => dir * (f(y) - f(x)))[0]
    const low = by((t) => t.spent, -1)
    const high = by((t) => t.spent, 1)
    const bestIncome = by((t) => t.income, 1)
    const bestKept = by(kept, 1)
    lines.push(
      '',
      `RECORDS (last ${full.length} full months)`,
      `- Lowest spending: ${monthLabel(low.key)} (${e(low.spent)})`,
      `- Highest spending: ${monthLabel(high.key)} (${e(high.spent)})`,
      `- Highest income: ${monthLabel(bestIncome.key)} (${e(bestIncome.income)})`,
      `- Most kept: ${monthLabel(bestKept.key)} (${e(kept(bestKept))})`,
    )
  }
  const ly = a.lastYear
  const keptNow = a.totals.saved + a.totals.invested
  lines.push('', a.period.kind === 'year' ? `VS ${prevLabel(a.period)}` : `VS ${monthShort(a.period.key)} LAST YEAR${a.current ? ' (up to the same day)' : ''}`)
  if (a.period.kind === 'month') {
    if (ly) lines.push(`- Spending: ${e(a.totals.spent)} vs ${e(ly.spent)}`, `- Income: ${e(a.totals.income)} vs ${e(ly.income)}`, `- Kept: ${e(keptNow)} vs ${e(ly.kept)}`)
    else lines.push('Nothing recorded then.')
  } else {
    lines.push(`- Spending: ${e(a.totals.spent)} vs ${e(a.compare.spent)}${a.current ? ' (up to the same day)' : ''}`, `- Income: ${e(a.totals.income)} vs ${e(a.previous.income)} (whole year)`, `- Kept: ${e(keptNow)} vs ${e(a.previous.saved + a.previous.invested)} (whole year)`)
  }
  return lines
}
