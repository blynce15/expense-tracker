import { describe, it, expect, vi, beforeEach } from 'vitest'

const ctxRef = { ctx: null }
vi.mock('../api/_jarvis/db.js', () => ({ loadContext: async () => ctxRef.ctx }))
vi.mock('../api/_jarvis/extras.js', () => ({ loadExtras: async () => ({}) }))

import { confirmChange } from '../api/_jarvis/confirm.js'
import { AREAS, proposeIn } from '../api/_jarvis/areas/index.js'

const TODAY = '2026-12-13'
const GOAL_TRIP = 'g-trip'
const GOAL_CAR = 'g-car'

function makeCtx({ savingsStart = [200000, 0], txs = [], moves = [] } = {}) {
  const accounts = [
    { id: 'rev', name: 'Revolut', type: 'debit', archived: false, starting_balance_cents: 0, balance_cents: 41396 },
    { id: 'sa', name: 'Savings A', type: 'savings', archived: false, starting_balance_cents: savingsStart[0], balance_cents: savingsStart[0] },
    { id: 'sb', name: 'Savings B', type: 'savings', archived: false, starting_balance_cents: savingsStart[1], balance_cents: savingsStart[1] },
  ]
  const goals = [
    { id: GOAL_TRIP, name: 'Trip', icon: '✈️', target_cents: 300000, deadline: null },
    { id: GOAL_CAR, name: 'Car', icon: '🚗', target_cents: 500000, deadline: '2027-06-30' },
  ]
  return { today: TODAY, accounts, categories: [], allCategories: [], goalsState: { accounts, transactions: txs, moves, goals } }
}

