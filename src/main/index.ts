import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Snapshot, SpawnOptions, Task } from '../shared/types.ts'
import { createWorktree } from './git.ts'
import { JOBS_DIR, PROJECTS_DIR, SESSIONS_DIR, PLANS_DIR, CLAUDE_PLANS_DIR, HOME } from './paths.ts'
import { killAll, killPty, ptyCount, replayPty, resizePty, spawnPty, writePty } from './pty.ts'
import { buildSnapshot } from './snapshot.ts'
import { removePlan, removeTask, savePlan, saveTask } from './store.ts'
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
async function rebuild(freshGit = false) {
  wantGit ||= freshGit
  if (building) { again = true; return }
  building = true
  try {
    const git = wantGit
    wantGit = false
    snapshot = await buildSnapshot(git)
    send('state', snapshot)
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
const rebuildSoon = (ms = 900, freshGit = false) => {
  wantGit ||= freshGit
  if (timer) return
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
  // Git state changes without touching any of the folders above.
  setInterval(() => { if (win?.isFocused()) rebuildSoon(0, true) }, 30_000)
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
      // Terminals must keep drawing while the window is in the background.
      backgroundThrottling: false,
    },
  })
  // This window only ever shows our own UI; anything else opens in the browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.on('focus', () => rebuildSoon(100, true))
  win.on('close', (e) => {
    if (ptyCount() === 0 || process.env.CODE_CONSOLE_NO_CONFIRM) return
    const choice = dialog.showMessageBoxSync(win!, {
      type: 'question', buttons: ['Close and end sessions', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `${ptyCount()} terminal${ptyCount() === 1 ? ' is' : 's are'} still open`,
      detail: 'Closing ends them. Claude sessions can be resumed later from the session list.',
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
  killAll()
  app.exit(0)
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
  ipcMain.on('pty:write', (_e, id: string, data: string) => writePty(id, data))
  ipcMain.on('pty:resize', (_e, id: string, cols: number, rows: number) => resizePty(id, cols, rows))
  ipcMain.on('pty:kill', (_e, id: string) => killPty(id))
  ipcMain.handle('pty:replay', (_e, id: string) => replayPty(id))

  ipcMain.handle('task:save', async (_e, task: Task) => { await saveTask(task); await rebuild() })
  ipcMain.handle('task:remove', async (_e, id: string) => { await removeTask(id); await rebuild() })
  ipcMain.handle('plan:save', async (_e, plan) => { const saved = await savePlan(plan); rebuildSoon(0); return saved })
  ipcMain.handle('plan:remove', async (_e, id: string) => { await removePlan(id); await rebuild() })

  ipcMain.handle('worktree:create', async (_e, projectId: string, name: string) => {
    // Only repositories we already know about, never an arbitrary path from the page.
    const project = snapshot.projects.find((p) => p.id === projectId && p.isGit)
    if (!project) return { error: 'That project is not a git repository.' }
    const result = await createWorktree(project.id, String(name))
    await rebuild(true)
    return result
  })
  ipcMain.on('reveal', (_e, p: string) => {
    if (typeof p === 'string' && path.isAbsolute(p) && fs.existsSync(p)) shell.showItemInFolder(p)
  })
}

app.setName('Code Console')
void app.whenReady().then(() => {
  ipc()
  menu()
  createWindow()
  watch()
  void rebuild()
  app.on('activate', () => { if (!win) createWindow() })
})
app.on('window-all-closed', () => { killAll(); app.quit() })
app.on('before-quit', () => killAll())
