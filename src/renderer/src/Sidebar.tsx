import { useMemo, useState } from 'react'
import type { Project, SessionInfo } from '../../shared/types.ts'
import { useConsole } from './ctx.ts'
import { clickIntent, type ClickIntent } from './tabs.ts'
import { ago, api, baseName, isRunning, LAMP_LABEL, lampOf, matches, tilde } from './util.ts'

const PER_PROJECT = 6

export function SessionRow({ s, active, showProject, bare }: { s: SessionInfo; active?: boolean; showProject?: boolean; /** Leave out the delete control. */ bare?: boolean }) {
  const { actions } = useConsole()
  const lamp = lampOf(s)
  const act = (intent: ClickIntent) => (intent === 'preview' ? actions.previewSession(s) : intent === 'keep' ? actions.resumeSession(s) : actions.openSession(s))
  const where = showProject ? `${baseName(s.projectId)} / ${s.branch || 'no branch'}` : s.branch
  const row = (
    <button className={`row ${active ? 'on' : ''}`} onClick={(e) => act(clickIntent(e))}
      // Middle-click opens a new tab too, as it does on a link.
      onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); act('keep') } }}
      title={`${s.title}\n${LAMP_LABEL[lamp]}${s.live?.detail ? `: ${s.live.detail}` : ''}\nClick to open in a terminal, ⌘-click to open in its own tab, Option-click to read the conversation`}>
      <i className={`lamp ${lamp}`} aria-label={LAMP_LABEL[lamp]} />
      <span className="row-main">
        <span className="row-title">{s.title}</span>
        {where && <span className="row-sub ref">{where}</span>}
      </span>
      <span className="row-age">{ago(s.lastTs)}</span>
    </button>
  )
  if (bare) return row
  return (
    <div className="row-wrap">
      {row}
      <button className="x row-del" title="Delete session" aria-label={`Delete ${s.title}`} onClick={() => actions.askDeleteSession(s)}>×</button>
    </div>
  )
}

export function SessionsList({ activeSessionId }: { activeSessionId?: string }) {
  const { snap, actions, scope } = useConsole()
  const [q, setQ] = useState('')
  const [runningOnly, setRunningOnly] = useState(false)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})

  const shown = useMemo(
    () => snap.sessions.filter((s) => (!scope || s.projectId === scope) && matches(s, q) && (!runningOnly || isRunning(s))),
    [snap.sessions, q, runningOnly, scope],
  )
  const waiting = shown.filter((s) => lampOf(s) === 'waiting')
  const groups = useMemo(() => {
    const m = new Map<string, SessionInfo[]>()
    for (const s of shown) (m.get(s.projectId) ?? m.set(s.projectId, []).get(s.projectId)!).push(s)
    return [...m.entries()]
  }, [shown])
  const projects = new Map(snap.projects.map((p) => [p.id, p]))
  // With one project in view there is nothing to fold away or cut short.
  const filtering = Boolean(q) || runningOnly || Boolean(scope)

  return (
    <div className="list">
      <div className="list-tools">
        <input className="filter" placeholder="Filter by title, branch or project" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter sessions" />
        <label className="check"><input type="checkbox" checked={runningOnly} onChange={(e) => setRunningOnly(e.target.checked)} />Running</label>
      </div>
      <div className="scroll">
        {waiting.length > 0 && (
          <section className="group needs">
            <h3 className="group-head static"><span className="group-name">Needs you</span><span className="count">{waiting.length}</span></h3>
            {waiting.map((s) => <SessionRow key={s.id} s={s} active={s.id === activeSessionId} showProject={!scope} />)}
          </section>
        )}
        {groups.map(([pid, list]) => {
          const project = projects.get(pid)
          // The three most recently used projects start open; filtering opens everything.
          const isOpen = open[pid] ?? (filtering || groups.findIndex(([id]) => id === pid) < 3)
          const all = expanded[pid] || filtering
          const visible = all ? list : list.slice(0, PER_PROJECT)
          return (
            <section className="group" key={pid}>
              <h3 className="group-head">
                <button className="group-toggle" aria-expanded={isOpen} onClick={() => setOpen({ ...open, [pid]: !isOpen })}>
                  <span className={`caret ${isOpen ? 'open' : ''}`} />
                  <span className="group-name">{project?.name ?? baseName(pid)}</span>
                  <span className="count">{list.length}</span>
                </button>
                {project?.exists && (
                  <button className="mini" title={`New Claude session in ${tilde(pid, snap.home)}`} aria-label={`New session in ${project.name}`} onClick={() => actions.newSession(pid)}>+</button>
                )}
              </h3>
              {isOpen && visible.map((s) => <SessionRow key={s.id} s={s} active={s.id === activeSessionId} />)}
              {isOpen && !all && list.length > PER_PROJECT && (
                <button className="more" onClick={() => setExpanded({ ...expanded, [pid]: true })}>Show all {list.length}</button>
              )}
            </section>
          )
        })}
        {shown.length === 0 && (
          <p className="empty">{snap.sessions.length ? 'No sessions match. Clear the filter to see everything.' : 'No Claude sessions found yet. Press ⌘T to start one.'}</p>
        )}
      </div>
    </div>
  )
}

