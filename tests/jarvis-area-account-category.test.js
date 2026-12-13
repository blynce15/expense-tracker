import { describe, it, expect, vi, beforeEach } from 'vitest'

const ctxRef = { ctx: null }
vi.mock('../api/_jarvis/db.js', () => ({ loadContext: async () => ctxRef.ctx }))
vi.mock('../api/_jarvis/extras.js', () => ({ loadExtras: async () => ({}) }))

import { confirmChange } from '../api/_jarvis/confirm.js'
import { proposeIn } from '../api/_jarvis/areas/index.js'

const TODAY = '2026-12-13'
const REV = { id: 'rev', name: 'Revolut', type: 'debit', color: '#1f4fe0', archived: false, starting_balance_cents: 100000, balance_cents: 10000, transaction_count: 3 }
const SAV = { id: 'sav', name: 'Savings pot', type: 'savings', color: '#0f8a5f', archived: false, starting_balance_cents: 100000, balance_cents: 100000, transaction_count: 0 }
const OLD = { id: 'old', name: 'Old card', type: 'debit', color: '#0b1b45', archived: true, starting_balance_cents: 0, balance_cents: 0, transaction_count: 0 }

function makeCtx() {
  const accounts = [{ ...REV }, { ...SAV }, { ...OLD }]
  const allCategories = [
    { id: 'c-gro', name: 'Groceries', icon: '🛒', color: '#1f9d55', kind: 'expense', archived: false, sort_order: 1 },
    { id: 'c-eat', name: 'Eating out', icon: '🍕', color: '#e8590c', kind: 'expense', archived: false, sort_order: 4 },
    { id: 'c-old', name: 'Old stuff', icon: '📦', color: '#868e96', kind: 'expense', archived: true, sort_order: 9 },
    { id: 'c-sal', name: 'Salary', icon: '💼', color: '#1f4fe0', kind: 'income', archived: false, sort_order: 2 },
  ]
  return {
    today: TODAY,
    accounts,
    categories: allCategories.filter((c) => !c.archived),
    allCategories,
    recurring: [],
    // General savings holds €200 (the rest of the pot, €800, was moved to the Boat goal)
    goalsState: { accounts, transactions: [], moves: [{ id: 'm1', from_goal_id: null, to_goal_id: 'g1', amount_cents: 80000, date: '2026-12-01' }], goals: [{ id: 'g1', name: 'Boat', target_cents: 500000 }] },
  }
}

function fakeDb(pc, tables = {}) {
  const t = { accounts: [], categories: [], transactions: [], recurring_payments: [], ...tables }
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
        limit() { return b },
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
const account = (input, ctx = ctxRef.ctx) => proposeIn('account', input, ctx, {})
const category = (input, ctx = ctxRef.ctx) => proposeIn('category', input, ctx, {})
const CHANGED = 'That changed in the app since; nothing was saved.'

beforeEach(() => { ctxRef.ctx = makeCtx() })

describe('account create', () => {
  it('builds the row: starting balance 0 by default, the app\'s first card colour, plain preview', () => {
    const p = account({ action: 'create', name: ' Wallet ', type: 'cash' })
    expect(p.error).toBeUndefined()
    expect(p.kind).toBe('account')
    expect(p.target_id).toBeNull()
    expect(p.snapshot).toBeNull()
    expect(p.payload).toEqual({ action: 'create', name: 'Wallet', type: 'cash', color: '#1f4fe0', starting_balance_cents: 0 })
    expect(p.preview).toBe('New account: Wallet (Cash), starting at €0,00')
  })

  it('takes a starting balance and a colour; confirm inserts with the proposal id', async () => {
    const p = account({ action: 'create', name: 'Revolut 2', type: 'debit', starting_balance: '1.234,56', color: '#6741d9' })
    expect(p.payload).toMatchObject({ starting_balance_cents: 123456, color: '#6741d9' })
    expect(p.preview).toBe('New account: Revolut 2 (Bank), starting at €1.234,56')
    const db = fakeDb([toPending('p1', p)])
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.accounts).toEqual([{ id: 'p1', name: 'Revolut 2', type: 'debit', color: '#6741d9', starting_balance_cents: 123456 }])
  })

  it('refuses a negative or too big starting balance, bad type, empty name, bad colour', () => {
    expect(account({ action: 'create', name: 'X', type: 'cash', starting_balance: -5 }).error).toMatch(/below €0/)
    expect(account({ action: 'create', name: 'X', type: 'cash', starting_balance: '-5' }).error).toMatch(/below €0/)
    expect(account({ action: 'create', name: 'X', type: 'cash', starting_balance: 10000000 }).error).toMatch(/9\.999\.999,99/)
    expect(account({ action: 'create', name: 'X', type: 'credit' }).error).toMatch(/debit, cash, savings or meal/)
    expect(account({ action: 'create', name: '  ', type: 'cash' }).error).toMatch(/name/)
    expect(account({ action: 'create', name: 'X', type: 'cash', color: 'red' }).error).toMatch(/colour/)
  })

  it('a retried confirm says Saved and creates nothing new', async () => {
    const pc = toPending('p1', account({ action: 'create', name: 'Wallet', type: 'cash' }))
    const db = fakeDb([pc])
    await confirmChange(db, 'p1', TODAY)
    pc.status = 'pending'
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.inserts).toHaveLength(1)
  })
})

