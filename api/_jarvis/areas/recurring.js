import { formatCents } from '../../../src/lib/rules/index.js'
import { resolve, toCents } from '../match.js'

// Recurring payments and income (the app's Recurring screen, RecurringForm).
// payload.action: create | edit | pause | resume | delete.
// create: payload.row is the whole row (the proposal id becomes its id, so a retried confirm never creates twice).
// edit / pause / resume: payload.changes is what to update; delete: a hard delete like the app's.
export const kind = 'recurring'

const DEFAULT_ICON = '🔁'
const FREQUENCIES = ['weekly', 'monthly', 'yearly']
const PER = { weekly: 'a week', monthly: 'a month', yearly: 'a year' }
const FIELDS = ['id', 'type', 'name', 'amount_cents', 'frequency', 'next_due', 'account_id', 'category_id', 'active']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const pick = (row) => (row ? Object.fromEntries(FIELDS.map((f) => [f, row[f] ?? null])) : null)
const what = (type) => (type === 'income' ? 'income' : 'payment')
const amountText = (r) => `${formatCents(r.amount_cents)} ${PER[r.frequency]}`

function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return y >= 2000 && y <= 2100 && dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

// "Mon 5 Jan" (with the year when it isn't this year)
function dayText(iso, today) {
  const [y, m, d] = iso.split('-').map(Number)
  const wd = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
  return `${wd} ${d} ${MONTHS[m - 1]}${iso.slice(0, 4) !== today.slice(0, 4) ? ` ${y}` : ''}`
}

const badDate = (s) => `"${s}" isn't a valid date. Use YYYY-MM-DD, for example 2026-12-13.`

// The form offers active accounts and categories of the entry's kind; an entry's own current one stays allowed
const accountsFor = (ctx, keepId) => ctx.accounts.filter((a) => !a.archived || a.id === keepId)
const categoriesFor = (ctx, type, keepId) => ctx.allCategories.filter((c) => c.kind === type && (!c.archived || c.id === keepId))
const validType = (t) => t === 'expense' || t === 'income'
const typeError = 'Type must be expense or income.'
const freqError = 'Frequency must be weekly, monthly or yearly.'

function proposeCreate(input, ctx) {
  if (!validType(input.type)) return { error: typeError }
  const name = String(input.name ?? '').trim()
  if (!name) return { error: 'Give it a name.' }
  const a = toCents(input.amount)
  if (a.error) return { error: a.error }
  if (!FREQUENCIES.includes(input.frequency)) return { error: freqError }
  if (!validDate(input.next_due)) return { error: badDate(input.next_due) }
  const acc = resolve(accountsFor(ctx), input.account, 'account')
  if (acc.error) return acc
  const cat = resolve(categoriesFor(ctx, input.type), input.category, 'category')
  if (cat.error) return cat
  const row = {
    type: input.type,
    name,
    icon: String(input.icon ?? '').trim() || DEFAULT_ICON,
    amount_cents: a.cents,
    frequency: input.frequency,
    next_due: input.next_due,
    start_date: input.next_due,
    category_id: cat.item.id,
    account_id: acc.item.id,
  }
  const income = row.type === 'income'
  const preview = `New recurring ${what(row.type)}: ${name}, ${amountText(row)} ${income ? 'into' : 'from'} ${acc.item.name}, next on ${dayText(row.next_due, ctx.today)}`
  return { kind, target_id: null, payload: { action: 'create', row }, snapshot: null, preview }
}

function pickEntry(ctx, input) {
  const r = resolve(ctx.recurring ?? [], input.recurring, 'recurring entry')
  return r.error ? r : { entry: r.item }
}

