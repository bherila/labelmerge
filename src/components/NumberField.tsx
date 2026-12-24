import { useEffect, useState } from 'react'

import { field } from './ui'

/**
 * A number typed as text, so a half-typed value is not snapped back while typing. With
 * `commitOnBlur` the value is passed on only when the field loses focus or Enter is pressed.
 */
export function NumberField({ value, onChange, commitOnBlur = false, ...input }: {
  value: number
  onChange: (value: number) => void
  commitOnBlur?: boolean
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = (raw: string) => {
    const number = Number(raw)
    if (raw.trim() !== '' && Number.isFinite(number)) {
      onChange(number)
    }
  }

  return (
    <input
      {...input}
      type="number"
      className={field}
      value={text}
      onChange={(event) => {
        setText(event.target.value)
        if (!commitOnBlur) {
          commit(event.target.value)
        }
      }}
      onBlur={() => {
        if (commitOnBlur) {
          commit(text)
        }
        setText(String(value))
      }}
      onKeyDown={(event) => {
        if (commitOnBlur && event.key === 'Enter') {
          commit(text)
        }
      }}
    />
  )
}
