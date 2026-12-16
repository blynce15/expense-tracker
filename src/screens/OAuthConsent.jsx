import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useSession } from '../lib/useSession'
import Login from './Login'

// Where Supabase's OAuth server sends the owner to approve an app (Claude) that wants to use LynxOS data.
// Signed out: the normal login first (the address stays, so the page continues after sign-in).
const authorizationId = () => new URLSearchParams(window.location.search).get('authorization_id')

export default function OAuthConsent() {
  const session = useSession()
  if (session === undefined) return null
  if (!session) return <Login />
  return <Consent email={session.user.email} />
}

function Shell({ children }) {
  return (
    <main className="flex min-h-dvh flex-col justify-center bg-paper px-6 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="mx-auto w-full max-w-sm">
        <img src="/logo.png" alt="" className="mx-auto mb-3 size-20" />
        {children}
      </div>
    </main>
  )
}

// Host of the address the approval sends the owner back to (raw text if it can't be read)
function hostOf(uri) {
  try {
    return new URL(uri).host
  } catch {
    return String(uri ?? '')
  }
}

const isClaudeHost = (host) => /^([a-z0-9-]+\.)*claude\.(ai|com)$/i.test(host.split(':')[0])

function Consent({ email }) {
  const id = authorizationId()
  // undefined = loading, otherwise { details } or { error }
  const [state, setState] = useState(undefined)
  const [busy, setBusy] = useState(null) // 'allow' | 'deny'
  const [failed, setFailed] = useState(null)
  const deciding = useRef(false)

  useEffect(() => {
    if (!id) {
      setState({ error: 'No authorization id in the link.' })
      return
    }
    let cancelled = false
    supabase.auth.oauth
      .getAuthorizationDetails(id)
      .then(({ data, error }) => {
        if (cancelled) return
        if (error || !data) return setState({ error: error?.message ?? 'No details came back.' })
        // Already approved before: straight back to the app
        if (data.redirect_url && !data.authorization_id) return window.location.assign(data.redirect_url)
        setState({ details: data })
      })
      .catch((e) => !cancelled && setState({ error: e?.message ?? String(e) }))
    return () => {
      cancelled = true
    }
  }, [id])

  async function decide(kind) {
    if (deciding.current) return
    deciding.current = true
    setBusy(kind)
    setFailed(null)
    try {
      const call = kind === 'allow' ? supabase.auth.oauth.approveAuthorization : supabase.auth.oauth.denyAuthorization
      const { data, error } = await call.call(supabase.auth.oauth, id, { skipBrowserRedirect: true })
      if (error || !data?.redirect_url) throw new Error(error?.message ?? 'No redirect came back.')
      window.location.assign(data.redirect_url)
    } catch (e) {
      setFailed(e?.message ?? String(e))
      setBusy(null)
      deciding.current = false
    }
  }

  if (state === undefined || (state?.details?.redirect_url && !state.details.authorization_id)) return null

  if (state.error) {
    return (
      <Shell>
        <div className="rounded-[24px] bg-card p-4 shadow-card">
          <p className="text-[17px] font-semibold text-ink">This sign-in link isn't valid any more. Start again from Claude.</p>
          <p className="mt-2 text-sm break-words text-muted">{state.error}</p>
        </div>
      </Shell>
    )
  }

  const { details } = state
  const name = details.client?.name || ''
  const host = hostOf(details.redirect_uri)
  const foreign = !isClaudeHost(host)
  const allowClass = foreign
    ? 'border border-line bg-card text-ink'
    : 'bg-cobalt text-white'
  const denyClass = foreign
    ? 'bg-cobalt text-white'
    : 'border border-line bg-card text-ink'
  return (
    <Shell>
      <h1 className="h-section text-center">Connect {name || 'this app'} to LynxOS</h1>
      <p className="mt-2 text-center text-[15px] text-muted">{name || 'This app'} wants to use your LynxOS data.</p>
      <p className="mt-1 mb-6 text-center text-sm break-words text-muted">It will send you back to {host}</p>
      <p className="mb-4 text-center text-sm font-semibold break-words text-ink">
        Only allow if you just pressed Connect in your own Claude. Never for a link someone sent you.
      </p>
      {foreign && (
        <div className="mb-4 rounded-[24px] bg-warn-bg p-4 shadow-card">
          <p className="text-[15px] font-semibold text-loss">This isn't Claude. Only allow if you started this yourself.</p>
        </div>
      )}
      <div className="rounded-[24px] bg-card p-4 shadow-card">
        <ul className="space-y-3 text-[15px] text-ink">
          <li className="flex gap-3">
            <span className="mt-0.5 text-cobalt">•</span>
            Read your accounts, transactions, goals and recurring payments
          </li>
          <li className="flex gap-3">
            <span className="mt-0.5 text-cobalt">•</span>
            Propose changes that you confirm in the chat
          </li>
        </ul>
      </div>
      <p className="mt-4 text-center text-xs break-words text-muted">Signed in as {email}</p>
      {failed && <p className="mt-3 text-center text-sm text-loss">{failed}</p>}
      <div className="mt-5 space-y-3">
        <button
          onClick={() => decide('allow')}
          disabled={!!busy}
          className={`flex w-full items-center justify-center gap-2 rounded-xl py-3.5 text-base font-semibold disabled:opacity-60 ${allowClass}`}
        >
          {busy === 'allow' && <span className="size-4 animate-spin rounded-full border-2 border-current/40 border-t-current" />}
          Allow
        </button>
        <button
          onClick={() => decide('deny')}
          disabled={!!busy}
          className={`w-full rounded-xl py-3.5 text-base font-semibold disabled:opacity-60 ${denyClass}`}
        >
          Deny
        </button>
      </div>
    </Shell>
  )
}