function proposeEdit(input, ctx) {
  const e = pickEntry(ctx, input)
  if (e.error) return e
  const cur = e.entry
  const changes = {}
  const lines = []
  const type = input.type ?? cur.type
  if (!validType(type)) return { error: typeError }
  if (type !== cur.type) {
    if (input.category === undefined) return { error: `Changing it to ${type} needs a ${type} category too. Which category?` }
    changes.type = type
    lines.push(`Type: ${cur.type} → ${type}`)
  }
  if (input.name !== undefined) {
    const name = String(input.name ?? '').trim()
    if (!name) return { error: 'Give it a name.' }
    if (name !== cur.name) { changes.name = name; lines.push(`Name: ${cur.name} → ${name}`) }
  }
  if (input.icon !== undefined) {
    const icon = String(input.icon ?? '').trim() || DEFAULT_ICON
    if (icon !== (cur.icon || DEFAULT_ICON)) { changes.icon = icon; lines.push(`Icon: ${cur.icon || DEFAULT_ICON} → ${icon}`) }
  }
  if (input.amount !== undefined) {
    const a = toCents(input.amount)
    if (a.error) return { error: a.error }
    if (a.cents !== cur.amount_cents) { changes.amount_cents = a.cents; lines.push(`Amount: ${formatCents(cur.amount_cents)} → ${formatCents(a.cents)}`) }
  }
  if (input.frequency !== undefined) {
    if (!FREQUENCIES.includes(input.frequency)) return { error: freqError }
    if (input.frequency !== cur.frequency) { changes.frequency = input.frequency; lines.push(`Repeats: ${cur.frequency} → ${input.frequency}`) }
  }
  if (input.next_due !== undefined) {
    if (!validDate(input.next_due)) return { error: badDate(input.next_due) }
    if (input.next_due !== cur.next_due) { changes.next_due = input.next_due; lines.push(`Next: ${dayText(cur.next_due, ctx.today)} → ${dayText(input.next_due, ctx.today)}`) }
  }
  if (input.account !== undefined) {
    const acc = resolve(accountsFor(ctx, cur.account_id), input.account, 'account')
    if (acc.error) return acc
    if (acc.item.id !== cur.account_id) {
      const was = ctx.accounts.find((x) => x.id === cur.account_id)?.name ?? 'none'
      changes.account_id = acc.item.id
      lines.push(`${type === 'income' ? 'Paid into' : 'Paid from'}: ${was} → ${acc.item.name}`)
    }
  }
  if (input.category !== undefined) {
    const cat = resolve(categoriesFor(ctx, type, type === cur.type ? cur.category_id : null), input.category, 'category')
    if (cat.error) return cat
    if (cat.item.id !== cur.category_id) {
      const was = ctx.allCategories.find((x) => x.id === cur.category_id)?.name ?? 'none'
      changes.category_id = cat.item.id
      lines.push(`Category: ${was} → ${cat.item.name}`)
    }
  }
  if (!lines.length) return { error: `Nothing to change on ${cur.name}.` }
  // The start date sets the day of the month it falls on: reset when the date or repeat changes, as the app does
  if (changes.next_due !== undefined || changes.frequency !== undefined) changes.start_date = changes.next_due ?? cur.next_due
  return { kind, target_id: cur.id, payload: { action: 'edit', changes }, snapshot: pick(cur), preview: [`Change recurring ${what(cur.type)} ${cur.name}`, ...lines].join('\n') }
}

function proposeToggle(action, input, ctx) {
  const e = pickEntry(ctx, input)
  if (e.error) return e
  const cur = e.entry
  const on = action === 'resume'
  if (!!cur.active === on) return { error: `${cur.name} is already ${on ? 'active' : 'paused'}.` }
  return {
    kind,
    target_id: cur.id,
    payload: { action, changes: { active: on } },
    snapshot: pick(cur),
    preview: `${on ? 'Resume' : 'Pause'} recurring ${what(cur.type)} ${cur.name} (${amountText(cur)})`,
  }
}

function proposeDelete(input, ctx) {
  const e = pickEntry(ctx, input)
  if (e.error) return e
  const cur = e.entry
  return {
    kind,
    target_id: cur.id,
    payload: { action: 'delete' },
    snapshot: pick(cur),
    preview: `Delete recurring ${what(cur.type)} ${cur.name} (${amountText(cur)}). Payments already recorded stay in your transactions.`,
  }
}

export function propose(input, ctx) {
  switch (input?.action) {
    case 'create': return proposeCreate(input, ctx)
    case 'edit': return proposeEdit(input, ctx)
    case 'pause':
    case 'resume': return proposeToggle(input.action, input, ctx)
    case 'delete': return proposeDelete(input, ctx)
    default: return { error: 'Recurring action must be one of: create, edit, pause, resume, delete.' }
  }
}

// create: the row with this proposal's id; the others: the target row. null = not there. Throws on a database error.
export async function current(db, p) {
  const id = p.payload.action === 'create' ? p.id : p.target_id
  const { data, error } = await db.from('recurring_payments').select('*').eq('id', id).maybeSingle()
  if (error) throw new Error(error.message)
  return data
}

export const snapshotOf = (fresh) => pick(fresh)

export function check(ctx, extras, p) {
  const { action } = p.payload
  const type = action === 'create' ? p.payload.row.type : p.payload.changes?.type
  const accountId = action === 'create' ? p.payload.row.account_id : p.payload.changes?.account_id
  const categoryId = action === 'create' ? p.payload.row.category_id : p.payload.changes?.category_id
  if (accountId) {
    const a = ctx.accounts.find((x) => x.id === accountId)
    if (!a) return 'That account no longer exists.'
    if (a.archived) return `${a.name} is archived.`
  }
  if (categoryId) {
    const c = ctx.allCategories.find((x) => x.id === categoryId)
    if (!c) return 'That category no longer exists.'
    if (c.archived) return `${c.name} is archived.`
    if (type && c.kind !== type) return `${c.name} is not a ${type} category.`
  }
  return null
}

export async function apply(db, p) {
  const { action } = p.payload
  const t = db.from('recurring_payments')
  if (action === 'create') {
    const res = await t.insert({ ...p.payload.row, id: p.id })
    // a duplicate key means an earlier try already inserted this row
    if (res.error && res.error.code !== '23505') return { error: res.error.message }
    return {}
  }
  const res = action === 'delete' ? await t.delete().eq('id', p.target_id).select('id') : await t.update(p.payload.changes).eq('id', p.target_id).select('id')
  if (res.error) return { error: res.error.message }
  return res.data?.length ? {} : { error: 'That entry is no longer there.' }
}
