import assert from 'node:assert/strict'
import test from 'node:test'
import { parseStatus, parseWorktreeList, worktreeFor } from '../src/main/git.ts'
import { applyLine, promptText, titleOf, type IndexedSession } from '../src/main/indexer.ts'
import { parseLimits } from '../src/main/limits.ts'
import { lampFor } from '../src/main/live.ts'
import { cleanEnv, shq } from '../src/main/pty.ts'
import { planTitle } from '../src/main/store.ts'
import { toItem } from '../src/main/transcript.ts'

const blank = (): IndexedSession => ({
  id: 's', file: 'f', cwd: '', lastCwd: '', branch: '', customTitle: '', aiTitle: '', agentName: '', firstPrompt: '',
  lastPrompt: '', firstTs: 0, lastTs: 0, turns: 0, model: '', size: 0, tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }, lastMessageId: '',
})
const row = (o: object) => JSON.stringify({ parentUuid: null, ...o })

test('a transcript folds into a session summary', () => {
  const s = blank()
  applyLine(s, row({ type: 'user', timestamp: '2026-12-01T10:00:00Z', cwd: '/repo', gitBranch: 'main', message: { content: 'Fix the login bug' } }))
  applyLine(s, row({ type: 'assistant', timestamp: '2026-12-01T10:01:00Z', cwd: '/repo/.claude/worktrees/fix', gitBranch: 'fix', message: { model: 'claude-x', content: [] } }))
  applyLine(s, row({ type: 'user', timestamp: '2026-12-01T10:02:00Z', message: { content: [{ type: 'tool_result', content: 'ok' }] } }))
  applyLine(s, '{"type":"last-prompt","lastPrompt":"ship it"}')
  assert.equal(s.cwd, '/repo')
  assert.equal(s.lastCwd, '/repo/.claude/worktrees/fix')
  assert.equal(s.branch, 'fix')
  assert.equal(s.turns, 1, 'tool results are not prompts')
  assert.equal(s.model, 'claude-x')
  assert.equal(s.lastPrompt, 'ship it')
  assert.equal(s.lastTs - s.firstTs, 120_000)
  assert.equal(titleOf(s), 'Fix the login bug')
  applyLine(s, '{"type":"ai-title","aiTitle":"Login fix"}')
  assert.equal(titleOf(s), 'Login fix')
})

test('noise does not count as conversation', () => {
  const s = blank()
  applyLine(s, row({ type: 'user', isSidechain: true, cwd: '/x', message: { content: 'subagent' } }))
  applyLine(s, row({ type: 'user', isMeta: true, message: { content: 'meta' } }))
  applyLine(s, row({ type: 'user', isCompactSummary: true, message: { content: 'This session is being continued' } }))
  applyLine(s, row({ type: 'user', gitBranch: 'HEAD', message: { content: '<command-name>/clear</command-name>' } }))
  applyLine(s, '{"type":"api-request-blob","message":{"type":"user"}}')
  applyLine(s, '{"parentUuid": broken json')
  assert.equal(s.turns, 0)
  assert.equal(s.cwd, '')
  assert.equal(s.branch, '', 'HEAD means no branch')
})

test('promptText keeps typed text only', () => {
  assert.equal(promptText('  hello  '), 'hello')
  assert.equal(promptText([{ type: 'image' }, { type: 'text', text: 'look at this' }]), 'look at this')
  assert.equal(promptText('<system-reminder>x</system-reminder>'), '')
  assert.equal(promptText(undefined), '')
})

test('transcript rows become readable items', () => {
  assert.equal(toItem({ type: 'user', isCompactSummary: true, message: { content: 'summary' } }), null)
  const item = toItem({ type: 'assistant', message: { content: [
    { type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'On it.' },
    { type: 'tool_use', name: 'Bash', input: { command: 'git   status' } },
  ] } })
  assert.deepEqual(item, { role: 'assistant', ts: 0, text: 'On it.', tools: [{ name: 'Bash', summary: 'git status' }] })
})

test('worktree list and status parse', () => {
  const list = 'worktree /repo\nHEAD 1234567890abcdef\nbranch refs/heads/main\n\nworktree /repo/.claude/worktrees/fix\nHEAD abcdef1234567890\nbranch refs/heads/feature/fix\n\nworktree /repo/wt2\nHEAD 9999999aaaaaaa\ndetached\n'
  assert.deepEqual(parseWorktreeList(list), [
    { path: '/repo', branch: 'main', head: '1234567' },
    { path: '/repo/.claude/worktrees/fix', branch: 'feature/fix', head: 'abcdef1' },
    { path: '/repo/wt2', branch: '(detached)', head: '9999999' },
  ])
  assert.deepEqual(parseStatus('# branch.oid abc\n# branch.head main\n# branch.ab +2 -5\n1 .M N... 100644 100644 100644 a b src/x.ts\n? new.txt\n'), { dirty: 2, ahead: 2, behind: 5 })
  assert.deepEqual(parseStatus(''), { dirty: 0, ahead: 0, behind: 0 })
})

