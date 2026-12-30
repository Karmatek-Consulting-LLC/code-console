import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SessionInfo, Snapshot, SpawnOptions, Task } from '../../shared/types.ts'
import { Board } from './Board.tsx'
import { ConfirmDialog, type Ask } from './ConfirmDialog.tsx'
import { ConsoleCtx, type Actions, type Tab } from './ctx.ts'
import { Palette } from './Palette.tsx'
import { PlanEditor } from './PlanEditor.tsx'
import { PlansList, SessionsList, WorktreesList } from './Sidebar.tsx'
import { TerminalPane } from './Terminal.tsx'
import { Transcript } from './Transcript.tsx'
import { api, baseName, isRunning, lampOf, uid } from './util.ts'

type View = 'sessions' | 'worktrees' | 'plans'
type TermTab = Extract<Tab, { kind: 'term' }>

const VIEWS: { id: View; label: string }[] = [
  { id: 'sessions', label: 'Sessions' },
  { id: 'worktrees', label: 'Worktrees' },
  { id: 'plans', label: 'Plans' },
]

export function App() {
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [tabs, setTabs] = useState<Tab[]>([{ id: 'board', kind: 'board' }])
  const [activeId, setActiveId] = useState<string>('board')
  const [splitId, setSplitId] = useState<string | null>(null)
  const [view, setView] = useState<View>('sessions')
  const [palette, setPalette] = useState(false)
  const [toast, setToast] = useState('')
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [ask, setAsk] = useState<Ask | null>(null)

  // Handlers registered once read the latest state through this ref.
  const live = useRef({ snap, tabs, activeId, splitId })
  live.current = { snap, tabs, activeId, splitId }

  useEffect(() => {
    void api.getState().then(setSnap)
    return api.onState(setSnap)
  }, [])

  const say = useCallback((message: string) => {
    setToast(message)
    window.setTimeout(() => setToast((t) => (t === message ? '' : t)), 5000)
  }, [])

  const focusTab = useCallback((id: string) => {
    // Picking the tab shown in the right pane swaps the two panes rather than hiding one.
    const { activeId: current, splitId: split } = live.current
    if (split === id) setSplitId(current)
    setActiveId(id)
  }, [])

  const closeTab = useCallback((id: string) => {
    if (id === 'board') return
    const { tabs: ts, activeId: current, splitId: split } = live.current
    const tab = ts.find((t) => t.id === id)
    if (!tab) return
    if (tab.kind === 'term' && !tab.exited) api.kill(tab.ptyId)
    const rest = ts.filter((t) => t.id !== id)
    setTabs(rest)
    if (split === id) setSplitId(null)
    if (current === id) {
      const i = ts.findIndex((t) => t.id === id)
      const next = split && split !== id ? split : (rest[Math.min(i, rest.length - 1)] ?? rest[0]).id
      if (next === split) setSplitId(null)
      setActiveId(next)
    }
  }, [])

  const startTerm = useCallback(async (opts: SpawnOptions, meta: Pick<TermTab, 'title' | 'sessionId' | 'transient'>): Promise<boolean> => {
    const result = await api.spawn(opts)
    if ('error' in result) { say(result.error); return false }
    // Only one temporary tab at a time, so browsing the list never piles up Claude processes.
    if (meta.transient) {
      for (const t of live.current.tabs) if (t.kind === 'term' && t.transient) closeTab(t.id)
    }
    const tab: TermTab = { id: result.id, kind: 'term', ptyId: result.id, ptyKind: opts.kind, cwd: opts.cwd, ...meta }
    setTabs((ts) => [...ts, tab])
    focusTab(tab.id)
    return true
  }, [closeTab, focusTab, say])

  const keepTab = useCallback((id: string) => {
    setTabs((ts) => (ts.some((t) => t.id === id && t.kind === 'term' && t.transient)
      ? ts.map((t) => (t.id === id && t.kind === 'term' ? { ...t, transient: false } : t))
      : ts))
  }, [])

  /** Starts the right kind of terminal for a session. Resolves false if it could not start. */
  const launch = useCallback((s: SessionInfo, transient: boolean): Promise<boolean> => {
    const home = live.current.snap?.home || '/'
    if (s.live?.background && s.live.jobId && isRunning(s)) {
      // A background session is already running; join it rather than starting a second copy.
      return startTerm({ kind: 'claude', cwd: home, args: ['attach', s.live.jobId] }, { title: s.title, sessionId: s.id, transient })
    }
    if (isRunning(s)) {
      // Open in another terminal. Fork so the two do not write to the same conversation.
      return startTerm({ kind: 'claude', cwd: s.cwd, args: ['--resume', s.id, '--fork-session'] }, { title: `${s.title} (copy)`, transient })
    }
    return startTerm({ kind: 'claude', cwd: s.cwd, args: ['--resume', s.id] }, { title: s.title, sessionId: s.id, transient })
  }, [startTerm])

  const actions: Actions = useMemo(() => ({
    openSession(s) {
      const open = live.current.tabs.find((t) => t.kind === 'term' && t.sessionId === s.id && !t.exited)
      if (open) { focusTab(open.id); return }
      // A session open in another terminal would have to be copied; that is a choice, not a click.
      if (isRunning(s) && !s.live?.background) { actions.previewSession(s); return }
      // If it cannot start (its folder is gone, say), the conversation is still worth showing.
      void launch(s, true).then((ok) => { if (!ok) actions.previewSession(s) })
    },
    previewSession(s) {
      setTabs((ts) => {
        const preview: Tab = { id: 'preview', kind: 'transcript', sessionId: s.id }
        return ts.some((t) => t.id === 'preview') ? ts.map((t) => (t.id === 'preview' ? preview : t)) : [...ts, preview]
      })
      focusTab('preview')
    },
    resumeSession(s) {
      const open = live.current.tabs.find((t) => t.kind === 'term' && t.sessionId === s.id && !t.exited)
      if (open) { keepTab(open.id); focusTab(open.id); return }
      void launch(s, false)
    },
    newSession(cwd, opts = {}) {
      const sessionId = uid()
      const args = ['--session-id', sessionId]
      if (opts.name) args.push('-n', opts.name)
      if (opts.prompt) args.push(opts.prompt)
      void startTerm({ kind: 'claude', cwd, args }, { title: opts.name || `New session in ${baseName(cwd)}`, sessionId })
      if (opts.taskId) {
        const task = live.current.snap?.tasks.find((t) => t.id === opts.taskId)
        if (task) actions.saveTask({ ...task, status: task.status === 'backlog' ? 'active' : task.status, sessionIds: [...task.sessionIds, sessionId] })
      }
    },
    newShell(cwd) {
      void startTerm({ kind: 'shell', cwd }, { title: baseName(cwd) })
    },
    openPlan(planId) {
      const id = `plan:${planId}`
      setTabs((ts) => (ts.some((t) => t.id === id) ? ts : [...ts, { id, kind: 'plan', planId }]))
      focusTab(id)
    },
    async newPlan(title = 'Untitled plan', body = '') {
      try {
        const plan = await api.savePlan({ title, body: body || `# ${title}\n\n` })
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
      focusTab('board')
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
  }), [focusTab, startTerm, launch, keepTab, say])

  useEffect(() => api.onPtyExit((id, code) => {
    // A clean exit closes the tab, like a normal terminal. A failure stays so the error can be read.
    if (code === 0) closeTab(id)
    else setTabs((ts) => ts.map((t) => (t.id === id && t.kind === 'term' ? { ...t, exited: true } : t)))
  }), [closeTab])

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
    const recent = s?.sessions.find((x) => s.projects.find((p) => p.id === x.projectId)?.exists)
    return recent?.projectId || s?.home || '/'
  }, [])

  useEffect(() => api.onMenu((action) => {
    const { tabs: ts, activeId: id, splitId: split } = live.current
    const step = (d: number) => {
      const i = ts.findIndex((t) => t.id === id)
      focusTab(ts[(i + d + ts.length) % ts.length].id)
    }
    if (action === 'new-session') actions.newSession(currentCwd())
    else if (action === 'new-shell') actions.newShell(currentCwd())
    else if (action === 'close-tab') closeTab(id)
    else if (action === 'palette') setPalette((p) => !p)
    else if (action === 'board') actions.openBoard()
    else if (action === 'refresh') void api.refresh()
    else if (action === 'next-tab') step(1)
    else if (action === 'prev-tab') step(-1)
    else if (action === 'split') {
      if (split) setSplitId(null)
      else {
        // Put the current tab on the right and bring the previous one back on the left.
        const i = ts.findIndex((t) => t.id === id)
        const other = ts[i - 1] ?? ts[i + 1]
        if (other) { setSplitId(id); setActiveId(other.id) }
      }
    }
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
    <ConsoleCtx.Provider value={{ snap, actions, selectedTaskId }}>
      <div className="app">
        <header className="titlebar">
          <span className="brand">Code Console</span>
          <button className="search" onClick={() => setPalette(true)}>
            <span>Search sessions or run a command</span><kbd>⌘K</kbd>
          </button>
          <span className="tally">
            {working > 0 && <span className="tally-item"><i className="lamp working" />{working} working</span>}
            {waiting > 0 && <span className="tally-item"><i className="lamp waiting" />{waiting} need{waiting === 1 ? 's' : ''} you</span>}
          </span>
        </header>

        <aside className="side">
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
                  {t.id !== 'board' && (
                    <button className="x" aria-label={`Close ${title}`} onClick={(e) => { e.stopPropagation(); closeTab(t.id) }}>×</button>
                  )}
                </div>
              )
            })}
            <button className="tab-add" title="New Claude session (⌘T)" aria-label="New Claude session" onClick={() => actions.newSession(currentCwd())}>+</button>
          </div>

          <div className={`panes ${splitId ? 'split' : ''}`}>
            {tabs.map((t) => {
              const shown = t.id === activeId || t.id === splitId
              const cls = `pane ${shown ? '' : 'hidden'} ${t.id === splitId ? 'right' : ''}`
              return (
                <section key={t.kind === 'transcript' ? `preview:${t.sessionId}` : t.id} className={cls}>
                  {t.kind === 'board' && <Board />}
                  {t.kind === 'term' && <TerminalPane ptyId={t.ptyId} visible={shown} focused={t.id === activeId && !palette && !ask} onUse={() => keepTab(t.id)} />}
                  {t.kind === 'transcript' && <Transcript sessionId={t.sessionId} />}
                  {t.kind === 'plan' && <PlanEditor planId={t.planId} onGone={() => closeTab(t.id)} />}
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

function activeSession(tabs: Tab[], activeId: string): string | undefined {
  const t = tabs.find((x) => x.id === activeId)
  return t && (t.kind === 'term' || t.kind === 'transcript') ? t.sessionId : undefined
}
