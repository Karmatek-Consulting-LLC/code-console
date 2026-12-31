import { app, BrowserWindow, dialog, ipcMain, Menu, shell, systemPreferences } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ActionResult, DeleteSessionOptions, OpenSessionOptions, OpenSessionResult, RemoveOptions, Snapshot, SpawnOptions, Task } from '../shared/types.ts'
import { forgetBackground, startBackground, stopBackground } from './bg.ts'
import { createWorktree, removeWorktree } from './git.ts'
import { readLive } from './live.ts'
import { DATA_DIR, JOBS_DIR, PROJECTS_DIR, SESSIONS_DIR, PLANS_DIR, CLAUDE_PLANS_DIR, HOME } from './paths.ts'
import { closeAll, keepPty, killPty, openCount, ptyCwds, replayPty, resizePty, shellCount, spawnPty, writePty } from './pty.ts'
import { buildSnapshot } from './snapshot.ts'
import { movePlan, readTasks, removePlan, removeTask, savePlan, saveTask } from './store.ts'
import { readTranscript } from './transcript.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
let win: BrowserWindow | null = null
let snapshot: Snapshot = { sessions: [], projects: [], tasks: [], plans: [], indexing: true, home: HOME }

const send = (channel: string, ...args: unknown[]) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

// One rebuild at a time; a request that arrives mid-build triggers exactly one more.
let building = false
let again = false
let wantGit = false
let lastSent = ''
async function rebuild(freshGit = false) {
  wantGit ||= freshGit
  if (building) { again = true; return }
  building = true
  try {
    const git = wantGit
    wantGit = false
    snapshot = await buildSnapshot(git)
    // Transcripts change constantly while sessions run, usually without changing anything
    // shown here. Skipping identical snapshots spares the page a full re-render each time.
    const serialized = JSON.stringify(snapshot)
    if (serialized !== lastSent) { lastSent = serialized; send('state', snapshot) }
  } catch (e) {
    console.error('snapshot failed', e)
  } finally {
    building = false
    if (again) { again = false; void rebuild() }
  }
}

let timer: NodeJS.Timeout | null = null
// Throttled, not debounced: transcripts change constantly while sessions run, and
// a timer that restarted on every change would never fire.
/** How long to wait before refreshing: quick when in front, slow when not being looked at. */
const pace = () => (!win || win.isDestroyed() || win.isMinimized() || !win.isVisible() ? 30_000 : win.isFocused() ? 1200 : 8000)

let timerDue = 0
const rebuildSoon = (ms = pace(), freshGit = false) => {
  wantGit ||= freshGit
  const due = Date.now() + ms
  // Keep the pending refresh unless this one is wanted sooner (a save, or the window coming forward).
  if (timer && timerDue <= due) return
  if (timer) clearTimeout(timer)
  timerDue = due
  timer = setTimeout(() => { timer = null; void rebuild() }, ms)
}

function watch() {
  for (const dir of [PROJECTS_DIR, SESSIONS_DIR, JOBS_DIR, PLANS_DIR, CLAUDE_PLANS_DIR]) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      // Only transcripts and state files matter; ignore the rest of the churn.
      fs.watch(dir, { recursive: true }, (_event, name) => {
        if (!name || /\.(jsonl|json|md)$/.test(name)) rebuildSoon()
      })
    } catch (e) {
      console.error('cannot watch', dir, e)
    }
  }
  // The status line rewrites the plan-limit reading here.
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.watch(DATA_DIR, (_event, name) => { if (name === 'usage.json') rebuildSoon() })
  } catch (e) {
    console.error('cannot watch', DATA_DIR, e)
  }
  // Git state changes without touching any of the folders above.
  setInterval(() => { if (win?.isFocused()) rebuildSoon(0, true) }, 60_000)
}

function menu() {
  const act = (label: string, accelerator: string, action: string) => ({ label, accelerator, click: () => send('menu', action) })
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    {
      label: 'Session',
      submenu: [
        act('New Claude session', 'CmdOrCtrl+T', 'new-session'),
        act('New shell', 'CmdOrCtrl+Shift+T', 'new-shell'),
        { type: 'separator' },
        act('Split pane', 'CmdOrCtrl+D', 'split'),
        act('Close tab', 'CmdOrCtrl+W', 'close-tab'),
        { type: 'separator' },
        act('Next tab', 'CmdOrCtrl+Shift+]', 'next-tab'),
        act('Previous tab', 'CmdOrCtrl+Shift+[', 'prev-tab'),
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        act('Search and commands', 'CmdOrCtrl+K', 'palette'),
        act('Show or hide sidebar', 'CmdOrCtrl+\\', 'sidebar'),
        act('Task board', 'CmdOrCtrl+B', 'board'),
        act('Refresh', 'CmdOrCtrl+R', 'refresh'),
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      ],
    },
    { role: 'windowMenu' },
  ]))
}

