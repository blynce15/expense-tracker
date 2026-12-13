// Jarvis: LynxOS as a remote MCP server for Claude. Signed in with Supabase OAuth (the access token is the
// owner's normal Supabase login token, so every query runs under row level security).
// Reading is free; every change is a proposal the owner must say yes to, then confirm_change saves it.
//
// Needs these Vercel settings: VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY (no secret key here).

import { createClient } from '@supabase/supabase-js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { userClient, loadContext } from './_jarvis/db.js'
import { lisbonToday } from './_jarvis/today.js'
import {
  getOverview, listAccounts, listCategories, listGoals, listRecurring, findTransactions, spendingSummary,
} from './_jarvis/read.js'
import { proposeAdd, proposeEdit, proposeDelete, proposePayRecurring } from './_jarvis/propose.js'
import { saveProposal, confirmChange, cancelChange } from './_jarvis/confirm.js'

const INSTRUCTIONS =
  'LynxOS is the owner\'s personal expense tracker (euros only). Read tools show accounts, categories, savings goals, ' +
  'recurring payments, transactions and summaries. To change anything, call a propose_* tool, show its preview to the owner exactly ' +
  'as written, wait for their explicit yes, and only then call confirm_change with the proposal id. Never confirm on your own.'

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

const money = z.union([z.string(), z.number()]).describe('Amount in euros as text, for example "12,50" or "1.234,56"')
const day = (what) => z.string().describe(`${what} as YYYY-MM-DD (Lisbon time)`)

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
      account: z.string().optional().describe('Account name or id'),
      category: z.string().optional().describe('Category name or id'),
      text: z.string().optional().describe('Part of the transaction name'),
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
    account: z.string().optional().describe('Account name or id'),
    category: z.string().optional().describe('Category name or id (must match expense or income)'),
    name: z.string().optional().describe('Name of the transaction, for example the shop'),
    goal: z.string().optional().describe('Savings goal name or id, only when savings money moves. "General savings" for none.'),
  }
  propose(
    'propose_add_transaction',
    'Propose a new transaction. Nothing is saved until the owner says yes and you call confirm_change. Transfers need to_account; invest/divest (money put into / taken out of investments) take no category.',
    {
      type: z.enum(['expense', 'income', 'transfer', 'invest', 'divest']),
      amount: money,
      date: day('Date').optional().describe('Date as YYYY-MM-DD (Lisbon); today if left out'),
      to_account: z.string().optional().describe('Destination account name or id (transfers only)'),
      ...fields,
    },
    (a, ctx) => proposeAdd(a, ctx),
  )
  propose(
    'propose_edit_transaction',
    'Propose changing an existing transaction (find its id with find_transactions). Only send the fields that change. Nothing is saved until the owner says yes and you call confirm_change.',
    {
      id: z.string().describe('Transaction id'),
      type: z.enum(['expense', 'income', 'transfer', 'invest', 'divest']).optional(),
      amount: money.optional(),
      date: day('Date').optional(),
      to_account: z.string().optional().describe('Destination account name or id (transfers only)'),
      ...fields,
    },
    async ({ id, ...input }, ctx) => (UUID.test(id) ? proposeEdit(input, ctx, await currentRow(id)) : { error: BAD_ID }),
  )
  propose(
    'propose_delete_transaction',
    'Propose deleting a transaction (find its id with find_transactions). Nothing is deleted until the owner says yes and you call confirm_change.',
    { id: z.string().describe('Transaction id') },
    async ({ id }, ctx) => (UUID.test(id) ? proposeDelete(ctx, await currentRow(id)) : { error: BAD_ID }),
  )
  propose(
    'propose_mark_recurring_paid',
    'Propose marking a recurring payment as paid (or recurring income as received): creates the transaction and moves the next due date. Nothing happens until the owner says yes and you call confirm_change.',
    {
      recurring: z.string().describe('Recurring payment name or id'),
      amount: money.optional().describe('Amount in euros as text; the usual amount if left out'),
      date: day('Date').optional().describe('Date as YYYY-MM-DD (Lisbon); the due date or today if left out'),
      account: z.string().optional().describe('Account name or id; the usual one if left out'),
      goal: fields.goal,
    },
    (a, ctx) => proposePayRecurring(a, ctx),
  )

  server.registerTool(
    'confirm_change',
    {
      description:
        'Save a proposed change. ONLY call this after the owner explicitly said yes, in their latest message, to that exact preview. Never call it on your own, and never reuse an older yes. Each proposal works once and expires after 10 minutes.',
      inputSchema: { proposal_id: z.string().describe('The Proposal id from the preview') },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    safe(async ({ proposal_id }) => (UUID.test(proposal_id) ? fromChange(await confirmChange(db, proposal_id, lisbonToday())) : text(BAD_ID, true))),
  )
  server.registerTool(
    'cancel_change',
    {
      description: 'Drop a proposed change without saving it, for example when the owner says no.',
      inputSchema: { proposal_id: z.string().describe('The Proposal id from the preview') },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    safe(async ({ proposal_id }) => (UUID.test(proposal_id) ? fromChange(await cancelChange(db, proposal_id)) : text(BAD_ID, true))),
  )
  return server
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

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null })
  }

  const server = buildServer(userClient(token))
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
