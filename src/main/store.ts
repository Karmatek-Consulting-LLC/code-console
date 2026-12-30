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

async function readPlanDir(dir: string, source: Plan['source']): Promise<Plan[]> {
  let names: string[] = []
  try { names = await fsp.readdir(dir) } catch { return [] }
  const plans = await Promise.all(names.filter((n) => n.endsWith('.md')).map(async (n): Promise<Plan | null> => {
    const file = path.join(dir, n)
    try {
      const [body, st] = await Promise.all([fsp.readFile(file, 'utf8'), fsp.stat(file)])
      return { id: n, title: planTitle(body, n.replace(/\.md$/, '')), body, path: file, updatedAt: st.mtimeMs, source }
    } catch { return null }
  }))
  return plans.filter((p): p is Plan => p !== null)
}

export async function readPlans(): Promise<Plan[]> {
  const [mine, claude] = await Promise.all([readPlanDir(PLANS_DIR, 'console'), readPlanDir(CLAUDE_PLANS_DIR, 'claude')])
  return [...mine, ...claude].sort((a, b) => b.updatedAt - a.updatedAt)
}

const isPlanId = (id: string) => /^[A-Za-z0-9._-]+\.md$/.test(id) && !id.includes('..')

export async function savePlan(input: { id?: string; title: string; body: string }): Promise<Plan> {
  await fsp.mkdir(PLANS_DIR, { recursive: true })
  let id = input.id
  if (!id) {
    const base = slug(input.title)
    id = `${base}.md`
    for (let n = 2; ; n++) {
      try { await fsp.access(path.join(PLANS_DIR, id)); id = `${base}-${n}.md` } catch { break }
    }
  }
  if (!isPlanId(id)) throw new Error('Invalid plan id')
  const file = path.join(PLANS_DIR, id)
  const body = input.body || `# ${input.title}\n\n`
  await fsp.writeFile(file, body)
  return { id, title: planTitle(body, input.title), body, path: file, updatedAt: Date.now(), source: 'console' }
}

export async function removePlan(id: string) {
  if (!isPlanId(id)) throw new Error('Invalid plan id')
  await fsp.rm(path.join(PLANS_DIR, id), { force: true })
}