function createWindow() {
  win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 900,
    minHeight: 560,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 15 },
    backgroundColor: '#161b26',
    webPreferences: {
      preload: path.join(here, '../preload/index.cjs'), contextIsolation: true, sandbox: true,
      // Leave Chromium's background throttling on: a hidden window should cost almost
      // nothing. Only the screenshot self-check needs an unfocused window to keep painting.
      backgroundThrottling: !process.env.CODE_CONSOLE_SHOT,
    },
  })
  // This window only ever shows our own UI; anything else opens in the browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.on('focus', () => {
    // Catch up straight away; this replaces any slow background timer.
    rebuildSoon(100, true)
  })
  win.on('close', (e) => {
    // Claude sessions keep running without this app, so only plain shells are worth a warning.
    const shells = shellCount()
    if (shells === 0 || process.env.CODE_CONSOLE_NO_CONFIRM) return
    const choice = dialog.showMessageBoxSync(win!, {
      type: 'question', buttons: ['Close', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `${shells} shell${shells === 1 ? ' is' : 's are'} still open`,
      detail: 'Closing ends anything running in them. Claude sessions are not affected: they keep running and can be reopened from the session list.',
    })
    if (choice === 1) e.preventDefault()
  })
  win.on('closed', () => { win = null })

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(path.join(here, '../renderer/index.html'))

  if (!app.isPackaged && process.env.CODE_CONSOLE_SHOT) void selfCheck(win)
}

// Development aid: optionally drive the page with a script, save a screenshot, and quit.
// Lets the UI be checked without a person at the keyboard. Never active in a packaged app.
async function selfCheck(w: BrowserWindow) {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  w.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') console.log(`[page ${e.level}]`, e.message) })
  await new Promise<void>((r) => { w.webContents.once('did-finish-load', () => r()) })
  await wait(Number(process.env.CODE_CONSOLE_SHOT_WAIT || 4000))
  try {
    const script = process.env.CODE_CONSOLE_SHOT_SCRIPT
    if (script) console.log('[script]', JSON.stringify(await w.webContents.executeJavaScript(fs.readFileSync(script, 'utf8'), true)))
    for (const action of (process.env.CODE_CONSOLE_SHOT_MENU || '').split(',').filter(Boolean)) {
      send('menu', action)
      await wait(1800)
    }
    // An unfocused window may not have repainted since the script ran.
    w.webContents.invalidate()
    await wait(700)
    const image = await w.webContents.capturePage()
    fs.writeFileSync(process.env.CODE_CONSOLE_SHOT!, image.toPNG())
  } catch (e) {
    console.log('[self-check failed]', e)
  }
  await closeAll()
  app.exit(0)
}

/**
 * Opens a Claude session in a terminal: joins it if it is already running in the
 * background, wakes it if it is stopped, or starts a new one. The terminal is only
 * attached to the session, so closing it does not end the session.
 */
async function openSession(opts: OpenSessionOptions): Promise<OpenSessionResult> {
  const cwd = String(opts?.cwd || HOME)
  const resume = opts?.resume ? String(opts.resume) : undefined
  const transient = Boolean(opts?.transient)
  let jobId = ''
  let sessionId = resume ?? ''
  let copy = false
  let woke = false

  const live = resume ? (await readLive()).get(resume) : undefined
  if (live?.pid && live.background && live.jobId) {
    jobId = live.jobId
  } else {
    if (live?.pid && !opts?.allowCopy) {
      return { error: 'This session is open in a terminal outside this app.', elsewhere: true }
    }
    const started = await startBackground({
      cwd, resume, name: opts?.name ? String(opts.name) : undefined, prompt: opts?.prompt ? String(opts.prompt) : undefined,
    })
    if ('error' in started) return started
    jobId = started.jobId
    sessionId = started.sessionId
    copy = started.copy
    woke = true
  }

  const pty = spawnPty(
    // Only a session woken for a passing look goes back to sleep when its unused tab closes.
    { kind: 'claude', cwd: HOME, args: ['attach', jobId], sleepOnClose: woke && transient && Boolean(resume) ? jobId : undefined },
    (id, data) => send('pty:data', id, data),
    (id, code) => { send('pty:exit', id, code); rebuildSoon(300, true) },
  )
  rebuildSoon(800)
  if ('error' in pty) return pty
  return { pty, sessionId, jobId, copy }
}

