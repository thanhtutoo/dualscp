import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import ssh2 from 'ssh2'
import { PassphraseError, ppkToOpenSsh } from '../src/main/ppk'

const puttygen = ['/opt/homebrew/bin/puttygen', '/usr/local/bin/puttygen', '/usr/bin/puttygen'].find(existsSync)

// Checks against keys written by the real PuTTYgen (brew install putty).
describe.skipIf(!puttygen)('ppk conversion', () => {
  let dir: string
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'dualscp-')) })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const cases = ['ed25519', 'rsa', 'ecdsa'].flatMap((t) => [2, 3].flatMap((v) => ['', 'pass phrase'].map((p) => [t, v, p] as const)))
  it.each(cases)('%s v%i passphrase=%j', (type, version, pass) => {
    const base = join(dir, `${type}${version}${pass ? 'p' : ''}`)
    writeFileSync(`${base}.pass`, pass)
    const bits = type === 'rsa' ? ['-b', '2048'] : []
    execFileSync(puttygen!, ['-q', '-t', type, ...bits, '--ppk-param', `version=${version}`, '--new-passphrase', `${base}.pass`, '-o', `${base}.ppk`])
    const expected = execFileSync(puttygen!, ['-L', `${base}.ppk`], { encoding: 'utf8' }).split(' ')[1]
    const text = readFileSync(`${base}.ppk`, 'utf8')
    const pem = ppkToOpenSsh(text, pass)
    const key = ssh2.utils.parseKey(pem)
    if (key instanceof Error) throw key
    const k = Array.isArray(key) ? key[0]! : key
    expect(k.getPublicSSH().toString('base64')).toBe(expected)
    const sig = k.sign(Buffer.from('hello'))
    expect(k.verify(Buffer.from('hello'), sig as Buffer)).toBe(true)
    // OpenSSH must accept it too
    writeFileSync(`${base}.pem`, pem, { mode: 0o600 })
    expect(execFileSync('ssh-keygen', ['-y', '-f', `${base}.pem`], { encoding: 'utf8' }).split(' ')[1]!.trim()).toBe(expected)
    if (pass) {
      expect(() => ppkToOpenSsh(text)).toThrow(PassphraseError)
      expect(() => ppkToOpenSsh(text, 'wrong')).toThrow(PassphraseError)
    }
  }, 30000)
})
