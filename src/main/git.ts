// Git facts for the directories sessions ran in: which repository each belongs
// to, and that repository's worktrees with their branch and change counts.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Project, Worktree } from '../shared/types.ts'

function git(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, ...args], { timeout: 8000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? null : stdout)
    })
  })
}

const exists = (p: string) => { try { return fs.statSync(p).isDirectory() } catch { return false } }

const rootCache = new Map<string, { root: string; isGit: boolean }>()

/** Where Claude Code puts the worktrees it creates, relative to the repository root. */
const CLAUDE_WORKTREES = `${path.sep}.claude${path.sep}worktrees${path.sep}`

/** The repository a directory belongs to (the main checkout, even from inside a worktree). */
export async function resolveRoot(cwd: string): Promise<{ root: string; isGit: boolean }> {
  const hit = rootCache.get(cwd)
  if (hit) return hit
  let result = { root: cwd, isGit: false }
  if (exists(cwd)) {
    const common = (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']))?.trim()
    if (common) {
      result = { root: path.basename(common) === '.git' ? path.dirname(common) : common, isGit: true }
    }
  } else {
    // The directory is gone (usually a removed worktree). Recover the repo from the path shape.
    const at = cwd.indexOf(CLAUDE_WORKTREES)
    if (at > 0) result = await resolveRoot(cwd.slice(0, at))
  }
  // A missing directory may come back; only remember answers we actually verified.
  if (exists(cwd)) rootCache.set(cwd, result)
  return result
}

export function parseWorktreeList(porcelain: string): { path: string; branch: string; head: string }[] {
  const out: { path: string; branch: string; head: string }[] = []
  for (const block of porcelain.split('\n\n')) {
    let p = '', branch = '', head = ''
    for (const line of block.split('\n')) {
      if (line.startsWith('worktree ')) p = line.slice(9)
      else if (line.startsWith('HEAD ')) head = line.slice(5, 12)
      else if (line.startsWith('branch ')) branch = line.slice(7).replace(/^refs\/heads\//, '')
      else if (line === 'detached') branch = '(detached)'
    }
    if (p) out.push({ path: p, branch, head })
  }
  return out
}

export function parseStatus(porcelainV2: string): { dirty: number; ahead: number; behind: number } {
  let dirty = 0, ahead = 0, behind = 0
  for (const line of porcelainV2.split('\n')) {
    if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line)
      if (m) { ahead = Number(m[1]); behind = Number(m[2]) }
    } else if (line && !line.startsWith('#')) dirty++
  }
  return { dirty, ahead, behind }
}

async function readWorktrees(root: string): Promise<Worktree[]> {
  const list = await git(root, ['worktree', 'list', '--porcelain'])
  if (!list) return []
  const entries = parseWorktreeList(list)
  return Promise.all(entries.map(async (e, i): Promise<Worktree> => {
    const present = exists(e.path)
    const status = present ? await git(e.path, ['status', '--porcelain=v2', '--branch']) : null
    return { ...e, isMain: i === 0, exists: present, ...parseStatus(status || '') }
  }))
}

export async function readProjects(roots: { root: string; isGit: boolean }[]): Promise<Project[]> {
  const unique = new Map(roots.map((r) => [r.root, r]))
  const projects = await Promise.all([...unique.values()].map(async (r): Promise<Project> => ({
    id: r.root,
    name: path.basename(r.root) || r.root,
    isGit: r.isGit,
    exists: exists(r.root),
    worktrees: r.isGit ? await readWorktrees(r.root) : [],
  })))
  return projects.sort((a, b) => a.name.localeCompare(b.name))
}

/** The worktree that contains `dir`: longest path match wins. */
export function worktreeFor(project: Project, dir: string): string {
  let best = ''
  for (const w of project.worktrees) {
    if ((dir === w.path || dir.startsWith(w.path + path.sep)) && w.path.length > best.length) best = w.path
  }
  return best
}

const NAME_OK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** Creates a worktree on a new branch, in the same place Claude Code keeps its own. */
export async function createWorktree(root: string, name: string): Promise<{ path: string } | { error: string }> {
  if (!NAME_OK.test(name)) return { error: 'Use letters, numbers, dots, dashes or underscores (up to 64).' }
  const target = path.join(root, '.claude', 'worktrees', name)
  if (fs.existsSync(target)) return { error: `A worktree named ${name} already exists.` }
  return new Promise((resolve) => {
    execFile('git', ['-C', root, 'worktree', 'add', '-b', name, target], { timeout: 30000 }, (err, _out, stderr) => {
      if (err) resolve({ error: (stderr || err.message).trim().split('\n').pop() || 'git worktree add failed' })
      else resolve({ path: target })
    })
  })
}

function run(cwd: string, args: string[], timeout = 30000): Promise<{ ok: boolean; err: string }> {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, ...args], { timeout }, (error, _out, stderr) => {
      resolve({ ok: !error, err: (stderr || error?.message || '').trim().split('\n').pop() || '' })
    })
  })
}

/**
 * Removes a linked worktree. Without `force`, git refuses if it holds uncommitted
 * changes. The branch is only deleted when asked, and only if fully merged
 * (`git branch -d`), so commits are never lost here.
 */
export async function removeWorktree(
  root: string,
  wt: Pick<Worktree, 'path' | 'branch' | 'isMain'>,
  opts: { force?: boolean; deleteBranch?: boolean },
): Promise<{ error?: string; note?: string }> {
  if (wt.isMain) return { error: 'The main checkout cannot be removed.' }
  if (exists(wt.path)) {
    const removed = await run(root, ['worktree', 'remove', ...(opts.force ? ['--force'] : []), wt.path])
    if (!removed.ok) return { error: removed.err || 'git could not remove the worktree.' }
  } else {
    // The folder is already gone; clear git's leftover record of it.
    await run(root, ['worktree', 'prune'])
  }
  if (opts.deleteBranch && wt.branch && wt.branch !== '(detached)') {
    const deleted = await run(root, ['branch', '-d', wt.branch])
    if (!deleted.ok) return { note: `Worktree removed. Branch ${wt.branch} was kept because it has commits that are not merged.` }
    return { note: `Worktree and branch ${wt.branch} removed.` }
  }
  return { note: 'Worktree removed.' }
}
