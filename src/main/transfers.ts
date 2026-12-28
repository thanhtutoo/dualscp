import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rename, rm, stat, utimes } from 'node:fs/promises'
import { basename, dirname, join, posix } from 'node:path'
import type { FileEntryWithStats, SFTPWrapper, Stats } from 'ssh2'
import type { Direction, Transfer } from '../shared/types'
import { call, isMissing, isSafeName, type Connection } from './connection'
import type { Ask } from './hostKeys'

const CHUNK = 32 * 1024
const PARALLEL = 32

class Cancelled extends Error {}

interface Job {
  view: Transfer
  source: string
  conn: Connection
  cancelled: boolean
}

interface PlannedFile {
  from: string
  to: string
  size: number
  mtime: number
}

/** Runs one transfer at a time per connection. */
export class Transfers {
  private readonly jobs = new Map<string, Job>()
  private readonly running = new Set<string>()

  constructor(private readonly emit: (t: Transfer) => void, private readonly ask: Ask) {}

  async start(connId: string, conn: Connection, direction: Direction, sources: string[], targetDir: string): Promise<void> {
    const sftp = conn.fs
    const path = direction === 'upload' ? posix : { join }
    const items = sources
      .map((source) => ({ source, name: direction === 'upload' ? basename(source) : posix.basename(source) }))
      .filter((i) => isSafeName(i.name))
      .map((i) => ({ ...i, target: path.join(targetDir, i.name) }))

    const existing: typeof items = []
    for (const item of items) {
      if (await exists(direction === 'upload' ? sftp : null, item.target)) existing.push(item)
    }
    let chosen = items
    if (existing.length) {
      const names = existing.slice(0, 8).map((i) => i.name).join('\n')
      const more = existing.length > 8 ? `\nand ${existing.length - 8} more` : ''
      const answer = await this.ask({
        kind: 'choice',
        title: existing.length === 1 ? 'Item already exists' : `${existing.length} items already exist`,
        message: `${names}${more}\n\nOverwriting a folder merges it: files with the same name inside are replaced.`,
        choices: ['Overwrite', 'Skip existing']
      })
      if (!answer) return
      if (answer[0] === 'Skip existing') chosen = items.filter((i) => !existing.includes(i))
    }

    for (const { source, name, target } of chosen) {
      const view: Transfer = {
        id: randomUUID(), connId, direction, name, target, state: 'queued', bytes: 0, total: 0, current: ''
      }
      this.jobs.set(view.id, { view, source, conn, cancelled: false })
      this.emit({ ...view })
    }
    void this.run(connId)
  }

  cancel(id: string): void {
    const job = this.jobs.get(id)
    if (!job) return
    job.cancelled = true
    if (job.view.state === 'queued') this.finish(job, 'cancelled')
  }

  cancelAll(connId: string): void {
    for (const job of [...this.jobs.values()]) if (job.view.connId === connId) this.cancel(job.view.id)
  }

  private finish(job: Job, state: Transfer['state'], note?: string): void {
    Object.assign(job.view, { state, note: note ?? job.view.note, current: '' })
    this.jobs.delete(job.view.id)
    this.emit({ ...job.view })
  }

  private async run(connId: string): Promise<void> {
    if (this.running.has(connId)) return
    this.running.add(connId)
    try {
      for (;;) {
        const job = [...this.jobs.values()].find((j) => j.view.connId === connId && j.view.state === 'queued')
        if (!job) return
        job.view.state = 'running'
        this.emit({ ...job.view })
        try {
          await this.execute(job)
          this.finish(job, 'done')
        } catch (err) {
          if (err instanceof Cancelled) this.finish(job, 'cancelled')
          else {
            const note = [(err as Error).message, job.view.note].filter(Boolean).join('. ')
            this.finish(job, 'failed', note)
          }
        }
      }
    } finally {
      this.running.delete(connId)
    }
  }

  private async execute(job: Job): Promise<void> {
    const sftp = job.conn.fs
    const { view } = job
    const plan =
      view.direction === 'upload'
        ? await planUpload(job.source, view.target, job)
        : await planDownload(sftp, job.source, view.target, job)
    view.total = plan.files.reduce((sum, f) => sum + f.size, 0)
    if (plan.skipped) view.note = `${plan.skipped} linked folders or special files skipped`

    for (const dir of plan.dirs) {
      check(job)
      if (view.direction === 'upload') await ensureRemoteDir(sftp, dir)
      else await mkdir(dir, { recursive: true })
    }

    let last = 0
    const progress = (n: number) => {
      view.bytes += n
      const now = Date.now()
      if (now - last > 100) {
        last = now
        this.emit({ ...view })
      }
    }
    for (const file of plan.files) {
      check(job)
      view.current = basename(file.from)
      if (view.direction === 'upload') await uploadFile(sftp, file, job, progress)
      else await downloadFile(sftp, file, job, progress)
    }
  }
}

const check = (job: Job) => {
  if (job.cancelled) throw new Cancelled()
}

