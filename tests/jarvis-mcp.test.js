import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import http from 'node:http'

// Keys as Supabase gives them: the connector's carry the OAuth app's client_id, the app's own login has none
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
const GOOD = jwt({ sub: 'u1', client_id: 'claude' })
const APP_LOGIN = jwt({ sub: 'u1' })
const OTHER_APP = jwt({ sub: 'u1', client_id: 'someone-else' })
const VALID = new Set([GOOD, APP_LOGIN, OTHER_APP])
const getUser = vi.fn(async (token) => {
  if (VALID.has(token)) return { data: { user: { id: 'u1' } }, error: null }
  if (token === 'malformed') return { data: { user: null }, error: { message: 'bad jwt', status: 400 } }
  if (token === 'down') return { data: { user: null }, error: { message: 'fetch failed' } }
  return token === 'good' ? { data: { user: { id: 'u1' } }, error: null } : { data: { user: null }, error: { message: 'bad', status: 401 } }
})
// A chainable fake database: every step returns the chain; the end of a chain resolves to `answer`
const dbState = { claimed: [], row: null }
const chain = (token) => {
  const c = {}
  // connector_client_ok (migration 026): only the 'claude' client is allowed
  c.rpc = async () => ({ data: token === GOOD, error: null })
  for (const m of ['from', 'update', 'eq', 'gt', 'select', 'delete', 'lt']) c[m] = () => c
  c.maybeSingle = async () => ({ data: dbState.row, error: null })
  c.then = (ok) => ok({ data: dbState.claimed, error: null })
  return c
}
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser } }) }))
vi.mock('../api/_jarvis/db.js', () => ({ userClient: (token) => chain(token), loadContext: async () => ({ accounts: [{ id: 'a1', name: 'Main', type: 'debit', archived: false, balance_cents: 1000, starting_balance_cents: 0 }], recurring: [], goalsState: { goals: [{ id: 'g1', name: 'Holiday' }], accounts: [], transactions: [], moves: [] } }) }))

process.env.VITE_SUPABASE_URL = 'https://example.supabase.co'
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'pk'

const EXPECTED = [
  'get_overview', 'list_accounts', 'list_categories', 'list_goals', 'list_recurring', 'find_transactions', 'spending_summary',
  'propose_add_transaction', 'propose_edit_transaction', 'propose_delete_transaction', 'propose_mark_recurring_paid',
  'confirm_change', 'cancel_change',
  'get_net_worth', 'get_portfolio', 'get_broker_cash', 'get_pension', 'get_goal', 'get_analytics',
  'propose_goal_change', 'propose_recurring_change', 'propose_pension_update', 'propose_broker_cash_change',
  'propose_account_change', 'propose_category_change',
]
const NEW_READ = ['get_net_worth', 'get_portfolio', 'get_broker_cash', 'get_pension', 'get_goal', 'get_analytics']
const NEW_PROPOSE = ['propose_goal_change', 'propose_recurring_change', 'propose_pension_update', 'propose_broker_cash_change', 'propose_account_change', 'propose_category_change']

