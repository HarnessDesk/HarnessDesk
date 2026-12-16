import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { ContextSuggestion } from '@harnessdesk/protocol'

import { Button, Chip, Dialog, Input, MenuListboxOption, MenuNote, MenuPresentation, PopoverSurface } from '../design'
import { sanitizeText } from '../lib/sanitize'

type Results =
  | { readonly query: string; readonly rows: readonly ContextSuggestion[] }
  | { readonly query: string; readonly problem: string }

const isDirectReference = (value: string) => /^(?:#?\d+$|https?:\/\/)/i.test(value)

export const ContextReferencePicker = ({
  label, placeholder, emptyLabel = 'No references available.', suggest, onPick, onClose, returnFocus,
}: {
  readonly label: string
  readonly placeholder: string
  readonly emptyLabel?: string
  readonly suggest: (query: string) => Promise<readonly ContextSuggestion[]>
  readonly onPick: (ref: string, title?: string) => void
  readonly onClose: () => void
  readonly returnFocus?: () => HTMLElement | null
}) => {
  const [value, setValue] = useState('')
  const [answer, setAnswer] = useState<Results | null>(null)
  const [active, setActive] = useState(-1)
  const [pendingNumber, setPendingNumber] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  const query = value.trim()
  const current = answer?.query === query ? answer : null
  const rows = current && 'rows' in current ? current.rows : []
  const optionId = (index: number) => `${listId}-${index}`

  useLayoutEffect(() => {
    setAnswer(null)
    let live = true
    const timer = window.setTimeout(() => {
      void suggest(query.slice(0, 300)).then(
        items => {
          if (!live) return
          setAnswer({ query, rows: items.map(item => ({
            ref: item.ref,
            title: sanitizeText(item.title),
            ...(item.detail ? { detail: sanitizeText(item.detail) } : {}),
            ...(item.state ? { state: sanitizeText(item.state) } : {}),
          })) })
        },
        error => {
          if (!live) return
          const message = error instanceof Error ? sanitizeText(error.message) : ''
          setAnswer({ query, problem: message || 'Could not read the list. Enter a reference to attach it.' })
        },
      )
    }, query ? 180 : 0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [query, suggest])

  useEffect(() => {
    list.current?.querySelector('[data-selected]')?.scrollIntoView?.({ block: 'nearest' })
  }, [active])

  const pick = (row: ContextSuggestion) => onPick(row.ref, row.title)
  const direct = isDirectReference(query)
  const number = /^#?(\d+)$/.exec(query)?.[1]
  const exact = number && Number.isSafeInteger(Number(number))
    ? rows.filter(row => Number(/(?:^#?|\/)(\d+)$/.exec(row.ref)?.[1]) === Number(number))
    : []
  const exactRow = exact.length === 1 ? exact[0] : undefined
  useEffect(() => {
    if (!pendingNumber || !current) return
    setPendingNumber(false)
    onPick(exactRow?.ref ?? query, exactRow?.title)
  }, [pendingNumber, current, exactRow, onPick, query])

  const selected = rows[active] ?? (direct ? exactRow : rows[0])
  const confirm = (): void => {
    if (number && !current) setPendingNumber(true)
    else if (selected) pick(selected)
    else if (direct) onPick(query)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && rows.length) {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive(index => index < 0 ? (step > 0 ? 0 : rows.length - 1) : (index + step + rows.length) % rows.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      confirm()
    }
  }

  let status = ''
  if (!current) status = 'Reading…'
  else if ('problem' in current) status = current.problem
  else if (!rows.length) status = query ? 'No matches.' : emptyLabel

  return <Dialog
    title={label}
    onClose={onClose}
    {...(returnFocus ? { finalFocus: returnFocus } : {})}
    footer={<>
      <Button disabled={!selected && !direct} onClick={confirm}>Attach</Button>
      <Button variant="secondary" onClick={onClose}>Cancel</Button>
    </>}
  >
    <Input
      aria-label={placeholder}
      role="combobox"
      aria-autocomplete="list"
      aria-expanded={rows.length > 0}
      aria-controls={rows.length ? listId : undefined}
      aria-activedescendant={rows[active] ? optionId(active) : undefined}
      maxLength={1024}
      placeholder={placeholder}
      value={value}
      onChange={event => {
        setPendingNumber(false)
        setActive(-1)
        setValue(event.target.value)
      }}
      onKeyDown={onKeyDown}
    />
    {status && <div role="status"><MenuNote>{status}</MenuNote></div>}
    {rows.length > 0 && <MenuPresentation icons="none" wide>
      <PopoverSurface id={listId} ref={list} role="listbox" aria-label="References" limit="dialog-list">
        {rows.map((row, index) => <MenuListboxOption
          key={row.ref}
          id={optionId(index)}
          tabIndex={-1}
          aria-selected={active === index}
          data-selected={active === index ? '' : undefined}
          data={{
            label: <span className="wrap-anywhere">{row.title}</span>,
            badge: row.detail ? <Chip size="sm" tone="neutral">{row.detail}</Chip> : undefined,
            trailing: row.state ? <Chip size="sm" tone="neutral">{row.state}</Chip> : undefined,
          }}
          title={row.title}
          onMouseDown={event => event.preventDefault()}
          onClick={() => pick(row)}
        />)}
      </PopoverSurface>
    </MenuPresentation>}
  </Dialog>
}
