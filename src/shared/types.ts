export type AuthMethod = 'password' | 'key' | 'agent'

/** A saved site. Never carries secrets: those stay in the main process. */
export interface Site {
  id: string
  /** Folder path separated by "/", empty for top level (same as WinSCP). */
  folder: string
  name: string
  host: string
  port: number
  user: string
  auth: AuthMethod
  keyPath: string
  remoteDir: string
  localDir: string
  hasPassword: boolean
  hasPassphrase: boolean
  /** Windows key path from an import, until a key on this Mac is chosen. */
  windowsKeyPath?: string
  /** Original WinSCP values (still escaped, no secrets) so an export keeps settings we don't use. */
  winscp?: Record<string, string>
}

export interface SiteInput extends Omit<Site, 'hasPassword' | 'hasPassphrase' | 'winscp'> {
  /** undefined = keep what is saved, '' = forget it. */
  password?: string
  passphrase?: string
}

export interface FileEntry {
  name: string
  path: string
  isDir: boolean
  isLink: boolean
  size: number
  mtime: number
  mode: number
}

export interface Listing {
  path: string
  entries: FileEntry[]
}

export type Direction = 'upload' | 'download'
export type TransferState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

export interface Transfer {
  id: string
  connId: string
  direction: Direction
  name: string
  target: string
  state: TransferState
  bytes: number
  total: number
  current: string
  note?: string
}

export interface ConnectResult {
  connId: string
  home: string
  /** Set when the server accepts SSH but refuses SFTP. The terminal still works. */
  sftpError?: string
}

export interface Prompt {
  id: string
  kind: 'confirm' | 'input' | 'choice'
  title: string
  message: string
  danger?: boolean
  fields?: { label: string; secret: boolean }[]
  choices?: string[]
}
export type PromptAnswer = string[] | null

export interface ImportReport {
  imported: number
  skippedExisting: string[]
  unsupported: string[]
  passwords: number
  masterPassword: number
  missingKeys: number
  warnings: string[]
}

export interface Api {
  sites: {
    list(): Promise<Site[]>
    save(site: SiteInput): Promise<Site>
    remove(id: string): Promise<void>
    importWinscp(): Promise<ImportReport | null>
    exportWinscp(includePasswords: boolean): Promise<{ path: string; count: number } | null>
    locateKeys(): Promise<{ matched: number; remaining: number } | null>
    pickKey(): Promise<string | null>
  }
  conn: {
    open(site: SiteInput): Promise<ConnectResult>
    close(connId: string): Promise<void>
  }
  local: {
    home(): Promise<string>
    list(path: string): Promise<Listing>
    mkdir(path: string): Promise<void>
    rename(from: string, to: string): Promise<void>
    trash(paths: string[]): Promise<void>
  }
  remote: {
    list(connId: string, path: string): Promise<Listing>
    mkdir(connId: string, path: string): Promise<void>
    rename(connId: string, from: string, to: string): Promise<void>
    remove(connId: string, paths: string[]): Promise<void>
  }
  transfers: {
    start(connId: string, direction: Direction, sources: string[], targetDir: string): Promise<void>
    cancel(id: string): Promise<void>
  }
  shell: {
    open(connId: string, cols: number, rows: number): Promise<void>
    write(connId: string, data: string): void
    resize(connId: string, cols: number, rows: number): void
  }
  answerPrompt(id: string, answer: PromptAnswer): void
  pathForFile(file: File): string
  on<K extends keyof Events>(event: K, cb: (payload: Events[K]) => void): () => void
}

export interface Events {
  prompt: Prompt
  transfer: Transfer
  shellData: { connId: string; data: Uint8Array }
  shellClosed: { connId: string }
  connClosed: { connId: string; reason: string }
}