let server, base
async function serve(handlerPath) {
  const handler = (await import(handlerPath)).default
  return http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      req.body = raw ? JSON.parse(raw) : undefined
      // Vercel adds these helpers to the response
      res.status = (c) => ((res.statusCode = c), res)
      res.json = (o) => (res.setHeader('content-type', 'application/json'), res.end(JSON.stringify(o)))
      handler(req, res)
    })
  })
}
async function listen(s) {
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${s.address().port}`
}

describe('api/mcp', () => {
  let mcp
  beforeAll(async () => {
    mcp = await serve('../api/mcp.js')
    base = await listen(mcp)
  })
  afterAll(() => mcp.close())

  const post = (headers, body) =>
    fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) })

  it('refuses without a token and says where to sign in', async () => {
    const res = await post({ 'x-forwarded-host': 'app.example.com' }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(res.status).toBe(401)
    expect(res.headers.get('www-authenticate')).toBe(
      'Bearer resource_metadata="https://app.example.com/.well-known/oauth-protected-resource"',
    )
  })

  it('refuses a bad token', async () => {
    const res = await post({ authorization: 'Bearer nope' }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(res.status).toBe(401)
  })

  it("refuses the app's own login (no client_id): only a connector key works", async () => {
    const res = await post({ authorization: `Bearer ${APP_LOGIN}` }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(res.status).toBe(401)
  })

  it('refuses a key from any OAuth app other than the allowed one', async () => {
    const res = await post({ authorization: `Bearer ${OTHER_APP}` }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(res.status).toBe(403)
  })

  it('treats a malformed token (status 400) as a bad token', async () => {
    const res = await post({ authorization: 'Bearer malformed' }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(res.status).toBe(401)
  })

  it('answers 503 when the sign-in service is unreachable (not 401)', async () => {
    const res = await post({ authorization: 'Bearer down' }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(res.status).toBe(503)
  })

  it('accepts a lower-case bearer scheme', async () => {
    const res = await post({ authorization: `bearer ${GOOD}` }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(res.status).toBe(200)
  })

  const call = async (name, args) => {
    const res = await post({ authorization: `Bearer ${GOOD}` }, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    return (await res.json()).result
  }
  const ID = '11111111-1111-4111-8111-111111111111'

  it('confirm_change refusals come back as errors', async () => {
    dbState.claimed = []
    dbState.row = null
    const r = await call('confirm_change', { proposal_id: ID })
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toBe('No such proposal.')
  })

  it('cancel_change success is not an error', async () => {
    dbState.claimed = [{ id: ID }]
    const r = await call('cancel_change', { proposal_id: ID })
    expect(r.isError).toBeFalsy()
    expect(r.content[0].text).toMatch(/^Cancelled/)
  })

  it('a malformed id is refused before any query', async () => {
    const r = await call('confirm_change', { proposal_id: 'not-a-uuid' })
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toBe("That id isn't valid.")
    const d = await call('propose_delete_transaction', { id: 'x' })
    expect(d.isError).toBe(true)
  })

  it('read-tool validation failures come back as errors', async () => {
    const r = await call('spending_summary', { from: 'nope', to: '2026-12-01' })
    expect(r.isError).toBe(true)
  })

  it('answers GET with 405', async () => {
    const res = await fetch(base, { headers: { authorization: `Bearer ${GOOD}` } })
    expect(res.status).toBe(405)
  })

  it('lists the 25 tools for a signed-in user', async () => {
    const res = await post({ authorization: `Bearer ${GOOD}` }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(res.status).toBe(200)
    const { result } = await res.json()
    expect(result.tools.map((t) => t.name).sort()).toEqual([...EXPECTED].sort())
    const by = Object.fromEntries(result.tools.map((t) => [t.name, t]))
    expect(by.confirm_change.annotations.destructiveHint).toBe(true)
    expect(by.get_overview.annotations.readOnlyHint).toBe(true)
    expect(by.propose_add_transaction.annotations.readOnlyHint).toBe(false)
    expect(by.propose_add_transaction.annotations.destructiveHint).toBe(false)
    expect(result.tools).toHaveLength(25)
    for (const n of NEW_READ) expect(by[n].annotations.readOnlyHint).toBe(true)
    for (const n of NEW_PROPOSE) {
      expect(by[n].annotations.readOnlyHint).toBe(false)
      expect(by[n].annotations.destructiveHint).toBe(false)
    }
  })

  it('an unknown goal comes back as an error with choices', async () => {
    const r = await call('propose_goal_change', { action: 'edit', goal: 'Nope', name: 'x' })
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toContain('Choices:')
  })

  it('refuses app-only account changes and names the screen', async () => {
    for (const extra of [{ type: 'savings' }, { archived: true }, { archive: true }, { delete: true }]) {
      const r = await call('propose_account_change', { action: 'edit', account: 'Main', ...extra })
      expect(r.isError).toBe(true)
      expect(r.content[0].text).toContain('Profile → Accounts & cards')
    }
    const del = await call('propose_account_change', { action: 'delete', account: 'Main' })
    expect(del.isError).toBe(true)
  })

  it('an unchanged account type is ignored; a different one is still app only', async () => {
    const same = await call('propose_account_change', { action: 'edit', account: 'Main', type: 'debit', name: 'Main 2' })
    expect(same.content[0].text).not.toContain('Profile → Accounts')
    // it got past the app-only check (the fake database here can't save the proposal)
    const other = await call('propose_account_change', { action: 'edit', account: 'Main', type: 'cash', name: 'Main 2' })
    expect(other.isError).toBe(true)
    expect(other.content[0].text).toContain('Profile → Accounts & cards')
  })

  it('an over-long name or icon is refused', async () => {
    const long = await call('propose_category_change', { action: 'create', name: 'x'.repeat(81), kind: 'expense' })
    expect(long.isError).toBe(true)
    const icon = await call('propose_category_change', { action: 'create', name: 'Ok', kind: 'expense', icon: '🙂'.repeat(20) })
    expect(icon.isError).toBe(true)
  })

  it('runs in Lisbon time', async () => {
    expect(process.env.TZ).toBe('Europe/Lisbon')
  })
})

describe('api/oauth-resource', () => {
  it('describes the protected resource', async () => {
    const s = await serve('../api/oauth-resource.js')
    const url = await listen(s)
    const res = await fetch(url, { headers: { 'x-forwarded-host': 'app.example.com' } })
    expect(await res.json()).toEqual({
      resource: 'https://app.example.com/api/mcp',
      authorization_servers: ['https://example.supabase.co/auth/v1'],
      bearer_methods_supported: ['header'],
      resource_name: 'LynxOS',
    })
    s.close()
  })
})
