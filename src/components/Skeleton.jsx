// The grey shape of a page while its numbers load, instead of a blank screen. It only shows after a short
// moment (so a page that loads at once never flashes it).

const WAIT = 'animate-[fade-in_250ms_150ms_backwards]'

// Lines on a coloured top, where the title, big amount and pill will be
export function SkeletonHero({ className = '' }) {
  return (
    <div className={`${WAIT} ${className}`} aria-hidden="true">
      <div className="skeleton-navy h-3 w-24" />
      <div className="skeleton-navy mt-3 h-9 w-48 rounded-xl" />
      <div className="skeleton-navy mt-3.5 h-6 w-32 rounded-full" />
    </div>
  )
}

function Card({ children, className = '' }) {
  return <div className={`rounded-[24px] bg-card p-4 shadow-card ${className}`}>{children}</div>
}

function Rows({ n }) {
  return (
    <Card className="space-y-4">
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="flex items-center gap-3">
          <div className="skeleton size-10 shrink-0 rounded-[13px]" />
          <div className="min-w-0 flex-1">
            <div className="skeleton h-3" style={{ width: `${62 - i * 9}%` }} />
            <div className="skeleton mt-2 h-2.5" style={{ width: `${38 - i * 4}%` }} />
          </div>
          <div className="skeleton h-3.5 w-14" />
        </div>
      ))}
    </Card>
  )
}

// Cards under the top: a summary card, then a list. `overlap`: the first card sits on the coloured top's edge.
// `flush`: the page already has its side margins.
export function SkeletonBody({ overlap = false, flush = false, summary = true, rows = 3, className = '' }) {
  return (
    <div className={`${WAIT} space-y-3 ${flush ? '' : 'px-4'} ${overlap ? 'relative z-10 -mt-[76px]' : ''} ${className}`} role="status" aria-label="Loading">
      {summary && (
        <Card>
          <div className="skeleton h-3 w-28" />
          <div className="skeleton mt-3 h-7 w-40 rounded-xl" />
          <div className="skeleton mt-4 h-2.5" />
          <div className="skeleton mt-2.5 h-2.5 w-4/5" />
        </Card>
      )}
      {rows > 0 && <Rows n={rows} />}
    </div>
  )
}

// A whole page with the navy top (Home, Savings)
export function NavySkeleton({ background = 'radial-gradient(120% 90% at 85% 0%, #22408f 0%, #0b1b45 55%, #070d24 100%)' }) {
  return (
    <div className="pb-6">
      <div
        className="-mt-[calc(3.5rem+env(safe-area-inset-top))] rounded-b-[34px] px-5 pt-[calc(3.5rem+env(safe-area-inset-top))] pb-[92px] text-white"
        style={{ background }}
      >
        <SkeletonHero className="min-h-[138px] pt-5" />
      </div>
      <SkeletonBody overlap />
    </div>
  )
}
