import { useCallback, useEffect, useState } from 'react'
import type { ComputerSettings, ComputerState } from '@harnessdesk/protocol'
import { ActionError, Banner, Button, Chip, Field, FormStack, Input, Note, Row, Rows, SectionHead, Switch } from '../design'
import { useStore } from '../state/context'

/** Native app access belongs to this desk, independently of any runtime. */
export const ComputerSettingsSection = () => {
  const store = useStore()
  const [state, setState] = useState<ComputerState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [allow, setAllow] = useState(''), [deny, setDeny] = useState('')
  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true); setError(null)
    try { await action() } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])
  const refresh = useCallback(() => run(async () => { setState(await store.readComputer()) }), [run, store])
  useEffect(() => { void refresh() }, [refresh])
  const save = async (settings: ComputerSettings) => { setState(await store.configureComputer(settings)) }
  const list = (kind: 'alwaysAllow' | 'alwaysDeny', value: string) => {
    if (!state) return
    const app = value.trim()
    if (!app) return
    // Bundle ids match without case: one spelling per list, and the other list loses it.
    const same = (id: string) => id.toLowerCase() === app.toLowerCase()
    const other = kind === 'alwaysAllow' ? 'alwaysDeny' : 'alwaysAllow'
    void run(async () => {
      await save({ ...state.settings, [kind]: state.settings[kind].some(same) ? state.settings[kind] : [...state.settings[kind], app],
        [other]: state.settings[other].filter(id => !same(id)) })
      if (kind === 'alwaysAllow') setAllow(''); else setDeny('')
    })
  }
  return <FormStack spacing="section">
    <Rows><Row title="Enable computer use" titleChip={<Chip tone="neutral">{state?.settings.enabled ? 'On' : 'Off'}</Chip>}
      desc="Let agents see and operate apps on this Mac. Press Esc to stop while an agent holds control."
      control={<Switch aria-label="Enable computer use" checked={state?.settings.enabled ?? false} disabled={busy || !state || (!state.settings.enabled && !state.available)}
        onCheckedChange={enabled => { if (state) void run(() => save({ ...state.settings, enabled })) }} />} /></Rows>
    {!state && !error && <Banner>Loading computer use settings…</Banner>}
    {state && !state.available && <Banner tone="warning">{state.reason ?? 'Computer use needs the native helper on macOS.'}</Banner>}
    <div>
      <SectionHead name="macOS permissions" level="label" action={<Button variant="outline" size="sm" disabled={busy || !state?.available}
        onClick={() => void run(async () => { setState(await store.requestComputerPermissions()) })}>Request permissions</Button>} />
      <Rows>{(['accessibility', 'screenRecording'] as const).map(permission => {
        const name = permission === 'accessibility' ? 'Accessibility' : 'Screen Recording'
        return <Row key={permission} title={name} titleChip={<Chip tone="neutral">{state ? state.permissions[permission] ? 'Granted' : 'Not granted' : 'Unknown'}</Chip>}
          control={<Button variant="outline" disabled={busy || !state?.available} onClick={() => void run(() => store.openComputerPermissionSettings(permission))}>Open {name} settings</Button>} />
      })}</Rows>
      <Button variant="quiet" disabled={busy} onClick={() => void refresh()}>Refresh permission status</Button>
    </div>
    <div><SectionHead name="Access tiers" level="label" /><Rows>
      <Row title="Web browsers" titleChip={<Chip tone="neutral">View only</Chip>} desc="Agents use the browser tools to operate web pages." />
      <Row title="Terminals, editors and script runners" titleChip={<Chip tone="neutral">Click only</Chip>} desc="Left clicks and scrolling only. Menu commands, dragging, typing, keys and modifier clicks are refused." />
      <Row title="Other apps" titleChip={<Chip tone="neutral">Full</Chip>} desc="Each app needs approval for this conversation unless you have saved a rule below." />
    </Rows><Note>HarnessDesk, security settings, Keychain Access and known password managers are never allowed. Saved rules cannot override these restrictions.</Note></div>
    {(['alwaysAllow', 'alwaysDeny'] as const).map(kind => {
      const allowing = kind === 'alwaysAllow', label = allowing ? 'Always allow' : 'Always deny'
      const value = allowing ? allow : deny, onChange = allowing ? setAllow : setDeny
      return <div key={kind}><SectionHead name={label} level="label" />
        <Rows>{state?.settings[kind].map(app => <Row key={app} kind="record" title={app}
          control={<Button variant="quiet" aria-label={`Remove ${app} from ${allowing ? 'always allow' : 'always deny'}`} disabled={busy}
            onClick={() => void run(() => save({ ...state.settings, [kind]: state.settings[kind].filter(id => id !== app) }))}>Remove</Button>} />)}</Rows>
        {state?.settings[kind].length === 0 && <Note>No saved apps.</Note>}
        <Field label={`${label} app bundle id`} hint="Use an exact bundle id, such as com.apple.TextEdit.">{control => <Input {...control} value={value} disabled={busy || !state}
          onChange={event => onChange(event.target.value)} />}</Field>
        <Button variant="outline" disabled={busy || !state || !value.trim()} onClick={() => list(kind, value)}>Add to {label.toLowerCase()}</Button>
      </div>
    })}
    {error && <ActionError>{error}{!state && <Button variant="outline" disabled={busy} onClick={() => void refresh()}>Try again</Button>}</ActionError>}
  </FormStack>
}
