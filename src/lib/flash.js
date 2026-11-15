// The transaction that was saved a moment ago, so the lists can show where it landed (it drops in with a
// brief highlight). Forgotten after a few seconds.
let fresh = null

export function markNew(id) {
  if (id) fresh = { id, at: Date.now() }
}

export function isNew(id) {
  return !!fresh && fresh.id === id && Date.now() - fresh.at < 4000
}
