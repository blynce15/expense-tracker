import { lazy, Suspense, useEffect, useLayoutEffect, useState } from 'react'
import { TabBar, TopBar } from './components/AppShell'
import Icon from './components/Icon'
import LockScreen from './components/LockScreen'
import { lockSettings, shouldLockOnLeave } from './lib/applock'
import './lib/theme'
import { EASE_LEAVE, EASE_SHEET, useExit } from './lib/exit'
import { formatTodayLabel } from './lib/dates'
import { ensureDefaultCategories } from './lib/defaults'
import { activeFilterCount, EMPTY_FILTER } from './lib/filters'
import { fetchLastUsedAccountId, fetchLookups, lookupCache } from './lib/lookups'
import { needsOnboarding } from './lib/onboarding'
import { fetchProfile } from './lib/profile'
import { syncReminders } from './lib/push'
import { navigate, useRoute } from './lib/useRoute'
import { useOnline } from './lib/useOnline'
import { useSession } from './lib/useSession'
import Home from './screens/Home'
import Login from './screens/Login'
import TransactionSheet from './screens/TransactionSheet'

// Every other screen is its own piece of code, loaded the first time it's needed, so the app starts with
// only Home and Add. Once the app is up, the rest load quietly in the background (see preloadScreens).
const load = {
  accounts: () => import('./screens/Accounts'),
  analytics: () => import('./screens/Analytics'),
  analyticsCategories: () => import('./screens/AnalyticsCategories'),
  analyticsIncome: () => import('./screens/AnalyticsIncome'),
  analyticsRecurring: () => import('./screens/AnalyticsRecurring'),
  analyticsSaving: () => import('./screens/AnalyticsSaving'),
  analyticsSpending: () => import('./screens/AnalyticsSpending'),
  analyticsTrends: () => import('./screens/AnalyticsTrends'),
  categories: () => import('./screens/Categories'),
  investments: () => import('./screens/Investments'),
  onboarding: () => import('./screens/Onboarding'),
  recurring: () => import('./screens/Recurring'),
  savings: () => import('./screens/Savings'),
  settings: () => import('./screens/Settings'),
  transactions: () => import('./screens/Transactions'),
}
const named = (loader, name) => lazy(() => loader().then((m) => ({ default: m[name] })))
const Accounts = lazy(load.accounts)
const Analytics = lazy(load.analytics)
const AnalyticsCategories = lazy(load.analyticsCategories)
const CategoryDetail = named(load.analyticsCategories, 'CategoryDetail')
const AnalyticsIncome = lazy(load.analyticsIncome)
const AnalyticsRecurring = lazy(load.analyticsRecurring)
const AnalyticsSaving = lazy(load.analyticsSaving)
const AnalyticsSpending = lazy(load.analyticsSpending)
const AnalyticsTrends = lazy(load.analyticsTrends)
const Categories = lazy(load.categories)
const Investments = lazy(load.investments)
const InvestmentsRefresh = named(load.investments, 'InvestmentsRefresh')
const Onboarding = lazy(load.onboarding)
const Recurring = lazy(load.recurring)
const Savings = lazy(load.savings)
const Settings = lazy(load.settings)
const Transactions = lazy(load.transactions)

function preloadScreens() {
  const all = () => Object.entries(load).forEach(([name, loader]) => name !== 'onboarding' && loader().catch(() => {}))
  setTimeout(all, 1200)
}

const OAuthConsent = lazy(() => import('./screens/OAuthConsent'))

// The OAuth consent page (Claude asking to connect) is a plain page with no tab bar or app lock.
function App() {
  if (window.location.pathname === '/oauth/consent') {
    return (
      <Suspense fallback={null}>
        <OAuthConsent />
      </Suspense>
    )
  }
  return <AppMain />
}

