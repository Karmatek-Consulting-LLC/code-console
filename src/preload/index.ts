import { contextBridge, ipcRenderer } from 'electron'
import type { ConsoleApi } from '../shared/types.ts'

function on<T extends unknown[]>(channel: string, cb: (...args: T) => void) {
  const listener = (_e: unknown, ...args: unknown[]) => cb(...(args as T))
  ipcRenderer.on(channel, listener)
  return () => { ipcRenderer.removeListener(channel, listener) }
}

const api: ConsoleApi = {
  getState: () => ipcRenderer.invoke('state:get'),
  onState: (cb) => on('state', cb),
  refresh: () => ipcRenderer.invoke('state:refresh'),
  readTranscript: (file) => ipcRenderer.invoke('transcript:read', file),
  spawn: (opts) => ipcRenderer.invoke('pty:spawn', opts),
  openSession: (opts) => ipcRenderer.invoke('session:open', opts),
  keep: (id) => ipcRenderer.send('pty:keep', id),
  write: (id, data) => ipcRenderer.send('pty:write', id, data),
  resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
  kill: (id) => ipcRenderer.send('pty:kill', id),
  replay: (id) => ipcRenderer.invoke('pty:replay', id),
  onPtyData: (cb) => on('pty:data', cb),
  onPtyExit: (cb) => on('pty:exit', cb),
  saveTask: (task) => ipcRenderer.invoke('task:save', task),
  removeTask: (id) => ipcRenderer.invoke('task:remove', id),
  savePlan: (plan) => ipcRenderer.invoke('plan:save', plan),
  movePlan: (id, projectId) => ipcRenderer.invoke('plan:move', id, projectId),
  removePlan: (id) => ipcRenderer.invoke('plan:remove', id),
  createWorktree: (projectId, name) => ipcRenderer.invoke('worktree:create', projectId, name),
  deleteSession: (id, opts) => ipcRenderer.invoke('session:delete', id, opts),
  removeWorktree: (projectId, p, opts) => ipcRenderer.invoke('worktree:remove', projectId, p, opts),
  reveal: (p) => ipcRenderer.send('reveal', p),
  onMenu: (cb) => on('menu', cb),
}

contextBridge.exposeInMainWorld('cc', api)
