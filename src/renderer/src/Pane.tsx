import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react'
import type { Direction, FileEntry } from '../../shared/types'
import { api, errorText } from './api'
import { ask } from './dialogs'
import { formatDate, formatMode, formatSize } from './format'

export type Side = 'local' | 'remote'
type SortKey = 'name' | 'size' | 'mtime'

interface Props {
  side: Side
  connId: string
  start: string
  home?: string
  refresh: number
  onPath: (side: Side, path: string) => void
  onTransfer: (direction: Direction, sources: string[], targetDir?: string) => void
}

const DRAG_TYPE = 'application/x-dualscp'
const join = (dir: string, name: string) => (dir.endsWith('/') ? dir + name : `${dir}/${name}`)
const parent = (dir: string) => dir.replace(/\/[^/]*\/?$/, '') || '/'

export function Pane({ side, connId, start, home = '~', refresh, onPath, onTransfer }: Props) {
  const [path, setPath] = useState('')
  const [typed, setTyped] = useState('')
  const [entries, setEntries] = useState<FileEntry[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [focus, setFocus] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'name', dir: 1 })
  const [hidden, setHidden] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [dropping, setDropping] = useState(false)
  const latest = useRef(0)
  const opened = useRef('')
  const listRef = useRef<HTMLDivElement>(null)

  const isLocal = side === 'local'
  const direction: Direction = isLocal ? 'upload' : 'download'

  const open = useCallback(
    async (dir: string) => {
      const request = ++latest.current
      setLoading(true)
      setError('')
      try {
        const listing = await (isLocal ? api.local.list(dir) : api.remote.list(connId, dir))
        if (request !== latest.current) return true // a newer request replaced this one
        const moved = listing.path !== opened.current
        opened.current = listing.path
        setPath(listing.path)
        setTyped(listing.path)
        setEntries(listing.entries)
        const present = new Set(listing.entries.map((e) => e.name))
        setSelected((s) => (moved ? new Set() : new Set([...s].filter((n) => present.has(n)))))
        if (moved) listRef.current?.scrollTo(0, 0)
        onPath(side, listing.path)
        return true
      } catch (err) {
        if (request === latest.current) setError(errorText(err))
        return false
      } finally {
        if (request === latest.current) setLoading(false)
      }
    },
    [isLocal, side, connId, onPath]
  )

  // Runs on first show and after a reconnect, when the pane keeps its place.
  useEffect(() => {
    void (async () => {
      const wanted = opened.current || start
      if (!(await open(wanted)) && wanted !== home && !opened.current) {
        // The saved start folder may be gone; the home folder is a usable fallback.
        if (await open(home)) setError(`Could not open ${wanted}`)
      }
    })()
  }, [open, start, home])

  useEffect(() => {
    if (refresh && opened.current) void open(opened.current)
  }, [refresh, open])

  const rows = useMemo(() => {
    const visible = hidden ? entries : entries.filter((e) => !e.name.startsWith('.'))
    return [...visible].sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
      const byName = a.name.localeCompare(b.name, undefined, { numeric: true })
      return (sort.key === 'name' ? byName : a[sort.key] - b[sort.key] || byName) * sort.dir
    })
  }, [entries, hidden, sort])

  // Only what is visible counts, so a hidden file is never deleted by surprise.
  const chosen = rows.filter((e) => selected.has(e.name))

  const act = async (work: () => Promise<unknown>) => {
    try {
      await work()
      await open(opened.current)
    } catch (err) {
      await open(opened.current)
      setError(errorText(err))
    }
  }

  const askName = async (title: string, label: string) => {
    const name = (await ask({ kind: 'input', title, message: '', fields: [{ label, secret: false }] }))?.[0]?.trim()
    if (!name) return null
    if (name.includes('/') || name === '.' || name === '..') {
      setError('That name is not allowed')
      return null
    }
    return name
  }

  const newFolder = async () => {
    const name = await askName('New folder', 'Name')
    if (name) await act(() => (isLocal ? api.local.mkdir(join(path, name)) : api.remote.mkdir(connId, join(path, name))))
  }

  const rename = async () => {
    const item = chosen[0]
    if (chosen.length !== 1 || !item) return
    const name = await askName(`Rename ${item.name}`, 'New name')
    if (!name || name === item.name) return
    const to = join(path, name)
    await act(() => (isLocal ? api.local.rename(item.path, to) : api.remote.rename(connId, item.path, to)))
  }

  const remove = async () => {
    if (!chosen.length) return
    const what = chosen.length === 1 ? `"${chosen[0]!.name}"` : `${chosen.length} items`
    const ok = await ask(
      isLocal
        ? { kind: 'confirm', title: 'Move to Trash?', message: `${what} will be moved to the Trash.` }
        : {
            kind: 'choice',
            title: 'Delete from server?',
            message: `${what} will be deleted from the server, including everything inside folders. This cannot be undone.`,
            choices: ['Delete']
          }
    )
    if (!ok) return
    const paths = chosen.map((e) => e.path)
    await act(() => (isLocal ? api.local.trash(paths) : api.remote.remove(connId, paths)))
  }

  const send = () => chosen.length && onTransfer(direction, chosen.map((e) => e.path))
  const activate = (e: FileEntry) => (e.isDir ? void open(e.path) : onTransfer(direction, [e.path]))

  const click = (ev: MouseEvent, name: string) => {
    if (ev.shiftKey && focus) {
      const names = rows.map((r) => r.name)
      const [a, b] = [names.indexOf(focus), names.indexOf(name)].sort((x, y) => x - y) as [number, number]
      setSelected(new Set(names.slice(Math.max(0, a), b + 1)))
      return
    }
    setFocus(name)
    if (ev.metaKey) {
      const next = new Set(selected)
      if (!next.delete(name)) next.add(name)
      setSelected(next)
    } else setSelected(new Set([name]))
  }

  const key = (ev: KeyboardEvent) => {
    const index = rows.findIndex((r) => r.name === focus)
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      if (ev.metaKey && ev.key === 'ArrowUp') return void open(parent(path))
      const row = rows[Math.min(rows.length - 1, Math.max(0, index + (ev.key === 'ArrowDown' ? 1 : -1)))]
      if (!row) return
      setFocus(row.name)
      setSelected(new Set([row.name]))
      listRef.current?.querySelector(`[data-name="${CSS.escape(row.name)}"]`)?.scrollIntoView({ block: 'nearest' })
    } else if (ev.key === 'Enter' && chosen.length === 1) activate(chosen[0]!)
    else if (ev.key === 'a' && ev.metaKey) {
      ev.preventDefault()
      setSelected(new Set(rows.map((r) => r.name)))
    } else if (ev.key === 'F2') void rename()
    else if (ev.key === 'F5') send()
    else if (ev.key === 'Backspace' && ev.metaKey) void remove()
    else if (ev.key === 'Backspace') void open(parent(path))
  }

  const dragStart = (ev: DragEvent, entry: FileEntry) => {
    const items = selected.has(entry.name) ? chosen : [entry]
    if (!selected.has(entry.name)) setSelected(new Set([entry.name]))
    ev.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ side, connId, paths: items.map((e) => e.path) }))
    ev.dataTransfer.effectAllowed = 'copy'
  }

  const accepts = (ev: DragEvent) =>
    ev.dataTransfer.types.includes(DRAG_TYPE) || (!isLocal && ev.dataTransfer.types.includes('Files'))

  const drop = (ev: DragEvent) => {
    ev.preventDefault()
    setDropping(false)
    const raw = ev.dataTransfer.getData(DRAG_TYPE)
    if (raw) {
      const data = JSON.parse(raw) as { side: Side; connId: string; paths: string[] }
      if (data.side !== side && data.connId === connId) onTransfer(isLocal ? 'download' : 'upload', data.paths, path)
    } else if (!isLocal) {
      const paths = [...ev.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean)
      if (paths.length) onTransfer('upload', paths, path)
    }
  }

  const header = (k: SortKey, label: string) => (
    <button
      className={`col-${k}`}
      onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (-s.dir as 1 | -1) : 1 }))}
    >
      {label}{sort.key === k && (sort.dir === 1 ? ' ↑' : ' ↓')}
    </button>
  )

  return (
    <section className="pane" aria-label={isLocal ? 'This Mac' : 'Server'}>
      <form
        className="pathbar"
        onSubmit={(e) => {
          e.preventDefault()
          void open(typed)
        }}
      >
        <b>{isLocal ? 'This Mac' : 'Server'}</b>
        <button type="button" title="Parent folder" aria-label="Parent folder" onClick={() => open(parent(path))}>↑</button>
        <button type="button" title="Home folder" aria-label="Home folder" onClick={() => open(home)}>⌂</button>
        <input aria-label="Path" value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} />
        <button type="button" title="Refresh" aria-label="Refresh" onClick={() => open(path || start)}>↻</button>
      </form>
      <div className="actions">
        <button className="primary" disabled={!chosen.length} onClick={send}>{isLocal ? 'Upload →' : '← Download'}</button>
        <button disabled={!path} onClick={newFolder}>New folder</button>
        <button disabled={chosen.length !== 1} onClick={rename}>Rename</button>
        <button disabled={!chosen.length} onClick={remove}>Delete</button>
        <label className="check">
          <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
          Hidden files
        </label>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="columns">
        {header('name', 'Name')}
        {header('size', 'Size')}
        {header('mtime', 'Modified')}
        {!isLocal && <span className="col-mode">Access</span>}
      </div>
      <div
        ref={listRef}
        className={dropping ? 'files dropping' : 'files'}
        role="listbox"
        aria-multiselectable
        aria-label="Files"
        tabIndex={0}
        onKeyDown={key}
        onDragOver={(e) => {
          if (!accepts(e)) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
          setDropping(true)
        }}
        onDragLeave={() => setDropping(false)}
        onDrop={drop}
      >
        {rows.map((e) => (
          <div
            key={e.name}
            role="option"
            aria-selected={selected.has(e.name)}
            data-name={e.name}
            className="file"
            draggable
            onDragStart={(ev) => dragStart(ev, e)}
            onClick={(ev) => click(ev, e.name)}
            onDoubleClick={() => activate(e)}
          >
            <span className="col-name" title={e.name}>
              <i className={e.isDir ? 'icon folder' : 'icon'} aria-hidden />
              {e.name}{e.isLink && <small> link</small>}
            </span>
            <span className="col-size">{e.isDir ? '' : formatSize(e.size)}</span>
            <span className="col-mtime">{formatDate(e.mtime)}</span>
            {!isLocal && <span className="col-mode">{formatMode(e.mode)}</span>}
          </div>
        ))}
        {!rows.length && !loading && !error && <p className="empty">This folder is empty.</p>}
      </div>
      <footer className="muted">
        {loading ? 'Loading…' : chosen.length ? `${chosen.length} of ${rows.length} selected` : `${rows.length} items`}
      </footer>
    </section>
  )
}