describe('account edit', () => {
  it('renames and recolours; snapshot is the account row without balances; archived accounts can be edited', async () => {
    const p = account({ action: 'edit', account: 'revolut', name: 'Revolut Main', color: '#c23b22' })
    expect(p.error).toBeUndefined()
    expect(p.target_id).toBe('rev')
    expect(p.snapshot).toEqual({ id: 'rev', name: 'Revolut', type: 'debit', color: '#1f4fe0', starting_balance_cents: 100000, archived: false })
    expect(p.payload.changes).toEqual({ name: 'Revolut Main', color: '#c23b22' })
    expect(p.preview).toContain('Name: Revolut → Revolut Main')
    const db = fakeDb([toPending('p1', p)], { accounts: [{ id: 'rev', name: 'Revolut', type: 'debit', color: '#1f4fe0', starting_balance_cents: 100000, archived: false }] })
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.accounts[0]).toMatchObject({ name: 'Revolut Main', color: '#c23b22' })
    expect(account({ action: 'edit', account: 'Old card', name: 'Old one' }).error).toBeUndefined()
  })

  it('refuses no-ops, unknown accounts, a negative starting balance', () => {
    expect(account({ action: 'edit', account: 'Revolut', name: 'Revolut' }).error).toMatch(/Nothing to change/)
    expect(account({ action: 'edit', account: 'Nope', name: 'x' }).choices).toEqual(['Revolut', 'Savings pot', 'Old card'])
    expect(account({ action: 'edit', account: 'Revolut', starting_balance: -1 }).error).toMatch(/below €0/)
  })

  it('refuses a starting balance that would leave the account below €0 (the app\'s message)', () => {
    // Revolut has €100 left of its €1.000: lowering the start to €0 would leave it at -€900
    const p = account({ action: 'edit', account: 'Revolut', starting_balance: 0 })
    expect(p.error).toBe('This would leave Revolut at −€900,00. Accounts can’t go below €0.')
    expect(account({ action: 'edit', account: 'Revolut', starting_balance: 950 }).error).toBeUndefined()
    // raising it is always fine
    expect(account({ action: 'edit', account: 'Revolut', starting_balance: 5000 }).error).toBeUndefined()
  })

  it('refuses lowering a savings account so General savings (or a goal) would go below €0', () => {
    // Pot €1.000, Boat holds €800, General €200: lowering the pot to €100 leaves General at -€700
    const p = account({ action: 'edit', account: 'Savings pot', starting_balance: 100 })
    expect(p.error).toBe('General savings has €200,00, so this would leave it at −€700,00. Move money into it first (Savings → the goal).')
    expect(account({ action: 'edit', account: 'Savings pot', starting_balance: 900 }).error).toBeUndefined()
  })

  it('re-checks at confirm on fresh data: the balance rules can cancel a proposal made earlier', async () => {
    const p = account({ action: 'edit', account: 'Savings pot', starting_balance: 900 })
    // the owner moved more money into the Boat goal in the app meanwhile
    ctxRef.ctx.goalsState.moves.push({ id: 'm2', from_goal_id: null, to_goal_id: 'g1', amount_cents: 15000, date: '2026-12-12' })
    const row = { id: 'sav', name: 'Savings pot', type: 'savings', color: '#0f8a5f', starting_balance_cents: 100000, archived: false }
    const db = fakeDb([toPending('p1', p)], { accounts: [row] })
    const res = await confirmChange(db, 'p1', TODAY)
    expect(res.ok).toBe(false)
    expect(res.text).toMatch(/^General savings has €50,00, so this would leave it at −€50,00/)
    expect(row.starting_balance_cents).toBe(100000)
  })

  it('an allowed starting-balance edit is saved', async () => {
    const p = account({ action: 'edit', account: 'Savings pot', starting_balance: '900' })
    expect(p.preview).toContain('Starting balance: €1.000,00 → €900,00')
    const row = { id: 'sav', name: 'Savings pot', type: 'savings', color: '#0f8a5f', starting_balance_cents: 100000, archived: false }
    const db = fakeDb([toPending('p1', p)], { accounts: [row] })
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(row.starting_balance_cents).toBe(90000)
  })

  it('is refused when the account changed in the app since, or is gone', async () => {
    const p = account({ action: 'edit', account: 'Revolut', name: 'Main' })
    const db = fakeDb([toPending('p1', p)], { accounts: [{ id: 'rev', name: 'Renamed', type: 'debit', color: '#1f4fe0', starting_balance_cents: 100000, archived: false }] })
    expect((await confirmChange(db, 'p1', TODAY)).text).toBe(CHANGED)
    const db2 = fakeDb([toPending('p2', p)], { accounts: [] })
    expect((await confirmChange(db2, 'p2', TODAY)).text).toBe(CHANGED)
  })
})

