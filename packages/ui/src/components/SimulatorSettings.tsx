import { useCallback, useEffect, useRef, useState } from 'react'
import type { SimulatorState } from '@harnessdesk/protocol'
import { ActionError, Banner, Button, Chip, FormStack, NativeSelect, Row, Rows, SectionHead } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { useStore } from '../state/context'

const runtimeLabel = (runtime: string) => runtime.replace(/^iOS-([\d-]+)$/, (_, version: string) => `iOS ${version.replaceAll('-', '.')}`)

/**
 * What happens to a request that names no device, as the host decides it
 * (`IosEngine.booted`): the default when one is chosen; without one, the
 * booted simulator if exactly one is, and otherwise the request is refused
 * until it names a device. The count varies, so the line says it.
 */
export const defaultSimulatorWords = (chosen: boolean, booted: number): string => {
  const lead = 'Used when an agent leaves the device unspecified.'
  if (chosen) return lead
  if (booted > 1) return `${lead} With no default and ${booted} simulators booted, such a request is refused until it names one.`
  return `${lead} With no default, the one booted simulator is used; with none or several booted, the request is refused until it names one.`
}

export const SimulatorSettingsSection = () => {
  const store = useStore()
  const [state, setState] = useState<SimulatorState | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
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
  const booted = devices.filter(device => device.state === 'Booted').length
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
      <SectionHead name="Setup" level="label" action={<Button variant="outline" size="sm" disabled={busy}
        onClick={() => void refresh()}>{pending === 'refresh' ? 'Checking…' : 'Refresh'}</Button>} />
      {!state && !error && <Banner>Checking Xcode and the installed runtimes…</Banner>}
      {state && <Rows><Row title="Xcode and iOS runtimes"
        titleChip={<Chip tone={state.setup.available ? 'success' : 'warning'}>{state.setup.available ? 'Ready' : 'Unavailable'}</Chip>}
        desc={state.setup.available
          ? state.setup.developerDirectory && sanitizeText(state.setup.developerDirectory)
          : sanitizeText(state.setup.message)} /></Rows>}
    </div>
    {state && (state.setup.available || defaultDevice) && <div>
      <SectionHead name="Devices" level="label" />
      <Rows>
        <Row title="Default simulator" desc={defaultSimulatorWords(defaultDevice !== null, booted)} control={
          <NativeSelect aria-label="Default simulator" value={defaultDevice ?? ''} disabled={busy || (!devices.length && !defaultDevice)}
            onChange={event => chooseDefault(event.target.value || null)}>
            <option value="">No default</option>
            {defaultMissing && <option value={defaultDevice} disabled>Saved device unavailable</option>}
            {devices.map(device => <option key={device.udid} value={device.udid}>{sanitizeText(device.name)} · {sanitizeText(runtimeLabel(device.runtime))}</option>)}
          </NativeSelect>}
        />
      </Rows>
      {state.inventoryError && <ActionError>{sanitizeText(state.inventoryError)}</ActionError>}
      {!devices.length && state.setup.available && !state.inventoryError && <Banner>Create an iOS simulator in Xcode › Window › Devices and Simulators, then refresh.</Banner>}
    </div>}
    {devices.length > 0 && <Rows>
      {[...devices].sort((a, b) => Number(b.udid === defaultDevice) - Number(a.udid === defaultDevice)
        || Number(b.state === 'Booted') - Number(a.state === 'Booted')).map(device => (
        <Row key={device.udid} title={sanitizeText(device.name)} desc={sanitizeText(runtimeLabel(device.runtime))}
          titleChip={<Chip tone={device.state === 'Booted' ? 'success' : 'neutral'}>{sanitizeText(device.state)}</Chip>}
          control={device.state === 'Shutdown' ? <Button variant="outline" size="sm" disabled={busy}
            aria-label={`Boot ${sanitizeText(device.name)}`} onClick={() => boot(device.udid)}>{pending === device.udid ? 'Booting…' : 'Boot'}</Button> : undefined} />
      ))}
    </Rows>}
    {error && <ActionError>{error}</ActionError>}
  </FormStack>
}
