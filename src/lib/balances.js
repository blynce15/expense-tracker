import { overdraftProblem } from './rules/balances.js'
import { supabase } from './supabase'
import { shared } from './shared'

export { INVEST_TYPES, isInvest, balanceChanges, overdraftProblem } from './rules/balances.js'

// The adding up happens in the database (migration 019, account_balances): one row per account instead of
// every transaction, so it stays fast and complete however long the history gets.
export const fetchAccountsWithBalances = shared(async function fetchAccountsWithBalances() {
  const [accountsRes, changesRes] = await Promise.all([
    supabase.from('accounts').select('*').order('created_at'),
    supabase.rpc('account_balances'),
  ])
  if (accountsRes.error) throw accountsRes.error
  if (changesRes.error) throw changesRes.error
  const changes = new Map(changesRes.data.map((r) => [r.account_id, r]))

  return accountsRes.data.map((a) => ({
    ...a,
    balance_cents: a.starting_balance_cents + Number(changes.get(a.id)?.change_cents ?? 0),
    transaction_count: Number(changes.get(a.id)?.transaction_count ?? 0),
  }))
})


// Same check with fresh balances from the server
export async function checkOverdraft(before, after) {
  return overdraftProblem(await fetchAccountsWithBalances(), before, after)
}
