// Turns a transcript file into a readable conversation for the preview pane.

import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import type { TranscriptItem } from '../shared/types.ts'
import { promptText } from './indexer.ts'
import { PROJECTS_DIR } from './paths.ts'

const KEEP = 400

function toolSummary(input: any): string {
  if (!input || typeof input !== 'object') return ''
  const v = input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.query ?? input.description ?? input.prompt ?? input.url
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').slice(0, 160) : ''
}

export function toItem(row: any): TranscriptItem | null {
  // Side conversations, injected context and compaction summaries are not part of what was said.
  if (row.isSidechain || row.isMeta || row.isCompactSummary) return null
  const ts = row.timestamp ? Date.parse(row.timestamp) : 0
  const content = row.message?.content
  if (row.type === 'user') {
    const text = promptText(content)
    return text ? { role: 'user', ts, text, tools: [] } : null
  }
  if (row.type === 'assistant' && Array.isArray(content)) {
    const texts: string[] = []
    const tools: TranscriptItem['tools'] = []
    for (const b of content) {
      if (b?.type === 'text' && b.text?.trim()) texts.push(b.text.trim())
      else if (b?.type === 'tool_use') tools.push({ name: String(b.name), summary: toolSummary(b.input) })
    }
    if (!texts.length && !tools.length) return null
    return { role: 'assistant', ts, text: texts.join('\n\n'), tools }
  }
  return null
}

/** Reads the most recent part of a conversation. Only files under Claude's projects folder are allowed. */
export async function readTranscript(file: string): Promise<TranscriptItem[]> {
  const resolved = path.resolve(file)
  if (!resolved.startsWith(PROJECTS_DIR + path.sep) || !resolved.endsWith('.jsonl')) return []
  const items: TranscriptItem[] = []
  const rl = readline.createInterface({ input: fs.createReadStream(resolved, 'utf8'), crlfDelay: Infinity })
  for await (const line of rl) {
    if (!line.startsWith('{"parentUuid"') || line.length > 4 * 1024 * 1024) continue
    let row: any
    try { row = JSON.parse(line) } catch { continue }
    const item = toItem(row)
    if (!item) continue
    // Consecutive assistant rows are one turn split across API blocks; merge them.
    const prev = items[items.length - 1]
    if (prev && prev.role === 'assistant' && item.role === 'assistant') {
      if (item.text) prev.text = prev.text ? `${prev.text}\n\n${item.text}` : item.text
      prev.tools.push(...item.tools)
    } else {
      items.push(item)
      if (items.length > KEEP * 2) items.splice(0, KEEP)
    }
  }
  return items.slice(-KEEP)
}
