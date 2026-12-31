import { createContext, useContext } from 'react'
import type { SessionInfo, Snapshot, Task } from '../../shared/types.ts'

export type Tab =
  | { id: 'board'; kind: 'board' }
  | { id: string; kind: 'term'; ptyId: string; ptyKind: 'claude' | 'shell'; title: string; cwd: string; startedAt: number; sessionId?: string; exited?: boolean; /** Opened by a single click; replaced by the next one until it is used. */ transient?: boolean }
  | { id: 'preview'; kind: 'transcript'; sessionId: string }
  | { id: string; kind: 'plan'; planId: string }

export interface Actions {
  /** Open a session's terminal in a temporary tab, replacing the last temporary one. */
  openSession(s: SessionInfo): void
  /** Open a session's terminal in a tab that stays. */
  resumeSession(s: SessionInfo): void
  /** Read a session's conversation without starting it. */
  previewSession(s: SessionInfo): void
  newSession(cwd: string, opts?: { prompt?: string; name?: string; taskId?: string }): void
  newShell(cwd: string): void
  openPlan(planId: string): void
  /** Creates a plan in the given project, or in the project currently in view. */
  newPlan(title?: string, body?: string, projectId?: string): Promise<string | null>
  openBoard(taskId?: string | null): void
  saveTask(task: Task): void
  removeTask(id: string): void
  /** Open the confirmation for deleting a session. Nothing is deleted until it is confirmed. */
  askDeleteSession(s: SessionInfo): void
  /** Open the confirmation for removing a worktree. */
  askRemoveWorktree(projectId: string, path: string): void
  toast(message: string): void
}

export interface Console {
  snap: Snapshot
  actions: Actions
  selectedTaskId: string | null
  /** The project everything is narrowed to, or '' for all projects. */
  scope: string
}

export const ConsoleCtx = createContext<Console>(null!)
export const useConsole = () => useContext(ConsoleCtx)
