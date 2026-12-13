import { describe, it, expect, vi, beforeEach } from 'vitest'

const ctxRef = { ctx: null }
vi.mock('../api/_jarvis/db.js', () => ({ loadContext: async () => ctxRef.ctx }))
vi.mock('../api/_jarvis/extras.js', () => ({ loadExtras: async () => ({}) }))

import { confirmChange } from '../api/_jarvis/confirm.js'
import { AREAS, proposeIn } from '../api/_jarvis/areas/index.js'

const TODAY = '2026-12-13'
const NETFLIX = { id: 'r1', type: 'expense', name: 'Netflix', icon: '🎬', amount_cents: 1299, frequency: 'monthly', next_due: '2026-12-20', start_date: '2026-12-20', account_id: 'rev', category_id: 'c-ent', active: true }
const SALARY = { id: 'r2', type: 'income', name: 'Salary', icon: '💼', amount_cents: 210000, frequency: 'monthly', next_due: '2026-12-28', start_date: '2026-12-28', account_id: 'rev', category_id: 'c-sal', active: true }

function makeCtx() {
  const accounts = [
    { id: 'rev', name: 'Revolut', type: 'debit', archived: false, starting_balance_cents: 0, balance_cents: 50000 },
    { id: 'old', name: 'Old card', type: 'debit', archived: true, starting_balance_cents: 0, balance_cents: 0 },
  ]
  const allCategories = [
    { id: 'c-ent', name: 'Entertainment', icon: '🎬', kind: 'expense', archived: false },
    { id: 'c-gro', name: 'Groceries', icon: '🛒', kind: 'expense', archived: false },
    { id: 'c-old', name: 'Old stuff', icon: '📦', kind: 'expense', archived: true },
    { id: 'c-sal', name: 'Salary', icon: '💼', kind: 'income', archived: false },
  ]
  return {
    today: TODAY,
    accounts,
    categories: allCategories.filter((c) => !c.archived),
    allCategories,
    recurring: [{ ...NETFLIX }, { ...SALARY }],
    goalsState: { accounts, transactions: [], moves: [], goals: [] },
  }
}

function fakeDb(pc, tables = {}) {
  const t = { recurring_payments: [], ...tables }
  const inserts = []
  const db = {
    t,
    inserts,
    from(name) {
      const rows = name === 'pending_changes' ? pc : t[name]
      const st = { op: 'select', values: null, f: [], ret: false }
      const run = () => {
        const hit = rows.filter((r) => st.f.every(([c, v]) => r[c] === v))
        if (st.op === 'update') {
          hit.forEach((r) => Object.assign(r, st.values))
          return { data: st.ret || name !== 'pending_changes' ? hit : null, error: null }
        }
        if (st.op === 'delete') {
          hit.forEach((r) => rows.splice(rows.indexOf(r), 1))
          return { data: hit, error: null }
        }
        if (st.op === 'insert') {
          if (st.values.id && rows.some((r) => r.id === st.values.id)) return { data: null, error: { code: '23505', message: 'duplicate' } }
          rows.push({ ...st.values })
          inserts.push([name, st.values])
          return { data: null, error: null }
        }
        return { data: hit, error: null }
      }
      const b = {
        select() { if (st.op !== 'select') st.ret = true; return b },
        update(v) { st.op = 'update'; st.values = v; return b },
        insert(v) { st.op = 'insert'; st.values = v; return b },
        delete() { st.op = 'delete'; return b },
        eq(c, v) { st.f.push([c, v]); return b },
        gt() { return b },
        maybeSingle() { const r = run(); return Promise.resolve({ data: r.data?.[0] ?? null, error: r.error }) },
        then(res, rej) { return Promise.resolve(run()).then(res, rej) },
      }
      return b
    },
  }
  return db
}

const toPending = (id, proposal) => ({
  id, kind: proposal.kind, target_id: proposal.target_id, payload: proposal.payload, snapshot: proposal.snapshot,
  preview: proposal.preview, status: 'pending', expires_at: new Date(Date.now() + 600000).toISOString(),
})
const propose = (input, ctx = ctxRef.ctx) => proposeIn('recurring', input, ctx, {})

beforeEach(() => { ctxRef.ctx = makeCtx() })

