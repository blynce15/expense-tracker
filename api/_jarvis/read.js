import { fetchAll } from '../../src/lib/fetchAll.js'
import {
  budgetPeriod,
  computeBudget,
  holdings,
  isIncome,
  monthlyCents,
  formatCents,
} from '../../src/lib/rules/index.js'
import { resolve, toCents } from './match.js'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayLabel = (iso, today) => `${Number(iso.slice(8))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}${today && iso.slice(0, 4) !== today.slice(0, 4) ? ` ${iso.slice(0, 4)}` : ''}`
const pad = (n) => String(n).padStart(2, '0')
const daysIn = (y, m) => new Date(y, m, 0).getDate()
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s))

const ownRows = (rows, from, to) => rows.filter((t) => (!from || t.date >= from) && (!to || t.date <= to))

// Income and spending only: transfers and invest / divest are never either.
export function summarize(rows, categories, from, to) {
  let income = 0
  let spending = 0
  const cats = new Map()
  const places = new Map()
  for (const t of ownRows(rows, from, to)) {
    if (t.type === 'income') income += t.amount_cents
    else if (t.type === 'expense') {
      spending += t.amount_cents
      const key = t.category_id ?? null
      const c = cats.get(key) ?? { name: categories.find((x) => x.id === key)?.name ?? 'No category', cents: 0, count: 0 }
      c.cents += t.amount_cents
      c.count += 1
      cats.set(key, c)
      const name = (t.note ?? '').trim()
      if (name) {
        const k = name.toLowerCase()
        const p = places.get(k) ?? { name, cents: 0, count: 0 }
        p.cents += t.amount_cents
        p.count += 1
        places.set(k, p)
      }
    }
  }
  return {
    income_cents: income,
    spending_cents: spending,
    kept_cents: income - spending,
    by_category: [...cats.values()].sort((a, b) => b.cents - a.cents).map((c) => ({ ...c, share: spending ? c.cents / spending : 0 })),
    top_places: [...places.values()].sort((a, b) => b.cents - a.cents),
  }
}

// ctx.budgetStartDay, periodExpenses: expenses of the budget period up to today, monthRows: this calendar month's rows,
// usualMonthCents: average of the last full months' spending (null = no history).
export function overviewFrom(ctx, periodExpenses, monthRows, usualMonthCents) {
  const { today } = ctx
  const live = ctx.accounts.filter((a) => !a.archived)
  const total = live.reduce((s, a) => s + a.balance_cents, 0)
  const lines = ['ACCOUNTS', ...live.map((a) => `- [${a.id}] ${a.name} (${a.type}): ${formatCents(a.balance_cents)}`), `Total in accounts: ${formatCents(total)}`]

  const period = budgetPeriod(today, ctx.budgetStartDay ?? 1)
  const b = computeBudget(ctx.accounts, periodExpenses, period)
  const daysLeft = period.days - period.dayNumber + 1
  lines.push('', `BUDGET (${dayLabel(period.start)} to ${dayLabel(period.end)})`)
  if (!b.hasAccounts) lines.push('No accounts count towards the budget.')
  else lines.push(`Left to spend: ${formatCents(b.leftCents)} of ${formatCents(b.budgetCents)} · ${formatCents(Math.max(0, Math.floor(b.leftCents / daysLeft)))} a day · ${daysLeft} days left`)

  const [y, m, d] = today.split('-').map(Number)
  const spent = summarize(monthRows, [], `${y}-${pad(m)}-01`, today).spending_cents
  lines.push('', 'THIS MONTH')
  if (usualMonthCents == null) lines.push(`Spent so far: ${formatCents(spent)} (no usual month yet: not enough history)`)
  else {
    const usualByNow = Math.round((usualMonthCents * d) / daysIn(y, m))
    const diff = spent - usualByNow
    lines.push(`Spent so far: ${formatCents(spent)}; usual by day ${d}: ${formatCents(usualByNow)} (${diff <= 0 ? `${formatCents(-diff)} under` : `${formatCents(diff)} over`})`)
  }

  const next = ctx.recurring.filter((p) => p.active).sort((a, b) => a.next_due.localeCompare(b.next_due)).slice(0, 3)
  lines.push('', 'NEXT RECURRING')
  if (!next.length) lines.push('None.')
  for (const p of next) lines.push(`- [${p.id}] ${dayLabel(p.next_due, today)} · ${isIncome(p) ? 'income' : 'payment'} ${p.name} ${formatCents(p.amount_cents)}`)
  return lines.join('\n')
}