function NewWorktree({ project }: { project: Project }) {
  const { actions } = useConsole()
  const [name, setName] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (name === null) return <button className="mini text" onClick={() => setName('')}>New worktree</button>
  const create = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    const result = await api.createWorktree(project.id, name.trim())
    setBusy(false)
    if ('error' in result) { actions.toast(result.error); return }
    setName(null)
    actions.newSession(result.path)
  }
  return (
    <form className="inline-form" onSubmit={(e) => { e.preventDefault(); void create() }}>
      <input autoFocus className="filter" placeholder="Branch name" value={name} disabled={busy} aria-label="New worktree branch name"
        onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setName(null) }} />
      <button className="mini text" type="submit" disabled={busy || !name.trim()}>{busy ? 'Creating' : 'Create and start'}</button>
    </form>
  )
}

export function WorktreesList() {
  const { snap, actions, scope } = useConsole()
  const repos = snap.projects.filter((p) => p.isGit && p.exists && (!scope || p.id === scope))
  const byWorktree = useMemo(() => {
    const m = new Map<string, SessionInfo[]>()
    for (const s of snap.sessions) if (s.worktreePath) (m.get(s.worktreePath) ?? m.set(s.worktreePath, []).get(s.worktreePath)!).push(s)
    return m
  }, [snap.sessions])
  // Repositories with the most recent activity first.
  const latest = (p: Project) => Math.max(0, ...p.worktrees.map((w) => byWorktree.get(w.path)?.[0]?.lastTs ?? 0))
  const ordered = [...repos].sort((a, b) => latest(b) - latest(a))

  return (
    <div className="list">
      <div className="scroll">
        {ordered.map((p) => (
          <section className="group" key={p.id}>
            <h3 className="group-head static">
              <span className="group-name">{p.name}</span>
              <NewWorktree project={p} />
            </h3>
            {p.worktrees.map((w) => {
              const sessions = byWorktree.get(w.path) ?? []
              const running = sessions.filter(isRunning).length
              return (
                <div className={`wt ${w.exists ? '' : 'gone'}`} key={w.path}>
                  <div className="wt-head">
                    <span className="ref wt-branch" title={tilde(w.path, snap.home)}>{w.branch || w.head}</span>
                    {w.isMain && <span className="tag">main checkout</span>}
                    <span className="wt-actions">
                      <button className="mini text" disabled={!w.exists} onClick={() => actions.newSession(w.path)}>Claude</button>
                      <button className="mini text" disabled={!w.exists} onClick={() => actions.newShell(w.path)}>Shell</button>
                      {!w.isMain && <button className="mini text" onClick={() => actions.askRemoveWorktree(p.id, w.path)}>Remove</button>}
                    </span>
                  </div>
                  <div className="wt-facts">
                    {!w.exists && <span className="warn">Folder is missing</span>}
                    {w.exists && <span className={w.dirty ? 'warn' : ''}>{w.dirty ? `${w.dirty} uncommitted` : 'Clean'}</span>}
                    {w.ahead > 0 && <span>{w.ahead} to push</span>}
                    {w.behind > 0 && <span>{w.behind} behind</span>}
                    <span>{sessions.length} session{sessions.length === 1 ? '' : 's'}{running ? `, ${running} running` : ''}</span>
                  </div>
                  {sessions.slice(0, 3).map((s) => <SessionRow key={s.id} s={s} />)}
                </div>
              )
            })}
          </section>
        ))}
        {ordered.length === 0 && scope && <p className="empty">This project is not a git repository, so it has no worktrees.</p>}
        {ordered.length === 0 && !scope && <p className="empty">No git repositories yet. Worktrees appear here once a session has run inside a repository.</p>}
      </div>
    </div>
  )
}

export function PlansList() {
  const { snap, actions, scope } = useConsole()
  const mine = snap.plans.filter((p) => p.source === 'console' && (!scope || p.projectId === scope))
  // Plans from Claude's plan mode are not tied to a project, so they only appear when viewing everything.
  const claude = scope ? [] : snap.plans.filter((p) => p.source === 'claude')
  const projectName = (id: string) => snap.projects.find((p) => p.id === id)?.name ?? baseName(id)
  const row = (p: (typeof snap.plans)[number]) => (
    <button className="row" key={p.source + p.id} onClick={() => actions.openPlan(p.path)}>
      <span className="row-main"><span className="row-title">{p.title}</span>{!scope && p.projectId && <span className="row-sub">{projectName(p.projectId)}</span>}</span>
      <span className="row-age">{ago(p.updatedAt)}</span>
    </button>
  )
  return (
    <div className="list">
      <div className="list-tools">
        <button className="btn" onClick={() => void actions.newPlan()}>New plan</button>
      </div>
      <div className="scroll">
        {mine.length > 0 && <section className="group"><h3 className="group-head static"><span className="group-name">My plans</span></h3>{mine.map(row)}</section>}
        {claude.length > 0 && <section className="group"><h3 className="group-head static"><span className="group-name">Written by Claude</span></h3>{claude.map(row)}</section>}
        {mine.length + claude.length === 0 && <p className="empty">{scope ? `No plans for ${projectName(scope)} yet. A plan is a Markdown file you can hand to a session.` : 'Plans are Markdown files you can hand to a session. Create one to get started.'}</p>}
      </div>
    </div>
  )
}
