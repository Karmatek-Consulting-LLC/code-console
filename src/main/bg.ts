// Claude sessions run as Claude Code background sessions, owned by Claude Code's
// own daemon rather than by this app. A terminal tab only attaches to one, so
// closing a tab or quitting the app leaves the session running.

import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { HOME, JOBS_DIR } from './paths.ts'
import { cleanEnv, shq } from './env.ts'

const shell = () => process.env.SHELL || '/bin/zsh'
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')

/** Runs `claude <args>` through an interactive login shell, so it has the PATH a terminal would. */
function cli(args: string[], cwd: string, timeout = 45_000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(shell(), ['-l', '-i', '-c', `claude ${args.map(shq).join(' ')}`],
      { cwd, env: cleanEnv(process.env), timeout, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ ok: !error, out: stripAnsi(`${stdout}\n${stderr}`) }))
  })
}

/** Reads what `claude --bg` printed: the id it assigned, and whether it had to start a copy. */
export function parseBackgrounded(out: string): { jobId: string; copy: boolean } | null {
  const m = /backgrounded\s+·\s+([0-9a-f]{6,})/.exec(stripAnsi(out))
  return m ? { jobId: m[1], copy: /started a copy/.test(out) } : null
}

const JOB_ID = /^[A-Za-z0-9_-]+$/

async function sessionIdOf(jobId: string, fallback: string): Promise<string> {
  // The job record appears a moment after the command returns.
  for (let i = 0; i < 15; i++) {
    try {
      const id = JSON.parse(await fsp.readFile(path.join(JOBS_DIR, jobId, 'state.json'), 'utf8')).sessionId
      if (typeof id === 'string' && id) return id
    } catch {}
    await new Promise((r) => setTimeout(r, 200))
  }
  return fallback
}

export interface Started { jobId: string; sessionId: string; copy: boolean }

/**
 * Starts a new background session in `cwd`, or wakes an existing one with
 * `resume`. Waking a session that is already running makes Claude Code start a
 * copy instead, so callers should attach to running sessions rather than call this.
 */
export async function startBackground(opts: { cwd: string; resume?: string; name?: string; prompt?: string }): Promise<Started | { error: string }> {
  try { if (!fs.statSync(opts.cwd).isDirectory()) throw new Error() } catch {
    return { error: `${opts.cwd} no longer exists. It may have been a worktree that was removed.` }
  }
  const args = ['--bg']
  if (opts.resume) args.push('--resume', opts.resume)
  if (opts.name && !opts.resume) args.push('-n', opts.name)
  if (opts.prompt) args.push(opts.prompt)
  const { out } = await cli(args, opts.cwd)
  const parsed = parseBackgrounded(out)
  if (!parsed) {
    const reason = out.split('\n').map((l) => l.trim()).filter((l) => l && !/^(warning|note):/i.test(l)).pop()
    return { error: `Claude could not start the session${reason ? `: ${reason.slice(0, 200)}` : '.'}` }
  }
  const sessionId = await sessionIdOf(parsed.jobId, parsed.copy ? '' : opts.resume ?? '')
  return { ...parsed, sessionId }
}

/** Stops a background session and waits for Claude Code to confirm. Its conversation is kept. */
export async function stopBackground(jobId: string): Promise<boolean> {
  if (!JOB_ID.test(jobId)) return false
  return (await cli(['stop', jobId], HOME, 20_000)).ok
}

/** Stops a background session without waiting, in a way that survives this app quitting. */
export function stopBackgroundDetached(jobId: string) {
  if (!JOB_ID.test(jobId)) return
  try {
    spawn(shell(), ['-l', '-i', '-c', `claude stop ${shq(jobId)}`], { cwd: HOME, env: cleanEnv(process.env), detached: true, stdio: 'ignore' }).unref()
  } catch {}
}

/** Asks Claude Code to drop a finished background session from its own list. Best effort. */
export async function forgetBackground(jobId: string): Promise<void> {
  if (JOB_ID.test(jobId)) await cli(['rm', jobId], HOME, 20_000)
}