describe('recurring dates are kept sane', () => {
  it('refuses a due date in the year 0001 or 9999', () => {
    const base = { action: 'create', type: 'expense', name: 'Spotify', amount: '9,99', frequency: 'monthly', account: 'Revolut', category: 'Entertainment' }
    for (const next_due of ['0001-01-05', '9999-12-31', '1999-12-31', '2101-01-01']) expect(propose({ ...base, next_due }).error).toMatch(/valid date/)
    expect(propose({ ...base, next_due: '2100-12-31' }).error).toBeUndefined()
  })
})

describe('recurring create', () => {
  const base = { action: 'create', type: 'expense', name: ' Spotify ', amount: '9,99', frequency: 'monthly', next_due: '2027-01-05', account: 'Revolut', category: 'Entertainment' }

  it('builds the app row: start_date = next_due, default icon, preview in plain words', () => {
    const p = propose(base)
    expect(p.error).toBeUndefined()
    expect(p.kind).toBe('recurring')
    expect(p.target_id).toBeNull()
    expect(p.snapshot).toBeNull()
    expect(p.payload.row).toEqual({
      type: 'expense', name: 'Spotify', icon: '🔁', amount_cents: 999, frequency: 'monthly', next_due: '2027-01-05',
      start_date: '2027-01-05', category_id: 'c-ent', account_id: 'rev',
    })
    expect(p.preview).toBe('New recurring payment: Spotify, €9,99 a month from Revolut, next on Tue 5 Jan 2027')
  })

  it('income wording, and confirm inserts with the proposal id', async () => {
    const p = propose({ ...base, type: 'income', name: 'Pay', amount: 1500, category: 'Salary', icon: '💶', frequency: 'weekly' })
    expect(p.preview).toBe('New recurring income: Pay, €1.500,00 a week into Revolut, next on Tue 5 Jan 2027')
    const db = fakeDb([toPending('p1', p)])
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.recurring_payments).toEqual([{ ...p.payload.row, id: 'p1' }])
  })

  it('refuses a category of the wrong kind, archived ones, archived accounts', () => {
    expect(propose({ ...base, category: 'Salary' }).error).toMatch(/No category matches/)
    expect(propose({ ...base, category: 'Old stuff' }).error).toMatch(/No category matches/)
    expect(propose({ ...base, account: 'Old card' }).error).toMatch(/No account matches/)
    expect(propose({ ...base, type: 'income' }).error).toMatch(/No category matches/)
  })

  it('validates name, amount, frequency, date', () => {
    expect(propose({ ...base, name: ' ' }).error).toMatch(/name/)
    expect(propose({ ...base, amount: 0 }).error).toMatch(/Amount/)
    expect(propose({ ...base, frequency: 'daily' }).error).toMatch(/weekly, monthly or yearly/)
    expect(propose({ ...base, next_due: '2027-02-30' }).error).toMatch(/valid date/)
    expect(propose({ ...base, type: 'bill' }).error).toMatch(/expense or income/)
  })

  it('a retried confirm says Saved and creates nothing new', async () => {
    const pc = toPending('p1', propose(base))
    const db = fakeDb([pc])
    await confirmChange(db, 'p1', TODAY)
    pc.status = 'pending'
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.inserts).toHaveLength(1)
  })
})

