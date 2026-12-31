import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { OpenSessionOptions, SessionInfo, Snapshot, Task } from '../../shared/types.ts'
import { Board } from './Board.tsx'
import { ConfirmDialog, type Ask } from './ConfirmDialog.tsx'
import { ConsoleCtx, type Actions, type Tab } from './ctx.ts'
import { Palette } from './Palette.tsx'
import { PlanEditor } from './PlanEditor.tsx'
import { PlansList, SessionsList, WorktreesList } from './Sidebar.tsx'
import { TerminalPane } from './Terminal.tsx'
import { Usage } from './Usage.tsx'
import { BOARD, close, emptyWorkspace, focus, initialWorkspace, open, patch, step, toggleSplit, type Workspace } from './tabs.ts'
import { Transcript } from './Transcript.tsx'
import { api, baseName, lampOf } from './util.ts'

type View = 'sessions' | 'worktrees' | 'plans'
type TermTab = Extract<Tab, { kind: 'term' }>

const VIEWS: { id: View; label: string }[] = [
  { id: 'sessions', label: 'Sessions' },
  { id: 'worktrees', label: 'Worktrees' },
  { id: 'plans', label: 'Plans' },
]

export function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  // The task board opens at launch unless it was closed last time.
  const [ws, setWs] = useState<Workspace>(() => (localStorage.getItem('tasks') === 'closed' ? emptyWorkspace : initialWorkspace))
  const { tabs, activeId, splitId } = ws
  const [view, setView] = useState<View>('sessions')
  const [palette, setPalette] = useState(false)
  const [toast, setToast] = useState('')
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [scopeChoice, setScopeChoice] = useState(() => localStorage.getItem('scope') ?? '')
  const [sidebar, setSidebar] = useState(() => localStorage.getItem('sidebar') !== 'hidden')
  // A remembered project that no longer has any sessions falls back to showing everything.
  const scope = snap && !snap.projects.some((p) => p.id === scopeChoice) ? '' : scopeChoice
  const pickScope = (id: string) => { setScopeChoice(id); localStorage.setItem('scope', id) }
  const toggleSidebar = useCallback(() => setSidebar((on) => { localStorage.setItem('sidebar', on ? 'hidden' : 'shown'); return !on }), [])

  // Handlers registered once read the latest state through this ref.
  const boardOpen = tabs.some((t) => t.id === 'board')
  useEffect(() => { localStorage.setItem('tasks', boardOpen ? 'open' : 'closed') }, [boardOpen])
  const live = useRef({ snap, tabs, activeId, splitId, scope })
  live.current = { snap, tabs, activeId, splitId, scope }

  useEffect(() => {
    void api.getState().then(setSnap)
    return api.onState(setSnap)
  }, [])

  const say = useCallback((message: string) => {
    setToast(message)
    window.setTimeout(() => setToast((t) => (t === message ? '' : t)), 5000)
  }, [])

  const focusTab = useCallback((id: string) => setWs((w) => focus(w, id)), [])

  // Terminals opened by a single click that have not been used yet. Kept outside React
  // state so the bookkeeping is exact even when several clicks land before a re-render.
  const temporary = useRef(new Set<string>())
  // Sessions being opened right now, so a double-click cannot start the same one twice.
  const opening = useRef(new Map<string, { keep: boolean }>())
  // Counts single clicks; a slow open that has been overtaken by a later click is dropped.
  const clicks = useRef(0)

  const closeTab = useCallback((id: string) => {
    // Ending the terminal is harmless if it has already gone, or if the tab is not a terminal.
    api.kill(id)
    temporary.current.delete(id)
    setWs((w) => close(w, id))
  }, [])

  const keepTab = useCallback((id: string) => {
    if (!temporary.current.delete(id)) return
    api.keep(id)
    setWs((w) => patch(w, id, (t) => (t.kind === 'term' ? { ...t, transient: false } : t)))
  }, [])

  const addTerm = useCallback((tab: TermTab) => {
    if (tab.transient) {
      // Only one temporary tab at a time, so browsing the list never piles up sessions.
      for (const old of temporary.current) api.kill(old)
      const olds = [...temporary.current]
      temporary.current = new Set([tab.id])
      setWs((w) => open(olds.reduce(close, w), tab))
    } else {
      setWs((w) => open(w, tab))
    }
  }, [])

  /**
   * Opens a Claude session in a terminal tab: a new one when `resume` is absent.
   * Resolves to the session id, or null if it could not be opened.
   */
  const openClaude = useCallback(async (
    opts: OpenSessionOptions, title: string, onFail?: (elsewhere: boolean) => void,
  ): Promise<string | null> => {
    const key = opts.resume
    if (key) {
      const pending = opening.current.get(key)
      // Already on its way. A second, deliberate request just means "keep this tab".
      if (pending) { if (!opts.transient) pending.keep = true; return key }
      opening.current.set(key, { keep: !opts.transient })
    }
    const click = opts.transient ? ++clicks.current : 0
    setToast(`Opening ${title}`)
    const result = await api.openSession(opts)
    setToast((t) => (t === `Opening ${title}` ? '' : t))
    const keep = key ? opening.current.get(key)?.keep ?? !opts.transient : true
    if (key) opening.current.delete(key)
    if ('error' in result) {
      if (onFail) onFail(Boolean(result.elsewhere))
      if (!result.elsewhere || !onFail) say(result.error)
      return null
    }
    const id = result.pty.id
    if (!keep && click !== clicks.current) {
      // Another session was clicked while this one was opening; let it go.
      api.kill(id)
      return null
    }
    if (keep) api.keep(id)
    addTerm({
      id, kind: 'term', ptyId: id, ptyKind: 'claude', cwd: opts.cwd, startedAt: Date.now(),
      title: result.copy ? `${title} (copy)` : title, sessionId: result.sessionId || undefined, transient: !keep,
    })
    return result.sessionId || null
  }, [addTerm, say])

  const actions: Actions = useMemo(() => ({
    openSession(s) {
      const here = live.current.tabs.find((t) => t.kind === 'term' && t.sessionId === s.id && !t.exited)
      if (here) { focusTab(here.id); return }
      // If it cannot be opened (in use in another terminal, or its folder is gone),
      // the conversation is still worth showing.
      void openClaude({ cwd: s.cwd, resume: s.id, transient: true }, s.title, () => actions.previewSession(s))
    },
    previewSession(s) {
      setWs((w) => open(w, { id: 'preview', kind: 'transcript', sessionId: s.id }))
    },
    resumeSession(s) {
      const here = live.current.tabs.find((t) => t.kind === 'term' && t.sessionId === s.id && !t.exited)
      if (here) { keepTab(here.id); focusTab(here.id); return }
      // An explicit request may open a separate copy of a session that is in use elsewhere.
      void openClaude({ cwd: s.cwd, resume: s.id, allowCopy: true }, s.title)
    },
    newSession(cwd, opts = {}) {
      void openClaude({ cwd, name: opts.name, prompt: opts.prompt }, opts.name || `New session in ${baseName(cwd)}`).then((sessionId) => {
        if (!sessionId || !opts.taskId) return
        const task = live.current.snap?.tasks.find((t) => t.id === opts.taskId)
        if (task) actions.saveTask({ ...task, status: task.status === 'backlog' ? 'active' : task.status, sessionIds: [...task.sessionIds, sessionId] })
      })
    },
    newShell(cwd) {
      void api.spawn({ kind: 'shell', cwd }).then((result) => {
        if ('error' in result) { say(result.error); return }
        addTerm({ id: result.id, kind: 'term', ptyId: result.id, ptyKind: 'shell', cwd, title: baseName(cwd), startedAt: Date.now() })
      })
    },
    openPlan(planId) {
      const id = `plan:${planId}`
      setWs((w) => (w.tabs.some((t) => t.id === id) ? focus(w, id) : open(w, { id, kind: 'plan', planId })))
    },
    async newPlan(title = 'Untitled plan', body = '', projectId = live.current.scope) {
      try {
        const plan = await api.savePlan({ title, body: body || `# ${title}\n\n`, projectId })
        setSnap((s) => (s ? { ...s, plans: [plan, ...s.plans.filter((p) => p.id !== plan.id)] } : s))
        actions.openPlan(plan.path)
        return plan.path
      } catch {
        say('Could not create the plan file in ~/.code-console/plans.')
        return null
      }
    },
    openBoard(taskId) {
      if (taskId !== undefined) setSelectedTaskId(taskId)
      setWs((w) => open(w, BOARD))
    },
    saveTask(task: Task) {
      // Update the screen first; the saved copy arrives with the next snapshot.
      setSnap((s) => {
        if (!s) return s
        const exists = s.tasks.some((t) => t.id === task.id)
        return { ...s, tasks: exists ? s.tasks.map((t) => (t.id === task.id ? task : t)) : [...s.tasks, task] }
      })
      void api.saveTask(task)
    },
    removeTask(id) {
      setSnap((s) => (s ? { ...s, tasks: s.tasks.filter((t) => t.id !== id) } : s))
      setSelectedTaskId((cur) => (cur === id ? null : cur))
      void api.removeTask(id)
    },
    askDeleteSession(s) { setAsk({ kind: 'session', sessionId: s.id }) },
    askRemoveWorktree(projectId, path) { setAsk({ kind: 'worktree', projectId, path }) },
    toast: say,
  }), [focusTab, openClaude, addTerm, keepTab, say])

  useEffect(() => api.onPtyExit((id, code) => {
    temporary.current.delete(id)
    setWs((w) => {
      const tab = w.tabs.find((t) => t.id === id)
      if (!tab || tab.kind !== 'term') return w
      // A clean exit closes the tab, like a normal terminal. A failure, or anything that
      // ends within a few seconds of starting, stays so that what it printed can be read.
      const quick = Date.now() - tab.startedAt < 4000
      return code === 0 && !quick ? close(w, id) : patch(w, id, (t) => ({ ...t, exited: true }))
    })
  }), [])

  /** The directory new sessions start in: wherever the tab in front is working. */
  const currentCwd = useCallback((): string => {
    const { snap: s, tabs: ts, activeId: id } = live.current
    const tab = ts.find((t) => t.id === id)
    if (tab?.kind === 'term') return tab.cwd
    if (tab?.kind === 'transcript') {
      const session = s?.sessions.find((x) => x.id === tab.sessionId)
      const project = s?.projects.find((p) => p.id === session?.projectId)
      if (session && project?.exists) return project.worktrees.some((w) => w.path === session.worktreePath && w.exists) ? session.worktreePath : project.id
    }
    // Otherwise the project in view, or failing that wherever work happened most recently.
    const inScope = s?.projects.find((p) => p.id === live.current.scope && p.exists)
    if (inScope) return inScope.id
    const recent = s?.sessions.find((x) => s.projects.find((p) => p.id === x.projectId)?.exists)
    return recent?.projectId || s?.home || '/'
  }, [])

  useEffect(() => api.onMenu((action) => {
    if (action === 'new-session') actions.newSession(currentCwd())
    else if (action === 'new-shell') actions.newShell(currentCwd())
    else if (action === 'close-tab') closeTab(live.current.activeId)
    else if (action === 'palette') setPalette((p) => !p)
    else if (action === 'board') actions.openBoard()
    else if (action === 'sidebar') toggleSidebar()
    else if (action === 'refresh') void api.refresh()
    else if (action === 'next-tab') setWs((w) => step(w, 1))
    else if (action === 'prev-tab') setWs((w) => step(w, -1))
    else if (action === 'split') setWs(toggleSplit)
  }), [actions, closeTab, currentCwd, focusTab])

  if (!snap) return <div className="boot">Reading your Claude sessions</div>

  const sessionById = new Map(snap.sessions.map((s) => [s.id, s]))
  const working = snap.sessions.filter((s) => lampOf(s) === 'working').length
  const waiting = snap.sessions.filter((s) => lampOf(s) === 'waiting').length

  const tabLabel = (t: Tab): { title: string; lamp?: SessionInfo } => {
    if (t.kind === 'board') return { title: 'Tasks' }
    if (t.kind === 'plan') return { title: snap.plans.find((p) => p.path === t.planId)?.title || 'Plan' }
    if (t.kind === 'transcript') { const s = sessionById.get(t.sessionId); return { title: s?.title || 'Session', lamp: s } }
    const s = t.sessionId ? sessionById.get(t.sessionId) : undefined
    return { title: s?.title || t.title, lamp: s }
  }

  return (
    <ConsoleCtx.Provider value={{ snap, actions, selectedTaskId, scope }}>
      <div className={`app ${sidebar ? '' : 'no-side'}`}>
        <header className="titlebar">
          <button className="side-toggle" aria-pressed={sidebar} aria-label={sidebar ? 'Hide sidebar' : 'Show sidebar'} title={`${sidebar ? 'Hide' : 'Show'} sidebar (⌘\\)`} onClick={toggleSidebar}><i /></button>
          <span className="brand">Code Console</span>
          <select className="scope" value={scope} onChange={(e) => pickScope(e.target.value)} aria-label="Project in view" title="Narrow sessions, worktrees, tasks and plans to one project">
            <option value="">All projects</option>
            {recentProjects(snap).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button className={`tasks-open ${boardOpen ? 'on' : ''}`} title="Tasks (⌘B)" onClick={() => actions.openBoard()}>Tasks</button>
          <button className="search" onClick={() => setPalette(true)}>
            <span>Search sessions or run a command</span><kbd>⌘K</kbd>
          </button>
          <Usage />
          <span className="tally">
            {working > 0 && <span className="tally-item"><i className="lamp working" />{working} working</span>}
            {waiting > 0 && <span className="tally-item"><i className="lamp waiting" />{waiting} need{waiting === 1 ? 's' : ''} you</span>}
          </span>
        </header>

        <aside className="side" hidden={!sidebar}>
          <nav className="views" role="tablist">
            {VIEWS.map((v) => (
              <button key={v.id} role="tab" aria-selected={view === v.id} className={view === v.id ? 'on' : ''} onClick={() => setView(v.id)}>{v.label}</button>
            ))}
          </nav>
          {view === 'sessions' && <SessionsList activeSessionId={activeSession(tabs, activeId)} />}
          {view === 'worktrees' && <WorktreesList />}
          {view === 'plans' && <PlansList />}
        </aside>

        <main className="work">
          <div className="tabs" role="tablist">
            {tabs.map((t) => {
              const { title, lamp } = tabLabel(t)
              const on = t.id === activeId || t.id === splitId
              return (
                <div key={t.id} role="tab" aria-selected={on} tabIndex={0}
                  className={`tab ${on ? 'on' : ''} ${t.kind === 'term' && t.exited ? 'ended' : ''} ${t.id === 'preview' || (t.kind === 'term' && t.transient) ? 'preview' : ''}`}
                  onDoubleClick={() => keepTab(t.id)}
                  onClick={() => focusTab(t.id)} onKeyDown={(e) => { if (e.key === 'Enter') focusTab(t.id) }}
                  onAuxClick={(e) => { if (e.button === 1) closeTab(t.id) }} title={title}>
                  {t.kind === 'term' && t.ptyKind === 'shell' ? <span className="glyph">$</span> : lamp ? <i className={`lamp ${lampOf(lamp)}`} /> : null}
                  <span className="tab-title">{title}</span>
                  <button className="x" aria-label={`Close ${title}`} onClick={(e) => { e.stopPropagation(); closeTab(t.id) }}>×</button>
                </div>
              )
            })}
            <button className="tab-add" title="New Claude session (⌘T)" aria-label="New Claude session" onClick={() => actions.newSession(currentCwd())}>+</button>
          </div>

          <div className={`panes ${splitId ? 'split' : ''}`}>
            {tabs.length === 0 && (
              <section className="pane nothing">
                <p>Nothing is open. Pick a session from the list, or start here.</p>
                <div className="nothing-actions">
                  <button className="btn primary" onClick={() => actions.newSession(currentCwd())}>New Claude session</button>
                  <button className="btn" onClick={() => actions.openBoard()}>Open tasks</button>
                </div>
              </section>
            )}
            {tabs.map((t) => {
              const shown = t.id === activeId || t.id === splitId
              const cls = `pane ${shown ? '' : 'hidden'} ${t.id === splitId ? 'right' : ''}`
              return (
                <section key={t.kind === 'transcript' ? `preview:${t.sessionId}` : t.id} className={cls}>
                  {t.kind === 'board' && <Board />}
                  {t.kind === 'term' && <TerminalPane ptyId={t.ptyId} visible={shown} focused={t.id === activeId && !palette && !ask} onUse={() => keepTab(t.id)} />}
                  {t.kind === 'transcript' && <Transcript sessionId={t.sessionId} />}
                  {t.kind === 'plan' && <PlanEditor planId={t.planId} onGone={() => closeTab(t.id)} onMoved={(to) => { closeTab(t.id); actions.openPlan(to) }} />}
                </section>
              )
            })}
          </div>
        </main>

        {palette && <Palette cwd={currentCwd()} onClose={() => setPalette(false)} />}
        {ask && (
          <ConfirmDialog ask={ask} onClose={() => setAsk(null)}
            closeSessionTabs={(sessionId) => {
              const mine = live.current.tabs.filter((t) => (t.kind === 'term' || t.kind === 'transcript') && t.sessionId === sessionId)
              for (const t of mine) closeTab(t.id)
              return mine.some((t) => t.kind === 'term' && !t.exited)
            }} />
        )}
        {toast && <div className="toast" role="status">{toast}</div>}
      </div>
    </ConsoleCtx.Provider>
  )
}

/** Projects ordered by most recent session, which is the order people look for them in. */
function recentProjects(snap: Snapshot) {
  const order = new Map<string, number>()
  for (const s of snap.sessions) if (!order.has(s.projectId)) order.set(s.projectId, order.size)
  return [...snap.projects].sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9))
}

function activeSession(tabs: Tab[], activeId: string): string | undefined {
  const t = tabs.find((x) => x.id === activeId)
  return t && (t.kind === 'term' || t.kind === 'transcript') ? t.sessionId : undefined
}
