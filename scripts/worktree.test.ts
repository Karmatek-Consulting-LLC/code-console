import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readProjects, removeWorktree } from '../src/main/git.ts'

// Everything here happens in a throwaway repository under the system temp folder.
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-wt-')))
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' }).toString()
git(root, 'init', '-q', '-b', 'main')
git(root, 'config', 'user.email', 'test@example.com')
git(root, 'config', 'user.name', 'Test')
fs.writeFileSync(path.join(root, 'a.txt'), 'a\n')
git(root, 'add', '.')
git(root, 'commit', '-q', '-m', 'init')
test.after(() => fs.rmSync(root, { recursive: true, force: true }))

const add = (name: string) => {
  const p = path.join(root, '.claude', 'worktrees', name)
  git(root, 'worktree', 'add', '-q', '-b', name, p)
  return { path: p, branch: name, isMain: false }
}
const branches = () => git(root, 'branch', '--format=%(refname:short)').trim().split('\n')
const listed = async () => (await readProjects([{ root, isGit: true }]))[0].worktrees.map((w) => w.branch)

test('a clean worktree and its merged branch are removed', async () => {
  const wt = add('clean')
  const r = await removeWorktree(root, wt, { deleteBranch: true })
  assert.equal(r.error, undefined)
  assert.match(r.note!, /Worktree and branch clean removed/)
  assert.equal(fs.existsSync(wt.path), false)
  assert.ok(!branches().includes('clean'))
})

test('uncommitted changes block removal unless discarding is chosen', async () => {
  const wt = add('dirty')
  fs.writeFileSync(path.join(wt.path, 'new.txt'), 'work in progress\n')
  const refused = await removeWorktree(root, wt, {})
  assert.ok(refused.error, 'git refuses')
  assert.equal(fs.existsSync(path.join(wt.path, 'new.txt')), true, 'nothing was touched')
  const forced = await removeWorktree(root, wt, { force: true })
  assert.equal(forced.error, undefined)
  assert.equal(fs.existsSync(wt.path), false)
  assert.ok(branches().includes('dirty'), 'the branch stays unless asked')
})

test('a branch with unmerged commits is kept', async () => {
  const wt = add('ahead')
  fs.writeFileSync(path.join(wt.path, 'b.txt'), 'b\n')
  git(wt.path, 'add', '.')
  git(wt.path, 'commit', '-q', '-m', 'unmerged work')
  const r = await removeWorktree(root, wt, { deleteBranch: true })
  assert.equal(r.error, undefined)
  assert.match(r.note!, /kept because it has commits that are not merged/)
  assert.equal(fs.existsSync(wt.path), false)
  assert.ok(branches().includes('ahead'))
})

test('a worktree whose folder is already gone is cleared from the list', async () => {
  const wt = add('vanished')
  fs.rmSync(wt.path, { recursive: true, force: true })
  assert.ok((await listed()).includes('vanished'))
  const r = await removeWorktree(root, wt, {})
  assert.equal(r.error, undefined)
  assert.ok(!(await listed()).includes('vanished'))
})

test('the main checkout is never removed', async () => {
  const r = await removeWorktree(root, { path: root, branch: 'main', isMain: true }, { force: true })
  assert.ok(r.error)
  assert.equal(fs.existsSync(path.join(root, 'a.txt')), true)
})
