// The app's one switch: a pill with a white thumb that slides to the chosen option.
// options: [{ value, label, extra (shown after the label, e.g. a count or a dot), disabled }]
// tone: 'line' on the page, 'paper' inside a white card, 'navy' on a coloured top. size: 'md' | 'sm'.
// `fit`: only as wide as its options (otherwise it fills the row). `tabs`: announce it as tabs.
export default function Segmented({ options, value, onChange, tone = 'line', size = 'md', fit = false, tabs = true, label, className = '' }) {
  const index = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  )
  const pad = size === 'sm' ? 3 : 4
  const track = tone === 'navy' ? 'bg-white/12' : tone === 'paper' ? 'bg-paper' : 'bg-line/60'
  const thumb = tone === 'navy' ? 'bg-white' : 'bg-card shadow-[0_2px_6px_rgba(11,27,69,0.14)]'
  const on = tone === 'navy' ? 'text-[#0b1b45]' : 'text-ink'
  const off = tone === 'navy' ? 'text-white/75' : 'text-muted'
  const text = size === 'sm' ? 'py-1.5 text-[13px] font-semibold' : 'py-[9px] text-[15px] font-bold'
  return (
    <div
      role={tabs ? 'tablist' : 'group'}
      aria-label={label}
      className={`relative ${fit ? 'inline-grid' : 'grid'} shrink-0 auto-cols-fr grid-flow-col rounded-full ${track} ${className}`}
      style={{ padding: pad }}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute rounded-full transition-transform duration-300 ease-arrive ${thumb}`}
        style={{ top: pad, bottom: pad, left: pad, width: `calc((100% - ${pad * 2}px) / ${options.length})`, transform: `translateX(${index * 100}%)` }}
      />
      {options.map((o) => {
        const picked = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role={tabs ? 'tab' : undefined}
            aria-selected={tabs ? picked : undefined}
            aria-pressed={tabs ? undefined : picked}
            disabled={o.disabled}
            onClick={() => !picked && onChange(o.value)}
            className={`no-press relative z-10 flex items-center justify-center gap-1.5 rounded-full whitespace-nowrap transition-colors duration-200 disabled:opacity-30 ${text} ${fit ? 'px-3.5' : 'px-1.5'} ${picked ? on : off}`}
          >
            {o.label}
            {o.extra}
          </button>
        )
      })}
    </div>
  )
}
