import { fetchAccountsWithBalances } from './balances'
import { fetchAll } from './fetchAll'
import { todayISO } from './dates'
import { GENERAL, holdings, transactionGoalProblem } from './rules/goals.js'
import { supabase } from './supabase'

export { GENERAL, savingsAccounts, savingsEffect, holdings, goalProblem, transactionGoalProblem, goalHistory, goalPace, monthsLeft } from './rules/goals.js'

// Only transactions that touch a savings account matter here (a small share of all of them).
// `alsoAccountIds`: other accounts whose transactions are needed too (an account about to become savings).
export async function fetchGoalsState(alsoAccountIds = []) {
  const goalsReq = supabase.from('savings_goals').select('*').order('created_at')
  const movesReq = fetchAll(() => supabase.from('goal_moves').select('*'))
  const accounts = await fetchAccountsWithBalances()
  const ids = [...new Set([...accounts.filter((a) => a.type === 'savings').map((a) => a.id), ...alsoAccountIds])]
  const txReq = ids.length
    ? fetchAll(() =>
        supabase
          .from('transactions')
          .select('id, type, amount_cents, date, account_id, to_account_id, goal_id, note, created_at')
          .or(`account_id.in.(${ids.join(',')}),to_account_id.in.(${ids.join(',')})`),
      )
    : []
  const [goalsRes, transactions, moves] = await Promise.all([goalsReq, txReq, movesReq])
  if (goalsRes.error) throw goalsRes.error
  const state = { accounts, transactions, moves }
  const held = holdings(accounts, state.transactions, state.moves)
  const goals = goalsRes.data.map((g) => ({ ...g, saved_cents: held.get(g.id) ?? 0 }))
  const general = { ...GENERAL, saved_cents: held.get(null) }
  const pot = accounts.filter((a) => a.type === 'savings').reduce((s, a) => s + a.balance_cents, 0)
  return { ...state, goals, general, pot }
}

// Same check with fresh data from the server
export async function checkGoals(before, after) {
  return transactionGoalProblem(await fetchGoalsState(), before, after)
}

// Moves money from one goal to another inside savings (null = General savings)
export async function moveBetweenGoals(fromId, toId, cents) {
  const { error } = await supabase.from('goal_moves').insert({ from_goal_id: fromId, to_goal_id: toId, amount_cents: cents, date: todayISO() })
  if (error) throw error
}

