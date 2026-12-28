/**
 * WinSCP.ini reading and writing. Formats follow WinSCP's own source:
 * Security.cpp (password scrambling) and HierarchicalStorage.cpp (escaping).
 */
import { randomBytes, randomInt } from 'node:crypto'

const MAGIC = 0xa3
const FLAG = 0xff
const INTERNAL = 0x00
const EXTERNAL = 0x01
const INTERNAL2 = 0x02
const MAX_LEN = 50
const BOM = Buffer.from([0xef, 0xbb, 0xbf])

const scramble = (b: number) => (~b ^ MAGIC) & 0xff

/** True when the password was encrypted with a WinSCP master password. */
export function usesMasterPassword(hex: string): boolean {
  const raw = Buffer.from(hex.slice(0, 4), 'hex')
  return raw.length === 2 && scramble(raw[0]!) === FLAG && scramble(raw[1]!) === EXTERNAL
}

/** Returns null when the value is malformed or was scrambled for a different user/host. */
export function decryptPassword(hex: string, key: string): string | null {
  if (!/^(?:[0-9A-F]{2})+$/i.test(hex)) return null
  const data = Buffer.from(hex, 'hex').map(scramble)
  let pos = 0
  const next = () => data[pos++] ?? 0
  const flag = next()
  let length = flag
  if (flag === FLAG) {
    const version = next()
    if (version === INTERNAL) length = next()
    else if (version === INTERNAL2) length = (next() << 8) + next()
    else return null
  }
  const shift = next()
  pos += shift
  if (pos + length > data.length) return null
  const text = Buffer.from(data.subarray(pos, pos + length))
  if (flag !== FLAG) return text.toString('utf8')
  const prefix = Buffer.from(key, 'utf8')
  if (!text.subarray(0, prefix.length).equals(prefix)) return null
  return text.subarray(prefix.length).toString('utf8')
}

export function encryptPassword(password: string, key: string): string {
  const text = Buffer.from(key + password, 'utf8')
  const head =
    text.length > 0xff ? [FLAG, INTERNAL2, text.length >> 8, text.length & 0xff] : [FLAG, INTERNAL, text.length]
  const used = head.length + 1 + text.length
  const shift = used < MAX_LEN ? randomInt(MAX_LEN - used) : 0
  const body = Buffer.concat([Buffer.from([...head, shift]), randomBytes(shift), text])
  const padded = Buffer.concat([body, randomBytes(Math.max(0, MAX_LEN - body.length))])
  return Buffer.from(padded.map(scramble)).toString('hex').toUpperCase()
}

export function unescapeValue(value: string): string {
  const bytes: Buffer[] = []
  for (let i = 0; i < value.length; ) {
    const hex = value.slice(i + 1, i + 3)
    if (value[i] === '%' && /^[0-9A-F]{2}$/i.test(hex)) {
      bytes.push(Buffer.from(hex, 'hex'))
      i += 3
    } else {
      const char = String.fromCodePoint(value.codePointAt(i)!)
      bytes.push(Buffer.from(char, 'utf8'))
      i += char.length
    }
  }
  const raw = Buffer.concat(bytes)
  if (raw.subarray(0, 3).equals(BOM)) return raw.subarray(3).toString('utf8')
  // Without the marker WinSCP means the Windows code page; prefer UTF-8 when it is valid.
  const utf8 = raw.toString('utf8')
  return utf8.includes('\ufffd') ? new TextDecoder('windows-1252').decode(raw) : utf8
}

export function escapeValue(value: string, isName = false): string {
  let raw = Buffer.from(value, 'utf8')
  if (raw.length > value.length) raw = Buffer.concat([BOM, raw])
  let out = ''
  raw.forEach((b, i) => {
    const c = String.fromCharCode(b)
    const special = b <= 0x20 || b > 0x7e || c === '\\' || c === '?' || c === '%' || (c === '.' && i === 0)
    out += special || (isName && c === '*') ? '%' + b.toString(16).toUpperCase().padStart(2, '0') : c
  })
  return out
}

export function decodeIni(file: Buffer): string {
  if (file[0] === 0xff && file[1] === 0xfe) return file.subarray(2).toString('utf16le')
  if (file.subarray(0, 3).equals(BOM)) return file.subarray(3).toString('utf8')
  const utf8 = file.toString('utf8')
  return utf8.includes('\ufffd') ? new TextDecoder('windows-1252').decode(file) : utf8
}

export interface WinscpSession {
  folder: string
  name: string
  host: string
  port: number
  user: string
  remoteDir: string
  windowsKeyPath: string
  password?: string
  passphrase?: string
  masterPassword: boolean
  unreadablePassword: boolean
  /** Reason this app cannot open the session, if any. */
  unsupported?: string
  warnings: string[]
  raw: Record<string, string>
}

