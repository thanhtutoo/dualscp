import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ImportReport, Site, SiteInput } from '../../shared/types'
import { api, errorText } from './api'
import { ask, Modal } from './dialogs'
import type { Layout } from './Workspace'

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

const blank = (): SiteInput => ({
  id: '', folder: '', name: '', host: '', port: 22, user: '', auth: 'password', keyPath: '', remoteDir: '', localDir: ''
})

function toInput({ hasPassword: _p, hasPassphrase: _k, winscp: _w, ...site }: Site): SiteInput {
  return site
}

export function Sites({ onConnect }: { onConnect: (site: SiteInput, layout: Layout) => Promise<void> }) {
  const [sites, setSites] = useState<Site[]>([])
  const [form, setForm] = useState<SiteInput>(blank)
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [report, setReport] = useState<ImportReport | null>(null)
  const [exporting, setExporting] = useState(false)

  const saved = sites.find((s) => s.id === form.id)
  const reload = useCallback(async () => setSites(await api.sites.list()), [])

  const run = useCallback(async (work: () => Promise<void>) => {
    setError('')
    setNotice('')
    setBusy(true)
    try {
      await work()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void run(reload)
  }, [run, reload])

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase()
    const map = new Map<string, Site[]>()
    for (const s of sites) {
      if (q && !`${s.folder}/${s.name} ${s.host} ${s.user}`.toLowerCase().includes(q)) continue
      map.set(s.folder, [...(map.get(s.folder) ?? []), s])
    }
    return [...map].sort(([a], [b]) => a.localeCompare(b))
  }, [sites, search])

  const set = <K extends keyof SiteInput>(key: K, value: SiteInput[K]) => setForm((f) => ({ ...f, [key]: value }))
  const select = (site: Site) => {
    setForm(toInput(site))
    setError('')
    setNotice('')
  }

  const connect = (layout: Layout, site = form) =>
    run(() => onConnect({ ...site, host: site.host.trim(), user: site.user.trim() }, layout))

  const save = () =>
    run(async () => {
      const site = await api.sites.save({ ...form, host: form.host.trim(), user: form.user.trim() })
      await reload()
      setForm(toInput(site))
      setNotice('Saved')
    })

  const remove = () =>
    run(async () => {
      const ok = await ask({ kind: 'confirm', title: 'Delete site?', message: `"${form.name}" will be removed from DualSCP.` })
      if (!ok) return
      await api.sites.remove(form.id)
      setForm(blank())
      await reload()
    })

  const importIni = () =>
    run(async () => {
      const result = await api.sites.importWinscp()
      if (!result) return
      setReport(result)
      await reload()
    })

  const locateKeys = () =>
    run(async () => {
      const result = await api.sites.locateKeys()
      if (!result) return
      setReport(null)
      setForm(blank())
      await reload()
      setNotice(`${count(result.matched, 'key')} linked, ${result.remaining} still missing`)
    })

  return (
    <div className="sites">
      <aside>
        <input type="search" placeholder="Search sites" aria-label="Search sites" value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="site-list">
          {groups.map(([folder, items]) => (
            <section key={folder}>
              {folder && <h3>{folder}</h3>}
              {items.map((s) => (
                <button
                  key={s.id}
                  className={s.id === form.id ? 'site selected' : 'site'}
                  onClick={() => select(s)}
                  onDoubleClick={() => !busy && connect('files', toInput(s))}
                >
                  <b>{s.name}</b>
                  <small>
                    {s.user && `${s.user}@`}
                    {s.host}
                    {s.windowsKeyPath && !s.keyPath && ' · key missing'}
                  </small>
                </button>
              ))}
            </section>
          ))}
          {!sites.length && <p className="empty">No sites yet. Fill in the form, or import your WinSCP.ini.</p>}
          {!!sites.length && !groups.length && <p className="empty">Nothing matches your search.</p>}
        </div>
        <div className="buttons">
          <button onClick={importIni} disabled={busy}>Import WinSCP…</button>
          <button onClick={() => setExporting(true)} disabled={busy || !sites.length}>Export…</button>
        </div>
      </aside>

      <form
        className="editor"
        onSubmit={(e) => {
          e.preventDefault()
          void connect('files')
        }}
      >
        <header>
          <h1>{saved ? saved.name : 'New connection'}</h1>
          {saved && <button type="button" onClick={() => setForm(blank())}>New connection</button>}
        </header>
        <div className="row">
          <label className="field grow">
            <span>Host</span>
            <input required value={form.host} onChange={(e) => set('host', e.target.value)} placeholder="server.example.com" spellCheck={false} />
          </label>
          <label className="field port">
            <span>Port</span>
            <input required type="number" min={1} max={65535} value={form.port || ''} onChange={(e) => set('port', Number(e.target.value))} />
          </label>
        </div>
        <label className="field">
          <span>User name</span>
          <input required value={form.user} onChange={(e) => set('user', e.target.value)} spellCheck={false} />
        </label>
        <label className="field">
          <span>Log in with</span>
          <select value={form.auth} onChange={(e) => set('auth', e.target.value as SiteInput['auth'])}>
            <option value="password">Password</option>
            <option value="key">Key file</option>
            <option value="agent">SSH agent</option>
          </select>
        </label>
        {form.auth === 'key' && (
          <>
            <label className="field">
              <span>Key file (OpenSSH or .ppk)</span>
              <div className="row">
                <input className="grow" value={form.keyPath} onChange={(e) => set('keyPath', e.target.value)} spellCheck={false} />
                <button
                  type="button"
                  onClick={() => run(async () => {
                    const path = await api.sites.pickKey()
                    if (path) set('keyPath', path)
                  })}
                >
                  Choose…
                </button>
              </div>
            </label>
            {form.windowsKeyPath && !form.keyPath && (
              <p className="hint">On Windows this site used {form.windowsKeyPath}. Copy that file here and choose it.</p>
            )}
            <Secret label="Key passphrase" has={!!saved?.hasPassphrase} value={form.passphrase} onChange={(v) => set('passphrase', v)} />
          </>
        )}
        {form.auth !== 'agent' && (
          <Secret
            label={form.auth === 'key' ? 'Password (only if the server also asks for one)' : 'Password'}
            has={!!saved?.hasPassword}
            value={form.password}
            onChange={(v) => set('password', v)}
          />
        )}
        <details>
          <summary>Name, folder and start directories</summary>
          <label className="field">
            <span>Site name</span>
            <input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder={form.host} />
          </label>
          <label className="field">
            <span>Folder</span>
            <input value={form.folder} onChange={(e) => set('folder', e.target.value.replace(/^\/+/, ''))} placeholder="Clients/Production" />
          </label>
          <label className="field">
            <span>Remote directory</span>
            <input value={form.remoteDir} onChange={(e) => set('remoteDir', e.target.value)} placeholder="Home directory" spellCheck={false} />
          </label>
          <label className="field">
            <span>Local directory</span>
            <input value={form.localDir} onChange={(e) => set('localDir', e.target.value)} placeholder="Home directory" spellCheck={false} />
          </label>
        </details>
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="notice" role="status">{notice}</p>}
        <div className="buttons">
          {saved && <button type="button" onClick={remove} disabled={busy}>Delete</button>}
          <span className="grow" />
          <button type="button" onClick={(e) => e.currentTarget.form!.reportValidity() && save()} disabled={busy}>Save</button>
          <button type="button" onClick={(e) => e.currentTarget.form!.reportValidity() && connect('terminal')} disabled={busy}>
            Open terminal
          </button>
          <button type="submit" className="primary" disabled={busy}>{busy ? 'Working…' : 'Connect'}</button>
        </div>
      </form>

      {report && <Report report={report} onClose={() => setReport(null)} onLocate={locateKeys} />}
      {exporting && (
        <ExportDialog
          onClose={() => setExporting(false)}
          onExport={(withPasswords) => {
            setExporting(false)
            void run(async () => {
              const result = await api.sites.exportWinscp(withPasswords)
              if (result) setNotice(`${count(result.count, 'site')} exported to ${result.path}`)
            })
          }}
        />
      )}
    </div>
  )
}