describe('recurring edit', () => {
  it('changing the frequency resets start_date to next_due; snapshot = listed fields', async () => {
    const p = propose({ action: 'edit', recurring: 'netflix', frequency: 'yearly', amount: 15 })
    expect(p.error).toBeUndefined()
    expect(p.target_id).toBe('r1')
    expect(p.snapshot).toEqual({ id: 'r1', type: 'expense', name: 'Netflix', amount_cents: 1299, frequency: 'monthly', next_due: '2026-12-20', account_id: 'rev', category_id: 'c-ent', active: true })
    expect(p.payload.changes).toEqual({ amount_cents: 1500, frequency: 'yearly', start_date: '2026-12-20' })
    expect(p.preview).toContain('Amount: €12,99 → €15,00')
    expect(p.preview).toContain('Repeats: monthly → yearly')
    const row = { ...NETFLIX }
    const db = fakeDb([toPending('p1', p)], { recurring_payments: [row] })
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.recurring_payments[0]).toMatchObject({ amount_cents: 1500, frequency: 'yearly', start_date: '2026-12-20', name: 'Netflix' })
  })

  it('a new next_due sets start_date; a plain rename does not', () => {
    expect(propose({ action: 'edit', recurring: 'Netflix', next_due: '2027-01-03' }).payload.changes).toEqual({ next_due: '2027-01-03', start_date: '2027-01-03' })
    expect(propose({ action: 'edit', recurring: 'Netflix', name: 'Netflix Premium' }).payload.changes).toEqual({ name: 'Netflix Premium' })
  })

  it('category must match the type; changing type needs a new category; refuses no-ops', () => {
    expect(propose({ action: 'edit', recurring: 'Netflix', category: 'Salary' }).error).toMatch(/No category matches/)
    expect(propose({ action: 'edit', recurring: 'Netflix', type: 'income' }).error).toMatch(/category/)
    const ok = propose({ action: 'edit', recurring: 'Netflix', type: 'income', category: 'Salary' })
    expect(ok.payload.changes).toMatchObject({ type: 'income', category_id: 'c-sal' })
    expect(propose({ action: 'edit', recurring: 'Netflix', amount: 12.99 }).error).toMatch(/Nothing to change/)
    expect(propose({ action: 'edit', recurring: 'Hulu', amount: 3 }).choices).toEqual(['Netflix', 'Salary'])
  })

  it('is refused when the entry changed in the app since', async () => {
    const p = propose({ action: 'edit', recurring: 'Netflix', amount: 15 })
    const db = fakeDb([toPending('p1', p)], { recurring_payments: [{ ...NETFLIX, amount_cents: 1 }] })
    expect((await confirmChange(db, 'p1', TODAY)).text).toBe('That changed in the app since; nothing was saved.')
  })
})

describe('recurring pause, resume, delete', () => {
  it('pause and resume flip active', async () => {
    const p = propose({ action: 'pause', recurring: 'Netflix' })
    expect(p.preview).toBe('Pause recurring payment Netflix (€12,99 a month)')
    expect(p.payload.changes).toEqual({ active: false })
    const db = fakeDb([toPending('p1', p)], { recurring_payments: [{ ...NETFLIX }] })
    await confirmChange(db, 'p1', TODAY)
    expect(db.t.recurring_payments[0].active).toBe(false)
    const r = propose({ action: 'resume', recurring: 'Netflix' }, { ...ctxRef.ctx, recurring: [{ ...NETFLIX, active: false }] })
    expect(r.payload.changes).toEqual({ active: true })
    expect(r.preview).toContain('Resume')
  })

  it('pausing a paused entry or resuming an active one is refused', () => {
    expect(propose({ action: 'resume', recurring: 'Netflix' }).error).toMatch(/already active/)
    expect(propose({ action: 'pause', recurring: 'Netflix' }, { ...ctxRef.ctx, recurring: [{ ...NETFLIX, active: false }] }).error).toMatch(/already paused/)
  })

  it('delete removes the row; transactions stay (said in the preview)', async () => {
    const p = propose({ action: 'delete', recurring: 'Salary' })
    expect(p.preview).toBe('Delete recurring income Salary (€2.100,00 a month). Payments already recorded stay in your transactions.')
    const db = fakeDb([toPending('p1', p)], { recurring_payments: [{ ...SALARY }, { ...NETFLIX }] })
    expect((await confirmChange(db, 'p1', TODAY)).ok).toBe(true)
    expect(db.t.recurring_payments.map((r) => r.id)).toEqual(['r1'])
  })

  it('delete or pause of an entry already gone is refused', async () => {
    const p = propose({ action: 'delete', recurring: 'Salary' })
    const db = fakeDb([toPending('p1', p)], { recurring_payments: [] })
    expect((await confirmChange(db, 'p1', TODAY)).text).toBe('That changed in the app since; nothing was saved.')
  })

  it('current() throws on a database error', async () => {
    const db = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'boom' } }) }) }) }) }
    await expect(AREAS.recurring.current(db, { id: 'p', target_id: 'r1', payload: { action: 'pause' } })).rejects.toThrow('boom')
    expect(AREAS.recurring.snapshotOf(null)).toBeNull()
  })
})
