/** End-to-end against a real OpenSSH server on localhost, using throwaway keys. */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { type AddressInfo, connect, createServer } from 'node:net'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import ssh2 from 'ssh2'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Direction, SiteInput, Transfer } from '../src/shared/types'
import { Connection } from '../src/main/connection'
import { HostKeys, type Ask } from '../src/main/hostKeys'
import { Transfers } from '../src/main/transfers'

const SSHD = '/usr/sbin/sshd'
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dualscp-ssh-')))
const at = (...p: string[]) => join(dir, ...p)
const keygen = (file: string, type: string, pass = '') =>
  execFileSync('ssh-keygen', ['-q', '-t', type, '-N', pass, '-f', file])
const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo
      s.close(() => resolve(port))
    })
  })
const site = (over: Partial<SiteInput>): SiteInput => ({
  id: '', folder: '', name: 't', host: '127.0.0.1', port: 0, user: userInfo().username, auth: 'key',
  keyPath: '', remoteDir: '', localDir: '', ...over
})
const yes: Ask = async () => []
let hostKeyFile = 0
const freshHostKeys = (ask: Ask) => new HostKeys(at(`known${hostKeyFile++}.json`), ask)

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe.skipIf(!existsSync(SSHD))('real sshd', () => {
  let sshd: ChildProcess
  let port = 0
  const types = ['ed25519', 'rsa', 'ecdsa']

  beforeAll(async () => {
    port = await freePort()
    keygen(at('host'), 'ed25519')
    for (const t of types) {
      keygen(at(t), t)
      keygen(at(`${t}-enc`), t, 'secret')
    }
    writeFileSync(at('auth'), readdirSync(dir).filter((f) => f.endsWith('.pub') && f !== 'host.pub').map((f) => readFileSync(at(f), 'utf8')).join(''))
    writeFileSync(at('config'), [
      `Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${at('host')}`, `AuthorizedKeysFile ${at('auth')}`,
      'StrictModes no', 'UsePAM no', 'PasswordAuthentication no', 'PidFile none', 'Subsystem sftp internal-sftp'
    ].join('\n'))
    sshd = spawn(SSHD, ['-D', '-e', '-f', at('config')], { stdio: 'ignore' })
    for (let i = 0; i < 50; i++) {
      const up = await new Promise<boolean>((resolve) => {
        const s = connect(port, '127.0.0.1', () => { s.destroy(); resolve(true) }).on('error', () => resolve(false))
      })
      if (up) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('sshd did not start')
  }, 30000)
  afterAll(() => { sshd?.kill() })

  const open = (over: Partial<SiteInput> = {}, ask = yes, keys = freshHostKeys(ask)) =>
    Connection.open(site({ port, keyPath: at('ed25519'), ...over }), ask, keys, () => {})

  it.each(types)('logs in with %s keys, plain and encrypted', async (t) => {
    ;(await open({ keyPath: at(t) })).close()
    ;(await open({ keyPath: at(`${t}-enc`), passphrase: 'secret' })).close()
    const answers = ['wrong', 'secret']
    const conn = await open({ keyPath: at(`${t}-enc`) }, async (p) => (p.kind === 'input' ? [answers.shift()!] : []))
    expect(answers).toEqual([])
    conn.close()
  })

  it('asks about new host keys once, and refuses when declined or changed', async () => {
    let asked = 0
    const keys = freshHostKeys(async () => { asked++; return [] })
    ;(await open({}, yes, keys)).close()
    ;(await open({}, yes, keys)).close()
    expect(asked).toBe(1)
    await expect(open({}, yes, freshHostKeys(async () => null))).rejects.toThrow()

    const path = at('changed.json')
    writeFileSync(path, JSON.stringify({ [`[127.0.0.1]:${port}`]: 'SHA256:other' }))
    let danger: boolean | undefined
    await expect(open({}, yes, new HostKeys(path, async (p) => { danger = p.danger; return null }))).rejects.toThrow()
    expect(danger).toBe(true)
  })

  it('lists, renames and deletes without following links', async () => {
    const conn = await open()
    const root = at('remote-ops')
    await conn.mkdir(root)
    await conn.mkdir(`${root}/a`)
    writeFileSync(at('precious'), 'keep')
    mkdirSync(at('precious-dir'))
    writeFileSync(at('precious-dir', 'f'), 'keep')
    symlinkSync(at('precious-dir'), `${root}/a/link`)
    writeFileSync(`${root}/a/ünï ကခ.txt`, 'x')
    const names = (await conn.list(`${root}/a`)).entries.map((e) => [e.name.normalize('NFC'), e.isDir, e.isLink]).sort()
    expect(names).toEqual([['link', true, true], ['ünï ကခ.txt'.normalize('NFC'), false, false]].sort())
    await conn.mkdir(`${root}/b`)
    await expect(conn.rename(`${root}/a`, `${root}/b`)).rejects.toThrow('already exists')
    await conn.rename(`${root}/a`, `${root}/c`)
    await conn.remove(root)
    expect(existsSync(root)).toBe(false)
    expect(existsSync(at('precious-dir', 'f'))).toBe(true)
    conn.close()
  })

  const transfer = async (conn: Connection, direction: Direction, from: string[], to: string, ask = yes, onUpdate?: (t: Transfer, all: Transfers) => void) => {
    const ended: Transfer[] = []
    let expected = Infinity
    let finish!: () => void
    const done = new Promise<void>((r) => { finish = r })
    const all: Transfers = new Transfers((t) => {
      onUpdate?.(t, all)
      if (['done', 'failed', 'cancelled'].includes(t.state)) ended.push(t)
      if (ended.length >= expected) finish()
    }, ask)
    await all.start('c', conn, direction, from, to)
    expected = from.length
    if (ended.length < expected) await done
    return ended
  }

  it('copies folders both ways byte for byte', async () => {
    const conn = await open()
    const big = randomBytes(20_000_003)
    mkdirSync(at('src', 'deep', 'empty'), { recursive: true })
    writeFileSync(at('src', 'big.bin'), big)
    writeFileSync(at('src', 'zero'), '')
    writeFileSync(at('src', 'deep', 'n'), 'nested')
    symlinkSync(at('src'), at('src', 'deep', 'loop'))
    mkdirSync(at('up'))
    mkdirSync(at('down'))

    const [up] = await transfer(conn, 'upload', [at('src')], at('up'))
    expect(up).toMatchObject({ state: 'done', bytes: 20_000_009, total: 20_000_009 })
    expect(up!.note).toContain('1 linked')
    const [down] = await transfer(conn, 'download', [at('up', 'src')], at('down'))
    expect(down!.state).toBe('done')
    expect(readFileSync(at('down', 'src', 'big.bin')).equals(big)).toBe(true)
    expect(statSync(at('down', 'src', 'zero')).size).toBe(0)
    expect(readFileSync(at('down', 'src', 'deep', 'n'), 'utf8')).toBe('nested')
    expect(existsSync(at('down', 'src', 'deep', 'empty'))).toBe(true)
    expect(Math.floor(statSync(at('down', 'src', 'big.bin')).mtimeMs / 1000)).toBe(Math.floor(statSync(at('src', 'big.bin')).mtimeMs / 1000))
    conn.close()
  }, 60000)

  it('asks before overwriting, and cancelling leaves the old download intact', async () => {
    const conn = await open()
    mkdirSync(at('r'))
    mkdirSync(at('l'))
    writeFileSync(at('r', 'f'), randomBytes(30_000_000))
    writeFileSync(at('l', 'f'), 'old')

    const none = new Transfers(() => { throw new Error('should not start') }, async () => null)
    await none.start('c', conn, 'download', [at('r', 'f')], at('l'))
    await none.start('c', conn, 'upload', [at('l', 'f')], at('r'))

    const [t] = await transfer(conn, 'download', [at('r', 'f')], at('l'), async () => ['Overwrite'], (u, all) => {
      if (u.bytes > 0) all.cancel(u.id)
    })
    expect(t!.state).toBe('cancelled')
    expect(readFileSync(at('l', 'f'), 'utf8')).toBe('old')
    expect(readdirSync(at('l'))).toEqual(['f'])

    const [ok] = await transfer(conn, 'upload', [at('l', 'f')], at('r'), async () => ['Overwrite'])
    expect(ok!.state).toBe('done')
    expect(readFileSync(at('r', 'f'), 'utf8')).toBe('old')

    const [failed] = await transfer(conn, 'download', [at('r', 'missing')], at('l'))
    expect(failed!.state).toBe('failed')
    conn.close()
  }, 60000)

  it('runs an interactive shell on the same connection', async () => {
    const conn = await open()
    let out = ''
    const closed = new Promise<void>((resolve) => {
      void conn.openShell(91, 33, { data: (d) => { out += d.toString() }, closed: resolve }).then(() => {
        conn.writeShell('stty size; echo mark-$((40+2)); exit\n')
      })
    })
    await closed
    expect(out).toContain('33 91')
    expect(out).toContain('mark-42')
    conn.close()
  }, 20000)
})

describe('password login', () => {
  it.each(['password', 'keyboard-interactive'])('%s, on a server without SFTP', async (method) => {
    const server = new ssh2.Server({ hostKeys: [ssh2.utils.generateKeyPairSync('ed25519').private] }, (client) => {
      client.on('error', () => {})
      client.on('authentication', (ctx) => {
        if (ctx.method !== method) return ctx.reject([method as 'password'])
        if (ctx.method === 'password') return ctx.password === 'pw' ? ctx.accept() : ctx.reject()
        if (ctx.method === 'keyboard-interactive') {
          ctx.prompt([{ prompt: 'Password: ', echo: false }], (a) => (a[0] === 'pw' ? ctx.accept() : ctx.reject()))
        }
      })
      client.on('session', (accept) => { accept().on('sftp', (_a, reject) => reject()) })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const { port } = server.address() as AddressInfo
    try {
      const base = { port, auth: 'password' as const }
      const conn = await Connection.open(site({ ...base, password: 'pw' }), yes, freshHostKeys(yes), () => {})
      expect(conn.sftpError).toBeTruthy()
      conn.close()
      await expect(Connection.open(site({ ...base, password: 'no' }), async () => null, freshHostKeys(yes), () => {})).rejects.toThrow(
        /Login failed|closed/
      )
    } finally {
      server.close()
    }
  }, 20000)
})
