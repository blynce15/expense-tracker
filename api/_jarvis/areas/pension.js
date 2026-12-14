import { formatCents } from '../../../src/lib/rules/index.js'
import { entryForMonth } from '../../../src/lib/rules/pension.js'
import { toCents } from '../match.js'

// Pension updates (Investments → Pension → Update, UpdateSheet in src/screens/Pension.jsx): add this month's
// numbers or change a month's. The fund itself (name, provider) and deleting entries stay in the app.
// payload.action: add | edit. add: payload.row is the whole row (the proposal id becomes its id, so a retried
// confirm never creates twice). edit: target_id = the entry, payload.changes = what to update.
export const kind = 'pension'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const NO_FUND = 'Set up the pension in the app first: Investments → Pension.'
const MONTH_TAKEN = 'This month already has an update — edit it instead.'
const ZERO = /^\s*€?\s*0+([.,]0+)?\s*$/

const pick = (row) => (row ? { id: row.id, date: row.date, value_cents: row.value_cents, put_in_cents: row.put_in_cents, company_put_in_cents: row.company_put_in_cents ?? 0, units: Number(row.units ?? 0) } : null)
const monthText = (iso) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`

function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return y >= 2000 && y <= 2100 && dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

// Money put in may be zero (value may not)
function putCents(amount, label) {
  if (amount === 0 || ZERO.test(String(amount))) return { cents: 0 }
  const r = toCents(amount)
  return r.error ? { error: `${label}: ${r.error}` } : r
}

// Each entry holds the units bought since the one before (0 allowed); the first holds every unit held before
// LynxOS, so it must be above 0
function unitsOf(u, first = false) {
  const n = typeof u === 'number' ? u : Number(String(u).trim().replace(',', '.'))
  if (first && !(n > 0)) return { error: 'The first entry holds all units you had before LynxOS, so it must be above 0.' }
  if (!Number.isFinite(n) || n < 0 || n > 1e12) return { error: 'Units must be a number, 0 or more.' }
  return { units: n }
}

const unitsBefore = (entries, date) => entries.filter((e) => e.date < date).reduce((s, e) => s + (Number(e.units) || 0), 0)

const unitsText = (n) => Number(n).toLocaleString('de-DE', { maximumFractionDigits: 4 })

// What the update sheet starts "You put in" / "Company put in" from: the last entry after the first one
// (the first = everything put in before LynxOS, not a monthly amount), before the given date
function lastPutIn(entries, date) {
  const sorted = [...entries].sort((a, b) => (a.date < b.date ? -1 : 1))
  const e = sorted.slice(1).filter((x) => x.date < date).at(-1)
  return e ? { you: e.put_in_cents, company: e.company_put_in_cents ?? 0 } : null
}

const added = (e) => e.put_in_cents + (e.company_put_in_cents ?? 0)

// Growth since the entry before this date, and total gain, as the sheet's Result tiles show
function results(entries, date, value, putNow, companyNow) {
  const before = entries.filter((e) => e.date < date).sort((a, b) => (a.date < b.date ? -1 : 1))
  const prev = before.at(-1) ?? null
  const putBefore = before.reduce((s, e) => s + added(e), 0)
  return { growth: prev ? value - prev.value_cents - putNow - companyNow : null, total: value - putBefore - putNow - companyNow }
}

const signed = (c) => `${c < 0 ? '−' : '+'}${formatCents(Math.abs(c))}`

function lines(fund, entries, row, head) {
  const r = results(entries.filter((e) => e.date.slice(0, 7) !== row.date.slice(0, 7)), row.date, row.value_cents, row.put_in_cents, row.company_put_in_cents)
  const out = [`${head} ${monthText(row.date)}${fund?.name ? ` · ${fund.name}` : ''}`, `Value: ${formatCents(row.value_cents)}`, `You put in: ${formatCents(row.put_in_cents)}`, `Company put in: ${formatCents(row.company_put_in_cents)}`]
  out.push(`Units bought: ${unitsText(row.units)} · units held after: ${unitsText(unitsBefore(entries.filter((e) => e.date.slice(0, 7) !== row.date.slice(0, 7)), row.date) + row.units)}`)
  if (r.growth != null) out.push(`Growth this month: ${signed(r.growth)}`)
  out.push(`Total gain: ${signed(r.total)}`)
  return out
}

function proposeAdd(input, ctx, extras) {
  const { fund, entries } = extras.pension
  if (!fund) return { error: NO_FUND }
  const date = input.date ?? ctx.today
  if (!validDate(date)) return { error: `"${date}" isn't a valid date. Use YYYY-MM-DD, for example 2026-12-13.` }
  if (date > ctx.today) return { error: "An update can't be dated in the future." }
  if (entryForMonth(entries, date)) return { error: MONTH_TAKEN }
  const first = [...entries].sort((a, b) => (a.date < b.date ? -1 : 1))[0]
  if (first && date < first.date) return { error: `That is before your first pension entry (${first.date}). Updates go after it.` }
  const v = toCents(input.value)
  if (v.error) return { error: `Value: ${v.error}` }
  const last = lastPutIn(entries, date)
  let you = last?.you ?? 0
  let company = last?.company ?? 0
  if (input.you_put_in !== undefined) {
    const r = putCents(input.you_put_in, 'You put in')
    if (r.error) return r
    you = r.cents
  }
  if (input.company_put_in !== undefined) {
    const r = putCents(input.company_put_in, 'Company put in')
    if (r.error) return r
    company = r.cents
  }
  if (input.units === undefined || input.units === null) return { error: 'How many units did you buy since the last update? (0 if none)' }
  const u = unitsOf(input.units)
  if (u.error) return u
  const units = u.units
  const row = { date, value_cents: v.cents, put_in_cents: you, company_put_in_cents: company, units }
  return { kind, target_id: null, payload: { action: 'add', row }, snapshot: null, preview: lines(fund, entries, row, 'Pension update for').join('\n') }
}