describe('category create', () => {
  it('builds the row: default icon and colour, sort_order = max + 1 of its kind (archived included)', async () => {
    const p = category({ action: 'create', name: ' Coffee ', kind: 'expense' })
    expect(p.error).toBeUndefined()
    expect(p.kind).toBe('category')
    expect(p.snapshot).toBeNull()
    expect(p.payload).toEqual({ action: 'create', name: 'Coffee', kind: 'expense', icon: '📦', color: '#1f9d55', sort_order: 10 })
    expect(p.preview).toBe('New expense category: 📦 Coffee')
    expect(category({ action: 'create', name: 'Bonus', kind: 'income', icon: '🎁' }).payload).toMatchObject({ sort_order: 3, icon: '🎁' })
    const db = fakeDb([toPending('p1', p)])
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.categories).toEqual([{ id: 'p1', name: 'Coffee', kind: 'expense', icon: '📦', color: '#1f9d55', sort_order: 10 }])
  })

  it('first category of a kind gets sort_order 1', () => {
    const ctx = { ...makeCtx(), allCategories: [] }
    expect(category({ action: 'create', name: 'Pay', kind: 'income' }, ctx).payload.sort_order).toBe(1)
  })

  it('a duplicate name in the same kind is refused with the app\'s message; the other kind is fine', async () => {
    expect(category({ action: 'create', name: 'Groceries', kind: 'expense' }).error).toBe('You already have a category with that name.')
    expect(category({ action: 'create', name: 'Groceries', kind: 'income' }).error).toBeUndefined()
    // created in the app meanwhile: cancels cleanly at confirm
    const p = category({ action: 'create', name: 'Coffee', kind: 'expense' })
    ctxRef.ctx.allCategories.push({ id: 'x', name: 'Coffee', icon: '☕', color: '#000000', kind: 'expense', archived: false, sort_order: 11 })
    const db = fakeDb([toPending('p1', p)])
    const res = await confirmChange(db, 'p1', TODAY)
    expect(res).toEqual({ ok: false, text: 'You already have a category with that name.' })
    expect(db.inserts).toHaveLength(0)
  })

  it('validates name, kind and colour', () => {
    expect(category({ action: 'create', name: ' ', kind: 'expense' }).error).toMatch(/name/)
    expect(category({ action: 'create', name: 'X', kind: 'transfer' }).error).toMatch(/expense or income/)
    expect(category({ action: 'create', name: 'X', kind: 'expense', color: 'blue' }).error).toMatch(/colour/)
  })

  it('a retried confirm says Saved and creates nothing new', async () => {
    const pc = toPending('p1', category({ action: 'create', name: 'Coffee', kind: 'expense' }))
    const db = fakeDb([pc])
    await confirmChange(db, 'p1', TODAY)
    pc.status = 'pending'
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.inserts).toHaveLength(1)
  })
})

