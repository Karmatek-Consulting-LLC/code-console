// Owns the pseudo-terminals. Each one runs either `claude` or a login shell, and
// keeps a tail of its output so a tab can redraw after the window reloads.

import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import * as pty from 'node-pty'
import type { PtyInfo, SpawnOptions } from '../shared/types.ts'

const SCROLLBACK_BYTES = 256 * 1024

interface Entry { proc: pty.IPty; info: PtyInfo; tail: string }

const ptys = new Map<string, Entry>()

/** Single-quotes a value for the shell. */
export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** The environment for a terminal: the user's own, minus anything left over from whatever launched this app. */
export function cleanEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue
    if (k === 'CLAUDECODE' || /^CLAUDE_(CODE|JOB|BG|AGENT|SESSION)_/.test(k) || k.startsWith('ELECTRON_')) continue
    // Package-manager settings from however this app was launched; they confuse nvm and friends.
    if (/^npm_/i.test(k) || k === 'INIT_CWD' || k === 'NODE_ENV') continue
    out[k] = v
  }
  return { ...out, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'code-console' }
}

export function spawnPty(
  opts: SpawnOptions,
  onData: (id: string, data: string) => void,
  onExit: (id: string, code: number) => void,
): PtyInfo | { error: string } {
  let cwd = opts.cwd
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
  const entry: Entry = { proc, info: { id, cwd, kind: opts.kind }, tail: '' }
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
export const killPty = (id: string) => { try { ptys.get(id)?.proc.kill() } catch {} }
export const replayPty = (id: string) => ptys.get(id)?.tail ?? ''
export const killAll = () => { for (const id of ptys.keys()) killPty(id) }
export const ptyCount = () => ptys.size
export const ptyCwds = () => [...ptys.values()].map((e) => e.info.cwd)
export const homeDir = () => os.homedir()
