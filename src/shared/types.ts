// Types shared by the main process, preload and renderer.

/** What a session is doing right now, normalised from Claude Code's own status strings. */
export type Lamp = 'working' | 'waiting' | 'idle' | 'done' | 'failed' | 'off'

export interface LiveInfo {
  pid?: number
  /** Raw status string as Claude Code wrote it. */
  status: string
  lamp: Lamp
  kind: string
  background: boolean
  jobId?: string
  name?: string
  detail?: string
  updatedAt: number
}

/** Tokens a session has used over its whole life, as recorded in its transcript. */
export interface TokenUse {
  input: number
  output: number
  /** Context written to the prompt cache. */
  cacheWrite: number
  /** Context re-read from the prompt cache; cheap, and usually the largest number by far. */
  cacheRead: number
}

/** One of the subscription's usage windows. */
export interface LimitWindow {
  /** 0 to 100. */
  pct: number
  /** When the window starts over, in ms, or 0 if unknown. */
  resetsAt: number
}

/** Plan-limit usage as last reported by Claude Code's status line. */
export interface Limits {
  /** When the reading was taken, in ms. */
  at: number
  fiveHour?: LimitWindow
  week?: LimitWindow
}

export interface SessionInfo {
  id: string
  /** Transcript path; empty for a live session that has not written one yet. */
  file: string
  /** Directory the session started in. */
  cwd: string
  /** Directory the session was last working in (differs after it enters a worktree). */
  lastCwd: string
  branch: string
  title: string
  lastPrompt: string
  firstTs: number
  lastTs: number
  turns: number
  model: string
  size: number
  tokens: TokenUse
  projectId: string
  worktreePath: string
  live?: LiveInfo
}

export interface Worktree {
  path: string
  branch: string
  head: string
  isMain: boolean
  dirty: number
  ahead: number
  behind: number
  exists: boolean
}

export interface Project {
  /** Repository root (or plain directory when it is not a git repo). */
  id: string
  name: string
  isGit: boolean
  exists: boolean
  worktrees: Worktree[]
}

export type TaskStatus = 'backlog' | 'active' | 'review' | 'done'

export interface Task {
  id: string
  title: string
  notes: string
  status: TaskStatus
  projectId: string
  planId: string
  sessionIds: string[]
  createdAt: number
  updatedAt: number
}

export interface Plan {
  /** File name inside the plans folder. */
  id: string
  title: string
  body: string
  path: string
  updatedAt: number
  /** The project this plan belongs to, or '' for none. */
  projectId: string
  /** 'console' plans are editable here; 'claude' plans were written by Claude Code's plan mode. */
  source: 'console' | 'claude'
}

export interface Snapshot {
  sessions: SessionInfo[]
  projects: Project[]
  tasks: Task[]
  plans: Plan[]
  indexing: boolean
  home: string
  /** Absent until the status line has saved a reading; see the README. */
  limits?: Limits
}

export interface TranscriptItem {
  role: 'user' | 'assistant'
  ts: number
  text: string
  tools: { name: string; summary: string }[]
}

export interface SpawnOptions {
  kind: 'claude' | 'shell'
  cwd: string
  /** Arguments passed to `claude` (ignored for shells). */
  args?: string[]
}

export interface OpenSessionOptions {
  /** Where a new session starts. For an existing session, the directory it was started in. */
  cwd: string
  /** The session to open. Omit to start a new one. */
  resume?: string
  name?: string
  prompt?: string
  /** Opened just to look at: if the tab closes unused, a session woken for it is put back to sleep. */
  transient?: boolean
  /** Allow opening a separate copy when the session is in use in another terminal. */
  allowCopy?: boolean
}

export type OpenSessionResult =
  | { pty: PtyInfo; sessionId: string; jobId: string; copy: boolean }
  | { error: string; /** The session is open in a terminal outside this app. */ elsewhere?: boolean }

export interface PtyInfo {
  id: string
  cwd: string
  kind: 'claude' | 'shell'
}

export interface RemoveOptions {
  /** Discard uncommitted changes in the worktree. */
  force?: boolean
  /** Delete the worktree's branch too, if it is fully merged. */
  deleteBranch?: boolean
}

export interface DeleteSessionOptions extends RemoveOptions {
  removeWorktree?: boolean
}

/** `error` means nothing was changed; `note` is something worth telling the person after success. */
export interface ActionResult { error?: string; note?: string }

export interface ConsoleApi {
  getState(): Promise<Snapshot>
  onState(cb: (s: Snapshot) => void): () => void
  refresh(): Promise<void>
  readTranscript(file: string): Promise<TranscriptItem[]>
  spawn(opts: SpawnOptions): Promise<PtyInfo | { error: string }>
  /** Start, wake or join a Claude session and attach a terminal to it. */
  openSession(opts: OpenSessionOptions): Promise<OpenSessionResult>
  /** Mark a terminal as in use, so closing it leaves its session running. */
  keep(id: string): void
  write(id: string, data: string): void
  resize(id: string, cols: number, rows: number): void
  kill(id: string): void
  replay(id: string): Promise<string>
  onPtyData(cb: (id: string, data: string) => void): () => void
  onPtyExit(cb: (id: string, code: number) => void): () => void
  saveTask(task: Task): Promise<void>
  removeTask(id: string): Promise<void>
  savePlan(plan: { id?: string; title: string; body: string; projectId?: string }): Promise<Plan>
  /** Move a plan to another project, or to none with ''. */
  movePlan(id: string, projectId: string): Promise<Plan>
  removePlan(id: string): Promise<void>
  createWorktree(projectId: string, name: string): Promise<{ path: string } | { error: string }>
  deleteSession(id: string, opts: DeleteSessionOptions): Promise<ActionResult>
  removeWorktree(projectId: string, path: string, opts: RemoveOptions): Promise<ActionResult>
  reveal(path: string): void
  onMenu(cb: (action: string) => void): () => void
}