function AppMain() {
  const session = useSession()
  const route = useRoute()
  const online = useOnline()
  const [adding, setAdding] = useState(false)
  // App lock: locked when the app starts and every time you come back to it
  const [locked, setLocked] = useState(() => !!lockSettings())
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden' && shouldLockOnLeave()) setLocked(true)
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])
  // Bumped after a save so screens reload their data
  const [dataVersion, setDataVersion] = useState(0)
  // Transactions filter lives here so it's kept when switching tabs
  const [txFilter, setTxFilter] = useState(EMPTY_FILTER)
  const [filterOpen, setFilterOpen] = useState(false)
  // undefined while checking, then true for a new user who still has to set up
  const [onboarding, setOnboarding] = useState(undefined)

  const userId = session?.user.id
  useEffect(() => {
    if (!userId) return
    setOnboarding(undefined)
    fetchProfile()
      .then(needsOnboarding)
      .catch((e) => {
        console.error('Onboarding check:', e)
        return false
      })
      .then((isNew) => {
        setOnboarding(isNew)
        // New users choose their categories during setup
        if (isNew) return
        preloadScreens()
        // Load accounts/categories early so the Add screen opens instantly
        return ensureDefaultCategories().then(() => Promise.all([fetchLookups(), fetchLastUsedAccountId()]))
      })
      .catch((e) => console.error('Startup data:', e))
  }, [userId])

  // Keep this phone's reminder address fresh: at start and whenever the app comes back (at most once an hour)
  useEffect(() => {
    if (!userId) return
    const sync = () => {
      if (document.visibilityState === 'visible') syncReminders().catch((e) => console.error('Reminders sync:', e))
    }
    const t = setTimeout(sync, 3000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearTimeout(t)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [userId])

  if (session === undefined) return null
  if (!session) return <Login />
  if (onboarding === undefined) return null
  if (onboarding) {
    return (
      <Suspense fallback={null}>
        <Onboarding
          email={session.user.email}
          onDone={() => {
            setOnboarding(false)
            setDataVersion((v) => v + 1)
            navigate('/home')
            preloadScreens()
          }}
        />
      </Suspense>
    )
  }

  const screen = screenFor(route, session, dataVersion, { txFilter, setTxFilter, filterOpen, setFilterOpen })
  const kind = navKind(route)

  return (
    <div className="min-h-full overflow-x-clip">
      <Page key={route} route={route} kind={kind}>
        <TopBar
          title={screen.title}
          back={screen.back}
          action={screen.action && <Suspense fallback={null}>{screen.action}</Suspense>}
          navy={screen.navy}
          date={screen.date}
          email={session.user.email}
        />
        {!online && (
          <p role="status" className="mx-4 mb-2 rounded-xl bg-ink px-4 py-2.5 text-sm text-paper">
            You're offline. Your data will load again when you're back online.
          </p>
        )}
        <main>
          <Suspense fallback={null}>{screen.body}</Suspense>
        </main>
      </Page>
      <TabBar route={route} onAdd={() => setAdding(true)} />
      {locked && lockSettings() && <LockScreen email={session.user.email} onUnlock={() => setLocked(false)} />}
      {adding && (
        <TransactionSheet
          transaction={null}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false)
            setDataVersion((v) => v + 1)
          }}
        />
      )}
    </div>
  )
}

// ---------- Moving between pages ----------
// How deep a page is: the five tabs are 0, a page opened from one is 1, and so on. Going deeper slides the new
// page in from the right (push), going back slides the old one away (pop), tab to tab is a quick fade.
function depthOf(route) {
  if (route.startsWith('/analytics/categories/')) return 3
  if (route === '/analytics/categories') return 2
  if (route.startsWith('/analytics/')) return 1
  if (route === '/profile') return 1
  if (route.startsWith('/settings/') || route === '/recurring') return 2
  return 0
}
const nav = { route: null, kind: 'tab', scroll: new Map() }
function navKind(route) {
  if (nav.route !== route) {
    const from = nav.route === null ? 0 : depthOf(nav.route)
    const to = depthOf(route)
    nav.kind = nav.route === null ? 'none' : to > from ? 'push' : to < from ? 'pop' : 'tab'
    nav.route = route
  }
  return nav.kind
}

