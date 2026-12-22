import { useEffect, useRef, useState } from 'react'

import { Banner, Button, Chip, ConfirmDialog, CopyButton, Dialog, InlineParts, Input, Row, Rows, Text } from '../design'
import { desktop } from '../lib/desktop'
import type { MachineRow, MachineState, MachineStatus, MachinesBridge } from '../lib/machines'
import { LocalIcon, PlusIcon, ServerIcon } from './Icons'

export type { MachinesBridge } from '../lib/machines'

const labels: Record<MachineState, string> = {
  connected: 'Connected',
  ready: 'Ready',
  'not-connected': 'Not connected',
  'not-running': 'Host not running',
  'not-installed': 'Host not installed',
  'different-version': 'Different version',
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
}
const StateChip = ({ state }: { state: MachineState }) => <Chip
  tone={state === 'connected' || state === 'ready' ? 'success' : state === 'not-connected' || state === 'connecting' || state === 'reconnecting' ? 'neutral' : 'warning'}
  {...(state === 'connecting' || state === 'reconnecting' ? { dotTone: 'neutral', dotPulse: true } : {})}
>{labels[state]}</Chip>

const Command = ({ command, copyProblem }: { command: string; copyProblem: () => void }) => <InlineParts>
  <Text role="meta">{command}</Text>
  <CopyButton text={command} label="Copy command" onError={copyProblem} />
</InlineParts>

const AddMachine = ({ bridge, done, onClose }: {
  bridge: MachinesBridge
  done: (rows: readonly MachineRow[]) => void
  onClose: () => void
}) => {
  const [name, setName] = useState('')
  const [destination, setDestination] = useState('')
  const [result, setResult] = useState<MachineStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      if (result) done(await bridge.add(name.trim(), destination.trim()))
      else setResult(await bridge.check(destination.trim()))
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not check the machine.') }
    finally { setBusy(false) }
  }
  return <Dialog title="Add machine" onClose={() => { if (!busy) onClose() }}
    footer={<Button disabled={busy || !name.trim() || !destination.trim()} onClick={() => void submit()}>
      {busy ? (result ? 'Saving…' : 'Checking…') : result ? 'Save machine' : 'Check connection'}
    </Button>}>
    <Rows>
      <Row title="Name" control={<Input aria-label="Name" value={name} maxLength={80} disabled={busy}
        onChange={event => { setName(event.target.value); setError(null) }} />} />
      <Row title="SSH destination" control={<Input aria-label="SSH destination" value={destination}
        placeholder="jane@work-box:2222" maxLength={320} disabled={busy} spellCheck={false}
        onChange={event => { setDestination(event.target.value); setResult(null); setError(null) }} />} />
      {result && <Row title="Connection check" titleChip={<StateChip state={result.state} />}
        desc={<>{result.detail}{result.command && <><br /><Command command={result.command}
          copyProblem={() => setError('Could not copy the command.')} /></>}</>} />}
    </Rows>
    {error && <Text as="p" role="prose" aria-live="polite">{error}</Text>}
  </Dialog>
}

export const MachinesSettings = ({ bridge = desktop()?.machines, initialRows = [] }: {
  bridge?: MachinesBridge | undefined
  initialRows?: readonly MachineRow[]
}) => {
  const [rows, setRows] = useState(initialRows)
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<MachineRow | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const addButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!bridge) return
    let active = true
    let updated = false
    const unsubscribe = bridge.onChange(next => { updated = true; if (active) setRows(next) })
    void bridge.list().then(next => { if (active && !updated) setRows(next) })
      .catch(failure => { if (active) setError(failure instanceof Error ? failure.message : 'Could not read your machines.') })
    return () => { active = false; unsubscribe() }
  }, [bridge])

  const act = async (row: MachineRow, operation: 'open' | 'start' | 'remove') => {
    if (!bridge) return
    setBusy(row.id)
    setError(null)
    try {
      setRows(await bridge[operation](row.id))
      if (operation === 'remove') setRemoving(null)
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'The machine action failed.') }
    finally { setBusy(null) }
  }
  if (!bridge) return <Text as="p" role="prose">Machines are managed in the desktop app.</Text>
  const copyProblem = () => setError('Could not copy the command.')
  return <>
    <Rows>
      <Row title="This Mac" mark={<LocalIcon size={16} />} titleChip={<StateChip state="connected" />} />
      {rows.map(row => <Row key={row.id} title={row.name} titleChip={<StateChip state={row.state} />}
        desc={<>{row.destination}{row.detail && <><br />{row.detail}</>}
          {row.command && <><br /><Command command={row.command} copyProblem={copyProblem} /></>}</>}
        mark={<ServerIcon size={16} />}
        control={<InlineParts>
          {row.state === 'not-running'
            ? <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => void act(row, 'start')}>Start</Button>
            : <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => void act(row, 'open')}>Open</Button>}
          <Button variant="quiet" size="sm" disabled={busy !== null} onClick={() => { setError(null); setRemoving(row) }}>Remove</Button>
        </InlineParts>} />)}
    </Rows>
    <InlineParts><Button variant="outline" size="sm" ref={addButton}
      onClick={() => { setError(null); setAdding(true) }}><PlusIcon size={14} />Add machine</Button></InlineParts>
    {error && !removing && <Banner tone="danger" title={error} />}
    {adding && <AddMachine bridge={bridge} onClose={() => setAdding(false)} done={next => { setRows(next); setAdding(false) }} />}
    {removing && <ConfirmDialog title={`Remove ${removing.name}?`} confirmLabel="Remove" tone="destructive" busy={busy === removing.id}
      finalFocus={addButton} onCancel={() => setRemoving(null)} onConfirm={() => void act(removing, 'remove')}>
      <Text as="p" role="prose">This removes the saved connection from this Mac. Work on the other machine keeps running.</Text>
      {error && <Text as="p" role="prose" aria-live="polite">{error}</Text>}
    </ConfirmDialog>}
  </>
}
