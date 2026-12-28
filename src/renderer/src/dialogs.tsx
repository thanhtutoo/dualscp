import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Prompt, PromptAnswer } from '../../shared/types'
import { api } from './api'

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <h2>{title}</h2>
      {children}
    </dialog>
  )
}

type Ask = (prompt: Omit<Prompt, 'id'>) => Promise<PromptAnswer>
let askInApp: Ask = async () => null
/** Shows a prompt raised by the interface itself. */
export const ask: Ask = (prompt) => askInApp(prompt)

/** Shows prompts one at a time, from the main process and from the interface. */
export function PromptHost() {
  const [queue, setQueue] = useState<{ prompt: Prompt; answer: (a: PromptAnswer) => void }[]>([])
  useEffect(() => {
    askInApp = (prompt) =>
      new Promise((resolve) => {
        setQueue((q) => [...q, { prompt: { ...prompt, id: crypto.randomUUID() }, answer: resolve }])
      })
    return api.on('prompt', (prompt) =>
      setQueue((q) => [...q, { prompt, answer: (a) => api.answerPrompt(prompt.id, a) }])
    )
  }, [])

  const current = queue[0]
  if (!current) return null
  return (
    <PromptDialog
      key={current.prompt.id}
      prompt={current.prompt}
      onAnswer={(a) => {
        current.answer(a)
        setQueue((q) => q.slice(1))
      }}
    />
  )
}

function PromptDialog({ prompt, onAnswer }: { prompt: Prompt; onAnswer: (a: PromptAnswer) => void }) {
  const [values, setValues] = useState(() => (prompt.fields ?? []).map(() => ''))
  return (
    <Modal title={prompt.title} onClose={() => onAnswer(null)}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (prompt.kind !== 'choice') onAnswer(values)
        }}
      >
        {prompt.message && <p className="message">{prompt.message}</p>}
        {prompt.fields?.map((f, i) => (
          <label key={i} className="field">
            <span>{f.label}</span>
            <input
              autoFocus={i === 0}
              type={f.secret ? 'password' : 'text'}
              value={values[i]}
              onChange={(e) => setValues(values.map((v, j) => (j === i ? e.target.value : v)))}
            />
          </label>
        ))}
        <div className="buttons">
          <button type="button" onClick={() => onAnswer(null)} autoFocus={prompt.danger}>
            Cancel
          </button>
          {prompt.kind === 'choice' ? (
            prompt.choices?.map((c) => (
              <button type="button" key={c} onClick={() => onAnswer([c])}>
                {c}
              </button>
            ))
          ) : (
            <button type="submit" className={prompt.danger ? 'danger' : 'primary'}>
              {prompt.danger ? 'Continue anyway' : prompt.kind === 'confirm' ? 'Continue' : 'OK'}
            </button>
          )}
        </div>
      </form>
    </Modal>
  )
}