test('a directory maps to its innermost worktree', () => {
  const wt = (path: string) => ({ path, branch: '', head: '', isMain: false, dirty: 0, ahead: 0, behind: 0, exists: true })
  const project = { id: '/repo', name: 'repo', isGit: true, exists: true, worktrees: [wt('/repo'), wt('/repo/.claude/worktrees/fix')] }
  assert.equal(worktreeFor(project, '/repo/src'), '/repo')
  assert.equal(worktreeFor(project, '/repo/.claude/worktrees/fix/src'), '/repo/.claude/worktrees/fix')
  assert.equal(worktreeFor(project, '/repo-other'), '', 'a sibling with the same prefix is not inside')
})

test('status strings map to lamps', () => {
  assert.equal(lampFor('working', true), 'working')
  assert.equal(lampFor('blocked', false), 'waiting', 'a parked job still needs an answer')
  assert.equal(lampFor('done', false), 'done')
  assert.equal(lampFor('failed', true), 'failed')
  assert.equal(lampFor('idle', true), 'idle')
  assert.equal(lampFor('working', false), 'off')
})

test('terminal commands are quoted and the environment is cleaned', () => {
  assert.equal(shq("it's; rm -rf ~ $(x)"), `'it'\\''s; rm -rf ~ $(x)'`)
  const env = cleanEnv({ PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', npm_config_prefix: '/x', NPM_CONFIG_PREFIX: '/x', ANTHROPIC_API_KEY: 'k', CLAUDE_CONFIG_DIR: '/c' })
  assert.deepEqual(Object.keys(env).sort(), ['ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR', 'COLORTERM', 'PATH', 'TERM', 'TERM_PROGRAM'])
})

test('a plan is titled by its first heading', () => {
  assert.equal(planTitle('intro\n# Roll out the console \n## Steps', 'file'), 'Roll out the console')
  assert.equal(planTitle('no heading here', 'file'), 'file')
})

test('a name given with /rename wins over the generated title', () => {
  const s = blank()
  applyLine(s, '{"type":"ai-title","aiTitle":"Generated title"}')
  applyLine(s, '{"type":"agent-name","agentName":"first-name"}')
  assert.equal(titleOf(s), 'Generated title')
  applyLine(s, '{"type":"custom-title","customTitle":"My name","sessionId":"s"}')
  applyLine(s, '{"type":"ai-title","aiTitle":"A later generated title"}')
  assert.equal(titleOf(s), 'My name')
  applyLine(s, '{"type":"custom-title","customTitle":"Renamed again","sessionId":"s"}')
  assert.equal(titleOf(s), 'Renamed again')
})

test('token usage is counted once per reply, however many rows repeat it', () => {
  const s = blank()
  const row = (id: string, extra = {}) => JSON.stringify({ parentUuid: 'p', type: 'assistant', message: { id, usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 } }, ...extra })
  applyLine(s, row('m1')); applyLine(s, row('m1')); applyLine(s, row('m1'))
  applyLine(s, row('m2'))
  applyLine(s, row('m3', { isSidechain: true }))
  applyLine(s, JSON.stringify({ parentUuid: 'p', type: 'user', message: { content: 'hi' } }))
  assert.deepEqual(s.tokens, { input: 30, output: 15, cacheWrite: 300, cacheRead: 3000 })
})

test('plan limits are read from what the status line saved', () => {
  assert.deepEqual(parseLimits({ at: 1700000000.5, rate_limits: { five_hour: { used_percentage: 23.5, resets_at: 1700003600 }, seven_day: { used_percentage: 61 } } }),
    { at: 1700000000500, fiveHour: { pct: 23.5, resetsAt: 1700003600000 }, week: { pct: 61, resetsAt: 0 } })
  assert.deepEqual(parseLimits({ at: 5, rate_limits: { seven_day: { used_percentage: 0, resets_at: 9 } } }), { at: 5000, fiveHour: undefined, week: { pct: 0, resetsAt: 9000 } })
  for (const bad of [null, {}, { rate_limits: null }, { rate_limits: { five_hour: {} } }, { rate_limits: { five_hour: { used_percentage: 'x' } } }]) assert.equal(parseLimits(bad), undefined)
})
