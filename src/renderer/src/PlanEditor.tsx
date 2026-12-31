import { useEffect, useMemo, useRef, useState } from 'react'
import { useConsole } from './ctx.ts'
import { api, md, tilde, uid } from './util.ts'

export function PlanEditor({ planId, onGone, onMoved }: { planId: string; onGone: () => void; onMoved: (newPath: string) => void }) {
  const { snap, actions, scope } = useConsole()
  const plan = snap.plans.find((p) => p.path === planId)
  const [body, setBody] = useState(plan?.body ?? '')
  const [saved, setSaved] = useState(true)
  const [confirming, setConfirming] = useState(false)
  const [moving, setMoving] = useState(false)
  // Claude's own plans have no project; this is only where a session for one would start.
  const [startIn, setStartIn] = useState('')
  const projects = snap.projects.filter((p) => p.exists)
  const latest = useRef(body)
  latest.current = body
  const editable = plan?.source === 'console'

  // Save shortly after typing stops.
  useEffect(() => {
    if (!plan || !editable || body === plan.body) { setSaved(true); return }
    setSaved(false)
    const id = window.setTimeout(() => {
      void api.savePlan({ id: plan.id, title: plan.title, body }).then(() => { if (latest.current === body) setSaved(true) })
    }, 600)
    return () => window.clearTimeout(id)
  }, [body])

  const preview = useMemo(() => md(body), [body])
  if (!plan) return <div className="pad"><p className="empty">This plan was deleted or moved.</p><button className="btn" onClick={onGone}>Close tab</button></div>

  // Fall back to the project in view, then to wherever work happened most recently.
  const recent = snap.sessions.find((x) => projects.some((p) => p.id === x.projectId))?.projectId
  const target = editable ? plan.projectId : startIn || scope || recent || projects[0]?.id || ''
  const canStart = projects.some((p) => p.id === target)

  const move = async (projectId: string) => {
    setMoving(true)
    try {
      // Make sure the latest text is on disk before the file moves.
      if (body !== plan.body) await api.savePlan({ id: plan.id, title: plan.title, body })
      const moved = await api.movePlan(plan.id, projectId)
      if (moved.path !== plan.path) onMoved(moved.path)
    } catch {
      actions.toast('Could not move the plan.')
    }
    setMoving(false)
  }
  const start = () => {
    if (!canStart) { actions.toast('Choose a project for this plan first, so the session has somewhere to start.'); return }
    actions.newSession(target, { prompt: `Read the plan at ${plan.path} and carry it out.`, name: plan.title })
  }
  const makeTask = () => {
    const now = Date.now()
    const id = uid()
    actions.saveTask({ id, title: plan.title, notes: '', status: 'backlog', projectId: canStart ? target : '', planId: plan.path, sessionIds: [], createdAt: now, updatedAt: now })
    actions.openBoard(id)
  }

  return (
    <div className="plan">
      <header className="plan-bar">
        <span className="ref plan-path" title={plan.path}>{tilde(plan.path, snap.home)}</span>
        <span className="plan-state">{editable ? (saved ? 'Saved' : 'Saving') : 'Written by Claude, read-only'}</span>
        <span className="spacer" />
        {!editable && <button className="btn" onClick={() => void actions.newPlan(plan.title, plan.body)}>Copy to my plans</button>}
        <button className="btn" onClick={makeTask}>Create task</button>
        {editable ? (
          <select value={plan.projectId} disabled={moving} onChange={(e) => void move(e.target.value)} aria-label="Project this plan belongs to" title="Project this plan belongs to">
            <option value="">No project</option>
            {/* A plan whose project has no sessions left still shows where it belongs. */}
            {plan.projectId && !projects.some((p) => p.id === plan.projectId) && <option value={plan.projectId}>{plan.projectId.split('/').pop()}</option>}
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        ) : (
          <select value={target} onChange={(e) => setStartIn(e.target.value)} aria-label="Project to start in" title="Project to start in">
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        <button className="btn primary" disabled={!canStart} title={canStart ? '' : 'Choose a project first'} onClick={start}>Start session with this plan</button>
      </header>
      <div className={`plan-split ${editable ? '' : 'readonly'}`}>
        {editable && <textarea className="plan-edit" value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} aria-label="Plan Markdown" />}
        <div className="plan-preview prose" dangerouslySetInnerHTML={{ __html: preview }} />
      </div>
      {editable && (
        <footer className="plan-foot">
          {confirming
            ? <><button className="btn danger" onClick={() => { void api.removePlan(plan.id); onGone() }}>Delete plan</button><button className="btn" onClick={() => setConfirming(false)}>Keep it</button></>
            : <button className="link quiet" onClick={() => setConfirming(true)}>Delete plan</button>}
        </footer>
      )}
    </div>
  )
}
