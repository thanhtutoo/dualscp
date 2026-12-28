import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Api, Events } from '../shared/types'

const invoke = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args) as Promise<never>
const EVENTS: (keyof Events)[] = ['prompt', 'transfer', 'shellData', 'shellClosed', 'connClosed']

const api: Api = {
  sites: {
    list: invoke('sites.list'),
    save: invoke('sites.save'),
    remove: invoke('sites.remove'),
    importWinscp: invoke('sites.importWinscp'),
    exportWinscp: invoke('sites.exportWinscp'),
    locateKeys: invoke('sites.locateKeys'),
    pickKey: invoke('sites.pickKey')
  },
  conn: { open: invoke('conn.open'), close: invoke('conn.close') },
  local: {
    home: invoke('local.home'),
    list: invoke('local.list'),
    mkdir: invoke('local.mkdir'),
    rename: invoke('local.rename'),
    trash: invoke('local.trash')
  },
  remote: {
    list: invoke('remote.list'),
    mkdir: invoke('remote.mkdir'),
    rename: invoke('remote.rename'),
    remove: invoke('remote.remove')
  },
  transfers: { start: invoke('transfers.start'), cancel: invoke('transfers.cancel') },
  shell: {
    open: invoke('shell.open'),
    write: (id, data) => ipcRenderer.send('shell.write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('shell.resize', id, cols, rows)
  },
  answerPrompt: (id, answer) => ipcRenderer.send('prompt.answer', id, answer),
  pathForFile: (file) => webUtils.getPathForFile(file),
  on: (event, cb) => {
    if (!EVENTS.includes(event)) throw new Error('Unknown event')
    const listener = (_e: unknown, payload: Parameters<typeof cb>[0]) => cb(payload)
    ipcRenderer.on(event, listener)
    return () => ipcRenderer.removeListener(event, listener)
  }
}

contextBridge.exposeInMainWorld('api', api)