// pending_changes + goal tables + transactions in memory
function fakeDb(pc, tables = {}) {
  const t = { savings_goals: [], goal_moves: [], transactions: [], ...tables }
  const inserts = []
  const db = {
    t,
    inserts,
    from(name) {
      const rows = name === 'pending_changes' ? pc : t[name]
      const st = { op: 'select', values: null, f: [], ret: false }
      const run = () => {
        const hit = rows.filter((r) => st.f.every(([k, c, v]) => (k === 'eq' ? r[c] === v : k === 'gt' ? r[c] > v : true)))
        if (st.op === 'update') {
          hit.forEach((r) => Object.assign(r, st.values))
          return { data: st.ret || name !== 'pending_changes' ? hit : null, error: null }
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
        eq(c, v) { st.f.push(['eq', c, v]); return b },
        gt(c, v) { st.f.push(['gt', c, v]); return b },
        maybeSingle() { const r = run(); return Promise.resolve({ data: r.data?.[0] ?? null, error: r.error }) },
        then(res, rej) { return Promise.resolve(run()).then(res, rej) },
      }
      return b
    },
  }
  return db
}

const toPending = (id, proposal) => ({
  id,
  kind: proposal.kind,
  target_id: proposal.target_id,
  payload: proposal.payload,
  snapshot: proposal.snapshot,
  preview: proposal.preview,
  status: 'pending',
  expires_at: new Date(Date.now() + 600000).toISOString(),
})

const propose = (input, ctx = ctxRef.ctx) => proposeIn('goal', input, ctx, {})

beforeEach(() => {
  ctxRef.ctx = makeCtx()
})

describe('goal deadlines are kept sane', () => {
  it('refuses a deadline outside 2000-2100', () => {
    for (const deadline of ['0001-01-01', '9999-12-31']) expect(propose({ action: 'create', name: 'Boat', target: 1500, deadline }).error).toMatch(/valid date/)
    expect(propose({ action: 'edit', goal: 'Trip', deadline: '2101-01-01' }).error).toMatch(/valid date/)
  })
})

describe('goal create', () => {
  it('creates a goal without start_with: defaults the icon, no move', () => {
    const p = propose({ action: 'create', name: ' Boat ', target: 1500 })
    expect(p.error).toBeUndefined()
    expect(p.kind).toBe('goal')
    expect(p.target_id).toBeNull()
    expect(p.payload).toMatchObject({ action: 'create', name: 'Boat', icon: '🎯', target_cents: 150000, deadline: null, start_with_cents: 0, move_id: null })
    expect(p.preview).toContain('Create goal 🎯 Boat')
  })

  it('with start_with: the move id is stored, General savings is the source', () => {
    const p = propose({ action: 'create', name: 'Boat', target: 1500, start_with: 500, deadline: '2027-03-01' })
    expect(p.payload.start_with_cents).toBe(50000)
    expect(p.payload.move_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(p.preview).toContain('Start with €500,00 from General savings')
    expect(p.preview).toContain('General savings: €2.000,00 → €1.500,00')
  })

  it('start_with above what General savings holds is refused', () => {
    // General = 2000 - 0 in goals = €2.000
    const p = propose({ action: 'create', name: 'Boat', target: 5000, start_with: 2500 })
    expect(p.error).toMatch(/General savings has €2\.000,00/)
  })

  it('refuses an empty name, a bad target and a bad deadline; a duplicate name is allowed like in the app', () => {
    expect(propose({ action: 'create', name: ' ', target: 10 }).error).toMatch(/name/)
    expect(propose({ action: 'create', name: 'X', target: 0 }).error).toMatch(/Target/)
    expect(propose({ action: 'create', name: 'X', target: 10, deadline: '2027-02-30' }).error).toMatch(/valid date/)
    expect(propose({ action: 'create', name: 'trip', target: 10 }).error).toBeUndefined()
  })

  it('confirm creates the goal and its move with the right ids', async () => {
    const p = propose({ action: 'create', name: 'Boat', target: 1500, start_with: 500 })
    const db = fakeDb([toPending('p1', p)])
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.savings_goals).toEqual([{ id: 'p1', name: 'Boat', icon: '🎯', target_cents: 150000, deadline: null }])
    expect(db.t.goal_moves).toEqual([{ id: p.payload.move_id, from_goal_id: null, to_goal_id: 'p1', amount_cents: 50000, date: TODAY }])
  })

  it('a retried confirm after everything went through creates nothing new', async () => {
    const p = propose({ action: 'create', name: 'Boat', target: 1500, start_with: 500 })
    const pc = toPending('p1', p)
    const db = fakeDb([pc])
    await confirmChange(db, 'p1', TODAY)
    pc.status = 'pending' // the answer got lost and the proposal was reopened
    const before = db.inserts.length
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.inserts.length).toBe(before)
  })

  it('half-done create (goal saved, move missing): a retry adds only the move', async () => {
    const p = propose({ action: 'create', name: 'Boat', target: 1500, start_with: 500 })
    const goalRow = { id: 'p1', name: 'Boat', icon: '🎯', target_cents: 150000, deadline: null }
    const db = fakeDb([toPending('p1', p)], { savings_goals: [goalRow] })
    // the app's view of the world after the first try: the goal exists in ctx, the move does not
    ctxRef.ctx.goalsState.goals.push(goalRow)
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.savings_goals).toHaveLength(1)
    expect(db.t.goal_moves).toEqual([{ id: p.payload.move_id, from_goal_id: null, to_goal_id: 'p1', amount_cents: 50000, date: TODAY }])
  })

  it('isSaved is false until the move exists too', () => {
    const p = propose({ action: 'create', name: 'Boat', target: 1500, start_with: 500 })
    const pc = toPending('p1', p)
    expect(AREAS.goal.isSaved(pc, { goal: { id: 'p1' }, move: null })).toBe(false)
    expect(AREAS.goal.isSaved(pc, { goal: { id: 'p1' }, move: { id: pc.payload.move_id } })).toBe(true)
    expect(AREAS.goal.isSaved(pc, { goal: null, move: null })).toBe(false)
    const plain = toPending('p2', propose({ action: 'create', name: 'Solo', target: 10 }))
    expect(AREAS.goal.isSaved(plain, { goal: { id: 'p2' }, move: null })).toBe(true)
  })
})