const isSecret = (key: string) => /password|passphrase|encryptkey/i.test(key)
const PROTOCOLS: Record<string, string> = { '5': 'FTP', '6': 'WebDAV', '7': 'S3' }

export function parseWinscpIni(text: string): WinscpSession[] {
  const sections: { path: string; values: Record<string, string> }[] = []
  let values: Record<string, string> | null = null
  for (const line of text.split(/\r\n|\r|\n/)) {
    const section = /^\s*\[(.+)\]\s*$/.exec(line)
    if (section) {
      values = null
      const match = /^Sessions\\(.+)$/i.exec(section[1]!)
      if (match) sections.push({ path: unescapeValue(match[1]!), values: (values = Object.create(null)) })
      continue
    }
    const eq = line.indexOf('=')
    if (values && eq > 0) values[line.slice(0, eq).trim()] = line.slice(eq + 1)
  }

  const sessions: WinscpSession[] = []
  for (const { path, values: v } of sections) {
    if (path === 'Default Settings' || v.IsWorkspace === '1') continue
    const get = (k: string) => unescapeValue(v[k] ?? '')
    let user = get('UserName')
    let host = get('HostName')
    const at = host.lastIndexOf('@')
    if (at >= 0) {
      user ||= host.slice(0, at)
      host = host.slice(at + 1)
    }
    if (!host) continue

    const windowsKeyPath = get('PublicKeyFile')
    const scrambled = v.Password ?? ''
    const master = usesMasterPassword(scrambled) || usesMasterPassword(v.Passphrase ?? '')
    const password =
      v.PasswordPlain !== undefined
        ? get('PasswordPlain')
        : scrambled && !usesMasterPassword(scrambled)
          ? decryptPassword(scrambled, user + host)
          : undefined
    const passphrase =
      v.PassphrasePlain !== undefined
        ? get('PassphrasePlain')
        : v.Passphrase && !usesMasterPassword(v.Passphrase)
          ? decryptPassword(v.Passphrase, windowsKeyPath)
          : undefined

    const warnings: string[] = []
    if (v.Tunnel === '1') warnings.push('uses an SSH tunnel, which DualSCP does not support yet')
    if (v.ProxyMethod && !/^(0|none)$/i.test(v.ProxyMethod)) {
      warnings.push('uses a proxy, which DualSCP does not support yet')
    }
    if (v.FSProtocol === '0') warnings.push('was set to SCP; DualSCP will use SFTP')

    const slash = path.lastIndexOf('/')
    sessions.push({
      folder: slash < 0 ? '' : path.slice(0, slash),
      name: path.slice(slash + 1),
      host,
      user,
      port: Number(v.PortNumber) || 22,
      remoteDir: get('RemoteDirectory'),
      windowsKeyPath,
      password: password || undefined,
      passphrase: passphrase || undefined,
      masterPassword: master,
      unreadablePassword: password === null || passphrase === null,
      unsupported: PROTOCOLS[v.FSProtocol ?? ''],
      warnings,
      raw: Object.fromEntries(Object.entries(v).filter(([k]) => !isSecret(k)))
    })
  }
  return sessions
}

export interface ExportSession {
  folder: string
  name: string
  host: string
  port: number
  user: string
  remoteDir: string
  windowsKeyPath?: string
  password?: string
  passphrase?: string
  raw?: Record<string, string>
}

export function buildWinscpIni(sessions: ExportSession[]): string {
  const lines: string[] = []
  for (const s of sessions) {
    const values: Record<string, string> = { ...s.raw }
    const set = (key: string, value: string | undefined) => {
      if (value) values[key] = value
      else delete values[key]
    }
    set('HostName', escapeValue(s.host))
    set('UserName', escapeValue(s.user))
    set('PortNumber', s.port === 22 ? undefined : String(s.port))
    set('RemoteDirectory', escapeValue(s.remoteDir))
    set('PublicKeyFile', s.windowsKeyPath && escapeValue(s.windowsKeyPath))
    set('Password', s.password && encryptPassword(s.password, s.user + s.host))
    set('Passphrase', s.passphrase && s.windowsKeyPath && encryptPassword(s.passphrase, s.windowsKeyPath))
    const path = s.folder ? `${s.folder}/${s.name}` : s.name
    lines.push(`[Sessions\\${escapeValue(path, true)}]`, ...Object.entries(values).map(([k, v]) => `${k}=${v}`), '')
  }
  return lines.join('\r\n')
}