// The average of the last 3 full months' spending, counting from the first of them that has any (null = none).
function usualFrom(rows, today) {
  let [y, m] = today.split('-').map(Number)
  const totals = []
  for (let i = 0; i < 3; i++) {
    m -= 1
    if (m === 0) (m = 12), (y -= 1)
    const from = `${y}-${pad(m)}-01`
    const to = `${y}-${pad(m)}-${pad(daysIn(y, m))}`
    totals.push(ownRows(rows, from, to).reduce((s, t) => s + t.amount_cents, 0))
  }
  const oldest = totals.findLastIndex((c) => c > 0)
  if (oldest === -1) return null
  const used = totals.slice(0, oldest + 1)
  return Math.round(used.reduce((s, c) => s + c, 0) / used.length)
}

export async function getOverview(db, ctx) {
  const today = ctx.today
  const [y, m] = today.split('-').map(Number)
  const period = budgetPeriod(today, ctx.budgetStartDay ?? 1)
  const threeBack = m > 3 ? `${y}-${pad(m - 3)}-01` : `${y - 1}-${pad(m + 9)}-01`
  const monthStart = `${y}-${pad(m)}-01`
  const since = threeBack < period.start ? threeBack : period.start
  const rows = await fetchAll(() =>
    db.from('transactions').select('type, amount_cents, date, account_id, category_id, note').eq('type', 'expense').gte('date', since).lte('date', today),
  )
  const periodExpenses = rows.filter((t) => t.date >= period.start)
  return overviewFrom(ctx, periodExpenses, rows.filter((t) => t.date >= monthStart), usualFrom(rows, today))
}

export const listAccounts = (ctx) =>
  ctx.accounts.map((a) => `[${a.id}] ${a.name} · ${a.type} · ${formatCents(a.balance_cents)}${a.archived ? ' · archived' : ''}`).join('\n') || 'No accounts.'

export function listCategories(ctx) {
  const line = (c) => `[${c.id}] ${c.name}`
  const part = (kind) => ctx.categories.filter((c) => c.kind === kind).map(line).join('\n') || 'None.'
  return `EXPENSE CATEGORIES\n${part('expense')}\n\nINCOME CATEGORIES\n${part('income')}`
}

export function listGoals(ctx) {
  const held = holdings(ctx.goalsState.accounts, ctx.goalsState.transactions, ctx.goalsState.moves)
  const lines = [`General savings (no id, built in): ${formatCents(held.get(null) ?? 0)}`]
  for (const g of ctx.goalsState.goals) {
    const target = g.target_cents ? ` of ${formatCents(g.target_cents)}` : ''
    lines.push(`[${g.id}] ${g.name}: ${formatCents(held.get(g.id) ?? 0)}${target}${g.deadline ? ` · by ${dayLabel(g.deadline, ctx.today)}` : ''}`)
  }
  return lines.join('\n')
}

export function listRecurring(ctx) {
  if (!ctx.recurring.length) return 'No recurring payments or income.'
  return ctx.recurring
    .map((p) => {
      const acc = ctx.accounts.find((a) => a.id === p.account_id)?.name
      return `[${p.id}] ${p.name} · ${isIncome(p) ? 'income' : 'payment'} ${formatCents(p.amount_cents)} ${p.frequency} (${formatCents(monthlyCents(p))}/month) · next ${dayLabel(p.next_due, ctx.today)}${acc ? ` · ${acc}` : ''}${p.active ? '' : ' · paused'}`
    })
    .join('\n')
}

const TYPES = ['expense', 'income', 'transfer', 'invest', 'divest']

