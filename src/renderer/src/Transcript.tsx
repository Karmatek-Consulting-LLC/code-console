import { useEffect, useRef, useState } from 'react'
import type { TranscriptItem } from '../../shared/types.ts'
import { useConsole } from './ctx.ts'
import { ago, api, isRunning, LAMP_LABEL, lampOf, md, tilde, fmtTokens, tokenBreakdown, totalTokens } from './util.ts'

const TOOLS_SHOWN = 5

export function Transcript({ sessionId }: { sessionId: string }) {
  const { snap, actions } = useConsole()
  const s = snap.sessions.find((x) => x.id === sessionId)
  const [items, setItems] = useState<TranscriptItem[] | null>(null)
  const end = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  // Reload whenever the transcript grows, so a running session can be watched from here.
  useEffect(() => {
    if (!s?.file) { setItems([]); return }
    let stale = false
    void api.readTranscript(s.file).then((r) => { if (!stale) setItems(r) })
    return () => { stale = true }
  }, [s?.file, s?.size])

  useEffect(() => { if (stick.current) end.current?.scrollIntoView() }, [items])

  if (!s) return <div className="pad"><p className="empty">This session is no longer on disk.</p></div>

  const lamp = lampOf(s)
  const project = snap.projects.find((p) => p.id === s.projectId)
  const tasks = snap.tasks.filter((t) => t.sessionIds.includes(s.id))
  const elsewhere = isRunning(s) && !s.live?.background
  const action = s.live?.background && isRunning(s) ? 'Attach in terminal' : elsewhere ? 'Open a copy in terminal' : 'Resume in terminal'

  return (
    <div className="transcript">
      <header className="t-head">
        <div className="t-title">
          <h2>{s.title}</h2>
          <p className="t-facts">
            <span className={`state ${lamp}`}><i className={`lamp ${lamp}`} />{LAMP_LABEL[lamp]}</span>
            <span>{project?.name}</span>
            {s.branch && <span className="ref">{s.branch}</span>}
            <span>{s.turns} prompt{s.turns === 1 ? '' : 's'}</span>
            {s.model && <span>{s.model.replace(/^claude-/, '')}</span>}
            {totalTokens(s.tokens) > 0 && <span title={tokenBreakdown(s.tokens)}>{fmtTokens(totalTokens(s.tokens))} tokens</span>}
            <span>{ago(s.lastTs)} ago</span>
          </p>
          <p className="t-path ref">{tilde(s.lastCwd, snap.home)}</p>
          {s.live?.detail && <p className="t-detail">{s.live.detail}</p>}
          {elsewhere && <p className="t-detail">This session is open in another terminal (process {s.live?.pid}). Opening it here starts a separate copy so the two do not collide.</p>}
        </div>
        <div className="t-actions">
          <button className="btn primary" onClick={() => actions.resumeSession(s)}>{action}</button>
          <select aria-label="Add to a task" value="" onChange={(e) => {
            const task = snap.tasks.find((t) => t.id === e.target.value)
            if (task) { actions.saveTask({ ...task, sessionIds: [...task.sessionIds, s.id] }); actions.toast(`Added to “${task.title}”`) }
          }}>
            <option value="">{tasks.length ? `In ${tasks.length} task${tasks.length === 1 ? '' : 's'}. Add to another` : 'Add to a task'}</option>
            {snap.tasks.filter((t) => !t.sessionIds.includes(s.id)).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>
          <button className="link quiet" onClick={() => actions.askDeleteSession(s)}>Delete session</button>
        </div>
      </header>
      <div className="t-body" onScroll={(e) => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
      }}>
        {items === null && <p className="empty">Loading the conversation</p>}
        {items?.length === 0 && <p className="empty">Nothing has been said in this session yet.</p>}
        {items?.map((it, i) => it.role === 'user'
          ? <div className="msg you" key={i}><span className="who">You</span><div className="msg-text plain">{it.text}</div></div>
          : (
            <div className="msg claude" key={i}>
              <span className="who">Claude</span>
              <div>
                {it.text && <div className="msg-text prose" dangerouslySetInnerHTML={{ __html: md(it.text) }} />}
                {it.tools.length > 0 && (
                  <ul className="tools">
                    {it.tools.slice(0, TOOLS_SHOWN).map((t, j) => <li key={j}><span className="tool-name">{t.name}</span><span className="ref">{t.summary}</span></li>)}
                    {it.tools.length > TOOLS_SHOWN && <li className="tools-more">and {it.tools.length - TOOLS_SHOWN} more tool calls</li>}
                  </ul>
                )}
              </div>
            </div>
          ))}
        <div ref={end} />
      </div>
    </div>
  )
}
