import { afterEach, describe, expect, it, vi } from 'vitest'
import { isAllowed, fetchPortfolio } from '../api/_jarvis/getquin.js'
import { usdRate } from '../api/_jarvis/rate.js'

afterEach(() => vi.unstubAllGlobals())

describe('isAllowed', () => {
  it('accepts https getquin hosts', () => {
    for (const h of ['getqu.in', 'app.getquin.com', 'getquin.com', 'www.getquin.com']) {
      expect(isAllowed(new URL(`https://${h}/AbC123/`))).toBe(true)
    }
  })
  it('refuses http and other hosts', () => {
    expect(isAllowed(new URL('http://getqu.in/AbC123/'))).toBe(false)
    expect(isAllowed(new URL('https://evil.example.com/'))).toBe(false)
    expect(isAllowed(new URL('https://getquin.com.evil.com/'))).toBe(false)
  })
})

describe('fetchPortfolio', () => {
  it('refuses a link that is not getquin without fetching', async () => {
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    await expect(fetchPortfolio('https://evil.example.com/x')).rejects.toThrow('Not a getquin link.')
    expect(f).not.toHaveBeenCalled()
  })
  it('throws when the page has no portfolio data', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), text: async () => '<html></html>' })))
    await expect(fetchPortfolio('https://getqu.in/AbC123/')).rejects.toThrow('looks different')
  })
})

describe('usdRate', () => {
  it('returns the rate and date', async () => {
    const f = vi.fn(async () => ({ ok: true, json: async () => ({ date: '2026-12-12', rates: { EUR: 0.92 } }) }))
    vi.stubGlobal('fetch', f)
    expect(await usdRate()).toEqual({ rate: 0.92, date: '2026-12-12' })
    expect(String(f.mock.calls[0][0])).toContain('base=USD&symbols=EUR')
  })
  it('returns null when fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    expect(await usdRate()).toBeNull()
  })
  it('returns null on a bad answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })))
    expect(await usdRate()).toBeNull()
  })
})