async function exists(sftp: SFTPWrapper | null, path: string): Promise<boolean> {
  try {
    if (sftp) await call<Stats>((cb) => sftp.lstat(path, cb))
    else await stat(path)
    return true
  } catch (err) {
    if (isMissing(err) || (err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
}

interface Plan {
  dirs: string[]
  files: PlannedFile[]
  skipped: number
}

async function planUpload(source: string, target: string, job: Job): Promise<Plan> {
  const plan: Plan = { dirs: [], files: [], skipped: 0 }
  const walk = async (from: string, to: string, isLink: boolean): Promise<void> => {
    check(job)
    const s = await stat(from).catch((err) => {
      if (isLink) return null // dangling link
      throw err
    })
    if (s?.isFile()) plan.files.push({ from, to, size: s.size, mtime: s.mtimeMs / 1000 })
    else if (s?.isDirectory() && !isLink) {
      plan.dirs.push(to)
      for (const e of await readdir(from, { withFileTypes: true })) {
        await walk(join(from, e.name), posix.join(to, e.name), e.isSymbolicLink())
      }
    } else plan.skipped++
  }
  await walk(source, target, false)
  return plan
}

async function planDownload(sftp: SFTPWrapper, source: string, target: string, job: Job): Promise<Plan> {
  const plan: Plan = { dirs: [], files: [], skipped: 0 }
  const walk = async (from: string, to: string, isLink: boolean): Promise<void> => {
    check(job)
    const s = await call<Stats>((cb) => sftp.stat(from, cb)).catch((err) => {
      if (isLink) return null
      throw err
    })
    if (s?.isFile()) plan.files.push({ from, to, size: s.size, mtime: s.mtime })
    else if (s?.isDirectory() && !isLink) {
      plan.dirs.push(to)
      for (const e of await call<FileEntryWithStats[]>((cb) => sftp.readdir(from, cb))) {
        if (!isSafeName(e.filename)) plan.skipped++
        else await walk(posix.join(from, e.filename), join(to, e.filename), e.attrs.isSymbolicLink())
      }
    } else plan.skipped++
  }
  await walk(source, target, false)
  return plan
}

async function ensureRemoteDir(sftp: SFTPWrapper, dir: string): Promise<void> {
  const s = await call<Stats>((cb) => sftp.stat(dir, cb)).catch(() => null)
  if (s?.isDirectory()) return
  await call((cb) => sftp.mkdir(dir, cb))
}

type ReadAt = (buf: Buffer, offset: number, length: number, position: number) => Promise<number>
type WriteAt = (buf: Buffer, length: number, position: number) => Promise<unknown>

/** Copies `size` bytes with many requests in flight, so latency doesn't limit speed. */
async function pump(size: number, read: ReadAt, write: WriteAt, job: Job, progress: (n: number) => void): Promise<void> {
  let next = 0
  let failed = false
  const worker = async () => {
    const buf = Buffer.allocUnsafe(CHUNK)
    while (next < size && !failed) {
      check(job)
      const position = next
      const length = Math.min(CHUNK, size - position)
      next += length
      let filled = 0
      while (filled < length) {
        const n = await read(buf, filled, length - filled, position + filled)
        if (!n) throw new Error('The file changed while it was being copied')
        filled += n
      }
      await write(buf, length, position)
      progress(length)
    }
  }
  const guarded = () =>
    worker().catch((err) => {
      failed = true
      throw err
    })
  // Wait for every worker before the caller closes the file handles.
  const results = await Promise.allSettled(Array.from({ length: Math.min(PARALLEL, Math.ceil(size / CHUNK)) }, guarded))
  const error = results.find((r) => r.status === 'rejected')
  if (error) throw error.reason
}

const remoteRead = (sftp: SFTPWrapper, handle: Buffer): ReadAt => (buf, offset, length, position) =>
  new Promise((resolve, reject) => {
    sftp.read(handle, buf, offset, length, position, (err, n) => {
      if (err && (err as { code?: unknown }).code !== 1) reject(err)
      else resolve(err ? 0 : n) // code 1 is end of file
    })
  })

async function downloadFile(sftp: SFTPWrapper, file: PlannedFile, job: Job, progress: (n: number) => void): Promise<void> {
  // Written beside the target and renamed, so a failed download never damages an existing file.
  const part = join(dirname(file.to), `.${randomUUID()}.dualscp-part`)
  const handle = await call<Buffer>((cb) => sftp.open(file.from, 'r', cb))
  try {
    const out = await open(part, 'wx')
    try {
      await pump(file.size, remoteRead(sftp, handle), (b, len, pos) => out.write(b, 0, len, pos), job, progress)
    } finally {
      await out.close()
    }
    await utimes(part, file.mtime, file.mtime)
    await rename(part, file.to)
  } catch (err) {
    await rm(part, { force: true })
    throw err
  } finally {
    await call((cb) => sftp.close(handle, cb)).catch(() => {})
  }
}

async function uploadFile(sftp: SFTPWrapper, file: PlannedFile, job: Job, progress: (n: number) => void): Promise<void> {
  const input = await open(file.from, 'r')
  try {
    const existed = await exists(sftp, file.to)
    // Written in place to keep the remote file's owner and permissions.
    const handle = await call<Buffer>((cb) => sftp.open(file.to, 'w', cb))
    let complete = false
    try {
      await pump(
        file.size,
        async (b, off, len, pos) => (await input.read(b, off, len, pos)).bytesRead,
        (b, len, pos) => call((cb) => sftp.write(handle, b, 0, len, pos, cb)),
        job,
        progress
      )
      complete = true
    } finally {
      // Some servers report a full disk only on close, so a failure here matters.
      const closing = call((cb) => sftp.close(handle, cb))
      if (complete) await closing
      else {
        await closing.catch(() => {})
        if (existed) job.view.note = `The remote file ${basename(file.to)} is incomplete`
        else await call((cb) => sftp.unlink(file.to, cb)).catch(() => {})
      }
    }
    await call((cb) => sftp.utimes(file.to, file.mtime, file.mtime, cb)).catch(() => {}) // not all servers allow it
  } finally {
    await input.close()
  }
}
