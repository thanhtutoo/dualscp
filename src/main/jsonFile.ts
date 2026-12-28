import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Small JSON file, owner-readable only and replaced atomically. */
export class JsonFile<T> {
  constructor(private readonly path: string, private readonly empty: T) {}

  read(): T {
    if (!existsSync(this.path)) return structuredClone(this.empty)
    // A damaged file throws instead of being treated as empty and then overwritten.
    return JSON.parse(readFileSync(this.path, 'utf8')) as T
  }

  write(data: T): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const tmp = `${this.path}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    renameSync(tmp, this.path)
  }
}