const GRO = { id: 'c-gro', name: 'Groceries', icon: '🛒', color: '#1f9d55', kind: 'expense', archived: false, sort_order: 1 }

describe('category edit, archive, unarchive', () => {
  it('edit changes name, icon, colour; snapshot is the row', async () => {
    const p = category({ action: 'edit', category: 'groceries', name: 'Food', icon: '🥦' })
    expect(p.error).toBeUndefined()
    expect(p.target_id).toBe('c-gro')
    expect(p.snapshot).toEqual(GRO)
    expect(p.payload.changes).toEqual({ name: 'Food', icon: '🥦' })
    expect(p.preview).toContain('Name: Groceries → Food')
    const db = fakeDb([toPending('p1', p)], { categories: [{ ...GRO }] })
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.categories[0]).toMatchObject({ name: 'Food', icon: '🥦', color: '#1f9d55' })
  })

  it('renaming to another category\'s name is refused (propose and confirm); no-ops refused', async () => {
    expect(category({ action: 'edit', category: 'Groceries', name: 'Eating out' }).error).toBe('You already have a category with that name.')
    expect(category({ action: 'edit', category: 'Groceries', name: 'Groceries' }).error).toMatch(/Nothing to change/)
    const p = category({ action: 'edit', category: 'Groceries', name: 'Food' })
    ctxRef.ctx.allCategories.push({ id: 'x', name: 'Food', icon: '🍎', color: '#000000', kind: 'expense', archived: false, sort_order: 12 })
    const db = fakeDb([toPending('p1', p)], { categories: [{ ...GRO }] })
    expect((await confirmChange(db, 'p1', TODAY)).text).toBe('You already have a category with that name.')
  })

  it('archive and unarchive flip archived; the wrong direction is refused', async () => {
    const a = category({ action: 'archive', category: 'Groceries' })
    expect(a.preview).toBe('Archive category 🛒 Groceries')
    expect(a.payload.changes).toEqual({ archived: true })
    const db = fakeDb([toPending('p1', a)], { categories: [{ ...GRO }] })
    expect((await confirmChange(db, 'p1', TODAY)).ok).toBe(true)
    expect(db.t.categories[0].archived).toBe(true)
    const u = category({ action: 'unarchive', category: 'Old stuff' })
    expect(u.preview).toBe('Unarchive category 📦 Old stuff')
    expect(u.payload.changes).toEqual({ archived: false })
    expect(category({ action: 'archive', category: 'Old stuff' }).error).toMatch(/already archived/)
    expect(category({ action: 'unarchive', category: 'Groceries' }).error).toMatch(/isn't archived/)
  })

  it('unarchiving into a name now taken by an active category is refused', async () => {
    const u = category({ action: 'unarchive', category: 'Old stuff' })
    ctxRef.ctx.allCategories.push({ id: 'x', name: 'Old stuff', icon: '🧳', color: '#000000', kind: 'expense', archived: false, sort_order: 13 })
    const db = fakeDb([toPending('p1', u)], { categories: [{ id: 'c-old', name: 'Old stuff', icon: '📦', color: '#868e96', kind: 'expense', archived: true, sort_order: 9 }] })
    expect((await confirmChange(db, 'p1', TODAY)).text).toBe('You already have a category with that name.')
  })

  it('is refused when the category changed in the app since', async () => {
    const p = category({ action: 'edit', category: 'Groceries', name: 'Food' })
    const db = fakeDb([toPending('p1', p)], { categories: [{ ...GRO, icon: '🍎' }] })
    expect((await confirmChange(db, 'p1', TODAY)).text).toBe(CHANGED)
  })
})

