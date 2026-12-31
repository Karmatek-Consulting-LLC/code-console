// The open tabs and which are showing. Every change is a pure function of the
// current workspace, applied through React's functional updates, so two changes
// landing close together (a terminal exiting while another opens) cannot overwrite
// each other from an out-of-date copy of the tab list.

import type { Tab } from './ctx.ts'

export interface Workspace {
  tabs: Tab[]
  /** The tab in front (the left pane when split), or '' when nothing is open. */
  activeId: string
  /** The tab in the right pane, when split. */
  splitId: string | null
}

export const BOARD: Tab = { id: 'board', kind: 'board' }
export const emptyWorkspace: Workspace = { tabs: [], activeId: '', splitId: null }
export const initialWorkspace: Workspace = { tabs: [BOARD], activeId: 'board', splitId: null }

export function focus(ws: Workspace, id: string): Workspace {
  if (id === ws.activeId || !ws.tabs.some((t) => t.id === id)) return ws
  // Picking the tab shown in the right pane swaps the two panes rather than hiding one.
  return { ...ws, activeId: id, splitId: ws.splitId === id ? ws.activeId : ws.splitId }
}

/** Adds a tab (replacing one with the same id) and brings it to the front. */
export function open(ws: Workspace, tab: Tab): Workspace {
  const tabs = ws.tabs.some((t) => t.id === tab.id) ? ws.tabs.map((t) => (t.id === tab.id ? tab : t)) : [...ws.tabs, tab]
  return focus({ ...ws, tabs }, tab.id)
}

export function close(ws: Workspace, id: string): Workspace {
  const i = ws.tabs.findIndex((t) => t.id === id)
  if (i < 0) return ws
  const tabs = ws.tabs.filter((t) => t.id !== id)
  let { activeId, splitId } = ws
  if (splitId === id) splitId = null
  if (activeId === id) {
    if (splitId) { activeId = splitId; splitId = null }
    else activeId = tabs[Math.min(i, tabs.length - 1)]?.id ?? ''
  }
  return { tabs, activeId, splitId }
}

export function patch(ws: Workspace, id: string, change: (t: Tab) => Tab): Workspace {
  return ws.tabs.some((t) => t.id === id) ? { ...ws, tabs: ws.tabs.map((t) => (t.id === id ? change(t) : t)) } : ws
}

export function step(ws: Workspace, by: number): Workspace {
  if (ws.tabs.length === 0) return ws
  const i = ws.tabs.findIndex((t) => t.id === ws.activeId)
  return focus(ws, ws.tabs[(i + by + ws.tabs.length) % ws.tabs.length].id)
}

export function toggleSplit(ws: Workspace): Workspace {
  if (ws.splitId) return { ...ws, splitId: null }
  // Put the current tab on the right and bring its neighbour back on the left.
  const i = ws.tabs.findIndex((t) => t.id === ws.activeId)
  const other = ws.tabs[i - 1] ?? ws.tabs[i + 1]
  return other ? { ...ws, splitId: ws.activeId, activeId: other.id } : ws
}

export type ClickIntent = 'open' | 'keep' | 'preview'

/**
 * What a click on a session means. A plain click opens it in the temporary tab, which
 * the next click replaces. Cmd-click (Ctrl-click elsewhere) opens it in a tab of its
 * own, like a link in a browser. Option-click reads the conversation without starting it.
 */
export function clickIntent(e: { metaKey: boolean; ctrlKey: boolean; altKey: boolean }): ClickIntent {
  if (e.metaKey || e.ctrlKey) return 'keep'
  return e.altKey ? 'preview' : 'open'
}