describe('goal edit', () => {
  it('changes the target; snapshot is the goal row; deadline null clears', async () => {
    const p = propose({ action: 'edit', goal: 'Car', target: 6000, deadline: '' })
    expect(p.target_id).toBe(GOAL_CAR)
    expect(p.snapshot.name).toBe('Car')
    expect(p.payload.changes).toEqual({ target_cents: 600000, deadline: null })
    expect(p.preview).toContain('Target: €5.000,00 → €6.000,00')
    expect(p.preview).toContain('Deadline: 30 Jun 2027 → none')
    const row = { ...p.snapshot }
    const db = fakeDb([toPending('p1', p)], { savings_goals: [row] })
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.savings_goals[0]).toMatchObject({ target_cents: 600000, deadline: null })
  })

  it('is cancelled when the goal changed in the app since', async () => {
    const p = propose({ action: 'edit', goal: 'Car', name: 'Van' })
    const db = fakeDb([toPending('p1', p)], { savings_goals: [{ ...p.snapshot, target_cents: 1 }] })
    expect((await confirmChange(db, 'p1', TODAY)).text).toBe('That changed in the app since; nothing was saved.')
  })

  it('refuses General savings, unknown goals (with choices) and no-ops', () => {
    expect(propose({ action: 'edit', goal: 'general savings', name: 'x' }).error).toMatch(/not a goal/)
    const u = propose({ action: 'edit', goal: 'Houze', name: 'x' })
    expect(u.error).toMatch(/No goal matches/)
    expect(u.choices).toEqual(['Trip', 'Car', 'General savings'])
    expect(propose({ action: 'edit', goal: 'Trip', target: 3000 }).error).toMatch(/Nothing to change/)
  })
})

