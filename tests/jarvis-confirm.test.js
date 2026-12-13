import { describe, it, expect, vi, beforeEach } from 'vitest'

const ctxRef = { ctx: null }
vi.mock('../api/_jarvis/db.js', () => ({ loadContext: async () => ctxRef.ctx }))

import { saveProposal, confirmChange, cancelChange } from '../api/_jarvis/confirm.js'

// A tiny stand-in for the supabase-js chain: records every call, no network.
function fakeDb(tables, opts = {}) {
  const calls = []
  const db = {
    calls,
    tables,
    from(table) {
      const st = { table, op: 'select', filters: [], values: null, returning: false }
      const run = () => {
        calls.push({ table, op: st.op, values: st.values, filters: st.filters.map((f) => f.join(' ')) })
        const failKey = `${table}.${st.op}`
        if (opts.fail?.[failKey]) return { data: null, error: { message: opts.fail[failKey] } }
        const rows = (tables[table] ??= [])
        const match = (r) =>
          st.filters.every(([k, col, v]) => (k === 'eq' ? r[col] === v : k === 'gt' ? r[col] > v : k === 'lt' ? r[col] < v : k === 'is' ? (r[col] ?? null) === v : true))
        if (st.op === 'insert') {
          if (table === 'pending_changes' && st.values.payload == null) return { data: null, error: { message: 'null value in column payload' } }
          if (st.values.id && rows.some((r) => r.id === st.values.id)) return { data: null, error: { code: '23505', message: 'duplicate key' } }
          const row = { id: `new-${rows.length}`, ...st.values }
          rows.push(row)
          return { data: [row], error: null }
        }
        if (st.op === 'update') {
          if (opts.failClaim && table === 'pending_changes' && st.values.status === 'done') return { data: [], error: null }
          const hit = opts.zeroRows && table === 'transactions' ? [] : rows.filter(match)
          hit.forEach((r) => Object.assign(r, st.values))
          return { data: st.returning ? hit : null, error: null }
        }
        if (st.op === 'delete') {
          if (opts.zeroRows && table === 'transactions') return { data: [], error: null }
          const gone = rows.filter(match)
          tables[table] = rows.filter((r) => !match(r))
          return { data: gone, error: null }
        }
        return { data: rows.filter(match), error: null }
      }
      const b = {
        select() { if (st.op !== 'select') st.returning = true; return b },
        insert(v) { st.op = 'insert'; st.values = v; return b },
        update(v) { st.op = 'update'; st.values = v; return b },
        delete() { st.op = 'delete'; return b },
        eq(c, v) { st.filters.push(['eq', c, v]); return b },
        gt(c, v) { st.filters.push(['gt', c, v]); return b },
        is(c, v) { st.filters.push(['is', c, v]); return b },
        lt(c, v) { st.filters.push(['lt', c, v]); return b },
        single() { const r = run(); return Promise.resolve(r.error ? r : { data: r.data[0] ?? null, error: r.data[0] ? null : { message: 'no row' } }) },
        maybeSingle() { const r = run(); return Promise.resolve(r.error ? r : { data: r.data[0] ?? null, error: null }) },
        then(res, rej) { return Promise.resolve(run()).then(res, rej) },
      }
      return b
    },
    rpc(name, args) {
      calls.push({ rpc: name, args })
      return Promise.resolve(opts.fail?.rpc ? { data: null, error: { message: opts.fail.rpc } } : { data: null, error: null })
    },
  }
  return db
}

const acc = (o) => ({ id: 'a1', name: 'Revolut', type: 'debit', archived: false, balance_cents: 34000, starting_balance_cents: 0, ...o })
const mkCtx = () => ({
  today: '2026-12-13',
  accounts: [acc({})],
  categories: [{ id: 'c1', name: 'Groceries', kind: 'expense', archived: false }],
  allCategories: [{ id: 'c1', name: 'Groceries', kind: 'expense', archived: false }],
  goalsState: { accounts: [acc({})], transactions: [], moves: [], goals: [] },
  recurring: [],
  defaultAccountId: 'a1',
  nameHistory: new Map(),
})
const future = () => new Date(Date.now() + 600000).toISOString()
const past = () => new Date(Date.now() - 1000).toISOString()
const row = { type: 'expense', amount_cents: 1200, date: '2026-12-13', account_id: 'a1', to_account_id: null, category_id: 'c1', note: 'Pingo Doce', goal_id: null }
const pending = (o) => ({ id: 'p1', kind: 'add', target_id: null, payload: row, snapshot: null, preview: 'x', status: 'pending', expires_at: future(), ...o })

beforeEach(() => { ctxRef.ctx = mkCtx() })

