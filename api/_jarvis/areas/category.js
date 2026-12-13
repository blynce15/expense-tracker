import { resolve } from '../match.js'

// Categories (Profile → Categories, CategoryForm): create, edit, archive, unarchive, delete.
// payload.action: create | edit | archive | unarchive | delete. A create uses the proposal id as the new row's id.
export const kind = 'category'

// Copied from src/screens/Categories.jsx (a UI file, so it can't be imported here)
const DEFAULT_ICON = '📦'
const DEFAULT_COLOR = '#1f9d55' // the app's first category colour
const COLORS = ['#1f9d55', '#e8590c', '#1f4fe0', '#6741d9', '#495057', '#d6336c', '#0c8599', '#f08c00', '#1c7ed6', '#c23b22', '#0f8a5f', '#868e96']
const FIELDS = ['id', 'name', 'icon', 'color', 'kind', 'archived', 'sort_order']

const DUPLICATE = 'You already have a category with that name.'
const USED = 'This category is used by transactions, so it can’t be deleted. Archive it instead.'
const HEX = /^#[0-9a-f]{6}$/i

const pick = (row) => (row ? Object.fromEntries(FIELDS.map((f) => [f, row[f] ?? null])) : null)
const label = (c) => `${c.icon || DEFAULT_ICON} ${c.name}`

// The database's unique (user, kind, name): exact, case-sensitive
const taken = (ctx, kindOf, name, exceptId) => ctx.allCategories.some((c) => c.kind === kindOf && c.name === name && c.id !== exceptId)

function colorOf(v) {
  if (v === undefined || v === null || v === '') return {}
  if (typeof v === 'string' && HEX.test(v.trim())) return { color: v.trim().toLowerCase() }
  return { error: `Give the colour as a hex code like #1f9d55. The app's categories use: ${COLORS.join(', ')}.` }
}

function proposeCreate(input, ctx) {
  const name = String(input.name ?? '').trim()
  if (!name) return { error: 'Give the category a name.' }
  if (input.kind !== 'expense' && input.kind !== 'income') return { error: 'Kind must be expense or income.' }
  const c = colorOf(input.color)
  if (c.error) return c
  if (taken(ctx, input.kind, name)) return { error: DUPLICATE }
  const icon = String(input.icon ?? '').trim() || DEFAULT_ICON
  // New categories go to the end of their list
  const sort_order = Math.max(0, ...ctx.allCategories.filter((x) => x.kind === input.kind).map((x) => x.sort_order ?? 0)) + 1
  const payload = { action: 'create', name, kind: input.kind, icon, color: c.color ?? DEFAULT_COLOR, sort_order }
  return { kind, target_id: null, payload, snapshot: null, preview: `New ${input.kind} category: ${icon} ${name}` }
}

function pickCategory(ctx, input) {
  const r = resolve(ctx.allCategories, input.category, 'category')
  return r.error ? r : { cat: r.item }
}

function proposeEdit(input, ctx) {
  const e = pickCategory(ctx, input)
  if (e.error) return e
  const cur = e.cat
  const changes = {}
  const lines = []
  if (input.name !== undefined) {
    const name = String(input.name ?? '').trim()
    if (!name) return { error: 'Give the category a name.' }
    if (name !== cur.name) {
      if (taken(ctx, cur.kind, name, cur.id)) return { error: DUPLICATE }
      changes.name = name
      lines.push(`Name: ${cur.name} → ${name}`)
    }
  }
  if (input.icon !== undefined) {
    const icon = String(input.icon ?? '').trim() || DEFAULT_ICON
    if (icon !== (cur.icon || DEFAULT_ICON)) { changes.icon = icon; lines.push(`Icon: ${cur.icon || DEFAULT_ICON} → ${icon}`) }
  }
  if (input.color !== undefined) {
    const c = colorOf(input.color)
    if (c.error) return c
    if (c.color && c.color !== (cur.color ?? '').toLowerCase()) { changes.color = c.color; lines.push(`Colour: ${cur.color ?? 'none'} → ${c.color}`) }
  }
  if (!lines.length) return { error: `Nothing to change on ${cur.name}.` }
  return { kind, target_id: cur.id, payload: { action: 'edit', changes }, snapshot: pick(cur), preview: [`Change category ${label(cur)}`, ...lines].join('\n') }
}

