import Avatar, { useProfileLook } from './Avatar'
import Icon from './Icon'
import { goBack, navigate } from '../lib/useRoute'

const TABS = [
  { path: '/home', label: 'Home', icon: 'home' },
  { path: '/transactions', label: 'Transactions', icon: 'list' },
  { path: '/analytics', label: 'Analytics', icon: 'bars' },
  { path: '/savings', label: 'Savings', icon: 'target' },
  { path: '/investments', label: 'Investments', icon: 'invest' },
]

// `navy`: Home's version, white on the navy top (which reaches up behind it) and not sticky; `date` shows as a pill
export function TopBar({ title, back, action, navy = false, date, email }) {
  const look = useProfileLook()
  return (
    <header className={`${navy ? 'relative text-white' : 'sticky bg-paper/90 backdrop-blur'} top-0 z-20 pt-[env(safe-area-inset-top)]`}>
      <div className="relative flex h-14 items-center gap-1 px-2">
        {back ? (
          <button onClick={() => goBack(back)} className={`grid size-11 place-items-center rounded-full ${navy ? 'text-white' : 'text-ink'}`} aria-label="Back">
            <span className={`grid size-9 place-items-center rounded-full ${navy ? 'bg-white/15' : 'bg-card shadow-card'}`}>
              <Icon name="chevronLeft" size={20} />
            </span>
          </button>
        ) : (
          // The LynxOS lynx before the title of each main tab
          <img src={navy ? '/logo-white.png' : '/logo.png'} alt="" className="ml-1 size-8 shrink-0" />
        )}
        <h1 className="flex-1 truncate font-display text-[22px] font-bold tracking-tight">{title}</h1>
        {date && (
          <span className="mr-1 flex shrink-0 items-center gap-1.5 rounded-full bg-white/12 px-3 py-1.5 text-[13px] font-semibold text-white/90">
            <Icon name="calendar" size={14} />
            {date}
          </span>
        )}
        {action}
        {!back && (
          <button onClick={() => navigate('/profile')} className="grid size-11 place-items-center rounded-full" aria-label="Profile">
            <Avatar name={look.name} email={email} photo={look.photo} size={34} className={navy ? 'ring-2 ring-white/25' : 'shadow-[0_6px_14px_-6px_rgba(31,79,224,0.8)]'} />
          </button>
        )}
      </div>
    </header>
  )
}

// Floating frosted pill with the five tabs (icons only), and the + button on its own at the right.
export function TabBar({ route, onAdd }) {
  const current = TABS.findIndex((tab) => route.startsWith(tab.path))
  return (
    <nav className="pointer-events-none fixed inset-x-0 bottom-[max(env(safe-area-inset-bottom),12px)] z-30 px-4">
      <div className="mx-auto flex max-w-lg items-center gap-2.5">
        <ul className="pointer-events-auto relative grid h-[60px] flex-1 grid-cols-5 rounded-[30px] border border-line/90 bg-card/80 px-1.5 shadow-[0_12px_30px_-14px_rgba(11,27,69,0.35)] backdrop-blur-xl">
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute inset-y-1.5 left-1.5 grid w-[calc((100%-12px)/5)] place-items-center transition-[transform,opacity] duration-300 ease-[cubic-bezier(.3,1.3,.5,1)] motion-reduce:transition-none ${
              current < 0 ? 'opacity-0' : ''
            }`}
            style={{ transform: `translateX(${Math.max(current, 0) * 100}%)` }}
          >
            <span className="h-[42px] w-[46px] rounded-[21px] bg-bubble" />
          </span>
          {TABS.map((tab, i) => (
            <li key={tab.path} className="relative grid">
              <button
                onClick={() => navigate(tab.path)}
                className={`grid place-items-center transition-colors ${i === current ? 'text-cobalt' : 'text-muted'}`}
                aria-label={tab.label}
                aria-current={i === current ? 'page' : undefined}
              >
                <Icon name={tab.icon} size={25} strokeWidth={i === current ? 2.3 : 1.9} />
              </button>
            </li>
          ))}
        </ul>
        <button
          onClick={onAdd}
          className="pointer-events-auto grid size-[60px] shrink-0 place-items-center rounded-full bg-cobalt text-white shadow-[0_12px_24px_-10px_rgba(31,79,224,0.75)] active:bg-cobalt-deep"
          aria-label="Add transaction"
        >
          <Icon name="plus" size={28} strokeWidth={2.6} />
        </button>
      </div>
    </nav>
  )
}
