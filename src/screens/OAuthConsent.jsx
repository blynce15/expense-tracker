import { useEffect, useState } from 'react'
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

function Consent({ email }) {
  const id = authorizationId()
  // undefined = loading, otherwise { details } or { error }
  const [state, setState] = useState(undefined)
  const [busy, setBusy] = useState(null) // 'allow' | 'deny'
  const [failed, setFailed] = useState(null)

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
    }
  }

  if (state === undefined || state?.details?.redirect_url) return null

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
  const name = details.client?.name || 'An app'
  return (
    <Shell>
      <h1 className="h-section text-center">Connect Claude to LynxOS</h1>
      <p className="mt-2 mb-6 text-center text-[15px] text-muted">{name} wants to use your LynxOS data.</p>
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
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-cobalt py-3.5 text-base font-semibold text-white disabled:opacity-60"
        >
          {busy === 'allow' && <span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />}
          Allow
        </button>
        <button
          onClick={() => decide('deny')}
          disabled={!!busy}
          className="w-full rounded-xl border border-line bg-card py-3.5 text-base font-semibold text-ink disabled:opacity-60"
        >
          Deny
        </button>
      </div>
    </Shell>
  )
}
