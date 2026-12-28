import { createHash } from 'node:crypto'
import type { Prompt } from '../shared/types'
import { JsonFile } from './jsonFile'

export type Ask = (prompt: Omit<Prompt, 'id'>) => Promise<string[] | null>

export const fingerprint = (key: Buffer) =>
  'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')

/** Trust on first use, with a loud warning when a known server's key changes. */
export class HostKeys {
  private readonly file: JsonFile<Record<string, string>>

  constructor(path: string, private readonly ask: Ask) {
    this.file = new JsonFile<Record<string, string>>(path, {})
  }

  async verify(host: string, port: number, key: Buffer): Promise<boolean> {
    const id = `[${host.toLowerCase()}]:${port}`
    const actual = fingerprint(key)
    const type = key.subarray(4, 4 + key.readUInt32BE(0)).toString('latin1')
    const known = this.file.read()[id]
    if (known === actual) return true
    const answer = await this.ask(
      known
        ? {
            kind: 'confirm',
            danger: true,
            title: 'Server identity has changed',
            message:
              `${host}:${port} is presenting a different key than before. The server may have been reinstalled, ` +
              `or someone may be intercepting the connection. Only continue if you can confirm the new key.\n\n` +
              `Before: ${known}\nNow: ${actual} (${type})`
          }
        : {
            kind: 'confirm',
            title: 'Trust this server?',
            message:
              `This is the first connection to ${host}:${port}. ` +
              `Check that the key matches your server, then continue.\n\n${actual}\n(${type})`
          }
    )
    if (!answer) return false
    this.file.write({ ...this.file.read(), [id]: actual })
    return true
  }
}
