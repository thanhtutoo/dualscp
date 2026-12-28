import { useCallback, useEffect, useState } from 'react'
import type { ConnectResult, SiteInput, Transfer } from '../../shared/types'
import { api } from './api'
import { PromptHost } from './dialogs'
import { Sites } from './Sites'
import { Workspace, type Layout } from './Workspace'

export interface Tab extends ConnectResult {
  /** Stable across reconnects, unlike connId. */
  key: string
  site: SiteInput
  layout: Layout
  closedReason?: string
}

export function App() {
  const [tabs, setTabs] = useState<Tab[]>([])
  const [active, setActive] = useState('sites')
  const [transfers, setTransfers] = useState<Transfer[]>([])

  useEffect(() => {
    const offs = [
      api.on('connClosed', ({ connId, reason }) =>
        setTabs((ts) => ts.map((t) => (t.connId === connId ? { ...t, closedReason: reason } : t)))
      ),
      api.on('transfer', (t) =>
        setTransfers((all) => {
          const i = all.findIndex((x) => x.id === t.id)
          return i < 0 ? [...all, t] : all.map((x) => (x.id === t.id ? t : x))
        })
      )
    ]
    return () => offs.forEach((off) => off())
  }, [])

  const connect = useCallback(async (site: SiteInput, layout: Layout) => {
    const result = await api.conn.open(site)
    const key = crypto.randomUUID()
    setTabs((ts) => [...ts, { ...result, key, site, layout: result.sftpError ? 'terminal' : layout }])
    setActive(key)
  }, [])

  const reconnect = useCallback(async (tab: Tab) => {
    const result = await api.conn.open(tab.site)
    setTabs((ts) => ts.map((t) => (t.key === tab.key ? { ...t, ...result, closedReason: undefined } : t)))
  }, [])

  const close = (tab: Tab) => {
    void api.conn.close(tab.connId)
    setTabs((ts) => ts.filter((t) => t.key !== tab.key))
    setTransfers((all) => all.filter((t) => t.connId !== tab.connId))
    if (active === tab.key) setActive('sites')
  }

  return (
    <>
      <nav className="tabs">
        <button className={active === 'sites' ? 'tab active' : 'tab'} onClick={() => setActive('sites')}>
          Sites
        </button>
        {tabs.map((t) => (
          <span key={t.key} className={active === t.key ? 'tab active' : 'tab'}>
            <button onClick={() => setActive(t.key)}>
              <i className={t.closedReason ? 'dot off' : 'dot'} />
              {t.site.name || t.site.host}
            </button>
            <button className="close" aria-label={`Disconnect ${t.site.name || t.site.host}`} onClick={() => close(t)}>
              ×
            </button>
          </span>
        ))}
      </nav>
      <main hidden={active !== 'sites'}>
        <Sites onConnect={connect} />
      </main>
      {tabs.map((t) => (
        <main key={t.key} hidden={active !== t.key}>
          <Workspace
            tab={t}
            visible={active === t.key}
            transfers={transfers.filter((x) => x.connId === t.connId)}
            onClearTransfers={() =>
              setTransfers((all) =>
                all.filter((x) => x.connId !== t.connId || x.state === 'queued' || x.state === 'running')
              )
            }
            onReconnect={() => reconnect(t)}
          />
        </main>
      ))}
      <PromptHost />
    </>
  )
}
