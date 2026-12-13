// Investments page: reads the owner's public getquin share page (e.g. https://getqu.in/AbC123/) and returns
// the portfolio's current value, how much went in, each position (with today's move), closed positions,
// every trade (activity), the value over time for each chart period, and the money put in each month.
// getquin has no public API, so this reads the data the share page itself carries (Next.js __NEXT_DATA__)
// and its trades from getquin's data service; if getquin changes either, the app falls back to what it
// tracks itself.
// GET /api/getquin?url=<share link> with the user's login token (only signed-in users can use it).
// GET /api/getquin?isin=<isin>&currency=EUR|USD: one position's daily price over the last year (its page).
//
// Needs these Vercel settings: VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY (only to check the login;
// the secret key isn't needed here).

import { createClient } from '@supabase/supabase-js'
import { isAllowed, fetchPortfolio, priceSeries } from './_jarvis/getquin.js'

export default async function handler(req, res) {
  if (!process.env.VITE_SUPABASE_URL || !process.env.VITE_SUPABASE_PUBLISHABLE_KEY) return res.status(500).json({ error: 'Not set up in Vercel.' })

  const token = (req.headers.authorization || '').replace(/^Bearer /, '')
  const db = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } })
  const { data: auth, error: authError } = token ? await db.auth.getUser(token) : { data: null }
  if (authError || !auth?.user) return res.status(401).json({ error: 'Please sign in again.' })

  // GET /api/getquin?isin=US30303M1027&currency=USD → { prices } (one position's page)
  if (req.query.isin) {
    const isin = String(req.query.isin)
    const currency = String(req.query.currency || 'EUR')
    if (!/^[A-Z0-9.-]{2,20}$/.test(isin) || !['EUR', 'USD'].includes(currency)) return res.status(400).json({ error: 'Unknown position.' })
    try {
      const prices = await priceSeries(isin, currency)
      res.setHeader('cache-control', 'private, max-age=3600')
      return res.status(200).json({ prices })
    } catch (e) {
      return res.status(502).json({ error: e.message || 'Couldn’t read getquin.' })
    }
  }

  let link
  try {
    link = new URL(String(req.query.url || ''))
    if (!isAllowed(link)) throw new Error()
  } catch {
    return res.status(400).json({ error: 'That isn’t a getquin share link.' })
  }

  try {
    const portfolio = await fetchPortfolio(link.href)
    res.setHeader('cache-control', 'no-store')
    return res.status(200).json(portfolio)
  } catch (e) {
    return res.status(502).json({ error: e.message || 'Couldn’t read getquin.' })
  }
}
