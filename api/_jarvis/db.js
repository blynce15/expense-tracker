import { createClient } from '@supabase/supabase-js'
import { fetchAll } from '../../src/lib/fetchAll.js'
import { nameHistoryFrom } from '../../src/lib/rules/index.js'

// A database client that acts as the signed-in user (publishable key + their access token), so RLS applies.
export function userClient(token) {
  return createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_PUBLISHABLE_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

function check(res) {
  if (res.error) throw new Error(res.error.message)
  return res.data
}

// Everything the rules need, loaded the way the app loads it (same queries, same sums).
export async function loadContext(db, today) {
  const [accountRows, changes, categories, goals, moves, recurring, settings, lastUsed, named] = await Promise.all([
    db.from('accounts').select('*').order('created_at'),
    db.rpc('account_balances'),
    db.from('categories').select('id, name, icon, color, kind, archived, sort_order').order('sort_order').order('created_at'),
    db.from('savings_goals').select('*').order('created_at'),
    fetchAll(() => db.from('goal_moves').select('*')),
    db.from('recurring_payments').select('*').order('next_due').order('name'),
    db.from('user_settings').select('answers, budget_start_day').maybeSingle(),
    db.from('transactions').select('account_id').order('created_at', { ascending: false }).limit(1),
    db
      .from('transactions')
      .select('note, type, category_id')
      .not('note', 'is', null)
      .not('category_id', 'is', null)
      .order('date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(1000),
  ])
  const byAccount = new Map(check(changes).map((r) => [r.account_id, r]))
  const accounts = check(accountRows).map((a) => ({
    ...a,
    balance_cents: a.starting_balance_cents + Number(byAccount.get(a.id)?.change_cents ?? 0),
    transaction_count: Number(byAccount.get(a.id)?.transaction_count ?? 0),
  }))

  // Same filter as fetchGoalsState: only transactions that touch savings accounts
  const savingsIds = accounts.filter((a) => a.type === 'savings').map((a) => a.id)
  const transactions = savingsIds.length
    ? await fetchAll(() =>
        db
          .from('transactions')
          .select('id, type, amount_cents, date, account_id, to_account_id, goal_id, note, created_at')
          .or(`account_id.in.(${savingsIds.join(',')}),to_account_id.in.(${savingsIds.join(',')})`),
      )
    : []

  const allCategories = check(categories)
  const profile = check(settings)
  // Same rule as defaultAccountId in src/lib/lookups.js: pinned, else last used, else the first active one
  const active = accounts.filter((a) => !a.archived)
  const pick = (id) => active.find((a) => a.id === id)
  const lastUsedId = check(lastUsed)[0]?.account_id ?? null
  const defaultAccountId = (pick(profile?.answers?.defaultAccountId) ?? pick(lastUsedId) ?? active[0])?.id ?? null

  return {
    today,
    accounts,
    categories: allCategories.filter((c) => !c.archived),
    allCategories,
    goalsState: { accounts, transactions, moves, goals: check(goals) },
    recurring: check(recurring),
    defaultAccountId,
    nameHistory: nameHistoryFrom(check(named)),
    budgetStartDay: profile?.budget_start_day ?? 1,
  }
}
