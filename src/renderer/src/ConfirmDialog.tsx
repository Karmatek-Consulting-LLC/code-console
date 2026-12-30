import { useState } from 'react'
import { useConsole } from './ctx.ts'
import { api, isRunning, tilde } from './util.ts'

export type Ask = { kind: 'session'; sessionId: string } | { kind: 'worktree'; projectId: string; path: string }

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Confirms deleting a session or removing a worktree. It spells out what will be
 * lost and what is kept, and stays open with the reason if the action is refused.
 */
export function ConfirmDialog({ ask, onClose, closeSessionTabs }: {
  ask: Ask
  onClose: () => void
  /** Closes this window's tabs for a session; returns true if a terminal had to be ended. */
  closeSessionTabs: (sessionId: string) => boolean
}) {
  const { snap, actions } = useConsole()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const session = ask.kind === 'session' ? snap.sessions.find((s) => s.id === ask.sessionId) : undefined
  const projectId = ask.kind === 'session' ? session?.projectId : ask.projectId
  const wtPath = ask.kind === 'session' ? session?.worktreePath : ask.path
  const project = snap.projects.find((p) => p.id === projectId)
  const found = project?.worktrees.find((w) => w.path === wtPath)
  // The main checkout is never offered for removal.
  const wt = found && !found.isMain ? found : undefined
  const sharing = wt ? snap.sessions.filter((s) => s.worktreePath === wt.path && s.id !== session?.id) : []
  const hasBranch = Boolean(wt?.branch && wt.branch !== '(detached)')

  // Offer to take the worktree along by default only when nothing else used it.
  const [withWorktree, setWithWorktree] = useState(ask.kind === 'worktree' || (Boolean(wt) && sharing.length === 0))
  const [deleteBranch, setDeleteBranch] = useState(true)

  if ((ask.kind === 'session' && !session) || (ask.kind === 'worktree' && !wt)) {
    return (
      <div className="scrim" onMouseDown={onClose}>
        <div className="confirm" role="alertdialog" aria-label="Already gone" onMouseDown={(e) => e.stopPropagation()}>
          <h2>Already gone</h2>
          <p>{ask.kind === 'session' ? 'That session is no longer on disk.' : 'That worktree is no longer listed.'}</p>
          <div className="confirm-actions"><button className="btn" autoFocus onClick={onClose}>Close</button></div>
        </div>
      </div>
    )
  }

  const removing = Boolean(wt) && withWorktree
  const discards = removing && wt!.exists && wt!.dirty > 0
  const tasks = session ? snap.tasks.filter((t) => t.sessionIds.includes(session.id)).length : 0
  const elsewhere = session && isRunning(session) && Boolean(session.live?.pid)

  const confirm = async () => {
    setBusy(true)
    setError('')
    const opts = { force: discards, deleteBranch: removing && hasBranch && deleteBranch }
    let result
    if (ask.kind === 'session') {
      // A terminal open here keeps the session running; end it and give it a moment to exit.
      if (closeSessionTabs(session!.id)) await wait(1500)
      result = await api.deleteSession(session!.id, { ...opts, removeWorktree: removing })
    } else {
      result = await api.removeWorktree(ask.projectId, ask.path, opts)
    }
    setBusy(false)
    if (result.error) { setError(result.error); return }
    onClose()
    if (result.note) actions.toast(result.note)
  }

  const label = ask.kind === 'worktree'
    ? (discards ? `Remove and discard ${wt!.dirty} uncommitted change${wt!.dirty === 1 ? '' : 's'}` : 'Remove worktree')
    : removing ? (discards ? 'Delete, and discard uncommitted changes' : 'Delete session and remove worktree') : 'Delete session'

  return (
    <div className="scrim" onMouseDown={() => { if (!busy) onClose() }}>
      <div className="confirm" role="alertdialog" aria-label={ask.kind === 'session' ? 'Delete session' : 'Remove worktree'}
        onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onClose() }}>
        {ask.kind === 'session' ? (
          <>
            <h2>Delete “{session!.title}”?</h2>
            <p>The conversation moves to the Trash, so it can be put back from there.{tasks > 0 && ` It will be unlinked from ${tasks} task${tasks === 1 ? '' : 's'}.`}</p>
            {elsewhere && <p className="warn">This session is running. If it is open in a terminal outside this window, stop it there first.</p>}
            {wt && (
              <label className="check">
                <input type="checkbox" checked={withWorktree} disabled={busy} onChange={(e) => setWithWorktree(e.target.checked)} />
                <span>Also remove its worktree <span className="ref">{wt.branch || wt.head}</span>
                  {sharing.length > 0 && ` (${sharing.length} other session${sharing.length === 1 ? '' : 's'} used it; ${sharing.length === 1 ? 'that conversation is' : 'those conversations are'} kept)`}</span>
              </label>
            )}
          </>
        ) : (
          <>
            <h2>Remove worktree <span className="ref">{wt!.branch || wt!.head}</span>?</h2>
            <p className="ref">{tilde(wt!.path, snap.home)}</p>
            <p>{wt!.exists ? 'The folder is deleted.' : 'The folder is already gone; this clears the leftover entry.'} {sharing.length > 0
              ? `${sharing.length} session${sharing.length === 1 ? '' : 's'} ran here; ${sharing.length === 1 ? 'its conversation is' : 'their conversations are'} kept.` : 'No sessions ran here.'}</p>
          </>
        )}
        {removing && (
          <>
            {discards && <p className="warn">It has {wt!.dirty} uncommitted change{wt!.dirty === 1 ? '' : 's'}. Removing the worktree discards {wt!.dirty === 1 ? 'it' : 'them'} for good.</p>}
            {wt!.ahead > 0 && <p>{wt!.ahead} commit{wt!.ahead === 1 ? ' has' : 's have'} not been pushed. Commits stay on the branch.</p>}
            {hasBranch && (
              <label className={`check ${ask.kind === 'session' ? 'sub' : ''}`}>
                <input type="checkbox" checked={deleteBranch} disabled={busy} onChange={(e) => setDeleteBranch(e.target.checked)} />
                <span>Delete branch <span className="ref">{wt!.branch}</span> too, if it is fully merged</span>
              </label>
            )}
          </>
        )}
        {error && <p className="err" role="alert">{error}</p>}
        <div className="confirm-actions">
          <button className="btn" autoFocus disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn danger" disabled={busy} onClick={() => void confirm()}>{busy ? 'Working' : label}</button>
        </div>
      </div>
    </div>
  )
}
