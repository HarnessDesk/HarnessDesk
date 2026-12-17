import { useCallback, useEffect, useRef, useState } from 'react'
import type { SimulatorState } from '@harnessdesk/protocol'
import { ActionError, Banner, Button, Chip, ConfirmDialog, FormStack, InlineParts, NativeSelect, Row, RowAction, Rows, SectionHead, Spinner, Text } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { useStore } from '../state/context'

const runtimeLabel = (runtime: string) => runtime.replace(/^iOS-([\d-]+)$/, (_, version: string) => `iOS ${version.replaceAll('-', '.')}`)

export const defaultSimulatorWords = (chosen: boolean) => chosen
  ? 'HarnessDesk uses this model and iOS version when creating a simulator. Automatic selection uses only simulators it created.'
  : 'HarnessDesk automatically reserves only simulators it created.'

export const SimulatorSettingsSection = () => {
  const store = useStore()
  const [state, setState] = useState<SimulatorState | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [removing, setRemoving] = useState<SimulatorState['devices'][number] | null>(null)
  const running = useRef(false)
  const run = useCallback(async (label: string, action: () => Promise<void>) => {
    if (running.current) return
    running.current = true
    setPending(label)
    setError(null)
    try { await action() }
    catch (cause) { setError(sanitizeText(cause instanceof Error ? cause.message : String(cause))) }
    finally { running.current = false; setPending(null) }
  }, [])
  const refresh = useCallback(() => run('refresh', async () => setState(await store.readSimulator())), [run, store])
  useEffect(() => { void refresh() }, [refresh])

  const devices = state?.devices ?? []
  const defaultDevice = state?.defaultDevice ?? null
  const defaultMissing = defaultDevice !== null && !devices.some(device => device.udid === defaultDevice)
  const busy = pending !== null
  const chooseDefault = (udid: string | null) => void run('default', async () => {
    const saved = await store.setDefaultSimulator(udid)
    setState(previous => previous && { ...previous, defaultDevice: saved })
  })
  const boot = (udid: string) => void run(udid, async () => {
    await store.bootSimulator(udid)
    setState(await store.readSimulator())
  })

  return <FormStack spacing="section">
    <div>
      <SectionHead name="Setup" level="label" />
      {!state && !error && <Rows><Row title="Checking Xcode and the installed runtimes…" control={<Spinner />} aria-busy /></Rows>}
      {!state && error && <Rows><Row title="Setup could not be checked" control={<RowAction onClick={() => void refresh()}>Try again</RowAction>} /></Rows>}
      {state && <Rows><Row title="Xcode and iOS runtimes"
        titleChip={<Chip tone={state.setup.available ? 'success' : 'warning'}>{state.setup.available ? 'Ready' : 'Unavailable'}</Chip>}
        desc={state.setup.available
          ? state.setup.developerDirectory && sanitizeText(state.setup.developerDirectory)
          : sanitizeText(state.setup.message)} control={pending === 'refresh' ? <Spinner /> : <RowAction disabled={busy}
          onClick={() => void refresh()}>Refresh</RowAction>} /></Rows>}
    </div>
    {state && (state.setup.available || defaultDevice) && <div>
      <SectionHead name="Devices" level="label" />
      <Rows>
        <Row title="Default simulator" desc={defaultSimulatorWords(defaultDevice !== null && !defaultMissing)} control={
          <NativeSelect aria-label="Default simulator" value={defaultDevice ?? ''} disabled={busy || (!devices.length && !defaultDevice)}
            onChange={event => chooseDefault(event.target.value || null)}>
            <option value="">No default</option>
            {defaultMissing && <option value={defaultDevice} disabled>Saved device unavailable</option>}
            {devices.map(device => <option key={device.udid} value={device.udid}>{sanitizeText(device.name)} · {sanitizeText(runtimeLabel(device.runtime))}</option>)}
          </NativeSelect>}
        />
      </Rows>
      {state.inventoryError && <ActionError>{sanitizeText(state.inventoryError)}</ActionError>}
      {!devices.length && state.setup.available && !state.inventoryError && <Banner>HarnessDesk creates a simulator when a conversation needs one.</Banner>}
    </div>}
    {devices.length > 0 && <Rows>
      {[...devices].sort((a, b) => Number(b.udid === defaultDevice) - Number(a.udid === defaultDevice)
        || Number(b.state === 'Booted') - Number(a.state === 'Booted')).map(device => (
        <Row key={device.udid} title={sanitizeText(device.name)} desc={sanitizeText(runtimeLabel(device.runtime))}
          titleChip={<InlineParts>
            <Chip tone={device.state === 'Booted' ? 'success' : 'neutral'}>{sanitizeText(device.state)}</Chip>
            {device.held && <Chip tone="neutral">Reserved</Chip>}
          </InlineParts>}
          control={<InlineParts>
            {device.state === 'Shutdown' && <Button variant="outline" size="sm" disabled={busy}
              aria-label={`Boot ${sanitizeText(device.name)}`} onClick={() => boot(device.udid)}>{pending === device.udid ? 'Booting…' : 'Boot'}</Button>}
            {device.managed && !device.held && <Button variant="outline" size="sm" disabled={busy}
              aria-label={`Remove ${sanitizeText(device.name)}`} onClick={() => setRemoving(device)}>Remove</Button>}
          </InlineParts>} />
      ))}
    </Rows>}
    {removing && <ConfirmDialog title={`Remove ${sanitizeText(removing.name)}?`} confirmLabel="Remove simulator"
      cancelLabel="Cancel" tone="destructive" focusCancel busy={busy} onCancel={() => setRemoving(null)}
      onConfirm={() => void run('remove', async () => {
        setRemoving(null)
        await store.removeSimulator(removing.udid)
        setState(await store.readSimulator())
      })}>
      <Text role="prose">This permanently deletes the simulator and all its app data.</Text>
    </ConfirmDialog>}
    {error && <ActionError>{error}</ActionError>}
  </FormStack>
}
