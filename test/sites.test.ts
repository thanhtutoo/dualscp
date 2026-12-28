import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { SiteStore } from '../src/main/sites'
import { encryptPassword, parseWinscpIni } from '../src/main/winscp'

let dir: string
let store: SiteStore
const vault = {
  encrypt: (t: string) => Buffer.from(t).toString('base64'),
  decrypt: (t: string) => Buffer.from(t, 'base64').toString()
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dualscp-'))
  store = new SiteStore(join(dir, 'sites.json'), vault)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const ini = [
  '[Sessions\\a/web]', 'HostName=h', 'UserName=u', `Password=${encryptPassword('hunter2', 'uh')}`,
  'PublicKeyFile=C:%5Ck%5CWeb.ppk', `Passphrase=${encryptPassword('phrase', 'C:\\k\\Web.ppk')}`, 'Color=9',
  '[Sessions\\store]', 'HostName=s3', 'FSProtocol=7'
].join('\r\n')

it('imports once, hides secrets, links keys and exports', () => {
  expect(store.importIni(ini)).toMatchObject({ imported: 1, passwords: 1, missingKeys: 1, unsupported: ['store (S3)'] })
  expect(store.importIni(ini)).toMatchObject({ imported: 0, skippedExisting: ['a/web'] })
  const [site] = store.list()
  expect(site).toMatchObject({ hasPassword: true, hasPassphrase: true, auth: 'key' })
  expect(site).not.toHaveProperty('password')
  expect(readFileSync(join(dir, 'sites.json'), 'utf8')).not.toMatch(/hunter2|"phrase"/)
  expect(statSync(join(dir, 'sites.json')).mode & 0o777).toBe(0o600)

  writeFileSync(join(dir, 'web.ppk'), '')
  expect(store.locateKeys(dir)).toEqual({ matched: 1, remaining: 0 })
  expect(store.list()[0]!.keyPath).toBe(join(dir, 'web.ppk'))

  expect(store.exportIni(false).text).not.toMatch(/Pass/)
  const [back] = parseWinscpIni(store.exportIni(true).text)
  expect(back).toMatchObject({ password: 'hunter2', passphrase: 'phrase', windowsKeyPath: 'C:\\k\\Web.ppk' })
  expect(back!.raw.Color).toBe('9')
})

it('keeps, replaces and forgets secrets when saving', () => {
  store.importIni(ini)
  const { hasPassword: _a, hasPassphrase: _b, winscp: _c, ...site } = store.list()[0]!
  store.save({ ...site, port: 2200 })
  expect(store.secrets(site.id).password).toBe('hunter2')
  store.save({ ...site, password: 'new' })
  expect(store.secrets(site.id).password).toBe('new')
  store.save({ ...site, password: '' })
  expect(store.secrets(site.id).password).toBeUndefined()
  expect(() => store.save({ ...site, id: '' })).toThrow('already exists')
})
