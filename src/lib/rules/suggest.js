// Past names → the category last used with them, to suggest a category while typing a name.
// `rows` are transactions { note, type, category_id } newest first. The name is stored in the note.
export function nameHistoryFrom(rows) {
  const history = new Map()
  for (const t of rows) {
    const key = `${t.type}|${t.note.trim().toLowerCase()}`
    if (!history.has(key)) history.set(key, t.category_id) // most recent wins
  }
  return history
}

export function suggestCategory(history, type, name) {
  const typed = name.trim().toLowerCase()
  if (!history || typed.length < 2) return null
  const exact = history.get(`${type}|${typed}`)
  if (exact) return exact
  if (typed.length < 3) return null
  for (const [key, categoryId] of history) {
    if (key.startsWith(`${type}|${typed}`)) return categoryId
  }
  return null
}
