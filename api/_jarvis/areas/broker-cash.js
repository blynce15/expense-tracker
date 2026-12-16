import { CURRENCIES, formatIn, toEuroCents, withAmount, formatCents } from '../../../src/lib/rules/index.js'
import { resolve, toCents } from '../match.js'
import { sameValue } from '../same.js'

// Cash at the brokers (Investments → Portfolio → Cash, CashSheet in src/screens/Portfolio.jsx).
// Not table rows: the list lives in user_settings.answers.brokerCash, next to the name, photo, getquin link,
// pension fund… so a confirm changes only that one key and keeps every other.
// payload.action: add | edit | remove. target_id is null; the entry is in the payload.
// add: payload.entry has no id, the proposal id becomes its id (a retried confirm never adds twice).
// snapshot = the whole brokerCash list as it was; a confirm is refused if the list changed since.
export const kind = 'broker_cash'

const CURRENCY_ERROR = 'Currency must be EUR or USD.'

const labelOf = (e) => e.name || CURRENCIES[e.currency]?.label || 'Cash'

// Choosable names: two entries with the same label get a short id so they can be told apart
function choosable(list) {
  const count = new Map()
  for (const e of list) count.set(labelOf(e), (count.get(labelOf(e)) ?? 0) + 1)
  return list.map((e) => ({ id: e.id, name: count.get(labelOf(e)) > 1 ? `${labelOf(e)} (${e.id.slice(0, 8)})` : labelOf(e) }))
}

function pickEntry(extras, input) {
  const r = resolve(choosable(extras.cash ?? []), input.entry, 'cash entry')
  return r.error ? r : { entry: extras.cash.find((e) => e.id === r.item.id) }
}

// "$1.200,00" and, with a dollar rate, "≈ €1.092,00"
function amountText(cents, currency, rate) {
  const own = formatIn(cents, currency)
  return currency === 'USD' && rate ? `${own} (≈ ${formatCents(toEuroCents(cents, 'USD', rate))})` : own
}

const tail = (extras) => (extras.linked ? [] : ["Cash counts toward your investments once getquin is linked."])

function proposeAdd(input, ctx, extras) {
  const currency = String(input.currency ?? '').toUpperCase()
  if (!CURRENCIES[currency]) return { error: CURRENCY_ERROR }
  const a = toCents(input.amount)
  if (a.error) return { error: a.error }
  const entry = withAmount(null, { name: input.name, currency, cents: a.cents }, ctx.today)
  delete entry.id
  const label = entry.name ?? CURRENCIES[currency].label
  const preview = [`Add broker cash: ${label} · ${amountText(a.cents, currency, extras.rate)}`, ...tail(extras)].join('\n')
  return { kind, target_id: null, payload: { action: 'add', entry }, snapshot: extras.cash ?? [], preview }
}

function proposeEdit(input, ctx, extras) {
  const e = pickEntry(extras, input)
  if (e.error) return e
  const cur = e.entry
  const currency = input.currency === undefined ? cur.currency : String(input.currency).toUpperCase()
  if (!CURRENCIES[currency]) return { error: CURRENCY_ERROR }
  let cents = cur.cents
  if (input.amount !== undefined) {
    const a = toCents(input.amount)
    if (a.error) return { error: a.error }
    cents = a.cents
  } else if (currency !== cur.currency) return { error: `Changing the currency needs the amount in ${currency} too. How much is it?` }
  const name = input.name === undefined ? cur.name : String(input.name ?? '').trim() || null
  const next = withAmount(cur, { name, currency, cents }, ctx.today)
  const lines = []
  if (next.name !== (cur.name ?? null)) lines.push(`Name: ${cur.name ?? 'none'} → ${next.name ?? 'none'}`)
  if (currency !== cur.currency || cents !== cur.cents) {
    lines.push(`Amount: ${amountText(cur.cents, cur.currency, extras.rate)} → ${amountText(cents, currency, extras.rate)}`)
  }
  if (!lines.length) return { error: `Nothing to change on ${labelOf(cur)}.` }
  const preview = [`Change broker cash ${labelOf(cur)}`, ...lines].join('\n')
  return { kind, target_id: null, payload: { action: 'edit', entry_id: cur.id, entry: next }, snapshot: extras.cash ?? [], preview }
}

function proposeRemove(input, ctx, extras) {
  const e = pickEntry(extras, input)
  if (e.error) return e
  const cur = e.entry
  const preview = `Remove broker cash ${labelOf(cur)} (${amountText(cur.cents, cur.currency, extras.rate)}). Nothing moves; it only leaves your investments total.`
  return { kind, target_id: null, payload: { action: 'remove', entry_id: cur.id }, snapshot: extras.cash ?? [], preview }
}

export function propose(input, ctx, extras) {
  if (!extras) return { error: "Couldn't read your broker cash; try again." }
  switch (input?.action) {
    case 'add': return proposeAdd(input, ctx, extras)
    case 'edit': return proposeEdit(input, ctx, extras)
    case 'remove': return proposeRemove(input, ctx, extras)
    default: return { error: 'Broker cash action must be one of: add, edit, remove.' }
  }
}

// { answers, brokerCash }: the whole answers object as it is now. Throws on a database error.
export async function current(db, p) {
  const { data, error } = await db.from('user_settings').select('answers').maybeSingle()
  if (error) throw new Error(error.message)
  const answers = data?.answers ?? {}
  return { answers, brokerCash: answers.brokerCash ?? [] }
}

export const creates = (p) => p.payload?.action === 'add'
export const isSaved = (p, fresh) => p.payload.action === 'add' && (fresh?.brokerCash ?? []).some((e) => e.id === p.id)
export const snapshotOf = (fresh) => fresh?.brokerCash ?? []

export function check() {
  return null
}

export async function apply(db, p) {
  // Read once more right before writing (the confirm did other work since its first read)
  const fresh = await current(db, p)
  if (p.snapshot != null && !sameValue(fresh.brokerCash, p.snapshot)) return { error: 'That changed in the app since; nothing was saved.' }
  const list = fresh.brokerCash
  const { action, entry_id: id } = p.payload
  let next
  if (action === 'add') next = [...list, { ...p.payload.entry, id: p.id }]
  else if (!list.some((e) => e.id === id)) return { error: 'That cash entry is no longer there.' }
  else if (action === 'edit') next = list.map((e) => (e.id === id ? p.payload.entry : e))
  else next = list.filter((e) => e.id !== id)
  // Only brokerCash changes; every other answer (name, photo, pension, getquin…) is written back as it is now
  // update, never insert: the connector may not create a settings row (migration 026); onboarding always makes one
  const res = await db.from('user_settings').update({ answers: { ...fresh.answers, brokerCash: next } }).not('user_id', 'is', null).select('user_id')
  if (res.error) return { error: res.error.message }
  return res.data?.length ? {} : { refuse: 'Finish setting up LynxOS in the app first.' }
}