function proposeArchive(action, input, ctx) {
  const e = pickCategory(ctx, input)
  if (e.error) return e
  const cur = e.cat
  const archive = action === 'archive'
  if (!!cur.archived === archive) return { error: archive ? `${cur.name} is already archived.` : `${cur.name} isn't archived.` }
  if (!archive && taken(ctx, cur.kind, cur.name, cur.id)) return { error: DUPLICATE }
  return { kind, target_id: cur.id, payload: { action, changes: { archived: archive } }, snapshot: pick(cur), preview: `${archive ? 'Archive' : 'Unarchive'} category ${label(cur)}` }
}

function proposeDelete(input, ctx) {
  const e = pickCategory(ctx, input)
  if (e.error) return e
  const cur = e.cat
  return { kind, target_id: cur.id, payload: { action: 'delete' }, snapshot: pick(cur), preview: `Delete category ${label(cur)}. This can't be undone.` }
}

export function propose(input, ctx) {
  switch (input?.action) {
    case 'create': return proposeCreate(input, ctx)
    case 'edit': return proposeEdit(input, ctx)
    case 'archive':
    case 'unarchive': return proposeArchive(input.action, input, ctx)
    case 'delete': return proposeDelete(input, ctx)
    default: return { error: 'Category action must be one of: create, edit, archive, unarchive, delete.' }
  }
}

async function inUse(db, table, id) {
  const { data, error } = await db.from(table).select('id').eq('category_id', id).limit(1)
  if (error) throw new Error(error.message)
  return (data?.length ?? 0) > 0
}

// create: the row with this proposal's id; the others: the target row (a delete also says whether anything uses it).
// null = not there. Throws on a database error.
export async function current(db, p) {
  const id = p.payload.action === 'create' ? p.id : p.target_id
  const { data, error } = await db.from('categories').select('*').eq('id', id).maybeSingle()
  if (error) throw new Error(error.message)
  if (!data || p.payload.action !== 'delete') return data
  const used = (await inUse(db, 'transactions', id)) || (await inUse(db, 'recurring_payments', id))
  return { ...data, used }
}

export const snapshotOf = (fresh) => pick(fresh)

export function check(ctx, extras, p, fresh) {
  const { action } = p.payload
  if (action === 'delete') return fresh?.used ? USED : null
  if (action === 'create') return taken(ctx, p.payload.kind, p.payload.name) ? DUPLICATE : null
  const name = p.payload.changes.name ?? (action === 'unarchive' ? fresh.name : null)
  return name && taken(ctx, fresh.kind, name, p.target_id) ? DUPLICATE : null
}

export async function apply(db, p) {
  const t = db.from('categories')
  if (p.payload.action === 'create') {
    const { name, kind: k, icon, color, sort_order } = p.payload
    const res = await t.insert({ id: p.id, name, kind: k, icon, color, sort_order })
    if (res.error?.code === '23505') {
      // our own earlier try (the id is there), or another category with that name
      const { data, error } = await db.from('categories').select('id').eq('id', p.id).maybeSingle()
      if (error) return { error: error.message }
      return data ? {} : { refuse: DUPLICATE }
    }
    return res.error ? { error: res.error.message } : {}
  }
  const res = p.payload.action === 'delete' ? await t.delete().eq('id', p.target_id).select('id') : await t.update(p.payload.changes).eq('id', p.target_id).select('id')
  if (res.error?.code === '23503') return { refuse: USED }
  if (res.error?.code === '23505') return { refuse: DUPLICATE }
  if (res.error) return { error: res.error.message }
  return res.data?.length ? {} : { error: 'That category is no longer there.' }
}
