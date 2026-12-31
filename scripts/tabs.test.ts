import assert from 'node:assert/strict'
import test from 'node:test'
import { parseBackgrounded } from '../src/main/bg.ts'
import type { Tab } from '../src/renderer/src/ctx.ts'
import { BOARD, clickIntent, close, focus, initialWorkspace, open, patch, step, toggleSplit } from '../src/renderer/src/tabs.ts'

const term = (id: string, transient = false): Tab => ({ id, kind: 'term', ptyId: id, ptyKind: 'claude', title: id, cwd: '/', startedAt: 0, transient })
const ids = (ws: { tabs: Tab[] }) => ws.tabs.map((t) => t.id)

test('opening a session while the previous one exits keeps the new tab', () => {
  // The bug: closing the old temporary tab and the old terminal's exit both removed "a",
  // and the second removal was computed from a tab list that did not yet contain "b".
  let ws = open(initialWorkspace, term('a', true))
  ws = open(close(ws, 'a'), term('b', true)) // click on another session
  ws = close(ws, 'a') // the old terminal's exit arrives afterwards
  assert.deepEqual(ids(ws), ['board', 'b'])
  assert.equal(ws.activeId, 'b')
})

test('closing picks a sensible neighbour, and the last tab can close too', () => {
  let ws = [term('a'), term('b'), term('c')].reduce(open, initialWorkspace)
  assert.equal(ws.activeId, 'c')
  ws = close(ws, 'c')
  assert.equal(ws.activeId, 'b')
  ws = close(focus(ws, 'a'), 'a')
  assert.equal(ws.activeId, 'b')
  assert.equal(close(ws, 'missing'), ws)
  ws = close(ws, 'b')
  assert.deepEqual([ids(ws), ws.activeId], [['board'], 'board'])
  // The task board is an ordinary tab: closing it can leave nothing open.
  ws = close(ws, 'board')
  assert.deepEqual([ids(ws), ws.activeId, ws.splitId], [[], '', null])
  assert.equal(step(ws, 1), ws)
  assert.equal(toggleSplit(ws), ws)
  ws = open(open(ws, term('a')), BOARD)
  assert.deepEqual([ids(ws), ws.activeId], [['a', 'board'], 'board'])
  assert.deepEqual(ids(close(ws, 'board')), ['a'])
})

test('split panes swap on focus and collapse on close', () => {
  let ws = [term('a'), term('b')].reduce(open, initialWorkspace)
  ws = toggleSplit(ws)
  assert.deepEqual([ws.activeId, ws.splitId], ['a', 'b'])
  ws = focus(ws, 'b')
  assert.deepEqual([ws.activeId, ws.splitId], ['b', 'a'], 'focusing the right pane swaps them')
  ws = close(ws, 'b')
  assert.deepEqual([ws.activeId, ws.splitId], ['a', null], 'the other pane takes over')
  assert.equal(toggleSplit(toggleSplit(ws)).splitId, null)
})

test('patch and step leave unknown ids alone', () => {
  const ws = open(initialWorkspace, term('a', true))
  assert.equal(patch(ws, 'nope', (t) => t), ws)
  const kept = patch(ws, 'a', (t) => ({ ...t, transient: false }))
  assert.equal((kept.tabs[1] as Extract<Tab, { kind: 'term' }>).transient, false)
  assert.equal(step(ws, 1).activeId, 'board')
  assert.equal(step(ws, -1).activeId, 'board')
})

test('the id is read from what claude --bg prints', () => {
  assert.deepEqual(parseBackgrounded('backgrounded · b9d4fd3e · my session (idle — send a prompt to start)\n  claude attach b9d4fd3e'), { jobId: 'b9d4fd3e', copy: false })
  assert.deepEqual(parseBackgrounded('note: woke session b9d4fd3e with its saved options (-n, --model).\n\x1b[1mbackgrounded\x1b[0m · b9d4fd3e · x'), { jobId: 'b9d4fd3e', copy: false })
  assert.deepEqual(parseBackgrounded('note: session b9d4fd3e is already running in the background, so this started a copy as 667f0dc9.\nbackgrounded · 667f0dc9 (idle)'), { jobId: '667f0dc9', copy: true })
  assert.equal(parseBackgrounded('error: No conversation found with session ID x'), null)
})

test('a click on a session: plain replaces, Cmd keeps its own tab, Option previews', () => {
  const key = (k: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }>) => ({ metaKey: false, ctrlKey: false, altKey: false, ...k })
  assert.equal(clickIntent(key({})), 'open')
  assert.equal(clickIntent(key({ metaKey: true })), 'keep')
  assert.equal(clickIntent(key({ ctrlKey: true })), 'keep')
  assert.equal(clickIntent(key({ altKey: true })), 'preview')
  assert.equal(clickIntent(key({ metaKey: true, altKey: true })), 'keep')
})
