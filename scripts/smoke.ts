// Runs the data layer against the real ~/.claude folder and prints counts only
// (no titles, prompts or paths), to confirm it reads this machine's sessions.

import { buildSnapshot } from '../src/main/snapshot.ts'
import { readTranscript } from '../src/main/transcript.ts'

const t0 = performance.now()
const snap = await buildSnapshot()
const t1 = performance.now()
const again = await buildSnapshot()
const t2 = performance.now()

const count = <T,>(xs: T[], key: (x: T) => string) => {
  const m: Record<string, number> = {}
  for (const x of xs) m[key(x)] = (m[key(x)] || 0) + 1
  return m
}

const live = snap.sessions.filter((s) => s.live)
console.log('sessions        ', snap.sessions.length, '(second pass', again.sessions.length + ')')
console.log('first scan ms   ', Math.round(t1 - t0), '| cached scan ms', Math.round(t2 - t1))
console.log('projects        ', snap.projects.length, '| git', snap.projects.filter((p) => p.isGit).length)
console.log('worktrees       ', snap.projects.reduce((n, p) => n + p.worktrees.length, 0))
console.log('with title      ', snap.sessions.filter((s) => s.title !== 'Untitled session').length)
console.log('with branch     ', snap.sessions.filter((s) => s.branch).length)
console.log('mapped worktree ', snap.sessions.filter((s) => s.worktreePath).length)
console.log('no project      ', snap.sessions.filter((s) => !s.projectId).length)
console.log('live            ', live.length, count(live, (s) => `${s.live!.lamp}<-${s.live!.status}${s.live!.background ? ' (bg)' : ''}`))
console.log('plans           ', count(snap.plans, (p) => p.source), '| tasks', snap.tasks.length)

const sample = snap.sessions.find((s) => s.file && s.turns > 3)
if (sample) {
  const items = await readTranscript(sample.file)
  console.log('transcript items', items.length, count(items, (i) => i.role), '| tool calls', items.reduce((n, i) => n + i.tools.length, 0))
}
