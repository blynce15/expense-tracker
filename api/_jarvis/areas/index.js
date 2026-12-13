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
//   apply(db, proposal, fresh) -> Promise<{ error } | {}>   (error = a message string or { message })
// Optional:
//   snapshotOf(fresh)         -> what must be unchanged since proposing. When the proposal's snapshot is
//                                not null, the framework compares JSON of proposal.snapshot with
//                                JSON of snapshotOf(fresh) (default: fresh itself). A different one cancels
//                                with "That changed in the app since; nothing was saved."
//   creates(proposal)         -> true for a create (default: payload.action === 'create').
//
// Creates: the proposal id is the new row's id. For a create, current() returns the row whose id is
// proposal.id (or null when it does not exist yet). An existing row means an earlier confirm already saved
// it, so confirm answers "Saved." and does not apply again. Creates have snapshot null.
// Edits and removals: current() returns null when the target is gone, which counts as changed.
//
// confirm_change order: claim -> current -> (create exists? "Saved.") -> snapshot -> check -> apply.
// A refusal or a changed target cancels the proposal; an apply error puts it back to pending.
export const AREAS = {}

export function proposeIn(kind, input, ctx, extras) {
  const area = AREAS[kind]
  if (!area) return { error: `Unknown change area "${kind}".` }
  return area.propose(input, ctx, extras)
}
