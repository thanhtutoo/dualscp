import { describe, expect, it } from 'vitest'
import {
  buildWinscpIni, decodeIni, decryptPassword, encryptPassword, escapeValue, parseWinscpIni, unescapeValue
} from '../src/main/winscp'

const hex = (bytes: number[]) => Buffer.from(bytes.map((b) => (~b ^ 0xa3) & 0xff)).toString('hex').toUpperCase()

describe('password scrambling', () => {
  it('decodes a value laid out by hand from WinSCP Security.cpp', () => {
    const text = [...Buffer.from('roothostpw')]
    expect(decryptPassword(hex([0xff, 0, text.length, 2, 9, 9, ...text, 7, 7]), 'roothost')).toBe('pw')
  })
  it.each(['x', 'pässwörd ကခ', 'long'.repeat(80), ''])('round-trips %#', (pw) => {
    expect(decryptPassword(encryptPassword(pw, 'userhost'), 'userhost')).toBe(pw)
  })
  it('rejects another host and malformed input', () => {
    expect(decryptPassword(encryptPassword('pw', 'userhost'), 'other')).toBeNull()
    expect(decryptPassword('zz', 'k')).toBeNull()
    expect(decryptPassword('A35C', 'k')).toBeNull()
  })
})

describe('escaping', () => {
  it('matches WinSCP', () => {
    expect(escapeValue('C:\\My Keys\\a.ppk')).toBe('C:%5CMy%20Keys%5Ca.ppk')
    expect(escapeValue('é')).toBe('%EF%BB%BF%C3%A9')
    expect(unescapeValue('%EF%BB%BF%C3%A9')).toBe('é')
    expect(unescapeValue('%E9')).toBe('é')
    expect(unescapeValue('100%')).toBe('100%')
  })
})

const sample = [
  '[Configuration\\Interface]', 'HostName=not-a-session', '',
  '[Sessions\\Default%20Settings]', 'HostName=ignored', '',
  '[Sessions\\Clients/My%20Server]', 'HostName=web.example.com', 'PortNumber=2222', 'UserName=deploy',
  `Password=${encryptPassword('s3cret', 'deployweb.example.com')}`, 'RemoteDirectory=/var/www',
  'LocalDirectory=C:%5CUsers%5Cme', 'PublicKeyFile=C:%5CKeys%5Cweb.ppk', 'Color=255', '',
  '[Sessions\\ftp]', 'HostName=ftp.example.com', 'FSProtocol=5', '',
  '[Sessions\\locked]', 'HostName=h', 'UserName=u', `Password=${hex([0xff, 1])}ABCDEF`, '',
  '[Sessions\\ws/0000]', 'HostName=h', 'IsWorkspace=1', ''
].join('\r\n')

describe('WinSCP.ini', () => {
  const sessions = parseWinscpIni(sample)
  it('imports sessions, folders and passwords', () => {
    expect(sessions.map((s) => s.name)).toEqual(['My Server', 'ftp', 'locked'])
    expect(sessions[0]).toMatchObject({
      folder: 'Clients', host: 'web.example.com', port: 2222, user: 'deploy',
      password: 's3cret', remoteDir: '/var/www', windowsKeyPath: 'C:\\Keys\\web.ppk'
    })
    expect(sessions[1]!.unsupported).toBe('FTP')
    expect(sessions[2]).toMatchObject({ masterPassword: true, password: undefined })
  })
  it('never keeps secrets in the raw values', () => {
    expect(JSON.stringify(sessions.map((s) => s.raw))).not.toMatch(/password/i)
  })
  it('exports and re-imports without losing settings', () => {
    const out = buildWinscpIni([sessions[0]!])
    expect(out).toContain('[Sessions\\Clients/My%20Server]')
    expect(out).toContain('Color=255')
    expect(out).toContain('LocalDirectory=C:%5CUsers%5Cme')
    expect(parseWinscpIni(out)[0]).toMatchObject({ name: 'My Server', password: 's3cret', port: 2222 })
    expect(buildWinscpIni([{ ...sessions[0]!, password: undefined }])).not.toContain('Password=')
  })
  it('reads UTF-16 files', () => {
    expect(decodeIni(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('[a]', 'utf16le')]))).toBe('[a]')
  })
})
