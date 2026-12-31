import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

// Point the app's data folder at a throwaway directory before the store loads.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-plans-'))
process.env.CODE_CONSOLE_DIR = dir
process.env.CLAUDE_CONFIG_DIR = path.join(dir, 'no-claude')
const store = await import('../src/main/store.ts')
test.after(() => fs.rmSync(dir, { recursive: true, force: true }))

const A = '/Users/someone/Code/alpha'
const B = '/Users/someone/Code/beta'

test('plans are stored per project and read back with it', async () => {
  const loose = await store.savePlan({ title: 'Loose notes', body: '' })
  const a1 = await store.savePlan({ title: 'Ship it', body: '', projectId: A })
  const a2 = await store.savePlan({ title: 'Ship it', body: '', projectId: A })
  const b1 = await store.savePlan({ title: 'Ship it', body: '', projectId: B })
  assert.equal(loose.id, 'loose-notes.md')
  assert.equal(path.dirname(a1.path), path.dirname(a2.path), 'one folder per project')
  assert.notEqual(a1.id, a2.id, 'same title gets a new file name')
  assert.notEqual(path.dirname(a1.path), path.dirname(b1.path))
  const all = await store.readPlans()
  assert.deepEqual(all.map((p) => p.projectId).sort(), ['', A, A, B].sort())
  // Saving an existing plan keeps it where it is.
  const edited = await store.savePlan({ id: a1.id, title: 'x', body: '# Renamed\n' })
  assert.deepEqual([edited.path, edited.projectId, edited.title], [a1.path, A, 'Renamed'])
})

test('moving a plan relocates the file and repoints tasks', async () => {
  const plan = await store.savePlan({ title: 'Movable', body: '# Movable\n\ntext\n', projectId: A })
  const now = Date.now()
  await store.saveTask({ id: 't1', title: 'T', notes: '', status: 'backlog', projectId: A, planId: plan.path, sessionIds: [], createdAt: now, updatedAt: now })
  const moved = await store.movePlan(plan.id, B)
  assert.equal(moved.projectId, B)
  assert.equal(fs.existsSync(plan.path), false)
  assert.equal(fs.readFileSync(moved.path, 'utf8'), '# Movable\n\ntext\n')
  assert.equal((await store.readTasks()).find((t) => t.id === 't1')!.planId, moved.path)
  const out = await store.movePlan(moved.id, '')
  assert.deepEqual([out.projectId, out.id], ['', 'movable.md'])
  assert.equal((await store.movePlan(out.id, '')).path, out.path, 'moving to where it already is changes nothing')
})

test('plan ids cannot reach outside the plans folder', async () => {
  for (const id of ['../x.md', 'a/../../x.md', '/etc/x.md', 'a/b/c.md', '.project', 'a/.project', 'x.txt']) {
    await assert.rejects(store.savePlan({ id, title: 't', body: 'b' }), /Invalid plan id/, id)
    await assert.rejects(store.removePlan(id), /Invalid plan id/, id)
    await assert.rejects(store.movePlan(id, A), /Invalid plan id/, id)
  }
})
