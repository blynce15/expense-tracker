import { formatCents, goalProblem, parseToCents, MAX_CENTS } from '../../../src/lib/rules/index.js'
import { resolve } from '../match.js'

// Accounts (Profile → Accounts & cards, AccountForm): create, and edit name / colour / starting balance.
// Changing the type, archiving and deleting stay in the app (the tool layer says where).
// payload.action: create | edit. A create uses the proposal id as the new row's id.
export const kind = 'account'

// Copied from src/screens/Accounts.jsx (a UI file, so it can't be imported here)
const ACCOUNT_COLORS = ['#1f4fe0', '#0b1b45', '#0f8a5f', '#c23b22', '#e8590c', '#6741d9', '#d6336c', '#0c8599']
const TYPES = ['debit', 'cash', 'savings', 'meal']
// What the owner sees in onboarding / Profile
const TYPE_LABEL = { debit: 'Bank', cash: 'Cash', savings: 'Savings', meal: 'Meal card' }
const FIELDS = ['id', 'name', 'type', 'color', 'starting_balance_cents', 'archived']

const pick = (row) => (row ? Object.fromEntries(FIELDS.map((f) => [f, row[f] ?? null])) : null)
const HEX = /^#[0-9a-f]{6}$/i

// Starting balance: 0 … MAX_CENTS (the app's form allows 0, unlike toCents which wants at least 1 cent)
function balanceCents(v) {
  const below = { error: 'The starting balance can’t be below €0.' }
  const range = { error: 'The starting balance must be between €0 and €9.999.999,99.' }
  if (v === null || v === undefined || v === '') return { cents: 0 }
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return range
    if (v < 0) return below
    const whole = Math.round(v * 100)
    if (Math.abs(v * 100 - whole) > 1e-6 || whole > MAX_CENTS) return range
    return { cents: whole }
  }
  if (String(v).trim().startsWith('-')) return below
  const cents = parseToCents(v)
  if (cents === null || cents === undefined || cents < 0 || cents > MAX_CENTS) return range
  return { cents }
}

function colorOf(v) {
  if (v === undefined || v === null || v === '') return { color: undefined }
  if (typeof v === 'string' && HEX.test(v.trim())) return { color: v.trim().toLowerCase() }
  return { error: `Give the colour as a hex code like #1f4fe0. The app's cards use: ${ACCOUNT_COLORS.join(', ')}.` }
}

// The app's two checks on a starting balance edit: the account itself can't end below €0 (unless it didn't get
// lower), and the savings goals (General included) can't be left short. `accounts` = every account with balances.
function balanceProblem(ctx, account, startingCents) {
  const previewCents = account.balance_cents - account.starting_balance_cents + startingCents
  if (previewCents < 0 && previewCents < account.balance_cents) {
    return `This would leave ${account.name} at ${formatCents(previewCents)}. Accounts can’t go below €0.`
  }
  const state = ctx.goalsState
  const accounts = state.accounts.map((a) => (a.id === account.id ? { ...a, starting_balance_cents: startingCents } : a))
  const problem = goalProblem(state, { accounts })
  return problem && `${problem} Move money into it first (Savings → the goal).`
}

function proposeCreate(input, ctx) {
  const name = String(input.name ?? '').trim()
  if (!name) return { error: 'Give the account a name.' }
  if (!TYPES.includes(input.type)) return { error: 'Type must be debit, cash, savings or meal.' }
  const s = balanceCents(input.starting_balance)
  if (s.error) return s
  const c = colorOf(input.color)
  if (c.error) return c
  // The app's form starts a new account on its first card colour
  const payload = { action: 'create', name, type: input.type, color: c.color ?? ACCOUNT_COLORS[0], starting_balance_cents: s.cents }
  return { kind, target_id: null, payload, snapshot: null, preview: `New account: ${name} (${TYPE_LABEL[input.type]}), starting at ${formatCents(s.cents)}` }
}

function proposeEdit(input, ctx) {
  const r = resolve(ctx.accounts, input.account, 'account')
  if (r.error) return r
  const cur = r.item
  const changes = {}
  const lines = []
  if (input.name !== undefined) {
    const name = String(input.name ?? '').trim()
    if (!name) return { error: 'Give the account a name.' }
    if (name !== cur.name) { changes.name = name; lines.push(`Name: ${cur.name} → ${name}`) }
  }
  if (input.color !== undefined) {
    const c = colorOf(input.color)
    if (c.error) return c
    if (c.color && c.color !== (cur.color ?? ACCOUNT_COLORS[0]).toLowerCase()) { changes.color = c.color; lines.push(`Colour: ${cur.color ?? ACCOUNT_COLORS[0]} → ${c.color}`) }
  }
  if (input.starting_balance !== undefined) {
    const s = balanceCents(input.starting_balance)
    if (s.error) return s
    if (s.cents !== cur.starting_balance_cents) {
      const problem = balanceProblem(ctx, cur, s.cents)
      if (problem) return { error: problem }
      changes.starting_balance_cents = s.cents
      lines.push(`Starting balance: ${formatCents(cur.starting_balance_cents)} → ${formatCents(s.cents)}`)
      lines.push(`${cur.name} balance today: ${formatCents(cur.balance_cents)} → ${formatCents(cur.balance_cents - cur.starting_balance_cents + s.cents)}`)
    }
  }
  if (!lines.length) return { error: `Nothing to change on ${cur.name}.` }
  return { kind, target_id: cur.id, payload: { action: 'edit', changes }, snapshot: pick(cur), preview: [`Change account ${cur.name}`, ...lines].join('\n') }
}

export function propose(input, ctx) {
  switch (input?.action) {
    case 'create': return proposeCreate(input, ctx)
    case 'edit': return proposeEdit(input, ctx)
    default: return { error: 'Account action must be one of: create, edit.' }
  }
}

// create: the row with this proposal's id; edit: the target row. null = not there. Throws on a database error.
export async function current(db, p) {
  const id = p.payload.action === 'create' ? p.id : p.target_id
  const { data, error } = await db.from('accounts').select('*').eq('id', id).maybeSingle()
  if (error) throw new Error(error.message)
  return data
}

export const snapshotOf = (fresh) => pick(fresh)

export function check(ctx, extras, p) {
  if (p.payload.action !== 'edit') return null
  const cents = p.payload.changes.starting_balance_cents
  if (cents === undefined) return null
  const account = ctx.accounts.find((a) => a.id === p.target_id)
  if (!account) return 'That account no longer exists.'
  return balanceProblem(ctx, account, cents)
}

export async function apply(db, p) {
  if (p.payload.action === 'create') {
    const { name, type, color, starting_balance_cents } = p.payload
    const res = await db.from('accounts').insert({ id: p.id, name, type, color, starting_balance_cents })
    // a duplicate key means an earlier try already inserted this row
    if (res.error && res.error.code !== '23505') return { error: res.error.message }
    return {}
  }
  const res = await db.from('accounts').update(p.payload.changes).eq('id', p.target_id).select('id')
  if (res.error) return { error: res.error.message }
  return res.data?.length ? {} : { error: 'That account is no longer there.' }
}