const inside = (dir: string, root: string) => dir === root || dir.startsWith(root + path.sep)

/** Removes a worktree after checking nothing is still working in it. */
async function removeWorktreeChecked(projectId: string, wtPath: string, opts: RemoveOptions): Promise<ActionResult> {
  // Only worktrees we listed ourselves, never an arbitrary path from the page.
  const project = snapshot.projects.find((p) => p.id === projectId && p.isGit)
  const wt = project?.worktrees.find((w) => w.path === wtPath)
  if (!project || !wt) return { error: 'That worktree is no longer listed. Refresh and try again.' }
  if (wt.isMain) return { error: 'The main checkout cannot be removed.' }
  const running = [...(await readLive()).values()].filter((l) => l.pid && inside(l.cwd, wt.path)).length
  if (running) return { error: `${running} session${running === 1 ? ' is' : 's are'} still running in this worktree. Stop ${running === 1 ? 'it' : 'them'} first.` }
  if (ptyCwds().some((cwd) => inside(cwd, wt.path))) return { error: 'Close the terminal tabs that are open in this worktree first.' }
  return removeWorktree(project.id, wt, { force: Boolean(opts?.force), deleteBranch: Boolean(opts?.deleteBranch) })
}

async function deleteSession(id: string, opts: DeleteSessionOptions): Promise<ActionResult> {
  const s = snapshot.sessions.find((x) => x.id === id)
  if (!s) return { error: 'That session is no longer listed.' }
  let live = (await readLive()).get(id)
  if (live?.pid && live.background && live.jobId) {
    // Deleting is one of the two ways a session is meant to stop. Stop it, then wait for it to exit.
    await stopBackground(live.jobId)
    for (let i = 0; i < 25 && live?.pid; i++) {
      await new Promise((r) => setTimeout(r, 200))
      live = (await readLive()).get(id)
    }
  }
  if (live?.pid) {
    return { error: live.background
      ? 'This session did not stop when asked. Try again in a moment.'
      : 'This session is open in a terminal outside this app. Close it there before deleting it.' }
  }

  const project = snapshot.projects.find((p) => p.id === s.projectId)
  const wt = project?.worktrees.find((w) => w.path === s.worktreePath && !w.isMain)
  let note = ''
  // `claude rm` also removes the job's worktree when it judges that safe, so it only
  // runs when the worktree is going anyway or there is none to lose.
  if (live?.jobId && (opts?.removeWorktree || !wt)) await forgetBackground(live.jobId)
  if (opts?.removeWorktree && wt) {
    const removed = await removeWorktreeChecked(s.projectId, wt.path, opts)
    // Stop here so a failed cleanup does not leave a worktree with no session pointing at it.
    if (removed.error) return { error: `The session was not deleted, because its worktree could not be removed: ${removed.error}` }
    note = removed.note || ''
  }

  if (s.file) {
    const file = path.resolve(s.file)
    if (!file.startsWith(PROJECTS_DIR + path.sep) || !file.endsWith('.jsonl')) return { error: 'Unexpected transcript location; nothing was deleted.' }
    try {
      if (fs.existsSync(file)) await shell.trashItem(file)
      // Subagent transcripts and tool output for the session sit in a folder beside it.
      const sidecar = file.slice(0, -'.jsonl'.length)
      if (fs.existsSync(sidecar)) await shell.trashItem(sidecar)
    } catch (e: any) {
      return { error: `Could not move the conversation to the Trash: ${e?.message || e}` }
    }
  }
  for (const task of await readTasks()) {
    if (task.sessionIds.includes(id)) await saveTask({ ...task, sessionIds: task.sessionIds.filter((x) => x !== id) })
  }
  return { note: note ? `Session moved to the Trash. ${note}` : 'Session moved to the Trash.' }
}

