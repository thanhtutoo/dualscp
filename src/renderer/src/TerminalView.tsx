import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { useEffect, useRef } from 'react'
import { api, errorText } from './api'

export function TerminalView({ connId, visible }: { connId: string; visible: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal>(null)

  useEffect(() => {
    const t = new Terminal({
      fontFamily: 'Menlo, monospace',
      fontSize: 13,
      scrollback: 10_000,
      cursorBlink: true,
      macOptionIsMeta: true,
      theme: { background: '#16181d', foreground: '#e4e6eb' }
    })
    const fit = new FitAddon()
    t.loadAddon(fit)
    t.open(box.current!)
    term.current = t

    let live = false
    const start = () => {
      api.shell.open(connId, t.cols, t.rows).then(
        () => {
          live = true
          api.shell.resize(connId, t.cols, t.rows)
        },
        (err) => t.writeln(`\x1b[31m${errorText(err)}\x1b[0m`)
      )
    }
    const offs = [
      api.on('shellData', (e) => {
        if (e.connId === connId) t.write(e.data)
      }),
      api.on('shellClosed', (e) => {
        if (e.connId !== connId) return
        live = false
        t.writeln('\r\n\x1b[90mShell ended. Press Enter to start a new one.\x1b[0m')
      })
    ]
    t.onData((data) => {
      if (live) api.shell.write(connId, data)
      else if (data === '\r') start()
    })
    t.onResize(({ cols, rows }) => api.shell.resize(connId, cols, rows))

    const observer = new ResizeObserver(() => {
      if (box.current?.offsetWidth) fit.fit() // hidden tabs have no size
    })
    observer.observe(box.current!)
    fit.fit()
    start()

    return () => {
      observer.disconnect()
      offs.forEach((off) => off())
      t.dispose()
    }
  }, [connId])

  useEffect(() => {
    if (visible) term.current?.focus()
  }, [visible, connId])

  return <div ref={box} className="terminal" />
}