describe('goal add_money', () => {
  it('from a card: a tagged transfer card -> first savings account, with the preview', async () => {
    const p = propose({ action: 'add_money', goal: 'Trip', amount: 300, from: 'Revolut' })
    expect(p.error).toBeUndefined()
    expect(p.payload.row).toEqual({
      type: 'transfer', amount_cents: 30000, date: TODAY, account_id: 'rev', to_account_id: 'sa', category_id: null, note: 'Trip', goal_id: GOAL_TRIP,
    })
    expect(p.preview).toBe('Add €300,00 to Trip from Revolut\nRevolut: €413,96 → €113,96\nTrip: €0,00 → €300,00 of €3.000,00')
    const db = fakeDb([toPending('p1', p)])
    expect((await confirmChange(db, 'p1', TODAY)).ok).toBe(true)
    expect(db.t.transactions).toEqual([{ ...p.payload.row, id: 'p1' }])
  })

  it("a card can't go below €0", () => {
    expect(propose({ action: 'add_money', goal: 'Trip', amount: 500, from: 'Revolut' }).error).toMatch(/Not enough money in Revolut/)
  })

  it('confirm re-checks on fresh balances', async () => {
    const p = propose({ action: 'add_money', goal: 'Trip', amount: 300, from: 'Revolut' })
    ctxRef.ctx.accounts[0].balance_cents = 1000
    const db = fakeDb([toPending('p1', p)])
    expect((await confirmChange(db, 'p1', TODAY)).text).toMatch(/Not enough money in Revolut/)
    expect(db.t.transactions).toHaveLength(0)
  })

  it('from General savings: a goal move; refused when General is short', () => {
    const p = propose({ action: 'add_money', goal: 'Trip', amount: 500, from: 'General Savings' })
    expect(p.payload.move).toEqual({ from_goal_id: null, to_goal_id: GOAL_TRIP, amount_cents: 50000, date: TODAY })
    expect(p.payload.row).toBeUndefined()
    expect(p.preview).toContain('Add €500,00 to Trip from General savings')
    expect(p.preview).toContain('Trip: €0,00 → €500,00 of €3.000,00')
    expect(propose({ action: 'add_money', goal: 'Trip', amount: 2500, from: 'General savings' }).error).toMatch(/General savings has/)
  })

  it('from another goal; same goal refused', () => {
    ctxRef.ctx = makeCtx({ moves: [{ id: 'm0', from_goal_id: null, to_goal_id: GOAL_CAR, amount_cents: 100000, date: TODAY }] })
    expect(propose({ action: 'add_money', goal: 'Trip', amount: 400, from: 'Car' }).payload.move).toMatchObject({ from_goal_id: GOAL_CAR, to_goal_id: GOAL_TRIP })
    expect(propose({ action: 'add_money', goal: 'Trip', amount: 1100, from: 'Car' }).error).toMatch(/Car has €1\.000,00/)
    expect(propose({ action: 'add_money', goal: 'Trip', amount: 1, from: 'Trip' }).error).toMatch(/same goal/)
  })

  it('unknown source gives choices; a retried confirm says Saved and creates nothing', async () => {
    const u = propose({ action: 'add_money', goal: 'Trip', amount: 1, from: 'Wallet' })
    expect(u.choices).toEqual(['Revolut', 'Trip', 'Car', 'General savings'])
    const p = propose({ action: 'add_money', goal: 'Trip', amount: 300, from: 'Revolut' })
    const pc = toPending('p1', p)
    const db = fakeDb([pc])
    await confirmChange(db, 'p1', TODAY)
    pc.status = 'pending'
    expect(await confirmChange(db, 'p1', TODAY)).toEqual({ ok: true, text: 'Saved.' })
    expect(db.t.transactions).toHaveLength(1)
  })

  it('without a savings account a card transfer is refused', () => {
    const ctx = makeCtx()
    ctx.accounts.splice(1, 2)
    ctx.goalsState.accounts = ctx.accounts
    expect(propose({ action: 'add_money', goal: 'Trip', amount: 1, from: 'Revolut' }, ctx).error).toMatch(/no savings account/)
  })
})