function ipc() {
  ipcMain.handle('state:get', () => snapshot)
  ipcMain.handle('state:refresh', () => rebuild(true))
  ipcMain.handle('transcript:read', (_e, file: string) => readTranscript(String(file)))

  ipcMain.handle('pty:spawn', (_e, opts: SpawnOptions) => {
    const kind = opts?.kind === 'shell' ? 'shell' : 'claude'
    const args = Array.isArray(opts?.args) ? opts.args.map(String) : []
    const result = spawnPty(
      { kind, cwd: String(opts?.cwd || HOME), args },
      (id, data) => send('pty:data', id, data),
      (id, code) => { send('pty:exit', id, code); rebuildSoon(300, true) },
    )
    rebuildSoon(1500)
    return result
  })
  ipcMain.handle('session:open', (_e, opts: OpenSessionOptions) => openSession(opts))
  ipcMain.on('pty:keep', (_e, id: string) => keepPty(id))
  ipcMain.on('pty:write', (_e, id: string, data: string) => writePty(id, data))
  ipcMain.on('pty:resize', (_e, id: string, cols: number, rows: number) => resizePty(id, cols, rows))
  ipcMain.on('pty:kill', (_e, id: string) => killPty(id))
  ipcMain.handle('pty:replay', (_e, id: string) => replayPty(id))

  ipcMain.handle('task:save', async (_e, task: Task) => { await saveTask(task); await rebuild() })
  ipcMain.handle('task:remove', async (_e, id: string) => { await removeTask(id); await rebuild() })
  ipcMain.handle('plan:save', async (_e, plan) => { const saved = await savePlan(plan); rebuildSoon(0); return saved })
  ipcMain.handle('plan:move', async (_e, id: string, projectId: string) => {
    const moved = await movePlan(String(id), String(projectId || ''))
    await rebuild()
    return moved
  })
  ipcMain.handle('plan:remove', async (_e, id: string) => { await removePlan(id); await rebuild() })

  ipcMain.handle('worktree:create', async (_e, projectId: string, name: string) => {
    // Only repositories we already know about, never an arbitrary path from the page.
    const project = snapshot.projects.find((p) => p.id === projectId && p.isGit)
    if (!project) return { error: 'That project is not a git repository.' }
    const result = await createWorktree(project.id, String(name))
    await rebuild(true)
    return result
  })
  ipcMain.handle('worktree:remove', async (_e, projectId: string, wtPath: string, opts: RemoveOptions) => {
    const result = await removeWorktreeChecked(String(projectId), String(wtPath), opts)
    await rebuild(true)
    return result
  })
  ipcMain.handle('session:delete', async (_e, id: string, opts: DeleteSessionOptions) => {
    const result = await deleteSession(String(id), opts)
    await rebuild(true)
    return result
  })
  ipcMain.on('reveal', (_e, p: string) => {
    if (typeof p === 'string' && path.isAbsolute(p) && fs.existsSync(p)) shell.showItemInFolder(p)
  })
}

app.setName('Code Console')
// Development runs keep their own window settings, so they never disturb the installed app's.
if (!app.isPackaged) app.setPath('userData', path.join(app.getPath('appData'), 'Code Console Dev'))
// macOS rewrites what is typed in text fields: two spaces become a period, quotes turn
// curly, two hyphens become a dash. In a terminal those are wrong characters, so they
// are switched off for this app only. System settings and other apps are unaffected.
if (process.platform === 'darwin') {
  for (const key of ['NSAutomaticPeriodSubstitutionEnabled', 'NSAutomaticQuoteSubstitutionEnabled', 'NSAutomaticDashSubstitutionEnabled', 'NSAutomaticSpellingCorrectionEnabled', 'NSAutomaticCapitalizationEnabled']) {
    systemPreferences.setUserDefault(key, 'boolean', false)
  }
}
void app.whenReady().then(() => {
  ipc()
  menu()
  createWindow()
  watch()
  void rebuild()
  app.on('activate', () => { if (!win) createWindow() })
})
app.on('window-all-closed', () => app.quit())
// Quitting waits for every terminal to finish closing first; see closeAll.
let closing = false
app.on('before-quit', (e) => {
  if (openCount() === 0) return
  e.preventDefault()
  if (closing) return
  closing = true
  void closeAll().finally(() => { closing = false; app.quit() })
})