function proposeEdit(input, ctx, extras) {
  const { fund, entries } = extras.pension
  if (!fund) return { error: NO_FUND }
  const month = String(input.month ?? '').slice(0, 7)
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return { error: 'Month must look like 2026-11.' }
  const cur = entryForMonth(entries, `${month}-01`)
  if (!cur) return { error: `There is no pension update for ${monthText(`${month}-01`)}. Add one instead.` }
  const changes = {}
  if (input.value !== undefined) {
    const v = toCents(input.value)
    if (v.error) return { error: `Value: ${v.error}` }
    changes.value_cents = v.cents
  }
  if (input.you_put_in !== undefined) {
    const r = putCents(input.you_put_in, 'You put in')
    if (r.error) return r
    changes.put_in_cents = r.cents
  }
  if (input.company_put_in !== undefined) {
    const r = putCents(input.company_put_in, 'Company put in')
    if (r.error) return r
    changes.company_put_in_cents = r.cents
  }
  if (input.units !== undefined) {
    const isFirst = [...entries].sort((a, b) => (a.date < b.date ? -1 : 1))[0]?.id === cur.id
    const u = unitsOf(input.units, isFirst)
    if (u.error) return u
    changes.units = u.units
  }
  const same = (f) => (f === 'units' ? Number(cur.units) : (cur[f] ?? 0)) === changes[f]
  for (const f of Object.keys(changes)) if (same(f)) delete changes[f]
  if (!Object.keys(changes).length) return { error: `Nothing to change on the ${monthText(cur.date)} update.` }
  const next = { ...cur, ...changes }
  const out = [`Change pension update for ${monthText(cur.date)}${fund.name ? ` · ${fund.name}` : ''}`]
  const money = { value_cents: 'Value', put_in_cents: 'You put in', company_put_in_cents: 'Company put in' }
  for (const [f, label] of Object.entries(money)) if (changes[f] !== undefined) out.push(`${label}: ${formatCents(cur[f] ?? 0)} → ${formatCents(changes[f])}`)
  if (changes.units !== undefined) out.push(`Units bought: ${unitsText(cur.units)} → ${unitsText(changes.units)}`)
  const r = results(entries.filter((e) => e.id !== cur.id), cur.date, next.value_cents, next.put_in_cents, next.company_put_in_cents ?? 0)
  out.push(`Total gain: ${signed(r.total)}`)
  return { kind, target_id: cur.id, payload: { action: 'edit', changes }, snapshot: pick(cur), preview: out.join('\n') }
}

export function propose(input, ctx, extras) {
  if (!extras?.pension) return { error: "Couldn't read the pension; try again." }
  switch (input?.action) {
    case 'add': return proposeAdd(input, ctx, extras)
    case 'edit': return proposeEdit(input, ctx, extras)
    default: return { error: 'Pension action must be add or edit.' }
  }
}

async function fetchRows(db, build) {
  const { data, error } = await build(db.from('pension_entries').select('*'))
  if (error) throw new Error(error.message)
  return data ?? []
}

// add: { fund, row (this proposal's entry or null), month (any entry in the row's month, or null) }
// edit: the entry. null = not there. Throws on a database error.
export async function current(db, p) {
  if (p.payload.action === 'edit') return (await fetchRows(db, (q) => q.eq('id', p.target_id)))[0] ?? null
  const { date } = p.payload.row
  const [profile, all] = await Promise.all([db.from('user_settings').select('answers').maybeSingle(), fetchRows(db, (q) => q)])
  if (profile.error) throw new Error(profile.error.message)
  return { fund: profile.data?.answers?.pension ?? null, row: all.find((e) => e.id === p.id) ?? null, month: entryForMonth(all, date) }
}

export const creates = (p) => p.payload?.action === 'add'
export const isSaved = (p, fresh) => (p.payload.action === 'add' ? !!fresh?.row : fresh?.id === p.id)
export const snapshotOf = (fresh) => pick(fresh)

export function check(ctx, extras, p, fresh) {
  if (p.payload.action === 'add') {
    if (!fresh?.fund) return NO_FUND
    if (fresh.month) return MONTH_TAKEN
  }
  return null
}

export async function apply(db, p) {
  if (p.payload.action === 'edit') {
    const res = await db.from('pension_entries').update(p.payload.changes).eq('id', p.target_id).select('id')
    if (res.error) return { error: res.error.message }
    return res.data?.length ? {} : { error: 'That update is no longer there.' }
  }
  const res = await db.from('pension_entries').insert({ ...p.payload.row, id: p.id })
  if (res.error?.code === '23505') {
    // our own earlier try, or someone else's entry for the month?
    const mine = await fetchRows(db, (q) => q.eq('id', p.id))
    return mine.length ? {} : { refuse: MONTH_TAKEN }
  }
  return res.error ? { error: res.error.message } : {}
}

