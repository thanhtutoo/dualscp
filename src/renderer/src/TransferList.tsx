import type { Transfer } from '../../shared/types'
import { api } from './api'
import { formatSize } from './format'

const LABEL = { queued: 'Waiting', running: '', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' }

export function TransferList({ transfers, onClear }: { transfers: Transfer[]; onClear: () => void }) {
  const active = (t: Transfer) => t.state === 'queued' || t.state === 'running'
  return (
    <section className="transfers" aria-label="Transfers">
      <header>
        <b>Transfers</b>
        <span className="grow" />
        <button onClick={onClear} disabled={transfers.every(active)}>Clear finished</button>
      </header>
      <div className="transfer-rows">
        {transfers.map((t) => (
          <div key={t.id} className={`transfer ${t.state}`}>
            <span title={t.target}>{t.direction === 'upload' ? '↑' : '↓'} {t.name}</span>
            {t.state === 'running' ? (
              <progress max={t.total || 1} value={t.bytes} aria-label={t.name} />
            ) : (
              <span className="note" title={t.note}>{[LABEL[t.state], t.note].filter(Boolean).join(': ')}</span>
            )}
            <span className="muted size">
              {t.state === 'running' ? `${formatSize(t.bytes)} of ${formatSize(t.total)}` : t.state === 'done' ? formatSize(t.total) : ''}
            </span>
            {active(t) ? <button onClick={() => api.transfers.cancel(t.id)}>Cancel</button> : <span />}
          </div>
        ))}
      </div>
    </section>
  )
}
