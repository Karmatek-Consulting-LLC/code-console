import { useEffect, useRef, useState } from 'react'
import type { LimitWindow } from '../../shared/types.ts'
import { useConsole } from './ctx.ts'
import { ago, fmtTokens, tokenBreakdown, totalTokens, until } from './util.ts'

/** The line a status line script needs so this app can see plan limits. */
export const STATUSLINE_SNIPPET = `echo "$input" | jq -ce 'select(.rate_limits) | {rate_limits, at: now}' > ~/.code-console/usage.json.tmp 2>/dev/null && mv ~/.code-console/usage.json.tmp ~/.code-console/usage.json`

const WEEK_MS = 7 * 86400_000
const level = (pct: number) => (pct >= 90 ? 'high' : pct >= 75 ? 'warn' : 'ok')

/** A window whose reset time has passed since the reading has started over. */
function current(w: LimitWindow | undefined, now: number): (LimitWindow & { restarted: boolean }) | undefined {
  if (!w) return undefined
  return w.resetsAt && w.resetsAt <= now ? { pct: 0, resetsAt: 0, restarted: true } : { ...w, restarted: false }
}

function Meter({ label, w }: { label: string; w: LimitWindow }) {
  return (
    <span className={`meter ${level(w.pct)}`}>
      <span className="meter-label">{label}</span>
      <span className="meter-bar"><i style={{ width: `${Math.min(100, w.pct)}%` }} /></span>
      <span className="meter-pct">{Math.round(w.pct)}%</span>
    </span>
  )
}

export function Usage() {
  const { snap, actions } = useConsole()
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(Date.now())
  const box = useRef<HTMLDivElement>(null)

  // Reset countdowns only need to move while someone is looking at them.
  useEffect(() => {
    setNow(Date.now())
    if (!open) return
    const tick = window.setInterval(() => setNow(Date.now()), 30_000)
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => { window.clearInterval(tick); document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc) }
  }, [open, snap.limits?.at])

  const limits = snap.limits
  const five = current(limits?.fiveHour, now)
  const week = current(limits?.week, now)

  // Whole-session totals for sessions active this week: a guide to where usage goes, not a bill.
  const byProject = new Map<string, number>()
  for (const s of snap.sessions) {
    if (now - s.lastTs > WEEK_MS) continue
    byProject.set(s.projectId, (byProject.get(s.projectId) ?? 0) + totalTokens(s.tokens))
  }
  const projects = [...byProject].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 6)
  const most = projects[0]?.[1] ?? 0
  const top = snap.sessions.filter((s) => now - s.lastTs <= WEEK_MS && totalTokens(s.tokens) > 0)
    .sort((a, b) => totalTokens(b.tokens) - totalTokens(a.tokens)).slice(0, 5)
  const name = (id: string) => snap.projects.find((p) => p.id === id)?.name ?? id.split('/').pop()

  const row = (label: string, w: ReturnType<typeof current>) => w && (
    <div className={`limit ${level(w.pct)}`}>
      <span className="limit-name">{label}</span>
      <span className="meter-bar wide"><i style={{ width: `${Math.min(100, w.pct)}%` }} /></span>
      <span className="limit-pct">{Math.round(w.pct)}%</span>
      <span className="limit-reset">{w.restarted ? 'Started over since this reading' : w.resetsAt ? `Starts over in ${until(w.resetsAt, now)}` : ''}</span>
    </div>
  )

  return (
    <div className="usage" ref={box}>
      <button className="usage-open" aria-expanded={open} title="Claude usage" onClick={() => setOpen(!open)}>
        {five && <Meter label="5h" w={five} />}
        {week && <Meter label="Week" w={week} />}
        {!five && !week && <span>Usage</span>}
      </button>
      {open && (
        <div className="usage-pop" role="dialog" aria-label="Claude usage">
          <h3>Plan limits</h3>
          {limits ? (
            <>
              {row('5-hour window', five)}
              {row('This week', week)}
              <p className="usage-note">{limits.at ? `Read ${ago(limits.at, now) === 'now' ? 'just now' : `${ago(limits.at, now)} ago`} from Claude Code. ` : ''}It updates whenever a session you have open gets a reply.</p>
            </>
          ) : (
            <>
              <p className="usage-note">Claude Code only reports plan limits to its status line. Add this line to your status line script, after it reads its input into <code>$input</code>, and the meters appear here.</p>
              <pre className="usage-code">{STATUSLINE_SNIPPET}</pre>
              <button className="btn" onClick={() => { void navigator.clipboard.writeText(STATUSLINE_SNIPPET); actions.toast('Copied the status line command.') }}>Copy line</button>
            </>
          )}

          <h3>Tokens this week</h3>
          {projects.length === 0 && <p className="usage-note">No sessions have been active in the last seven days.</p>}
          {projects.map(([id, n]) => (
            <div className="use-row" key={id}>
              <span className="use-name">{name(id)}</span>
              <span className="meter-bar wide plain"><i style={{ width: `${most ? (n / most) * 100 : 0}%` }} /></span>
              <span className="use-n">{fmtTokens(n)}</span>
            </div>
          ))}
          {top.length > 0 && <h3>Largest sessions</h3>}
          {top.map((s) => (
            <button className="use-row use-session" key={s.id} title={tokenBreakdown(s.tokens)} onClick={() => { setOpen(false); actions.previewSession(s) }}>
              <span className="use-name">{s.title}</span>
              <span className="use-n">{fmtTokens(totalTokens(s.tokens))}</span>
            </button>
          ))}
          {projects.length > 0 && <p className="usage-note">Totals for each session active in the last seven days, over its whole life and including its subagents. Most of every total is cached context being re-read, which counts for far less than new input or output.</p>}
        </div>
      )}
    </div>
  )
}
