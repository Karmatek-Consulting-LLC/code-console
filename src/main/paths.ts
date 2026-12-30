import os from 'node:os'
import path from 'node:path'

export const HOME = os.homedir()
/** Claude Code's own data. Read-only for this app. */
export const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude')
/** This app's data: tasks, plans, index cache. */
export const DATA_DIR = process.env.CODE_CONSOLE_DIR || path.join(HOME, '.code-console')

export const PROJECTS_DIR = path.join(CLAUDE_DIR, 'projects')
export const SESSIONS_DIR = path.join(CLAUDE_DIR, 'sessions')
export const JOBS_DIR = path.join(CLAUDE_DIR, 'jobs')
export const CLAUDE_PLANS_DIR = path.join(CLAUDE_DIR, 'plans')
export const PLANS_DIR = path.join(DATA_DIR, 'plans')
