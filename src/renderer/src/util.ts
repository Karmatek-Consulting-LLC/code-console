import DOMPurify from 'dompurify'
import { marked } from 'marked'
import type { ConsoleApi, Lamp, SessionInfo } from '../../shared/types.ts'

declare global {
  interface Window { cc: ConsoleApi }
}
export const api = window.cc

export function ago(ts: number, now = Date.now()): string {
  if (!ts) return ''
  const s = Math.max(0, (now - ts) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export const tilde = (p: string, home: string) => (home && p.startsWith(home) ? '~' + p.slice(home.length) : p)
export const baseName = (p: string) => p.split('/').filter(Boolean).pop() || p

export const lampOf = (s: SessionInfo): Lamp => s.live?.lamp ?? 'off'

export const LAMP_LABEL: Record<Lamp, string> = {
  working: 'Working',
  waiting: 'Needs you',
  idle: 'Open, idle',
  done: 'Finished',
  failed: 'Failed',
  off: 'Not running',
}

/** Sessions Claude Code is still holding open in some form. */
export const isRunning = (s: SessionInfo) => ['working', 'waiting', 'idle'].includes(lampOf(s))

export function md(text: string): string {
  return DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true, breaks: false }) as string)
}

export const uid = () => crypto.randomUUID()

export function matches(s: SessionInfo, q: string): boolean {
  if (!q) return true
  const hay = `${s.title} ${s.branch} ${s.lastPrompt} ${s.projectId}`.toLowerCase()
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w))
}
