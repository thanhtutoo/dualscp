import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix } from 'node:path'
import ssh2, { type ClientChannel, type ConnectConfig, type SFTPWrapper, type Stats } from 'ssh2'
import type { FileEntry, Listing, SiteInput } from '../shared/types'
import type { Ask, HostKeys } from './hostKeys'
import { isPpk, PassphraseError, ppkToOpenSsh } from './ppk'

export interface ShellEvents {
  data(chunk: Buffer): void
  closed(): void
}

/** Turns callback-last functions into promises. */
export function call<T = void>(fn: (cb: (err?: Error | null, value?: T) => void) => unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    fn((err, value) => (err ? reject(err) : resolve(value as T)))
  })
}

export function isMissing(err: unknown): boolean {
  return (err as { code?: unknown })?.code === 2
}

async function loadKey(path: string, saved: string | undefined, ask: Ask): Promise<Pick<ConnectConfig, 'privateKey' | 'passphrase'>> {
  const text = await readFile(path.replace(/^~(?=\/)/, homedir()), 'utf8')
  let passphrase = saved
  for (;;) {
    try {
      const login = isPpk(text) ? { privateKey: ppkToOpenSsh(text, passphrase) } : { privateKey: text, passphrase }
      const parsed = ssh2.utils.parseKey(login.privateKey, login.passphrase)
      if (parsed instanceof Error) {
        if (/passphrase|decrypt|integrity/i.test(parsed.message)) throw new PassphraseError(parsed.message)
        throw parsed
      }
      const key = Array.isArray(parsed) ? parsed[0]! : parsed
      if (!key.isPrivateKey()) throw new Error('That file is a public key. Choose the private key instead.')
      return login
    } catch (err) {
      if (!(err instanceof PassphraseError)) throw err
      const answer = await ask({
        kind: 'input',
        title: passphrase ? 'Wrong passphrase' : 'Key passphrase',
        message: `Enter the passphrase for ${posix.basename(path)}`,
        fields: [{ label: 'Passphrase', secret: true }]
      })
      if (!answer) throw new Error('Connection cancelled')
      passphrase = answer[0]
    }
  }
}

export class Connection {
  sftp: SFTPWrapper | null = null
  sftpError?: string
  home = '/'
  private shell: ClientChannel | null = null
  private closed = false

  private constructor(private readonly client: ssh2.Client) {}

  static async open(
    site: SiteInput,
    askUser: Ask,
    hostKeys: HostKeys,
    onClose: (reason: string) => void
  ): Promise<Connection> {
    // While the user is reading a prompt the socket is idle, which must not count as a timeout.
    let waiting = 0
    const whileWaiting = async <T>(work: Promise<T>): Promise<T> => {
      waiting++
      try {
        return await work
      } finally {
        waiting--
      }
    }
    const ask: Ask = (prompt) => whileWaiting(askUser(prompt))
    const config: ConnectConfig = {
      host: site.host,
      port: site.port,
      username: site.user,
      readyTimeout: 0, // prompts can take a while; the TCP connect has its own timeout below
      timeout: 20_000,
      keepaliveInterval: 20_000,
      keepaliveCountMax: 3,
      tryKeyboard: true,
      hostVerifier: (key: Buffer, done: (ok: boolean) => void) => {
        whileWaiting(hostKeys.verify(site.host, site.port, key)).then(done, () => done(false))
      }
    }

    if (site.auth === 'key') {
      if (!site.keyPath) {
        throw new Error(
          site.windowsKeyPath
            ? `Choose the key file for this site. On Windows it was ${site.windowsKeyPath}`
            : 'Choose a key file for this site'
        )
      }
      Object.assign(config, await loadKey(site.keyPath, site.passphrase, ask))
    } else if (site.auth === 'agent') {
      if (!process.env.SSH_AUTH_SOCK) throw new Error('No SSH agent is running')
      config.agent = process.env.SSH_AUTH_SOCK
    }

    let password = site.password
    if (site.auth === 'password' && !password) {
      const answer = await ask({
        kind: 'input',
        title: 'Password',
        message: `${site.user}@${site.host}`,
        fields: [{ label: 'Password', secret: true }]
      })
      if (!answer) throw new Error('Connection cancelled')
      password = answer[0]
    }
    if (password) config.password = password

    const client = new ssh2.Client()
    const conn = new Connection(client)

    let passwordOffered = false
    client.on('keyboard-interactive', (name, instructions, _lang, prompts, finish) => {
      if (!prompts.length) return finish([])
      // Many servers ask for the plain password this way. Answer once, then ask the user.
      if (password && !passwordOffered && prompts.length === 1 && /password/i.test(prompts[0]!.prompt)) {
        passwordOffered = true
        return finish([password])
      }
      ask({
        kind: 'input',
        title: name || 'Server login',
        message: instructions || `${site.user}@${site.host}`,
        fields: prompts.map((p) => ({ label: p.prompt, secret: !p.echo }))
      }).then((answer) => (answer ? finish(answer) : client.destroy()))
    })

    await new Promise<void>((resolve, reject) => {
      let ready = false
      let lastError = ''
      client.on('ready', () => {
        ready = true
        resolve()
      })
      client.on('timeout', () => {
        if (!ready && !waiting) {
          reject(new Error(`${site.host}:${site.port} did not respond`))
          client.destroy()
        }
      })
      client.on('error', (err) => {
        lastError = friendly(err)
        if (!ready) reject(new Error(lastError))
      })
      client.on('close', () => {
        conn.closed = true
        if (ready) onClose(lastError || 'The server closed the connection')
        else reject(new Error(lastError || 'Connection closed'))
      })
      client.connect(config)
    })

    try {
      const sftp = await call<SFTPWrapper>((cb) => client.sftp(cb))
      sftp.on('error', () => {}) // surfaced through the failing operation
      conn.sftp = sftp
      conn.home = await call<string>((cb) => sftp.realpath('.', cb))
    } catch (err) {
      if (conn.closed) throw err
      conn.sftp = null
      conn.sftpError = (err as Error).message
    }
    return conn
  }

