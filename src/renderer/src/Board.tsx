import { useEffect, useState } from 'react'
import type { Task, TaskStatus } from '../../shared/types.ts'
import { useConsole } from './ctx.ts'
import { SessionRow } from './Sidebar.tsx'
import { lampOf, uid } from './util.ts'

const COLUMNS: { id: TaskStatus; label: string }[] = [
  { id: 'backlog', label: 'Backlog' },
  { id: 'active', label: 'In progress' },
  { id: 'review', label: 'In review' },
  { id: 'done', label: 'Done' },
]

export function Board() {
  const { snap, actions, selectedTaskId, scope } = useConsole()
  const [draft, setDraft] = useState('')
  const mine = scope ? snap.tasks.filter((t) => t.projectId === scope) : snap.tasks
  const scopeName = snap.projects.find((p) => p.id === scope)?.name
  // A task from another project is not shown while this one is in view.
  const selected = mine.find((t) => t.id === selectedTaskId)
  const [over, setOver] = useState<TaskStatus | null>(null)

  const sessions = new Map(snap.sessions.map((s) => [s.id, s]))

  const add = () => {
    const title = draft.trim()
    if (!title) return
    const now = Date.now()
    const task: Task = { id: uid(), title, notes: '', status: 'backlog', projectId: scope, planId: '', sessionIds: [], createdAt: now, updatedAt: now }
    actions.saveTask(task)
    actions.openBoard(task.id)
    setDraft('')
  }

  return (
    <div className="board">
      <div className="board-main">
        <form className="board-add" onSubmit={(e) => { e.preventDefault(); add() }}>
          <input className="filter" placeholder={scopeName ? `Add a task to ${scopeName}, then press Enter` : 'Add a task, then press Enter'} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="New task title" />
        </form>
        <div className="columns">
          {COLUMNS.map((col) => {
            const tasks = mine.filter((t) => t.status === col.id).sort((a, b) => b.updatedAt - a.updatedAt)
            return (
              <section key={col.id} className={`column ${over === col.id ? 'over' : ''}`}
                onDragOver={(e) => { e.preventDefault(); setOver(col.id) }} onDragLeave={() => setOver((o) => (o === col.id ? null : o))}
                onDrop={(e) => {
                  setOver(null)
                  const task = snap.tasks.find((t) => t.id === e.dataTransfer.getData('text/task'))
                  if (task && task.status !== col.id) actions.saveTask({ ...task, status: col.id, updatedAt: Date.now() })
                }}>
                <h3 className="column-head">{col.label}<span className="count">{tasks.length}</span></h3>
                {tasks.map((t) => {
                  const linked = t.sessionIds.map((id) => sessions.get(id)).filter((s) => s !== undefined)
                  const project = snap.projects.find((p) => p.id === t.projectId)
                  return (
                    <button key={t.id} draggable className={`card ${t.id === selectedTaskId ? 'on' : ''}`}
                      onDragStart={(e) => e.dataTransfer.setData('text/task', t.id)} onClick={() => actions.openBoard(t.id)}>
                      <span className="card-title">{t.title}</span>
                      <span className="card-meta">
                        {project && !scope && <span>{project.name}</span>}
                        {linked.length > 0 && <span className="card-lamps">{linked.map((s) => <i key={s.id} className={`lamp ${lampOf(s)}`} />)}</span>}
                        {t.planId && <span>Has plan</span>}
                      </span>
                    </button>
                  )
                })}
                {tasks.length === 0 && col.id === 'backlog' && mine.length === 0 && (
                  <p className="empty">{scopeName ? `No tasks for ${scopeName} yet.` : 'Nothing here yet.'} Add a task above, then start sessions from it so the work stays together.</p>
                )}
              </section>
            )
          })}
        </div>
      </div>
      {selected && <TaskDetail key={selected.id} task={selected} />}
    </div>
  )
}

