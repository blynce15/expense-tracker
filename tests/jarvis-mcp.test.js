import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import http from 'node:http'

const getUser = vi.fn(async (token) =>
  token === 'good' ? { data: { user: { id: 'u1' } }, error: null } : { data: { user: null }, error: { message: 'bad' } },
)
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser } }) }))
vi.mock('../api/_jarvis/db.js', () => ({ userClient: () => ({}), loadContext: async () => ({}) }))

process.env.VITE_SUPABASE_URL = 'https://example.supabase.co'
process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'pk'

const EXPECTED = [
  'get_overview', 'list_accounts', 'list_categories', 'list_goals', 'list_recurring', 'find_transactions', 'spending_summary',
  'propose_add_transaction', 'propose_edit_transaction', 'propose_delete_transaction', 'propose_mark_recurring_paid',
  'confirm_change', 'cancel_change',
]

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

  it('answers GET with 405', async () => {
    const res = await fetch(base, { headers: { authorization: 'Bearer good' } })
    expect(res.status).toBe(405)
  })

  it('lists the 13 tools for a signed-in user', async () => {
    const res = await post({ authorization: 'Bearer good' }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(res.status).toBe(200)
    const { result } = await res.json()
    expect(result.tools.map((t) => t.name).sort()).toEqual([...EXPECTED].sort())
    const by = Object.fromEntries(result.tools.map((t) => [t.name, t]))
    expect(by.confirm_change.annotations.destructiveHint).toBe(true)
    expect(by.get_overview.annotations.readOnlyHint).toBe(true)
    expect(by.propose_add_transaction.annotations.readOnlyHint).toBe(false)
    expect(by.propose_add_transaction.annotations.destructiveHint).toBe(false)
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
