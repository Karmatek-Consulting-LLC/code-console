// Joins transcripts, live processes, git and this app's own data into the one
// picture the UI renders.

import type { Project, SessionInfo, Snapshot } from '../shared/types.ts'
import { readProjects, resolveRoot, worktreeFor } from './git.ts'
import { indexSessions, titleOf } from './indexer.ts'
import { readLimits } from './limits.ts'
import { readLive } from './live.ts'
import { HOME } from './paths.ts'
import { readPlans, readTasks } from './store.ts'

// Git status for every worktree is the expensive part, and transcripts change many
// times a minute while sessions run, so git results are reused. The window asks for
// fresh ones when it comes to the front, once a minute while focused, and after changes.
const GIT_TTL_MS = 5 * 60_000
let gitCache: { key: string; at: number; projects: Project[] } | null = null

export async function buildSnapshot(freshGit = false): Promise<Snapshot> {
  const [indexed, live, tasks, plans, limits] = await Promise.all([indexSessions(), readLive(), readTasks(), readPlans(), readLimits()])

  const sessions: SessionInfo[] = indexed.map((s) => ({
    id: s.id, file: s.file, cwd: s.cwd, lastCwd: s.lastCwd || s.cwd, branch: s.branch,
    title: titleOf(s), lastPrompt: s.lastPrompt, firstTs: s.firstTs, lastTs: s.lastTs,
    turns: s.turns, model: s.model, size: s.size, tokens: s.tokens, projectId: '', worktreePath: '',
  }))
  const byId = new Map(sessions.map((s) => [s.id, s]))

  for (const l of live.values()) {
    const { sessionId, cwd, startedAt, ...info } = l
    const known = byId.get(sessionId)
    if (known) {
      known.live = info
      if (info.name && known.title === 'Untitled session') known.title = info.name
    } else if (cwd && info.pid) {
      // Running, but nothing written to its transcript yet. (A finished job with no
      // transcript is one whose conversation was deleted; it has nothing to show.)
      sessions.push({
        id: sessionId, file: '', cwd, lastCwd: cwd, branch: '', title: info.name || 'New session',
        lastPrompt: '', firstTs: startedAt, lastTs: info.updatedAt || startedAt, turns: 0, model: '',
        size: 0, tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }, projectId: '', worktreePath: '', live: info,
      })
    }
  }

  const located = sessions.filter((s) => s.cwd)
  const dirs = [...new Set(located.flatMap((s) => [s.cwd, s.lastCwd]))]
  const roots = new Map<string, { root: string; isGit: boolean }>()
  await Promise.all(dirs.map(async (d) => roots.set(d, await resolveRoot(d))))

  const key = [...new Set([...roots.values()].map((r) => r.root))].sort().join('\n')
  if (freshGit || !gitCache || gitCache.key !== key || Date.now() - gitCache.at > GIT_TTL_MS) {
    gitCache = { key, at: Date.now(), projects: await readProjects([...roots.values()]) }
  }
  const projects = gitCache.projects
  const projectById = new Map<string, Project>(projects.map((p) => [p.id, p]))
  for (const s of located) {
    s.projectId = roots.get(s.cwd)!.root
    const project = projectById.get(s.projectId)
    if (project) {
      s.worktreePath = worktreeFor(project, s.lastCwd) || worktreeFor(project, s.cwd)
      // The transcript's branch is from the last message; a live worktree knows better.
      const wt = project.worktrees.find((w) => w.path === s.worktreePath)
      if (wt && !s.branch) s.branch = wt.branch
    }
  }

  located.sort((a, b) => b.lastTs - a.lastTs)
  return { sessions: located, projects, tasks, plans, indexing: false, home: HOME, limits }
}