  close(): void {
    this.client.end()
  }

  get fs(): SFTPWrapper {
    if (this.closed) throw new Error('Not connected')
    if (!this.sftp) throw new Error(`This server does not offer SFTP: ${this.sftpError}`)
    return this.sftp
  }

  async list(path: string): Promise<Listing> {
    const sftp = this.fs
    const dir = await call<string>((cb) => sftp.realpath(path || '.', cb))
    const items = await call<ssh2.FileEntryWithStats[]>((cb) => sftp.readdir(dir, cb))
    const entries = await Promise.all(
      items
        .filter((i) => isSafeName(i.filename))
        .map(async ({ filename, attrs }): Promise<FileEntry> => {
          const full = posix.join(dir, filename)
          const isLink = attrs.isSymbolicLink()
          const s = isLink ? await call<Stats>((cb) => sftp.stat(full, cb)).catch(() => attrs) : attrs
          return {
            name: filename, path: full, isDir: s.isDirectory(), isLink,
            size: s.size, mtime: s.mtime * 1000, mode: s.mode
          }
        })
    )
    return { path: dir, entries }
  }

  mkdir(path: string): Promise<void> {
    return call((cb) => this.fs.mkdir(path, cb))
  }

  async rename(from: string, to: string): Promise<void> {
    const exists = await call<Stats>((cb) => this.fs.lstat(to, cb)).then(() => true, () => false)
    if (exists) throw new Error('An item with that name already exists')
    await call((cb) => this.fs.rename(from, to, cb))
  }

  /** Deletes recursively. Symbolic links are removed, never followed. */
  async remove(path: string): Promise<void> {
    const stats = await call<Stats>((cb) => this.fs.lstat(path, cb))
    if (!stats.isDirectory()) return call((cb) => this.fs.unlink(path, cb))
    const items = await call<ssh2.FileEntryWithStats[]>((cb) => this.fs.readdir(path, cb))
    for (const { filename } of items) {
      if (isSafeName(filename)) await this.remove(posix.join(path, filename))
    }
    await call((cb) => this.fs.rmdir(path, cb))
  }

  async openShell(cols: number, rows: number, events: ShellEvents): Promise<void> {
    if (this.closed) throw new Error('Not connected')
    if (this.shell) return
    const shell = await call<ClientChannel>((cb) =>
      this.client.shell({ term: 'xterm-256color', cols, rows, width: 0, height: 0 }, cb)
    )
    this.shell = shell
    shell.on('data', events.data)
    shell.stderr.on('data', events.data)
    shell.on('close', () => {
      this.shell = null
      events.closed()
    })
  }

  writeShell(data: string): void {
    this.shell?.write(data)
  }

  resizeShell(cols: number, rows: number): void {
    this.shell?.setWindow(rows, cols, 0, 0)
  }
}

/** A hostile server could send names such as "../x" to write outside the chosen folder. */
export function isSafeName(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\0')
}

function friendly(err: Error & { level?: string; code?: string }): string {
  if (err.level === 'client-authentication') return 'Login failed. Check the user name and password or key.'
  if (err.code === 'ENOTFOUND') return 'Server name not found'
  if (err.code === 'ECONNREFUSED') return 'The server refused the connection. Check the port.'
  if (/host.*(denied|verif)/i.test(err.message)) return 'The server key was not accepted'
  return err.message
}
