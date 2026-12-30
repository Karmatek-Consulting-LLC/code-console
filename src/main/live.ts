// Reads which Claude Code sessions are running right now, from the files Claude
// Code maintains itself: sessions/<pid>.json for every process and
// jobs/<id>/state.json for background sessions.

import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Lamp, LiveInfo } from '../shared/types.ts'
import { JOBS_DIR, SESSIONS_DIR } from './paths.ts'

export interface LiveSession extends LiveInfo {
  sessionId: string
  cwd: string
  startedAt: number
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e: any) { return e?.code === 'EPERM' }
}

/** Maps Claude Code's status vocabulary onto the handful of states the UI shows. */
export function lampFor(status: string, isAlive: boolean): Lamp {
  const s = (status || '').toLowerCase()
  if (/fail|error|crash/.test(s)) return 'failed'
  if (/done|complete|finished|stopped|exited/.test(s)) return 'done'
  // A blocked background job is parked without a process, and still needs an answer.
  if (/wait|input|permission|blocked|attention|prompt/.test(s)) return 'waiting'
  if (!isAlive) return 'off'
  if (/work|busy|running|active|think|tool/.test(s)) return 'working'
  return 'idle'
}

async function readJson(file: string): Promise<any | null> {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')) } catch { return null }
}

const ms = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) || 0 : 0)

export async function readLive(): Promise<Map<string, LiveSession>> {
  const out = new Map<string, LiveSession>()

  // Background jobs first; a running process entry for the same session refines it below.
  const jobs = new Map<string, any>()
  let jobDirs: string[] = []
  try { jobDirs = await fsp.readdir(JOBS_DIR) } catch {}
  await Promise.all(jobDirs.map(async (id) => {
    const state = await readJson(path.join(JOBS_DIR, id, 'state.json'))
    if (!state?.sessionId) return
    // Only the descriptive fields are kept; state.json also holds credentials we never touch.
    jobs.set(id, {
      sessionId: state.sessionId, state: String(state.state || ''), detail: String(state.detail || ''),
      name: String(state.name || ''), cwd: String(state.cwd || state.originCwd || ''),
      updatedAt: ms(state.updatedAt), createdAt: ms(state.createdAt),
    })
  }))

  let names: string[] = []
  try { names = await fsp.readdir(SESSIONS_DIR) } catch {}
  const jobsWithProcess = new Set<string>()
  await Promise.all(names.filter((n) => n.endsWith('.json')).map(async (n) => {
    const s = await readJson(path.join(SESSIONS_DIR, n))
    if (!s?.sessionId || s.spare || !alive(s.pid)) return
    const job = s.jobId ? jobs.get(s.jobId) : undefined
    if (s.jobId) jobsWithProcess.add(s.jobId)
    // While its process is alive, the session's own status is the accurate one. The job
    // record says 'blocked' for a session that is merely idle and waiting for a prompt.
    const status = String(s.status || job?.state || 'idle')
    out.set(s.sessionId, {
      sessionId: s.sessionId, cwd: String(s.cwd || ''), startedAt: ms(s.startedAt),
      pid: s.pid, status, lamp: lampFor(status, true), kind: String(s.kind || 'interactive'),
      background: Boolean(s.jobId), jobId: s.jobId, name: s.name || job?.name,
      detail: job?.detail || '', updatedAt: ms(s.statusUpdatedAt) || ms(s.updatedAt),
    })
  }))

  // Jobs with no running process: finished, failed or parked. Still worth showing.
  for (const [id, job] of jobs) {
    if (jobsWithProcess.has(id) || out.has(job.sessionId)) continue
    out.set(job.sessionId, {
      sessionId: job.sessionId, cwd: job.cwd, startedAt: job.createdAt,
      status: job.state || 'stopped', lamp: lampFor(job.state || 'stopped', false), kind: 'background',
      background: true, jobId: id, name: job.name, detail: job.detail, updatedAt: job.updatedAt,
    })
  }
  return out
}
