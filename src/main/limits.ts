// Plan-limit usage. Claude Code only reports it to the status line command, so the
// status line script saves each reading to a file in this app's folder and this
// reads it back. Nothing here talks to Anthropic or touches credentials.

import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Limits, LimitWindow } from '../shared/types.ts'
import { DATA_DIR } from './paths.ts'

export const LIMITS_FILE = path.join(DATA_DIR, 'usage.json')

function windowOf(raw: any): LimitWindow | undefined {
  const pct = Number(raw?.used_percentage)
  if (!Number.isFinite(pct)) return undefined
  const resets = Number(raw?.resets_at)
  // Claude Code reports the reset time in seconds.
  return { pct: Math.max(0, pct), resetsAt: Number.isFinite(resets) && resets > 0 ? resets * 1000 : 0 }
}

/** Reads `{ rate_limits, at }` as saved by the status line. `at` is in seconds. */
export function parseLimits(raw: any): Limits | undefined {
  const fiveHour = windowOf(raw?.rate_limits?.five_hour)
  const week = windowOf(raw?.rate_limits?.seven_day)
  if (!fiveHour && !week) return undefined
  const at = Number(raw?.at)
  return { at: Number.isFinite(at) && at > 0 ? Math.round(at * 1000) : 0, fiveHour, week }
}

export async function readLimits(): Promise<Limits | undefined> {
  try { return parseLimits(JSON.parse(await fsp.readFile(LIMITS_FILE, 'utf8'))) } catch { return undefined }
}
