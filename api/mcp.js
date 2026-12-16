// Jarvis: LynxOS as a remote MCP server for Claude. Signed in with Supabase OAuth (the access token is the
// owner's normal Supabase login token, so every query runs under row level security).
// Reading is free; every change is a proposal the owner must say yes to, then confirm_change saves it.
//
// Needs these Vercel settings: VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY (no secret key here).

import './_jarvis/tz.js'
import { createClient } from '@supabase/supabase-js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { userClient, loadContext } from './_jarvis/db.js'
import { lisbonToday } from './_jarvis/today.js'
import {
  getOverview, listAccounts, listCategories, listGoals, listRecurring, findTransactions, spendingSummary,
} from './_jarvis/read.js'
import { getNetWorth, getPortfolio, getBrokerCash, getPension, getGoal, getAnalytics, ANALYTICS_TOPICS } from './_jarvis/read-more.js'
import { loadExtras } from './_jarvis/extras.js'
import { resolve } from './_jarvis/match.js'
import { proposeIn } from './_jarvis/areas/index.js'
import { proposeAdd, proposeEdit, proposeDelete, proposePayRecurring } from './_jarvis/propose.js'
import { saveProposal, confirmChange, cancelChange } from './_jarvis/confirm.js'

const INSTRUCTIONS =
  'LynxOS is the owner\'s personal expense tracker (euros only). Read tools show accounts, categories, savings goals, ' +
  'recurring payments, transactions and summaries. To change anything, call a propose_* tool, show its preview to the owner exactly ' +
  'as written, wait for their explicit yes, and only then call confirm_change with the proposal id. Never confirm on your own. ' +
  'Also readable: net worth, the getquin portfolio, broker cash, the pension, one savings goal and the Analytics pages. ' +
  'Changeable through proposals: transactions, savings goals (create, edit, add money, take out, move), recurring payments, pension updates, broker cash, accounts (create, rename, recolour, starting balance) and categories. ' +
  'APP ONLY (refuse and name the screen): deleting an account (Profile → Accounts & cards → the account → Delete), archiving an account (Profile → Accounts & cards → the account → Archive), ' +
  'changing an account\'s type (Profile → Accounts & cards → the account), deleting a goal (Savings → the goal → pencil → Delete goal), ' +
  'deleting a pension entry (Investments → Pension → History), setting up or removing the pension fund, settings (budget day, default account, profile, appearance, notifications, app lock, getquin link: Profile), ' +
  'and Delete all data (Profile → Delete all data). ' +
  'If something isn\'t visible (getquin not linked or unreachable, no pension set up), say so. Never offer a goal, category, account or transaction as a stand-in for something else.'

const TX_FIELDS = 'id, type, amount_cents, date, account_id, to_account_id, category_id, note, goal_id'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const BAD_ID = "That id isn't valid."

// A helper answer: a string is a success; { error } is a refusal Claude should read and relay
const fromRead = (r) => (typeof r === 'string' ? text(r) : text(r.error, true))
// confirm / cancel answer { ok, text }
const fromChange = (r) => text(r.text, !r.ok)

const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) })

// Wraps a tool body: unexpected exceptions become a readable error result
const safe = (fn) => async (args) => {
  try {
    return await fn(args ?? {})
  } catch (e) {
    return text(`Something went wrong: ${e?.message ?? e}`, true)
  }
}

const READ = { readOnlyHint: true }
const PROPOSE = { readOnlyHint: false, destructiveHint: false }

const money = z.union([z.string().max(200), z.number()]).describe('Amount in euros as text, for example "12,50" or "1.234,56"')
const day = (what) => z.string().max(200).describe(`${what} as YYYY-MM-DD (Lisbon time)`)