function rowLine(t, ctx) {
  const acc = (id) => ctx.accounts.find((a) => a.id === id)?.name ?? '?'
  const cat = t.category_id ? (ctx.allCategories ?? ctx.categories).find((c) => c.id === t.category_id)?.name : null
  const where = t.type === 'transfer' ? `${acc(t.account_id)} → ${acc(t.to_account_id)}` : acc(t.account_id)
  return `[${t.id}] ${dayLabel(t.date, ctx.today)} · ${t.type} ${formatCents(t.amount_cents)} · ${t.note?.trim() || '(no name)'}${cat ? ` · ${cat}` : ''} · ${where}`
}

export async function findTransactions(db, ctx, f = {}) {
  const limit = Math.min(Math.max(Math.trunc(Number(f.limit)) || 30, 1), 200)
  for (const k of ['from', 'to']) if (f[k] && !isDate(f[k])) return { error: `"${f[k]}" isn't a valid date. Use YYYY-MM-DD.` }
  const types = f.types ? (typeof f.types === 'string' ? f.types.split(',') : [].concat(f.types)).map((t) => String(t).trim()).filter(Boolean) : null
  if (types && types.some((t) => !TYPES.includes(t))) return { error: `Types must be from: ${TYPES.join(', ')}.` }
  let min, max
  if (f.min != null) (min = toCents(f.min)), (min = min.error ? null : min.cents)
  if (f.max != null) (max = toCents(f.max)), (max = max.error ? null : max.cents)
  if ((f.min != null && min == null) || (f.max != null && max == null)) return { error: 'min and max must be amounts like 12,50.' }
  let account, category
  if (f.account) {
    const r = resolve(ctx.accounts, f.account, 'account')
    if (r.error) return { error: r.error }
    account = r.item.id
  }
  if (f.category) {
    const r = resolve(ctx.allCategories ?? ctx.categories, f.category, 'category')
    if (r.error) return { error: r.error }
    category = r.item.id
  }
  let q = db.from('transactions').select('id, type, amount_cents, date, account_id, to_account_id, category_id, note', { count: 'exact' })
  if (f.from) q = q.gte('date', f.from)
  if (f.to) q = q.lte('date', f.to)
  if (types) q = q.in('type', types)
  if (account) q = q.or(`account_id.eq.${account},to_account_id.eq.${account}`)
  if (category) q = q.eq('category_id', category)
  if (f.text) q = q.ilike('note', `%${String(f.text).replace(/[%_\\,()]/g, ' ').trim()}%`)
  if (min != null) q = q.gte('amount_cents', min)
  if (max != null) q = q.lte('amount_cents', max)
  const { data, error, count } = await q.order('date', { ascending: false }).order('created_at', { ascending: false }).limit(limit)
  if (error) return { error: `Couldn't read transactions: ${error.message}` }
  if (!data.length) return 'No transactions match.'
  const head = count > data.length ? `${count} transactions match; showing the newest ${data.length}.` : `${count} transaction${count === 1 ? '' : 's'} match.`
  return `${head}\n${data.map((t) => rowLine(t, ctx)).join('\n')}`
}

export async function spendingSummary(db, ctx, { from, to } = {}) {
  if (!isDate(from) || !isDate(to)) return { error: 'from and to must be dates like 2026-12-01.' }
  if (from > to) return { error: 'from must not be after to.' }
  const rows = await fetchAll(() =>
    db.from('transactions').select('type, amount_cents, date, category_id, note').gte('date', from).lte('date', to),
  )
  const s = summarize(rows, ctx.allCategories ?? ctx.categories, from, to)
  const lines = [
    `${dayLabel(from, ctx.today)} to ${dayLabel(to, ctx.today)}`,
    `Income: ${formatCents(s.income_cents)}`,
    `Spending: ${formatCents(s.spending_cents)}`,
    `Left over: ${formatCents(s.kept_cents)}`,
    '(Transfers and investing are not counted.)',
    '',
    'BY CATEGORY',
    ...(s.by_category.map((c) => `- ${c.name}: ${formatCents(c.cents)} · ${Math.round(c.share * 100)}% · ${c.count}×`)),
  ]
  if (!s.by_category.length) lines.push('None.')
  lines.push('', 'TOP PLACES', ...s.top_places.slice(0, 5).map((p) => `- ${p.name}: ${formatCents(p.cents)} · ${p.count}×`))
  if (!s.top_places.length) lines.push('None.')
  return lines.join('\n')
}
