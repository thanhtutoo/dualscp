import { lstat, mkdir, readdir, rename, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { FileEntry, Listing } from '../shared/types'

export async function listLocal(path: string): Promise<Listing> {
  const dir = resolve(path === '~' || path.startsWith('~/') ? homedir() + path.slice(1) : path)
  const names = await readdir(dir)
  const entries = await Promise.all(
    names.map(async (name): Promise<FileEntry | null> => {
      const full = join(dir, name)
      try {
        const link = await lstat(full)
        const s = link.isSymbolicLink() ? await stat(full).catch(() => link) : link
        return {
          name, path: full, isDir: s.isDirectory(), isLink: link.isSymbolicLink(),
          size: s.size, mtime: s.mtimeMs, mode: s.mode
        }
      } catch {
        return null // removed while listing, or not permitted
      }
    })
  )
  return { path: dir, entries: entries.filter((e) => e !== null) }
}

export async function makeLocalDir(path: string): Promise<void> {
  await mkdir(path)
}

export async function renameLocal(from: string, to: string): Promise<void> {
  const [target, source] = [await lstat(to).catch(() => null), await lstat(from)]
  // Same inode means a case-only rename on a case-insensitive disk.
  if (target && target.ino !== source.ino) throw new Error('An item with that name already exists')
  await rename(from, to)
}