function Secret(props: { label: string; has: boolean; value?: string; onChange: (v: string | undefined) => void }) {
  const keeping = props.has && props.value === undefined
  return (
    <label className="field">
      <span>{props.label}</span>
      <div className="row">
        <input
          className="grow"
          type="password"
          value={props.value ?? ''}
          placeholder={keeping ? 'Saved' : 'Ask when connecting'}
          onChange={(e) => props.onChange(e.target.value || undefined)}
        />
        {keeping && <button type="button" onClick={() => props.onChange('')}>Forget</button>}
      </div>
    </label>
  )
}

function Report({ report: r, onClose, onLocate }: { report: ImportReport; onClose: () => void; onLocate: () => void }) {
  return (
    <Modal title={r.imported ? `${count(r.imported, 'site')} imported` : 'No new sites imported'} onClose={onClose}>
      <ul className="report">
        {r.passwords > 0 && <li>{count(r.passwords, 'saved password')} encrypted with a key from the macOS Keychain.</li>}
        {r.masterPassword > 0 && (
          <li>
            {count(r.masterPassword, 'site')} protected by a WinSCP master password, imported without the password. Turn the
            master password off in WinSCP and export again, or type them in here.
          </li>
        )}
        {r.missingKeys > 0 && <li>{count(r.missingKeys, 'site')} without a key file. Copy the .ppk files to this Mac, then link them.</li>}
        {r.skippedExisting.length > 0 && <li>Already here, left unchanged: {r.skippedExisting.join(', ')}</li>}
        {r.unsupported.length > 0 && <li>Not SSH, skipped: {r.unsupported.join(', ')}</li>}
        {r.warnings.map((w) => <li key={w}>{w}</li>)}
        {!r.imported && !r.skippedExisting.length && !r.unsupported.length && <li>This file has no WinSCP sessions.</li>}
      </ul>
      <div className="buttons">
        {r.missingKeys > 0 && <button onClick={onLocate}>Link key files…</button>}
        <button className="primary" onClick={onClose}>Done</button>
      </div>
    </Modal>
  )
}

function ExportDialog({ onClose, onExport }: { onClose: () => void; onExport: (withPasswords: boolean) => void }) {
  const [withPasswords, setWithPasswords] = useState(false)
  return (
    <Modal title="Export for WinSCP" onClose={onClose}>
      <p className="message">
        Restoring this file in WinSCP replaces its whole configuration. Back up WinSCP first if it has sites or settings
        you want to keep.
      </p>
      <label className="check">
        <input type="checkbox" checked={withPasswords} onChange={(e) => setWithPasswords(e.target.checked)} />
        Include saved passwords
      </label>
      {withPasswords && <p className="hint">Anyone who gets this file can recover the passwords. Delete it after use.</p>}
      <div className="buttons">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={() => onExport(withPasswords)}>Export…</button>
      </div>
    </Modal>
  )
}
