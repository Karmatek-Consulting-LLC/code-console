// Owns the pseudo-terminals. Each one runs a login shell, or `claude attach` for
// a background session, and keeps a tail of its output so a tab can redraw after
// the window reloads. Ending one of these never ends a Claude session by itself:
// an attach terminal is only a view onto a session that Claude Code keeps running.

import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import * as pty from 'node-pty'
import type { PtyInfo, SpawnOptions } from '../shared/types.ts'
import { stopBackgroundDetached } from './bg.ts'
import { cleanEnv, shq } from './env.ts'

export { cleanEnv, shq }

const SCROLLBACK_BYTES = 256 * 1024

interface Entry {
  proc: pty.IPty
  info: PtyInfo
  tail: string
  /**
   * A background session this app woke only so it could be looked at. If the tab is
   * closed before it is used, the session is put back to sleep. Cleared once the
   * tab is used or kept.
   */
  sleepOnClose?: string
}

const ptys = new Map<string, Entry>()

export function spawnPty(
  opts: SpawnOptions & { sleepOnClose?: string },
  onData: (id: string, data: string) => void,
  onExit: (id: string, code: number) => void,
): PtyInfo | { error: string } {
  const cwd = opts.cwd
  try { if (!fs.statSync(cwd).isDirectory()) throw new Error() } catch {
    return { error: `${cwd} no longer exists. It may have been a worktree that was removed.` }
  }
  const shell = process.env.SHELL || '/bin/zsh'
  // Claude runs through a login shell so it gets the same PATH as a normal terminal.
  const args = opts.kind === 'claude'
    ? ['-l', '-i', '-c', `exec claude ${(opts.args ?? []).map(shq).join(' ')}`]
    : ['-l']
  const id = randomUUID()
  let proc: pty.IPty
  try {
    proc = pty.spawn(shell, args, { name: 'xterm-256color', cols: 100, rows: 30, cwd, env: cleanEnv(process.env) })
  } catch (e: any) {
    return { error: `Could not start a terminal: ${e?.message || e}` }
  }
  const entry: Entry = { proc, info: { id, cwd, kind: opts.kind }, tail: '', sleepOnClose: opts.sleepOnClose }
  ptys.set(id, entry)
  proc.onData((data) => {
    entry.tail += data
    if (entry.tail.length > SCROLLBACK_BYTES) entry.tail = entry.tail.slice(-SCROLLBACK_BYTES)
    onData(id, data)
  })
  proc.onExit(({ exitCode }) => { ptys.delete(id); onExit(id, exitCode) })
  return entry.info
}

export const writePty = (id: string, data: string) => ptys.get(id)?.proc.write(data)
export const resizePty = (id: string, cols: number, rows: number) => {
  if (cols > 1 && rows > 1) try { ptys.get(id)?.proc.resize(Math.floor(cols), Math.floor(rows)) } catch {}
}
/** Marks a terminal as in use, so closing it leaves its session running. */
export const keepPty = (id: string) => { const e = ptys.get(id); if (e) e.sleepOnClose = undefined }
export const killPty = (id: string) => {
  const e = ptys.get(id)
  if (!e) return
  if (e.sleepOnClose) { stopBackgroundDetached(e.sleepOnClose); e.sleepOnClose = undefined }
  try { e.proc.kill() } catch {}
}
export const replayPty = (id: string) => ptys.get(id)?.tail ?? ''
export const killAll = () => { for (const id of [...ptys.keys()]) killPty(id) }

/**
 * Closes every terminal and resolves once each has actually exited. The app must
 * not shut down before this: a terminal that exits while Electron is tearing down
 * makes the terminal library abort the whole process. A terminal that ignores the
 * polite request is killed outright after a moment. Ending an attach terminal this
 * way does not end the Claude session behind it.
 */
export async function closeAll(graceMs = 1200, limitMs = 3000): Promise<void> {
  killAll()
  const started = Date.now()
  let forced = false
  while (ptys.size > 0 && Date.now() - started < limitMs) {
    if (!forced && Date.now() - started >= graceMs) {
      forced = true
      for (const e of ptys.values()) try { e.proc.kill('SIGKILL') } catch {}
    }
    await new Promise((r) => setTimeout(r, 25))
  }
}
export const openCount = () => ptys.size
/** Shells are the only terminals whose work ends when this app quits. */
export const shellCount = () => [...ptys.values()].filter((e) => e.info.kind === 'shell').length
export const ptyCwds = () => [...ptys.values()].map((e) => e.info.cwd)