describe('confirmChange', () => {
  it('saves an add once; a second confirm says already saved and inserts nothing', async () => {
    const db = fakeDb({ pending_changes: [pending({})], transactions: [] })
    const r1 = await confirmChange(db, 'p1', '2026-12-13')
    expect(r1.ok).toBe(true)
    const first = r1.text
    expect(first).toMatch(/^Saved\./)
    expect(first).toContain('Revolut')
    expect(db.calls.filter((c) => c.table === 'transactions' && c.op === 'insert')).toHaveLength(1)
    const r2 = await confirmChange(db, 'p1', '2026-12-13')
    expect(r2.ok).toBe(false)
    const second = r2.text
    expect(second).toBe('Already saved.')
    expect(db.calls.filter((c) => c.table === 'transactions' && c.op === 'insert')).toHaveLength(1)
  })

  it('a retried add whose transaction already exists says Saved without inserting or cancelling', async () => {
    const db = fakeDb({ pending_changes: [pending({})], transactions: [{ id: 'p1', ...row }] })
    expect(await confirmChange(db, 'p1', '2026-12-13')).toEqual({ ok: true, text: 'Saved.' })
    expect(db.calls.some((c) => c.table === 'transactions' && c.op === 'insert')).toBe(false)
    expect(db.tables.pending_changes[0].status).toBe('done')
  })

  it('refuses an expired proposal', async () => {
    const db = fakeDb({ pending_changes: [pending({ expires_at: past() })], transactions: [] })
    expect(await confirmChange(db, 'p1', '2026-12-13')).toEqual({ ok: false, text: 'That proposal expired; ask again.' })
    expect(db.calls.some((c) => c.op === 'insert' && c.table === 'transactions')).toBe(false)
  })

  it('answers for missing and cancelled proposals', async () => {
    const db = fakeDb({ pending_changes: [pending({ id: 'p2', status: 'cancelled' })], transactions: [] })
    expect((await confirmChange(db, 'nope', '2026-12-13')).text).toBe('No such proposal.')
    expect((await confirmChange(db, 'p2', '2026-12-13')).text).toBe('That proposal was cancelled.')
  })

  it('cancels an edit whose row changed since the proposal', async () => {
    const current = { id: 't1', ...row }
    const db = fakeDb({
      pending_changes: [pending({ kind: 'edit', target_id: 't1', payload: { ...row, amount_cents: 2000 }, snapshot: current })],
      transactions: [{ ...current, amount_cents: 1500 }],
    })
    expect(await confirmChange(db, 'p1', '2026-12-13')).toEqual({ ok: false, text: 'That transaction changed in the app since; nothing was saved.' })
    expect(db.calls.some((c) => c.table === 'transactions' && c.op === 'update')).toBe(false)
    expect(db.tables.pending_changes[0].status).toBe('cancelled')
  })

  it('applies an edit when nothing changed (null equals undefined)', async () => {
    const current = { id: 't1', ...row, goal_id: undefined }
    const db = fakeDb({
      pending_changes: [pending({ kind: 'edit', target_id: 't1', payload: { ...row, amount_cents: 2000 }, snapshot: current })],
      transactions: [{ ...current, goal_id: null }],
    })
    expect(await confirmChange(db, 'p1', '2026-12-13')).toMatchObject({ ok: true, text: expect.stringMatching(/^Saved\./) })
    expect(db.tables.transactions[0].amount_cents).toBe(2000)
  })

  it('deletes by id and cancels a delete of a vanished row', async () => {
    const current = { id: 't1', ...row }
    const db = fakeDb({ pending_changes: [pending({ kind: 'delete', target_id: 't1', payload: null, snapshot: current })], transactions: [current] })
    expect(await confirmChange(db, 'p1', '2026-12-13')).toMatchObject({ ok: true, text: expect.stringMatching(/^Saved\./) })
    expect(db.tables.transactions).toHaveLength(0)
    const db2 = fakeDb({ pending_changes: [pending({ kind: 'delete', target_id: 't1', payload: null, snapshot: current })], transactions: [] })
    expect((await confirmChange(db2, 'p1', '2026-12-13')).text).toMatch(/changed in the app/)
  })

  it('0 rows affected on update or delete cancels instead of saying Saved', async () => {
    const current = { id: 't1', ...row }
    // row exists and matches the snapshot at the read, but the guarded write finds nothing
    for (const kind of ['edit', 'delete']) {
      const db = fakeDb(
        { pending_changes: [pending({ kind, target_id: 't1', payload: kind === 'edit' ? { ...row, amount_cents: 2000 } : null, snapshot: current })], transactions: [current] },
        { zeroRows: true },
      )
      const msg = (await confirmChange(db, 'p1', '2026-12-13')).text
      expect(msg).toBe('That transaction changed in the app since; nothing was saved.')
      expect(db.tables.pending_changes[0].status).toBe('cancelled')
    }
  })

  it('an add is saved with the proposal id; a duplicate-key retry counts as saved', async () => {
    const db = fakeDb({ pending_changes: [pending({})], transactions: [{ id: 'p1', ...row }] })
    expect(await confirmChange(db, 'p1', '2026-12-13')).toMatchObject({ ok: true, text: expect.stringMatching(/^Saved\./) })
    expect(db.tables.transactions).toHaveLength(1)
    const db2 = fakeDb({ pending_changes: [pending({})], transactions: [] })
    expect((await confirmChange(db2, 'p1', '2026-12-13')).ok).toBe(true)
    expect(db2.tables.transactions[0].id).toBe('p1')
  })

  it('a pending, unexpired proposal that cannot be claimed is still being saved', async () => {
    const db = fakeDb({ pending_changes: [pending({})] }, { failClaim: true })
    expect((await confirmChange(db, 'p1', '2026-12-13')).text).toBe('That proposal is still being saved; try again in a moment.')
  })

  it('puts the proposal back to pending when the save fails', async () => {
    const db = fakeDb({ pending_changes: [pending({})], transactions: [] }, { fail: { 'transactions.insert': 'boom' } })
    expect(await confirmChange(db, 'p1', '2026-12-13')).toEqual({ ok: false, text: "Couldn't save: boom" })
    expect(db.tables.pending_changes[0].status).toBe('pending')
  })

  it('cancels when the rules now refuse it', async () => {
    ctxRef.ctx.accounts[0].balance_cents = 500
    const db = fakeDb({ pending_changes: [pending({})], transactions: [] })
    const msg = (await confirmChange(db, 'p1', '2026-12-13')).text
    expect(msg).not.toMatch(/^Saved/)
    expect(db.tables.pending_changes[0].status).toBe('cancelled')
    expect(db.calls.some((c) => c.op === 'insert' && c.table === 'transactions')).toBe(false)
  })

  describe('pay_recurring', () => {
    const entry = { id: 'r1', name: 'Netflix', type: 'expense', amount_cents: 1299, frequency: 'monthly', start_date: '2026-11-15', next_due: '2026-12-15', account_id: 'a1', category_id: 'c1', active: true }
    const payload = { recurring_id: 'r1', amount_cents: 1299, account_id: 'a1', date: '2026-12-13', goal_id: null }
    it('calls the rpc with the due date and the next one', async () => {
      ctxRef.ctx.recurring = [entry]
      const db = fakeDb({ pending_changes: [pending({ kind: 'pay_recurring', target_id: 'r1', payload, snapshot: entry })] })
      expect(await confirmChange(db, 'p1', '2026-12-13')).toMatchObject({ ok: true, text: expect.stringMatching(/^Saved\./) })
      expect(db.calls.find((c) => c.rpc).args).toEqual({
        p_payment_id: 'r1', p_due: '2026-12-15', p_amount_cents: 1299, p_account_id: 'a1', p_date: '2026-12-13', p_next_due: '2027-01-15', p_goal_id: null,
      })
    })
    it('cancels when the entry moved on or is paused', async () => {
      ctxRef.ctx.recurring = [{ ...entry, next_due: '2027-01-15' }]
      const db = fakeDb({ pending_changes: [pending({ kind: 'pay_recurring', target_id: 'r1', payload, snapshot: entry })] })
      expect((await confirmChange(db, 'p1', '2026-12-13')).text).toBe('That recurring entry changed since; nothing was saved.')
      expect(db.calls.some((c) => c.rpc)).toBe(false)
      expect(db.tables.pending_changes[0].status).toBe('cancelled')
    })
  })
})

