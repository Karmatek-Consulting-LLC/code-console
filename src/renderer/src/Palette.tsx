import { useEffect, useMemo, useRef, useState } from 'react'
import { useConsole } from './ctx.ts'
import { ago, api, baseName, LAMP_LABEL, lampOf, matches } from './util.ts'

interface Item { key: string; label: string; hint: string; lamp?: string; run: () => void }

export function Palette({ cwd, onClose }: { cwd: string; onClose: () => void }) {
  const { snap, actions } = useConsole()
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const listRef = useRef<HTMLUListElement>(null)

  const items = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const hit = (text: string) => words.every((w) => text.toLowerCase().includes(w))
    const here = baseName(cwd)
    const commands: Item[] = [
      { key: 'c:new', label: `New Claude session in ${here}`, hint: '⌘T', run: () => actions.newSession(cwd) },
      { key: 'c:shell', label: `New shell in ${here}`, hint: '⇧⌘T', run: () => actions.newShell(cwd) },
      { key: 'c:board', label: 'Open task board', hint: '⌘B', run: () => actions.openBoard() },
      { key: 'c:plan', label: 'New plan', hint: '', run: () => void actions.newPlan() },
      { key: 'c:refresh', label: 'Refresh sessions and git status', hint: '⌘R', run: () => void api.refresh() },
    ].filter((c) => hit(c.label))
    const projects: Item[] = !words.length ? [] : snap.projects.filter((p) => p.exists && hit(`new session ${p.name}`)).slice(0, 5)
      .map((p) => ({ key: `p:${p.id}`, label: `New Claude session in ${p.name}`, hint: 'Project', run: () => actions.newSession(p.id) }))
    const sessions: Item[] = snap.sessions.filter((s) => matches(s, q)).slice(0, words.length ? 14 : 6)
      .map((s) => ({ key: `s:${s.id}`, label: s.title, hint: `${baseName(s.projectId)}  ${ago(s.lastTs)}`, lamp: lampOf(s), run: () => actions.openSession(s) }))
    const plans: Item[] = !words.length ? [] : snap.plans.filter((p) => hit(p.title)).slice(0, 5)
      .map((p) => ({ key: `l:${p.path}`, label: p.title, hint: 'Plan', run: () => actions.openPlan(p.path) }))
    return [...commands, ...projects, ...sessions, ...plans]
  }, [q, snap, cwd, actions])

  useEffect(() => setAt(0), [q])
  useEffect(() => { listRef.current?.children[at]?.scrollIntoView({ block: 'nearest' }) }, [at])

  const run = (item?: Item) => { if (item) { onClose(); item.run() } }

  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-label="Search and commands" onMouseDown={(e) => e.stopPropagation()}>
        <input autoFocus value={q} placeholder="Search sessions, projects and plans, or type a command" onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose()
            else if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(i + 1, items.length - 1)) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)) }
            else if (e.key === 'Enter') run(items[at])
          }} />
        <ul ref={listRef} role="listbox">
          {items.map((it, i) => (
            <li key={it.key} role="option" aria-selected={i === at} className={i === at ? 'on' : ''} onMouseEnter={() => setAt(i)} onClick={() => run(it)}>
              {it.lamp ? <i className={`lamp ${it.lamp}`} aria-label={LAMP_LABEL[it.lamp as keyof typeof LAMP_LABEL]} /> : <span className="glyph">›</span>}
              <span className="p-label">{it.label}</span>
              <span className="p-hint">{it.hint}</span>
            </li>
          ))}
          {items.length === 0 && <li className="p-none">Nothing matches “{q}”.</li>}
        </ul>
      </div>
    </div>
  )
}