function TaskDetail({ task }: { task: Task }) {
  const { snap, actions } = useConsole()
  const [title, setTitle] = useState(task.title)
  const [notes, setNotes] = useState(task.notes)
  const [where, setWhere] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [linking, setLinking] = useState('')

  // Typing saves after a pause, so nothing is lost when the panel closes.
  useEffect(() => {
    if (title === task.title && notes === task.notes) return
    const id = window.setTimeout(() => actions.saveTask({ ...task, title: title.trim() || task.title, notes }), 500)
    return () => window.clearTimeout(id)
  }, [title, notes])

  const project = snap.projects.find((p) => p.id === task.projectId)
  const plan = snap.plans.find((p) => p.path === task.planId)
  const worktrees = project?.worktrees.filter((w) => w.exists) ?? []
  const linked = task.sessionIds.map((id) => snap.sessions.find((s) => s.id === id)).filter((s) => s !== undefined)
  const candidates = snap.sessions.filter((s) => !task.sessionIds.includes(s.id) && (!task.projectId || s.projectId === task.projectId)).slice(0, 40)
  const set = (patch: Partial<Task>) => actions.saveTask({ ...task, title: title.trim() || task.title, notes, ...patch })

  const start = () => {
    if (!project) return
    const prompt = [title, notes.trim(), plan ? `Follow the plan at ${plan.path}` : ''].filter(Boolean).join('\n\n')
    actions.newSession(where || project.id, { prompt, name: title, taskId: task.id })
  }

  return (
    <aside className="detail">
      <div className="detail-head">
        <input className="detail-title" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Task title" />
        <button className="x" aria-label="Close task" onClick={() => actions.openBoard(null)}>×</button>
      </div>
      <label className="field">Status
        <select value={task.status} onChange={(e) => set({ status: e.target.value as TaskStatus })}>
          {COLUMNS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
      </label>
      <label className="field">Project
        <select value={task.projectId} onChange={(e) => { setWhere(''); set({ projectId: e.target.value }) }}>
          <option value="">Not set</option>
          {snap.projects.filter((p) => p.exists).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label className="field">Plan
        <select value={task.planId} onChange={(e) => set({ planId: e.target.value })}>
          <option value="">None</option>
          {snap.plans.filter((p) => !task.projectId || !p.projectId || p.projectId === task.projectId || p.path === task.planId).map((p) => <option key={p.path} value={p.path}>{p.title}</option>)}
        </select>
      </label>
      {plan && <button className="link" onClick={() => actions.openPlan(plan.path)}>Open plan</button>}
      <label className="field stack">Notes
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={6} placeholder="What done looks like, constraints, links. Sent to Claude along with the title when you start a session." />
      </label>

      <div className="start">
        {worktrees.length > 1 && (
          <select value={where} onChange={(e) => setWhere(e.target.value)} aria-label="Worktree to start in">
            <option value="">{worktrees[0].branch || 'main checkout'}</option>
            {worktrees.slice(1).map((w) => <option key={w.path} value={w.path}>{w.branch || w.head}</option>)}
          </select>
        )}
        <button className="btn primary" disabled={!project} onClick={start}>Start Claude session</button>
      </div>
      {!project && <p className="hint">Choose a project to start a session from this task.</p>}

      <h4 className="detail-sub">Sessions<span className="count">{linked.length}</span></h4>
      {linked.map((s) => (
        <div className="linked" key={s.id}>
          <SessionRow s={s} bare />
          <button className="x" aria-label={`Unlink ${s.title}`} title="Unlink from this task" onClick={() => set({ sessionIds: task.sessionIds.filter((id) => id !== s.id) })}>×</button>
        </div>
      ))}
      <select className="link-select" value={linking} aria-label="Link an existing session"
        onChange={(e) => { if (e.target.value) set({ sessionIds: [...task.sessionIds, e.target.value] }); setLinking('') }}>
        <option value="">Link an existing session</option>
        {candidates.map((s) => <option key={s.id} value={s.id}>{s.title.slice(0, 60)}</option>)}
      </select>

      <div className="detail-foot">
        {confirming
          ? <><button className="btn danger" onClick={() => actions.removeTask(task.id)}>Delete task</button><button className="btn" onClick={() => setConfirming(false)}>Keep it</button></>
          : <button className="link quiet" onClick={() => setConfirming(true)}>Delete task</button>}
      </div>
    </aside>
  )
}