function buildServer(db) {
  const server = new McpServer({ name: 'LynxOS', version: '1.0.0' }, { instructions: INSTRUCTIONS })
  const ctxOf = () => loadContext(db, lisbonToday())

  const read = (name, description, shape, run) =>
    server.registerTool(name, { description, inputSchema: shape, annotations: READ }, safe(async (a) => fromRead(await run(a, await ctxOf()))))

  read('get_overview', 'Where the owner stands right now: balances, this month so far, what is left to spend, upcoming payments.', {}, (_, ctx) => getOverview(db, ctx))
  read('list_accounts', 'The owner\'s accounts (cards) with their balances.', {}, (_, ctx) => listAccounts(ctx))
  read('list_categories', 'The expense and income categories.', {}, (_, ctx) => listCategories(ctx))
  read('list_goals', 'Savings goals with progress, plus General savings.', {}, (_, ctx) => listGoals(ctx))
  read('list_recurring', 'Recurring payments and income, with next due dates.', {}, (_, ctx) => listRecurring(ctx))
  read(
    'find_transactions',
    'Search transactions. All filters are optional. Dates are YYYY-MM-DD (Lisbon). Accounts and categories by name or id. Amounts in euros as text.',
    {
      from: day('Earliest date').optional(),
      to: day('Latest date').optional(),
      types: z.array(z.enum(['expense', 'income', 'transfer', 'invest', 'divest'])).optional().describe('Only these types'),
      account: z.string().max(200).optional().describe('Account name or id'),
      category: z.string().max(200).optional().describe('Category name or id'),
      text: z.string().max(200).optional().describe('Part of the transaction name'),
      min: money.optional().describe('Smallest amount, in euros as text'),
      max: money.optional().describe('Largest amount, in euros as text'),
      limit: z.number().int().positive().max(200).optional().describe('How many to return (default 30)'),
    },
    (a, ctx) => findTransactions(db, ctx, a),
  )
  read(
    'spending_summary',
    'Total spending, income and spending by category for a period. Transfers and investing are not counted. Dates YYYY-MM-DD (Lisbon).',
    { from: day('Start'), to: day('End') },
    (a, ctx) => spendingSummary(db, ctx, a),
  )

  // A proposal result -> saved proposal text, or an error text (with choices when the name was ambiguous)
  async function proposed(p) {
    if (p.error) return text(p.choices?.length ? `${p.error}\nChoices: ${p.choices.join(', ')}` : p.error, true)
    const { id, preview } = await saveProposal(db, p)
    return text(`${preview}\n\nProposal id: ${id}\nShow this to the owner exactly as written and wait for their yes before calling confirm_change.`)
  }
  async function currentRow(id) {
    const r = await db.from('transactions').select(TX_FIELDS).eq('id', id).maybeSingle()
    if (r.error) throw new Error(r.error.message)
    return r.data
  }
  const propose = (name, description, shape, run) =>
    server.registerTool(name, { description, inputSchema: shape, annotations: PROPOSE }, safe(async (a) => proposed(await run(a, await ctxOf()))))

  const fields = {
    account: z.string().max(200).optional().describe('Account name or id'),
    category: z.string().max(200).optional().describe('Category name or id (must match expense or income)'),
    name: z.string().max(80).optional().describe('Name of the transaction, for example the shop'),
    goal: z.string().max(200).optional().describe('Savings goal name or id, only when savings money moves. "General savings" for none.'),
  }
  propose(
    'propose_add_transaction',
    'Propose a new transaction. Nothing is saved until the owner says yes and you call confirm_change. Transfers need to_account; invest/divest (money put into / taken out of investments) take no category.',
    {
      type: z.enum(['expense', 'income', 'transfer', 'invest', 'divest']),
      amount: money,
      date: day('Date').optional().describe('Date as YYYY-MM-DD (Lisbon); today if left out'),
      to_account: z.string().max(200).optional().describe('Destination account name or id (transfers only)'),
      ...fields,
    },
    (a, ctx) => proposeAdd(a, ctx),
  )
  propose(
    'propose_edit_transaction',
    'Propose changing an existing transaction (find its id with find_transactions). Only send the fields that change. Nothing is saved until the owner says yes and you call confirm_change.',
    {
      id: z.string().max(200).describe('Transaction id'),
      type: z.enum(['expense', 'income', 'transfer', 'invest', 'divest']).optional(),
      amount: money.optional(),
      date: day('Date').optional(),
      to_account: z.string().max(200).optional().describe('Destination account name or id (transfers only)'),
      ...fields,
    },
    async ({ id, ...input }, ctx) => (UUID.test(id) ? proposeEdit(input, ctx, await currentRow(id)) : { error: BAD_ID }),
  )
  propose(
    'propose_delete_transaction',
    'Propose deleting a transaction (find its id with find_transactions). Nothing is deleted until the owner says yes and you call confirm_change.',
    { id: z.string().max(200).describe('Transaction id') },
    async ({ id }, ctx) => (UUID.test(id) ? proposeDelete(ctx, await currentRow(id)) : { error: BAD_ID }),
  )
  propose(
    'propose_mark_recurring_paid',
    'Propose marking a recurring payment as paid (or recurring income as received): creates the transaction and moves the next due date. Nothing happens until the owner says yes and you call confirm_change.',
    {
      recurring: z.string().max(200).describe('Recurring payment name or id'),
      amount: money.optional().describe('Amount in euros as text; the usual amount if left out'),
      date: day('Date').optional().describe('Date as YYYY-MM-DD (Lisbon); the due date or today if left out'),
      account: z.string().max(200).optional().describe('Account name or id; the usual one if left out'),
      goal: fields.goal,
    },
    (a, ctx) => proposePayRecurring(a, ctx),
  )

  // ---------- the rest of the app: reading ----------
  read('get_net_worth', 'Net worth: accounts, savings, investments (getquin + broker cash) and pension, with the change over the last 12 months or all time. Says so when getquin is not linked or unreachable.', {
    range: z.enum(['12m', 'all']).optional().describe('"12m" (default) or "all" for every month since the first transaction'),
  }, async (a, ctx) => getNetWorth(db, ctx, { range: a.range ?? '12m' }))
  read('get_portfolio', 'The getquin portfolio: value, gain, change over time, positions, today\'s moves, allocation and what was put in. Says so when getquin is not linked or unreachable.', {}, (_, ctx) => getPortfolio(db, ctx))
  read('get_broker_cash', 'Cash held at brokers (added by hand in the app), in euros and dollars.', {}, (_, ctx) => getBrokerCash(db, ctx))
  read('get_pension', 'The pension: latest value, what was put in, growth, and the monthly history.', {}, (_, ctx) => getPension(db, ctx))
  read('get_goal', 'One savings goal (or "General savings") with its money, target, pace and history of moves.', { goal: z.string().max(200).describe('Goal name or id, or "General savings"') }, (a, ctx) => getGoal(ctx, a.goal))
  read(
    'get_analytics',
    'The Analytics pages as text. Topics: overview (verdict and worth noticing), spending, categories, saving, income, recurring, trends.',
    {
      topic: z.enum(ANALYTICS_TOPICS).describe('Which Analytics page'),
      period: z.string().max(200).optional().describe('A month like 2026-12 or a year like 2026; this month if left out'),
    },
    (a, ctx) => getAnalytics(db, ctx, { topic: a.topic, period: a.period }),
  )

  // ---------- the rest of the app: proposing changes ----------
  const NO_ACCOUNT = (what) => `${what} is done in the app only: Profile → Accounts & cards → the account → ${what === 'Deleting an account' ? 'Delete' : what === 'Archiving an account' ? 'Archive' : 'open the account and change its type'}.`
  const refuse = (m) => ({ error: m })
  const area = (kind, input, ctx, extras) => proposeIn(kind, input, ctx, extras)

  propose(
    'propose_goal_change',
    'Propose a change to a savings goal. Actions: create (name, target, optional icon, deadline, start_with from General savings), edit (goal, then name / icon / target / deadline, deadline null removes it), add_money (goal, amount, from = a card or another goal, General savings included), take_out (goal, amount, to = a card or another goal), move (from goal, to goal, amount; no real money moves). App only: deleting a goal (Savings → the goal → pencil → Delete goal).',
    {
      action: z.string().max(200).describe('create | edit | add_money | take_out | move'),
      goal: z.string().max(200).optional().describe('Goal name or id ("General savings" for the built-in one)'),
      name: z.string().max(80).optional(),
      icon: z.string().max(16).optional().describe('One emoji'),
      target: money.optional(),
      deadline: z.string().max(200).nullable().optional().describe('YYYY-MM-DD, or null to remove'),
      start_with: money.optional().describe('create only: money to start with, from General savings'),
      amount: money.optional(),
      from: z.string().max(200).optional().describe('Card or goal name the money comes from'),
      to: z.string().max(200).optional().describe('Card or goal name the money goes to'),
    },
    (a, ctx) =>
      /^(delete|remove)/i.test(a.action ?? '')
        ? refuse('Deleting a goal is done in the app only: Savings → the goal → pencil → Delete goal.')
        : area('goal', a, ctx),
  )
  propose(
    'propose_recurring_change',
    'Propose a change to a recurring payment or income. Actions: create (type expense|income, name, amount, frequency weekly|monthly|yearly, next_due, account, category, optional icon), edit (recurring, then the fields that change), pause, resume, delete. To record a payment use propose_mark_recurring_paid.',
    {
      action: z.enum(['create', 'edit', 'pause', 'resume', 'delete']),
      recurring: z.string().max(200).optional().describe('Recurring payment name or id'),
      type: z.enum(['expense', 'income']).optional(),
      name: z.string().max(80).optional(),
      icon: z.string().max(16).optional(),
      amount: money.optional(),
      frequency: z.enum(['weekly', 'monthly', 'yearly']).optional(),
      next_due: day('Next due date').optional(),
      account: z.string().max(200).optional().describe('Account name or id'),
      category: z.string().max(200).optional().describe('Category name or id'),
    },
    (a, ctx) => area('recurring', a, ctx),
  )
  propose(
    'propose_pension_update',
    'Propose this month\'s pension numbers. Actions: add (date optional, value, you_put_in and company_put_in since the last entry, units bought since the last entry) or edit (month YYYY-MM, then the fields that change). One entry per month. App only: deleting an entry (Investments → Pension → History) and setting up or removing the pension fund (Investments → Pension).',
    {
      action: z.string().max(200).describe('add | edit'),
      date: day('Date').optional().describe('add only; today if left out'),
      month: z.string().max(200).optional().describe('edit only: YYYY-MM'),
      value: money.optional().describe('Pension value in euros'),
      you_put_in: money.optional().describe('Your money added since the previous entry'),
      company_put_in: money.optional().describe('The employer\'s money added since the previous entry'),
      units: z.union([z.string().max(200), z.number()]).optional().describe('Units bought since the last entry (0 if none). Units held = all entries added up.'),
    },
    async (a, ctx) => {
      if (!['add', 'edit'].includes(a.action)) {
        return refuse('Deleting a pension entry is done in the app only (Investments → Pension → History); setting up or removing the pension fund too (Investments → Pension). Here: add or edit an update.')
      }
      return area('pension', a, ctx, await loadExtras(db, ctx, { portfolio: false }))
    },
  )
  propose(
    'propose_broker_cash_change',
    'Propose a change to cash held at a broker. Actions: add (currency EUR|USD, amount, optional name), edit (entry, then amount / currency / name), remove (entry). Find entries with get_broker_cash.',
    {
      action: z.enum(['add', 'edit', 'remove']),
      entry: z.string().max(200).optional().describe('Entry id or name'),
      currency: z.string().max(200).optional().describe('EUR or USD'),
      amount: money.optional(),
      name: z.string().max(80).optional(),
    },
    async (a, ctx) => area('broker_cash', a, ctx, await loadExtras(db, ctx, { portfolio: false })),
  )
  propose(
    'propose_account_change',
    'Propose a change to an account (card). Actions: create (name, type debit|cash|savings|meal, starting_balance, optional color), edit (account, then name / color / starting_balance). App only: deleting, archiving or changing the type of an account (Profile → Accounts & cards → the account).',
    {
      action: z.string().max(200).describe('create | edit'),
      account: z.string().max(200).optional().describe('Account name or id'),
      name: z.string().max(80).optional(),
      type: z.string().max(200).optional().describe('create only: debit | cash | savings | meal'),
      color: z.string().max(200).optional(),
      starting_balance: money.optional(),
      archived: z.boolean().optional().describe('App only, refused'),
      archive: z.boolean().optional().describe('App only, refused'),
      delete: z.boolean().optional().describe('App only, refused'),
    },
    (a, ctx) => {
      if (/^delete|^remove/i.test(a.action ?? '') || a.delete) return refuse(NO_ACCOUNT('Deleting an account'))
      if (/^(un)?archive/i.test(a.action ?? '') || a.archived !== undefined || a.archive !== undefined) return refuse(NO_ACCOUNT('Archiving an account'))
      if (a.type !== undefined && a.action !== 'create') {
        // the same type as now is no change: ignore it; only a different one is app-only
        const cur = resolve(ctx.accounts, a.account, 'account').item
        if (cur?.type !== a.type) return refuse(NO_ACCOUNT("Changing an account's type"))
        a = { ...a, type: undefined }
      }
      return area('account', a, ctx)
    },
  )
  propose(
    'propose_category_change',
    'Propose a change to a category. Actions: create (name, kind expense|income, optional icon, color), edit (category, then name / icon / color), archive, unarchive, delete.',
    {
      action: z.enum(['create', 'edit', 'archive', 'unarchive', 'delete']),
      category: z.string().max(200).optional().describe('Category name or id'),
      name: z.string().max(80).optional(),
      kind: z.enum(['expense', 'income']).optional(),
      icon: z.string().max(16).optional(),
      color: z.string().max(200).optional(),
    },
    (a, ctx) => area('category', a, ctx),
  )

  server.registerTool(
    'confirm_change',
    {
      description:
        'Save a proposed change. ONLY call this after the owner explicitly said yes, in their latest message, to that exact preview. Never call it on your own, and never reuse an older yes. Each proposal works once and expires after 10 minutes.',
      inputSchema: { proposal_id: z.string().max(200).describe('The Proposal id from the preview') },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    safe(async ({ proposal_id }) => (UUID.test(proposal_id) ? fromChange(await confirmChange(db, proposal_id, lisbonToday())) : text(BAD_ID, true))),
  )
  server.registerTool(
    'cancel_change',
    {
      description: 'Drop a proposed change without saving it, for example when the owner says no.',
      inputSchema: { proposal_id: z.string().max(200).describe('The Proposal id from the preview') },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    safe(async ({ proposal_id }) => (UUID.test(proposal_id) ? fromChange(await cancelChange(db, proposal_id)) : text(BAD_ID, true))),
  )
  return server
}

// The OAuth app a key was given to (its client_id claim), or null. Only read after Supabase accepted the key.
export function clientIdOf(token) {
  try {
    const claims = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'))
    return typeof claims?.client_id === 'string' && claims.client_id ? claims.client_id : null
  } catch {
    return null
  }
}

export default async function handler(req, res) {
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host).split(',')[0].trim()
  const auth = String(req.headers.authorization ?? '')
  const token = /^bearer\s+/i.test(auth) ? auth.replace(/^bearer\s+/i, '').trim() : ''

  let user = null
  if (token) {
    const anon = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    let result
    try {
      result = await anon.auth.getUser(token)
    } catch {
      result = { error: {} }
    }
    const { data, error } = result
    if (error) {
      // only a real rejection (400/401/403, a malformed token is a bad token) means "sign in again"; anything else is the sign-in service being down
      if (![400, 401, 403].includes(error.status)) return res.status(503).json({ error: 'Sign-in service unavailable, try again' })
    } else user = data?.user ?? null
  }
  if (!user) {
    res.setHeader('WWW-Authenticate', `Bearer resource_metadata="https://${host}/.well-known/oauth-protected-resource"`)
    return res.status(401).json({ error: 'Sign in to LynxOS to use this connector.' })
  }

  // Only a key Claude got through the connector sign-in is accepted, never the app's own login (which has no
  // client_id), and only from the OAuth app the database allows (connector_client_ok, migration 026).
  if (!clientIdOf(token)) {
    res.setHeader('WWW-Authenticate', `Bearer resource_metadata="https://${host}/.well-known/oauth-protected-resource"`)
    return res.status(401).json({ error: 'Sign in to LynxOS through the connector to use it.' })
  }
  const db = userClient(token)
  const allowed = await db.rpc('connector_client_ok')
  if (allowed.error) return res.status(503).json({ error: 'LynxOS is unavailable, try again' })
  if (allowed.data !== true) return res.status(403).json({ error: 'This app is not allowed to use LynxOS.' })

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null })
  }

  const server = buildServer(db)
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  res.on('close', () => {
    transport.close()
    server.close()
  })
  try {
    await server.connect(transport)
    await transport.handleRequest(req, res, req.body)
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error.' }, id: null })
  }
}
