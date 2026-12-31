import DOMPurify from 'dompurify'
import { marked } from 'marked'
import type { ConsoleApi, Lamp, SessionInfo, TokenUse } from '../../shared/types.ts'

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

export const totalTokens = (t: TokenUse) => t.input + t.output + t.cacheWrite + t.cacheRead

export function fmtTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`
  return String(n)
}

export const tokenBreakdown = (t: TokenUse) =>
  `${fmtTokens(t.input)} input, ${fmtTokens(t.output)} output, ${fmtTokens(t.cacheWrite)} written to cache, ${fmtTokens(t.cacheRead)} read from cache`

/** "2h 10m", "3d 4h", "12m": how long until a moment in the future. */
export function until(ts: number, now = Date.now()): string {
  const m = Math.max(0, Math.round((ts - now) / 60000))
  if (m < 60) return `${m}m`
  if (m < 60 * 24) return `${Math.floor(m / 60)}h ${m % 60}m`
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`
}
