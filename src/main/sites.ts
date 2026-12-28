import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ImportReport, Site, SiteInput } from '../shared/types'
import { JsonFile } from './jsonFile'
import { buildWinscpIni, parseWinscpIni } from './winscp'

export interface Vault {
  encrypt(text: string): string
  decrypt(data: string): string
}

type StoredSite = Omit<Site, 'hasPassword' | 'hasPassphrase'> & { password?: string; passphrase?: string }

const fullName = (s: { folder: string; name: string }) => (s.folder ? `${s.folder}/${s.name}` : s.name)
const baseName = (windowsPath: string) => windowsPath.split(/[\\/]/).pop()!.toLowerCase()

export class SiteStore {
  private readonly file: JsonFile<StoredSite[]>

  constructor(path: string, private readonly vault: Vault) {
    this.file = new JsonFile<StoredSite[]>(path, [])
  }

  list(): Site[] {
    return this.file
      .read()
      .map(toPublic)
      .sort((a, b) => fullName(a).localeCompare(fullName(b), undefined, { numeric: true }))
  }

  save(input: SiteInput): Site {
    const all = this.file.read()
    const index = all.findIndex((s) => s.id === input.id)
    const old = index >= 0 ? all[index] : undefined
    const { password, passphrase, ...fields } = input
    const site: StoredSite = {
      ...fields,
      id: old?.id ?? randomUUID(),
      name: input.name.trim() || input.host,
      windowsKeyPath: old?.windowsKeyPath,
      winscp: old?.winscp,
      password: this.secret(password, old?.password),
      passphrase: this.secret(passphrase, old?.passphrase)
    }
    if (all.some((s) => s.id !== site.id && fullName(s) === fullName(site))) {
      throw new Error(`A site named "${fullName(site)}" already exists`)
    }
    if (index >= 0) all[index] = site
    else all.push(site)
    this.file.write(all)
    return toPublic(site)
  }

  remove(id: string): void {
    this.file.write(this.file.read().filter((s) => s.id !== id))
  }

  secrets(id: string): { password?: string; passphrase?: string } {
    const site = this.file.read().find((s) => s.id === id)
    return {
      password: site?.password && this.vault.decrypt(site.password),
      passphrase: site?.passphrase && this.vault.decrypt(site.passphrase)
    }
  }

  importIni(text: string): ImportReport {
    const sessions = parseWinscpIni(text)
    const all = this.file.read()
    const names = new Set(all.map(fullName))
    const report: ImportReport = {
      imported: 0, skippedExisting: [], unsupported: [], passwords: 0, masterPassword: 0, missingKeys: 0, warnings: []
    }
    for (const s of sessions) {
      const label = fullName(s)
      if (s.unsupported) {
        report.unsupported.push(`${label} (${s.unsupported})`)
        continue
      }
      if (names.has(label)) {
        report.skippedExisting.push(label)
        continue
      }
      names.add(label)
      all.push({
        id: randomUUID(),
        folder: s.folder,
        name: s.name,
        host: s.host,
        port: s.port,
        user: s.user,
        auth: s.windowsKeyPath ? 'key' : 'password',
        keyPath: '',
        remoteDir: s.remoteDir,
        localDir: '',
        windowsKeyPath: s.windowsKeyPath || undefined,
        winscp: s.raw,
        password: this.secret(s.password, undefined),
        passphrase: this.secret(s.passphrase, undefined)
      })
      report.imported++
      if (s.password) report.passwords++
      if (s.masterPassword) report.masterPassword++
      if (s.windowsKeyPath) report.missingKeys++
      if (s.unreadablePassword) report.warnings.push(`${label}: the saved password could not be read`)
      report.warnings.push(...s.warnings.map((w) => `${label} ${w}`))
    }
    if (report.imported) this.file.write(all)
    return report
  }

  exportIni(includePasswords: boolean): { text: string; count: number } {
    const all = this.file.read()
    const text = buildWinscpIni(
      all.map(({ password, passphrase, winscp, ...s }) => ({
        ...s,
        raw: winscp,
        password: includePasswords && password ? this.vault.decrypt(password) : undefined,
        passphrase: includePasswords && passphrase ? this.vault.decrypt(passphrase) : undefined
      }))
    )
    return { text, count: all.length }
  }

  /** Points imported sites at key files with the same file name inside `dir`. */
  locateKeys(dir: string): { matched: number; remaining: number } {
    const files = new Map(readdirSync(dir).map((f) => [f.toLowerCase(), join(dir, f)]))
    const all = this.file.read()
    let matched = 0
    let remaining = 0
    for (const s of all) {
      if (!s.windowsKeyPath || (s.keyPath && existsSync(s.keyPath))) continue
      const found = files.get(baseName(s.windowsKeyPath))
      if (found) {
        s.keyPath = found
        matched++
      } else remaining++
    }
    if (matched) this.file.write(all)
    return { matched, remaining }
  }

  private secret(value: string | undefined, old: string | undefined): string | undefined {
    if (value === undefined) return old
    return value ? this.vault.encrypt(value) : undefined
  }
}

function toPublic({ password, passphrase, ...site }: StoredSite): Site {
  return { ...site, hasPassword: !!password, hasPassphrase: !!passphrase }
}
