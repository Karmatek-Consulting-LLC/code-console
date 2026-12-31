// Builds a summary of every Claude Code transcript under ~/.claude/projects.
//
// Transcripts are append-only JSONL and can be tens of megabytes, most of it API
// request logs we do not need. Two things keep indexing cheap:
//   1. Lines are filtered by prefix before JSON.parse (conversation rows start
//      with {"parentUuid", metadata rows with {"type":"<name>").
//   2. Each file's summary is cached with the byte offset it was parsed to, so a
//      growing transcript only has its new bytes read.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline'
import { DATA_DIR, PROJECTS_DIR } from './paths.ts'

export interface IndexedSession {
  id: string
  file: string
  cwd: string
  lastCwd: string
  branch: string
  /** The name given with /rename. It is the user's own choice, so it wins over every other title. */
  customTitle: string
  aiTitle: string
  agentName: string
  firstPrompt: string
  lastPrompt: string
  firstTs: number
  lastTs: number
  turns: number
  model: string
  size: number
}

interface CacheEntry {
  mtimeMs: number
  size: number
  /** Bytes consumed so far, always ending on a line boundary. */
  offset: number
  info: IndexedSession
}

const CACHE_VERSION = 5
const CACHE_FILE = path.join(DATA_DIR, 'index-cache.json')
const MAX_LINE = 4 * 1024 * 1024

let cache = new Map<string, CacheEntry>()
let cacheLoaded = false

async function loadCache() {
  if (cacheLoaded) return
  cacheLoaded = true
  try {
    const raw = JSON.parse(await fsp.readFile(CACHE_FILE, 'utf8'))
    if (raw.version === CACHE_VERSION) cache = new Map(Object.entries(raw.files as Record<string, CacheEntry>))
  } catch {
    // No cache yet, or unreadable: rebuild from scratch.
  }
}

async function saveCache() {
  await fsp.mkdir(DATA_DIR, { recursive: true })
  const tmp = CACHE_FILE + '.tmp'
  await fsp.writeFile(tmp, JSON.stringify({ version: CACHE_VERSION, files: Object.fromEntries(cache) }))
  await fsp.rename(tmp, CACHE_FILE)
}

function blank(id: string, file: string): IndexedSession {
  return {
    id, file, cwd: '', lastCwd: '', branch: '', customTitle: '', aiTitle: '', agentName: '',
    firstPrompt: '', lastPrompt: '', firstTs: 0, lastTs: 0, turns: 0, model: '', size: 0,
  }
}

/** Text a person typed, or '' for tool results, commands and injected context. */
export function promptText(content: unknown): string {
  let text = ''
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    for (const block of content) {
      if (block && block.type === 'text' && typeof block.text === 'string') { text = block.text; break }
    }
  }
  text = text.trim()
  if (!text || text.startsWith('<') || text.startsWith('Caveat:')) return ''
  return text
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s).replace(/\s+/g, ' ')

/** Folds one transcript line into the summary. Exported for tests. */
export function applyLine(info: IndexedSession, line: string) {
  if (line.length > MAX_LINE) return
  if (line.startsWith('{"parentUuid"')) {
    let row: any
    try { row = JSON.parse(line) } catch { return }
    if (row.isSidechain) return
    if (row.type !== 'user' && row.type !== 'assistant') return
    const ts = row.timestamp ? Date.parse(row.timestamp) : 0
    if (ts) {
      if (!info.firstTs) info.firstTs = ts
      if (ts > info.lastTs) info.lastTs = ts
    }
    if (row.cwd) {
      if (!info.cwd) info.cwd = row.cwd
      info.lastCwd = row.cwd
    }
    // Claude Code records 'HEAD' when there is no branch (detached, or not a repository).
    if (row.gitBranch) info.branch = row.gitBranch === 'HEAD' ? '' : row.gitBranch
    if (row.type === 'assistant') {
      const model = row.message?.model
      if (model && model !== '<synthetic>') info.model = model
    } else if (!row.isMeta && !row.isCompactSummary) {
      const text = promptText(row.message?.content)
      if (text) {
        info.turns++
        if (!info.firstPrompt) info.firstPrompt = clip(text, 120)
      }
    }
    return
  }
  if (line.startsWith('{"type":"ai-title"')) {
    try { info.aiTitle = JSON.parse(line).aiTitle || info.aiTitle } catch {}
  } else if (line.startsWith('{"type":"custom-title"')) {
    try { info.customTitle = String(JSON.parse(line).customTitle || '').trim() || info.customTitle } catch {}
  } else if (line.startsWith('{"type":"agent-name"')) {
    try { info.agentName = JSON.parse(line).agentName || info.agentName } catch {}
  } else if (line.startsWith('{"type":"last-prompt"')) {
    try { info.lastPrompt = clip(String(JSON.parse(line).lastPrompt || ''), 200) || info.lastPrompt } catch {}
  }
}

async function parseFrom(file: string, start: number, info: IndexedSession): Promise<number> {
  const stream = fs.createReadStream(file, { start, encoding: 'utf8' })
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })
  let consumed = start
  let pending = ''
  // readline drops the newline, so track bytes ourselves and only commit complete lines.
  for await (const line of rl) {
    if (pending) { applyLine(info, pending); consumed += Buffer.byteLength(pending) + 1 }
    pending = line
  }
  // The final line counts only if the file ended with a newline (otherwise it may be half-written).
  if (pending) {
    const size = (await fsp.stat(file)).size
    const end = consumed + Buffer.byteLength(pending)
    if (end < size) { applyLine(info, pending); consumed = end + 1 }
  }
  return consumed
}

async function listTranscripts(): Promise<string[]> {
  const out: string[] = []
  let dirs: string[] = []
  try { dirs = await fsp.readdir(PROJECTS_DIR) } catch { return out }
  await Promise.all(dirs.map(async (d) => {
    let names: string[] = []
    try { names = await fsp.readdir(path.join(PROJECTS_DIR, d)) } catch { return }
    for (const n of names) if (n.endsWith('.jsonl')) out.push(path.join(PROJECTS_DIR, d, n))
  }))
  return out
}

/** Scans all transcripts, reusing cached summaries where the file has not changed. */
export async function indexSessions(): Promise<IndexedSession[]> {
  await loadCache()
  const files = await listTranscripts()
  const seen = new Set(files)
  let dirty = false
  for (const key of cache.keys()) if (!seen.has(key)) { cache.delete(key); dirty = true }

  const queue = [...files]
  const worker = async () => {
    for (let file = queue.pop(); file; file = queue.pop()) {
      let st: fs.Stats
      try { st = await fsp.stat(file) } catch { continue }
      const hit = cache.get(file)
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) continue
      // Appended-to files continue from where we stopped; anything else is reparsed.
      const resume = hit && st.size >= hit.offset && st.size >= hit.size
      const info = resume ? hit.info : blank(path.basename(file, '.jsonl'), file)
      try {
        const offset = await parseFrom(file, resume ? hit.offset : 0, info)
        info.size = st.size
        cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, offset, info })
        dirty = true
      } catch {
        // File vanished or is unreadable mid-scan; pick it up next time.
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker))
  if (dirty) saveCache().catch(() => {})

  return [...cache.values()].map((e) => e.info).filter((s) => s.turns > 0 || s.aiTitle || s.customTitle)
}

export function titleOf(s: IndexedSession): string {
  return s.customTitle || s.aiTitle || s.agentName || s.firstPrompt || 'Untitled session'
}