// One page (top bar + content). When it is replaced, a frozen copy plays the other half of the move:
// it steps back to the left under a pushed page, or slides away to the right when you go back.
function Page({ route, kind, children }) {
  const ref = useExit(
    (ghost) => {
      if (nav.kind === 'pop') {
        ghost.style.zIndex = '25'
        ghost.style.boxShadow = '-20px 0 40px -24px rgba(11,27,69,0.5)'
        return ghost.animate([{ transform: 'translateX(100%)' }], { duration: 300, easing: EASE_LEAVE, fill: 'forwards' })
      }
      ghost.style.zIndex = '-1'
      return ghost.animate([{ transform: 'translateX(-22%)', filter: 'brightness(0.9)' }], { duration: 400, easing: EASE_SHEET, fill: 'forwards' })
    },
    { flow: true, when: () => nav.kind === 'push' || nav.kind === 'pop' },
  )
  // A new page starts at its top; going back returns to where you were on the page before
  useLayoutEffect(() => {
    const y = kind === 'pop' ? (nav.scroll.get(route) ?? 0) : 0
    window.scrollTo(0, y)
    if (y) requestAnimationFrame(() => window.scrollTo(0, y))
    const onScroll = () => nav.scroll.set(route, window.scrollY)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [route, kind])
  const move = kind === 'push' ? 'nav-push' : kind === 'pop' ? 'nav-pop' : kind === 'tab' ? 'nav-tab' : ''
  return (
    <div ref={ref} className={`min-h-dvh bg-paper pb-[calc(6rem+max(env(safe-area-inset-bottom),12px))] ${move}`}>
      {children}
    </div>
  )
}

function screenFor(route, session, dataVersion, tx) {
  // One category's analytics: #/analytics/categories/<id> ("none" = no category)
  if (route.startsWith('/analytics/categories/')) {
    const id = route.slice('/analytics/categories/'.length)
    const cat = lookupCache.lookups?.categories.find((c) => c.id === id)
    const title = cat ? `${cat.icon} ${cat.name}` : id === 'none' ? 'No category' : 'Category'
    return { title, back: '/analytics/categories', navy: true, body: <CategoryDetail key={`${id}-${dataVersion}`} id={id} /> }
  }
  // Investments → Pension; "?update" (from the monthly reminder) opens the update sheet
  if (route.startsWith('/investments/pension')) {
    return { title: 'Investments', body: <Investments key={`pension-${dataVersion}`} part="pension" /> }
  }
  switch (route) {
    case '/transactions': {
      const active = activeFilterCount(tx.txFilter)
      return {
        title: 'Transactions',
        action: (
          <button
            onClick={() => tx.setFilterOpen(true)}
            className={`relative grid h-11 w-10 place-items-center rounded-full ${active ? 'text-cobalt' : 'text-muted'}`}
            aria-label="Filters"
          >
            <Icon name="sliders" size={22} />
            {active > 0 && (
              <span className="absolute top-1.5 right-1.5 grid size-4 place-items-center rounded-full bg-cobalt text-[10px] font-bold text-white">
                {active}
              </span>
            )}
          </button>
        ),
        body: (
          <Transactions
            key={dataVersion}
            filter={tx.txFilter}
            onFilterChange={tx.setTxFilter}
            filterOpen={tx.filterOpen}
            onFilterClose={() => tx.setFilterOpen(false)}
          />
        ),
      }
    }
    case '/analytics':
      return { title: 'Analytics', navy: true, body: <Analytics key={dataVersion} /> }
    case '/analytics/categories':
      return { title: 'Categories', back: '/analytics/spending', navy: true, body: <AnalyticsCategories key={dataVersion} /> }
    case '/analytics/saving':
      return { title: 'Savings & Investments', back: '/analytics', navy: true, body: <AnalyticsSaving key={dataVersion} /> }
    case '/analytics/trends':
      return { title: 'Over time', back: '/analytics', navy: true, body: <AnalyticsTrends key={dataVersion} /> }
    case '/analytics/spending':
      return { title: 'Spending', back: '/analytics', navy: true, body: <AnalyticsSpending key={dataVersion} /> }
    case '/analytics/income':
      return { title: 'Income', back: '/analytics', navy: true, body: <AnalyticsIncome key={dataVersion} /> }
    case '/analytics/recurring':
      return { title: 'Recurring', back: '/analytics', navy: true, body: <AnalyticsRecurring key={dataVersion} /> }
    case '/savings':
      return { title: 'Savings', navy: true, body: <Savings key={dataVersion} /> }
    case '/investments':
      return { title: 'Investments', action: <InvestmentsRefresh />, body: <Investments key={dataVersion} part="portfolio" /> }
    case '/profile':
      return { title: 'Profile', back: '/home', body: <Settings session={session} /> }
    case '/settings/accounts':
      return { title: 'Accounts & cards', back: '/profile', body: <Accounts key={dataVersion} /> }
    case '/settings/categories':
      return { title: 'Categories', back: '/profile', body: <Categories /> }
    case '/recurring':
      return {
        title: 'Recurring',
        back: '/profile',
        action: (
          <button
            onClick={() => window.dispatchEvent(new Event('recurring:add'))}
            className="mr-1 grid size-10 place-items-center rounded-full bg-cobalt text-white shadow-[0_8px_16px_-8px_rgba(31,79,224,0.8)] active:bg-cobalt-deep"
            aria-label="Add recurring payment"
          >
            <Icon name="plus" size={22} strokeWidth={2.4} />
          </button>
        ),
        body: <Recurring key={dataVersion} />,
      }
    default:
      return {
        title: 'Home',
        navy: true,
        date: formatTodayLabel(),
        body: (
          <Home
            key={dataVersion}
            onSeeAccount={(id) => {
              tx.setTxFilter({ ...EMPTY_FILTER, accountIds: [id] })
              navigate('/transactions')
            }}
          />
        ),
      }
  }
}

export default App