describe('goal take_out', () => {
  // Trip holds €2.000: €300 in Savings A (the first account), €1.700 in Savings B (the richer one)
  const split = (a = 30000, b = 170000) => {
    const ctx = makeCtx({
      savingsStart: [0, 0],
      txs: [
        { id: 't1', type: 'transfer', amount_cents: 30000, date: TODAY, account_id: 'rev', to_account_id: 'sa', goal_id: GOAL_TRIP },
        { id: 't2', type: 'transfer', amount_cents: 170000, date: TODAY, account_id: 'rev', to_account_id: 'sb', goal_id: GOAL_TRIP },
      ],
    })
    ctx.accounts[1].balance_cents = a
    ctx.accounts[2].balance_cents = b
    return ctx
  }

  it('takes from the savings account with the most money, not the first one', () => {
    const p = propose({ action: 'take_out', goal: 'Trip', amount: 400, to: 'Revolut' }, split())
    expect(p.error).toBeUndefined()
    expect(p.payload.row).toMatchObject({ type: 'transfer', account_id: 'sb', to_account_id: 'rev', goal_id: GOAL_TRIP, note: 'Trip' })
    expect(p.preview).toContain('Take €400,00 out of Trip to Revolut')
    expect(p.preview).toContain('Revolut: €413,96 → €813,96')
    expect(p.preview).toContain('Trip: €2.000,00 → €1.600,00 of €3.000,00')
  })

  it('refused when the richest account would go below €0, even though the first could cover it', () => {
    // A €250, B €300 (richest): taking €350 fits the goal (€2.000) but not B
    const p = propose({ action: 'take_out', goal: 'Trip', amount: 350, to: 'Revolut' }, split(25000, 30000))
    expect(p.error).toMatch(/Not enough money in Savings B/)
  })

  it('refused when the goal would go below €0', () => {
    expect(propose({ action: 'take_out', goal: 'Trip', amount: 2100, to: 'Revolut' }, split(30000, 300000)).error).toMatch(/Trip has €2\.000,00/)
  })

  it('confirm: balances changed since proposing, the richest account is now too low', async () => {
    const p = propose({ action: 'take_out', goal: 'Trip', amount: 400, to: 'Revolut' }, split())
    ctxRef.ctx = split(30000, 20000)
    const db = fakeDb([toPending('p1', p)])
    expect((await confirmChange(db, 'p1', TODAY)).text).toMatch(/Not enough money in Savings B/)
    expect(db.t.transactions).toHaveLength(0)
  })

  it('confirm: the goal lost money since proposing', async () => {
    const p = propose({ action: 'take_out', goal: 'Trip', amount: 400, to: 'Revolut' }, split())
    const ctx = split()
    ctx.goalsState.moves = [{ id: 'm', from_goal_id: GOAL_TRIP, to_goal_id: null, amount_cents: 190000, date: TODAY }]
    ctxRef.ctx = ctx
    const db = fakeDb([toPending('p1', p)])
    expect((await confirmChange(db, 'p1', TODAY)).text).toMatch(/Trip has/)
    expect(db.t.transactions).toHaveLength(0)
  })

  it('a meal card is not offered as the card side', () => {
    const ctx = split()
    ctx.accounts.push({ id: 'meal', name: 'Coverflex', type: 'meal', archived: false, starting_balance_cents: 0, balance_cents: 90000 })
    const p = propose({ action: 'add_money', goal: 'Trip', amount: 10, from: 'Coverflex' }, ctx)
    expect(p.error).toMatch(/No card or goal matches/)
    expect(p.choices).not.toContain('Coverflex')
  })

  it('to another goal or General is a goal move', async () => {
    const ctx = split()
    const p = propose({ action: 'take_out', goal: 'Trip', amount: 100, to: 'general savings' }, ctx)
    expect(p.payload.move).toEqual({ from_goal_id: GOAL_TRIP, to_goal_id: null, amount_cents: 10000, date: TODAY })
    ctxRef.ctx = ctx
    const db = fakeDb([toPending('p1', p)])
    expect((await confirmChange(db, 'p1', TODAY)).ok).toBe(true)
    expect(db.t.goal_moves).toEqual([{ ...p.payload.move, id: 'p1' }])
  })
})

describe('goal move', () => {
  it('moves between goals; refused when the source is short; same goal refused', async () => {
    const p = propose({ action: 'move', from: 'General savings', to: 'Car', amount: 250 })
    expect(p.payload.move).toEqual({ from_goal_id: null, to_goal_id: GOAL_CAR, amount_cents: 25000, date: TODAY })
    expect(p.preview).toContain('Move €250,00 from General savings to Car')
    expect(propose({ action: 'move', from: 'Car', to: 'Trip', amount: 1 }).error).toMatch(/Car has €0,00/)
    expect(propose({ action: 'move', from: 'Car', to: 'car', amount: 1 }).error).toMatch(/same goal/)
    const pc = toPending('p1', p)
    const db = fakeDb([pc])
    await confirmChange(db, 'p1', TODAY)
    pc.status = 'pending'
    expect((await confirmChange(db, 'p1', TODAY)).text).toBe('Saved.')
    expect(db.t.goal_moves).toHaveLength(1)
  })

  it('unknown goal returns choices; unknown action is refused', () => {
    expect(propose({ action: 'move', from: 'Boat', to: 'Car', amount: 1 }).choices).toEqual(['Trip', 'Car', 'General savings'])
    expect(propose({ action: 'delete', goal: 'Car' }).error).toMatch(/must be one of/)
  })
})
