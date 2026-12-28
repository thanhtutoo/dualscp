import { useCallback, useEffect, useRef, useState } from 'react'
import type { Direction, Transfer } from '../../shared/types'
import { api, errorText } from './api'
import type { Tab } from './App'
import { Pane, type Side } from './Pane'
import { TerminalView } from './TerminalView'
import { TransferList } from './TransferList'

export type Layout = 'files' | 'split' | 'terminal'
const LAYOUTS: [Layout, string][] = [['files', 'Files'], ['split', 'Files and terminal'], ['terminal', 'Terminal']]

interface Props {
  tab: Tab
  visible: boolean
  transfers: Transfer[]
  onClearTransfers: () => void
  onReconnect: () => Promise<void>
}

export function Workspace({ tab, visible, transfers, onClearTransfers, onReconnect }: Props) {
  const [layout, setLayout] = useState(tab.layout)
  const [terminalUsed, setTerminalUsed] = useState(tab.layout !== 'files')
  const [paths, setPaths] = useState<Record<Side, string>>({ local: '', remote: '' })
  const [refresh, setRefresh] = useState<Record<Side, number>>({ local: 0, remote: 0 })
  const [error, setError] = useState('')
  const [reconnecting, setReconnecting] = useState(false)
  const finished = useRef(new Set<string>())

  // Show new files as soon as a transfer ends, whatever its outcome.
  useEffect(() => {
    for (const t of transfers) {
      if (t.state === 'queued' || t.state === 'running' || finished.current.has(t.id)) continue
      finished.current.add(t.id)
      const side: Side = t.direction === 'upload' ? 'remote' : 'local'
      setRefresh((r) => ({ ...r, [side]: r[side] + 1 }))
    }
  }, [transfers])

  const transfer = useCallback(
    (direction: Direction, sources: string[], targetDir?: string) => {
      setError('')
      const target = targetDir ?? (direction === 'upload' ? paths.remote : paths.local)
      if (!target) return setError('The destination folder is not open')
      api.transfers.start(tab.connId, direction, sources, target).catch((err) => setError(errorText(err)))
    },
    [tab.connId, paths]
  )

  const show = (next: Layout) => {
    setLayout(next)
    if (next !== 'files') setTerminalUsed(true)
  }

  const onPath = useCallback((side: Side, path: string) => setPaths((p) => ({ ...p, [side]: path })), [])

  return (
    <div className="workspace">
      <div className="bar">
        <div className="segmented" role="group" aria-label="Layout">
          {LAYOUTS.map(([value, label]) => (
            <button key={value} aria-pressed={layout === value} onClick={() => show(value)}>{label}</button>
          ))}
        </div>
        <span className="grow" />
        <span className="muted">{tab.site.user}@{tab.site.host}</span>
      </div>
      {tab.closedReason && (
        <div className="banner" role="alert">
          <span className="grow">Disconnected: {tab.closedReason}</span>
          <button
            disabled={reconnecting}
            onClick={() => {
              setReconnecting(true)
              setError('')
              onReconnect().catch((err) => setError(errorText(err))).finally(() => setReconnecting(false))
            }}
          >
            {reconnecting ? 'Connecting…' : 'Reconnect'}
          </button>
        </div>
      )}
      {error && (
        <div className="banner" role="alert">
          <span className="grow">{error}</span>
          <button onClick={() => setError('')}>Dismiss</button>
        </div>
      )}
      <div className="panes" hidden={layout === 'terminal'}>
        <Pane side="local" connId={tab.connId} start={tab.site.localDir || '~'} refresh={refresh.local} onPath={onPath} onTransfer={transfer} />
        <Pane side="remote" connId={tab.connId} start={tab.site.remoteDir || tab.home} home={tab.home} refresh={refresh.remote} onPath={onPath} onTransfer={transfer} />
      </div>
      {terminalUsed && (
        <div className="terminal-area" hidden={layout === 'files'}>
          <TerminalView connId={tab.connId} visible={visible && layout !== 'files'} />
        </div>
      )}
      {transfers.length > 0 && layout !== 'terminal' && <TransferList transfers={transfers} onClear={onClearTransfers} />}
    </div>
  )
}