describe('category apply refusals', () => {
  const stub = (code, existing = null) => ({
    from: () => ({
      insert: async () => ({ data: null, error: { code, message: 'x' } }),
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: existing, error: null }) }) }),
      update: () => ({ eq: () => ({ select: async () => ({ data: null, error: { code, message: 'x' } }) }) }),
      delete: () => ({ eq: () => ({ select: async () => ({ data: null, error: { code, message: 'x' } }) }) }),
    }),
  })
  const create = { id: 'p1', payload: { action: 'create', name: 'Pets', kind: 'expense', icon: '🐶', color: '#1f9d55', sort_order: 1 } }

  it('a create hitting a taken name refuses; our own earlier insert counts as saved', async () => {
    const { apply } = await import('../api/_jarvis/areas/category.js')
    expect(await apply(stub('23505'), create)).toEqual({ refuse: 'You already have a category with that name.' })
    expect(await apply(stub('23505', { id: 'p1' }), create)).toEqual({})
  })

  it('a delete of a category in use, or an edit onto a taken name, refuses', async () => {
    const { apply } = await import('../api/_jarvis/areas/category.js')
    const del = { id: 'p2', target_id: 'c1', payload: { action: 'delete' } }
    expect(await apply(stub('23503'), del)).toEqual({ refuse: 'This category is used by transactions, so it can’t be deleted. Archive it instead.' })
    const edit = { id: 'p3', target_id: 'c1', payload: { action: 'edit', changes: { name: 'Pets' } } }
    expect(await apply(stub('23505'), edit)).toEqual({ refuse: 'You already have a category with that name.' })
  })
})

describe('category delete', () => {
  const USED = 'This category is used by transactions, so it can’t be deleted. Archive it instead.'

  it('deletes an unused category', async () => {
    const p = category({ action: 'delete', category: 'Old stuff' })
    expect(p.preview).toBe('Delete category 📦 Old stuff. This can\'t be undone.')
    const db = fakeDb([toPending('p1', p)], { categories: [{ id: 'c-old', name: 'Old stuff', icon: '📦', color: '#868e96', kind: 'expense', archived: true, sort_order: 9 }] })
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.categories).toEqual([])
  })

  it('a category used by transactions or recurring entries cancels with the archive message', async () => {
    const p = category({ action: 'delete', category: 'Groceries' })
    const db = fakeDb([toPending('p1', p)], { categories: [{ ...GRO }], transactions: [{ id: 't1', category_id: 'c-gro' }] })
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: false, text: USED })
    expect(db.t.categories).toHaveLength(1)
    expect(db.t.pending).toBeUndefined()
    const pc = toPending('p2', p)
    const db2 = fakeDb([pc], { categories: [{ ...GRO }], recurring_payments: [{ id: 'r1', category_id: 'c-gro' }] })
    expect((await confirmChange(db2, 'p2', TODAY)).text).toBe(USED)
    expect(pc.status).toBe('cancelled')
  })

  it('a gone category is refused as changed', async () => {
    const p = category({ action: 'delete', category: 'Groceries' })
    expect((await confirmChange(fakeDb([toPending('p1', p)]), 'p1', TODAY)).text).toBe(CHANGED)
  })
})
