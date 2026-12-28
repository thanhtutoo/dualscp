import { randomUUID } from 'node:crypto'
import { chmodSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell, type IpcMainInvokeEvent } from 'electron'
import type { Direction, Events, PromptAnswer, SiteInput } from '../shared/types'
import { Connection } from './connection'
import { HostKeys, type Ask } from './hostKeys'
import { listLocal, makeLocalDir, renameLocal } from './localFiles'
import { SiteStore } from './sites'
import { Transfers } from './transfers'
import { decodeIni } from './winscp'

// Lets automated checks run against a throwaway profile.
if (process.env.DUALSCP_DATA) app.setPath('userData', process.env.DUALSCP_DATA)

let win: BrowserWindow | null = null
const connections = new Map<string, Connection>()
const prompts = new Map<string, (answer: PromptAnswer) => void>()

function emit<K extends keyof Events>(event: K, payload: Events[K]): void {
  if (win && !win.isDestroyed()) win.webContents.send(event, payload)
}

const ask: Ask = (prompt) =>
  new Promise((resolve) => {
    const id = randomUUID()
    prompts.set(id, resolve)
    emit('prompt', { ...prompt, id })
  })

function dropPrompts(): void {
  for (const resolve of prompts.values()) resolve(null)
  prompts.clear()
}

function closeAll(): void {
  for (const c of connections.values()) c.close()
  connections.clear()
}

const vault = {
  encrypt(text: string): string {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('macOS Keychain is not available, so passwords cannot be saved')
    return safeStorage.encryptString(text).toString('base64')
  },
  decrypt: (data: string) => safeStorage.decryptString(Buffer.from(data, 'base64'))
}

function getConnection(id: string): Connection {
  const conn = connections.get(id)
  if (!conn) throw new Error('Not connected')
  return conn
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 820,
    minHeight: 520,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 13 },
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  win.once('ready-to-show', () => win?.show())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  // A reload or close loses the tabs, so their connections must not linger.
  win.webContents.on('did-start-navigation', (d) => {
    if (d.isMainFrame && !d.isSameDocument) {
      dropPrompts()
      closeAll()
    }
  })
  win.on('closed', () => {
    win = null
    dropPrompts()
    closeAll()
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

function registerIpc(): void {
  const data = app.getPath('userData')
  const sites = new SiteStore(join(data, 'sites.json'), vault)
  const hostKeys = new HostKeys(join(data, 'known-hosts.json'), ask)
  const transfers = new Transfers((t) => emit('transfer', t), ask)

  const handle = <A extends unknown[]>(channel: string, fn: (...args: A) => unknown) =>
    ipcMain.handle(channel, (_e: IpcMainInvokeEvent, ...args: unknown[]) => fn(...(args as A)))

  handle('sites.list', () => sites.list())
  handle('sites.save', (site: SiteInput) => sites.save(site))
  handle('sites.remove', (id: string) => sites.remove(id))
  handle('sites.importWinscp', async () => {
    const pick = await dialog.showOpenDialog(win!, {
      message: 'Choose the WinSCP.ini you exported on Windows',
      properties: ['openFile'],
      filters: [{ name: 'WinSCP configuration', extensions: ['ini'] }, { name: 'All files', extensions: ['*'] }]
    })
    if (pick.canceled) return null
    return sites.importIni(decodeIni(await readFile(pick.filePaths[0]!)))
  })
  handle('sites.exportWinscp', async (includePasswords: boolean) => {
    const pick = await dialog.showSaveDialog(win!, { defaultPath: join(app.getPath('documents'), 'WinSCP.ini') })
    if (pick.canceled || !pick.filePath) return null
    const { text, count } = sites.exportIni(includePasswords)
    await writeFile(pick.filePath, text, { mode: 0o600 })
    chmodSync(pick.filePath, 0o600) // mode above is ignored when replacing a file
    return { path: pick.filePath, count }
  })
  handle('sites.locateKeys', async () => {
    const pick = await dialog.showOpenDialog(win!, {
      message: 'Choose the folder that holds your copied .ppk files',
      properties: ['openDirectory', 'showHiddenFiles']
    })
    return pick.canceled ? null : sites.locateKeys(pick.filePaths[0]!)
  })
  handle('sites.pickKey', async () => {
    const pick = await dialog.showOpenDialog(win!, {
      message: 'Choose a private key (OpenSSH or PuTTY .ppk)',
      properties: ['openFile', 'showHiddenFiles'],
      defaultPath: join(homedir(), '.ssh')
    })
    return pick.canceled ? null : pick.filePaths[0]!
  })

  handle('conn.open', async (site: SiteInput) => {
    const saved = sites.secrets(site.id)
    const connId = randomUUID()
    const conn = await Connection.open(
      { ...site, password: site.password ?? saved.password, passphrase: site.passphrase ?? saved.passphrase },
      ask,
      hostKeys,
      (reason) => {
        transfers.cancelAll(connId)
        if (connections.delete(connId)) emit('connClosed', { connId, reason })
      }
    )
    connections.set(connId, conn)
    return { connId, home: conn.home, sftpError: conn.sftpError }
  })
  handle('conn.close', (id: string) => {
    transfers.cancelAll(id)
    const conn = connections.get(id)
    connections.delete(id)
    conn?.close()
  })

  handle('local.home', () => homedir())
  handle('local.list', listLocal)
  handle('local.mkdir', makeLocalDir)
  handle('local.rename', renameLocal)
  handle('local.trash', async (paths: string[]) => {
    for (const p of paths) await shell.trashItem(p)
  })

  handle('remote.list', (id: string, path: string) => getConnection(id).list(path))
  handle('remote.mkdir', (id: string, path: string) => getConnection(id).mkdir(path))
  handle('remote.rename', (id: string, from: string, to: string) => getConnection(id).rename(from, to))
  handle('remote.remove', async (id: string, paths: string[]) => {
    for (const p of paths) await getConnection(id).remove(p)
  })

  handle('transfers.start', (id: string, direction: Direction, sources: string[], dir: string) =>
    transfers.start(id, getConnection(id), direction, sources, dir)
  )
  handle('transfers.cancel', (id: string) => transfers.cancel(id))

  handle('shell.open', (connId: string, cols: number, rows: number) =>
    getConnection(connId).openShell(cols, rows, {
      data: (data) => emit('shellData', { connId, data }),
      closed: () => emit('shellClosed', { connId })
    })
  )
  ipcMain.on('shell.write', (_e, id: string, text: string) => connections.get(id)?.writeShell(text))
  ipcMain.on('shell.resize', (_e, id: string, cols: number, rows: number) => connections.get(id)?.resizeShell(cols, rows))
  ipcMain.on('prompt.answer', (_e, id: string, answer: PromptAnswer) => {
    prompts.get(id)?.(answer)
    prompts.delete(id)
  })
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => win?.focus())
  void app.whenReady().then(() => {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { role: 'appMenu' },
        { role: 'editMenu' },
        {
          label: 'View',
          submenu: [
            ...(app.isPackaged ? [] : [{ role: 'reload' as const }, { role: 'toggleDevTools' as const }]),
            { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }
          ]
        },
        { role: 'windowMenu' }
      ])
    )
    registerIpc()
    createWindow()
    app.on('activate', () => {
      if (!win) createWindow()
    })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