describe('saveProposal / cancelChange', () => {
  it('stores a delete proposal (null payload becomes {})', async () => {
    const db = fakeDb({ pending_changes: [] })
    const r = await saveProposal(db, { kind: 'delete', target_id: 't1', payload: null, snapshot: { id: 't1' }, preview: 'Delete' })
    expect(r.id).toBeTruthy()
    expect(db.tables.pending_changes[0].payload).toEqual({})
  })
  it('purges old rows and inserts the proposal', async () => {
    const db = fakeDb({ pending_changes: [] })
    const r = await saveProposal(db, { kind: 'add', target_id: null, payload: row, snapshot: null, preview: 'Add expense' })
    expect(r.preview).toBe('Add expense')
    expect(r.id).toBeTruthy()
    expect(db.calls[0]).toMatchObject({ table: 'pending_changes', op: 'delete' })
    expect(db.calls[1]).toMatchObject({ table: 'pending_changes', op: 'insert' })
  })
  it('cancels a pending one only', async () => {
    const db = fakeDb({ pending_changes: [pending({}), pending({ id: 'p2', status: 'done' })] })
    expect(await cancelChange(db, 'p1')).toEqual({ ok: true, text: 'Cancelled. Nothing was saved.' })
    expect(db.tables.pending_changes[0].status).toBe('cancelled')
    expect(await cancelChange(db, 'p2')).toEqual({ ok: false, text: 'Already saved.' })
    expect((await cancelChange(db, 'zz')).text).toBe('No such proposal.')
  })
})
