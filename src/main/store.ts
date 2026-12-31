// This app's own data. Tasks live in one JSON file; plans are plain Markdown
// files so they can be opened, edited and handed to Claude from anywhere.

import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Plan, Task } from '../shared/types.ts'
import { CLAUDE_PLANS_DIR, DATA_DIR, PLANS_DIR } from './paths.ts'

const TASKS_FILE = path.join(DATA_DIR, 'tasks.json')

let tasks: Task[] | null = null

export async function readTasks(): Promise<Task[]> {
  if (tasks) return tasks
  try { tasks = JSON.parse(await fsp.readFile(TASKS_FILE, 'utf8')).tasks ?? [] } catch { tasks = [] }
  return tasks!
}

async function writeTasks() {
  await fsp.mkdir(DATA_DIR, { recursive: true })
  const tmp = TASKS_FILE + '.tmp'
  await fsp.writeFile(tmp, JSON.stringify({ tasks }, null, 2))
  await fsp.rename(tmp, TASKS_FILE)
}

export async function saveTask(task: Task) {
  const all = await readTasks()
  const i = all.findIndex((t) => t.id === task.id)
  const next = { ...task, updatedAt: Date.now() }
  if (i >= 0) all[i] = next
  else all.push(next)
  await writeTasks()
}

export async function removeTask(id: string) {
  const all = await readTasks()
  tasks = all.filter((t) => t.id !== id)
  await writeTasks()
}

export function planTitle(body: string, fallback: string): string {
  const m = /^#\s+(.+)$/m.exec(body)
  return (m ? m[1] : fallback).trim()
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'plan'

// A project's plans live in their own folder under the plans directory. The folder
// name is derived from the project's path for readability; a `.project` file inside
// records the exact path, which is what actually ties the folder to the project.
const MARKER = '.project'

async function projectFolders(): Promise<Map<string, string>> {
  const out = new Map<string, string>() // folder name -> project path
  let entries: import('node:fs').Dirent[] = []
  try { entries = await fsp.readdir(PLANS_DIR, { withFileTypes: true }) } catch { return out }
  await Promise.all(entries.filter((e) => e.isDirectory()).map(async (e) => {
    try { out.set(e.name, (await fsp.readFile(path.join(PLANS_DIR, e.name, MARKER), 'utf8')).trim()) } catch {}
  }))
  return out
}

async function folderFor(projectId: string): Promise<string> {
  const folders = await projectFolders()
  for (const [name, project] of folders) if (project === projectId) return name
  const base = projectId.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(-64) || 'project'
  let name = base
  for (let n = 2; ; n++) {
    try { await fsp.access(path.join(PLANS_DIR, name)); name = `${base}-${n}` } catch { break }
  }
  await fsp.mkdir(path.join(PLANS_DIR, name), { recursive: true })
  await fsp.writeFile(path.join(PLANS_DIR, name, MARKER), projectId + '\n')
  return name
}

async function readPlanDir(dir: string, source: Plan['source'], projectId = '', prefix = ''): Promise<Plan[]> {
  let names: string[] = []
  try { names = await fsp.readdir(dir) } catch { return [] }
  const plans = await Promise.all(names.filter((n) => n.endsWith('.md')).map(async (n): Promise<Plan | null> => {
    const file = path.join(dir, n)
    try {
      const [body, st] = await Promise.all([fsp.readFile(file, 'utf8'), fsp.stat(file)])
      return { id: prefix + n, title: planTitle(body, n.replace(/\.md$/, '')), body, path: file, updatedAt: st.mtimeMs, source, projectId }
    } catch { return null }
  }))
  return plans.filter((p): p is Plan => p !== null)
}

export async function readPlans(): Promise<Plan[]> {
  const folders = await projectFolders()
  const groups = await Promise.all([
    readPlanDir(PLANS_DIR, 'console'),
    ...[...folders].map(([name, project]) => readPlanDir(path.join(PLANS_DIR, name), 'console', project, `${name}/`)),
    readPlanDir(CLAUDE_PLANS_DIR, 'claude'),
  ])
  return groups.flat().sort((a, b) => b.updatedAt - a.updatedAt)
}

/** A plan id is a file name, optionally inside one project folder. Nothing that could leave the plans directory. */
const isPlanId = (id: string) => /^([A-Za-z0-9._-]+\/)?[A-Za-z0-9._-]+\.md$/.test(id) && !id.split('/').some((part) => part.startsWith('.'))

async function freeName(dir: string, base: string): Promise<string> {
  let name = `${base}.md`
  for (let n = 2; ; n++) {
    try { await fsp.access(path.join(dir, name)); name = `${base}-${n}.md` } catch { return name }
  }
}

export async function savePlan(input: { id?: string; title: string; body: string; projectId?: string }): Promise<Plan> {
  await fsp.mkdir(PLANS_DIR, { recursive: true })
  let id = input.id
  let projectId = input.projectId ?? ''
  if (!id) {
    const folder = projectId ? await folderFor(projectId) : ''
    id = (folder ? `${folder}/` : '') + await freeName(path.join(PLANS_DIR, folder), slug(input.title))
  } else {
    const folder = id.includes('/') ? id.split('/')[0] : ''
    projectId = folder ? (await projectFolders()).get(folder) ?? '' : ''
  }
  if (!isPlanId(id)) throw new Error('Invalid plan id')
  const file = path.join(PLANS_DIR, id)
  const body = input.body || `# ${input.title}\n\n`
  await fsp.writeFile(file, body)
  return { id, title: planTitle(body, input.title), body, path: file, updatedAt: Date.now(), source: 'console', projectId }
}

/** Moves a plan to another project (or to none), and repoints any tasks that referenced it. */
export async function movePlan(id: string, projectId: string): Promise<Plan> {
  if (!isPlanId(id)) throw new Error('Invalid plan id')
  const from = path.join(PLANS_DIR, id)
  const body = await fsp.readFile(from, 'utf8')
  const folder = projectId ? await folderFor(projectId) : ''
  const fileName = id.split('/').pop()!
  if ((id.includes('/') ? id.split('/')[0] : '') === folder) {
    return { id, title: planTitle(body, fileName), body, path: from, updatedAt: Date.now(), source: 'console', projectId }
  }
  const nextId = (folder ? `${folder}/` : '') + await freeName(path.join(PLANS_DIR, folder), fileName.replace(/\.md$/, ''))
  const to = path.join(PLANS_DIR, nextId)
  await fsp.rename(from, to)
  const all = await readTasks()
  let touched = false
  for (const t of all) if (t.planId === from) { t.planId = to; t.updatedAt = Date.now(); touched = true }
  if (touched) await writeTasks()
  return { id: nextId, title: planTitle(body, fileName), body, path: to, updatedAt: Date.now(), source: 'console', projectId }
}

export async function removePlan(id: string) {
  if (!isPlanId(id)) throw new Error('Invalid plan id')
  await fsp.rm(path.join(PLANS_DIR, id), { force: true })
}
