import type { Api } from '../../shared/types'

declare global {
  interface Window {
    api: Api
  }
}

export const api = window.api

/** Electron wraps errors as "Error invoking remote method 'x': Error: message". */
export const errorText = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
