// Change areas: one module per kind of change (goal, recurring, pension, broker_cash, account, category).
// To add an area: import it below and add one line to AREAS.
//
// An area module exports:
//   kind                      the pending_changes.kind it handles
//   propose(input, ctx, extras) -> { kind, target_id, payload, snapshot, preview } | { error, choices? }
//   current(db, proposal)     -> re-reads the target from the database. Returns the fresh data, or null.
//                                What "the target" is, is the area's business: target_id may be null
//                                (broker cash entries, a pension month) and then payload says which one.
//   check(ctx, extras, proposal, fresh) -> a refusal sentence, or null when the rules allow it
//                                (extras is always null here: confirm doesn't load them; check uses ctx and fresh)
//   apply(db, proposal, fresh) -> Promise<{ error } | { refuse } | {}>
//                                error = a message string or { message }: a trouble that may pass, so the proposal
//                                goes back to pending and can be tried again.
//                                refuse = a sentence: the database says the change can never go through (a taken
//                                name or month, a category in use), so the proposal is cancelled with that text.
// current() and apply() must THROW on a database error (never return null for a failed read): the
// confirm's outer catch then puts the proposal back to pending. null from current() means "not there".
// Optional:
//   snapshotOf(fresh)         -> what must be unchanged since proposing. Whenever the proposal's snapshot is
//                                not null (creates included, e.g. the brokerCash list as it was), the framework
//                                compares it with snapshotOf(fresh) (default: fresh itself) by deep equality that
//                                ignores key order and treats null = missing. A difference cancels with
//                                "That changed in the app since; nothing was saved." apply receives fresh.
//   creates(proposal)         -> true for a create (default: payload.action === 'create').
//   isSaved(proposal, fresh)  -> true when the create already went through (default: fresh?.id === proposal.id).
//
// Creates: the proposal id is the new row's id. current() returns whatever the area needs to re-check (for a
// create it may be the row with id = proposal.id, or other data, or null). Only isSaved() true answers "Saved."
// without applying; otherwise check() runs (e.g. one pension entry per month refuses a second).
// Edits and removals: current() returns null when the target is gone, which counts as changed.
//
// confirm_change order: claim -> current -> (create already saved? "Saved.") -> snapshot -> check -> apply.
// A refusal or a changed target cancels the proposal; an error puts it back to pending.
import * as goal from './goal.js'
import * as recurring from './recurring.js'
import * as pension from './pension.js'
import * as broker_cash from './broker-cash.js'
import * as account from './account.js'
import * as category from './category.js'

export const AREAS = { goal, recurring, pension, broker_cash, account, category }

export function proposeIn(kind, input, ctx, extras) {
  const area = AREAS[kind]
  if (!area) return { error: `Unknown change area "${kind}".` }
  return area.propose(input, ctx, extras)
}
