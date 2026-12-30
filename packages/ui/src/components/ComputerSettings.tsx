import { useCallback, useEffect, useState } from 'react'
import type { ComputerSettings, ComputerState } from '@harnessdesk/protocol'
import { ActionError, Banner, Button, Chip, FormStack, InlineParts, Input, Note, Row, RowAction, Rows, Section, SectionHead, Switch } from '../design'
import { useStore } from '../state/context'
import { ACCESSIBILITY_ELSEWHERE } from '../lib/mac-permissions'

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
    <Rows><Row title="Enable computer use"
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
        return <Row key={permission} title={name} desc={permission === 'accessibility' && state && !state.permissions.accessibility ? ACCESSIBILITY_ELSEWHERE : undefined} titleChip={<Chip tone="neutral">{state ? state.permissions[permission] ? 'Granted' : 'Not granted' : 'Unknown'}</Chip>}
          control={<Button variant="outline" disabled={busy || !state?.available} onClick={() => void run(() => store.openComputerPermissionSettings(permission))}>Open {name} settings</Button>} />
      })}
        <Row title="Permission status" control={<RowAction disabled={busy} onClick={() => void refresh()}>Refresh</RowAction>} />
      </Rows>
    </div>
    <Section title="Access tiers"><Rows>
      <Row title="Web browsers" titleChip={<Chip tone="neutral">View only</Chip>} desc="Agents use the browser tools to operate web pages." />
      <Row title="Terminals, editors and script runners" titleChip={<Chip tone="neutral">Click only</Chip>} desc="Left clicks and scrolling only. Menu commands, dragging, typing, keys and modifier clicks are refused." />
      <Row title="Other apps" titleChip={<Chip tone="neutral">Full</Chip>} desc="Each app needs approval for this conversation unless you have saved a rule below." />
    </Rows><Note measure="container">Saved rules cannot grant access to HarnessDesk, security settings, Keychain Access or known password managers.</Note></Section>
    {(['alwaysAllow', 'alwaysDeny'] as const).map(kind => {
      const allowing = kind === 'alwaysAllow', label = allowing ? 'Always allow' : 'Always deny'
      const value = allowing ? allow : deny, onChange = allowing ? setAllow : setDeny
      return <Section key={kind} title={label}>
        <Rows>{state?.settings[kind].map(app => <Row key={app} kind="record" title={app}
          control={<RowAction aria-label={`Remove ${app} from ${label.toLowerCase()}`} disabled={busy}
            onClick={() => void run(() => save({ ...state.settings, [kind]: state.settings[kind].filter(id => id !== app) }))}>Remove</RowAction>} />)}
          <Row title="Add an app" desc="Enter its exact bundle ID." control={
            <form aria-label={`Add to ${label.toLowerCase()}`} onSubmit={event => {
              event.preventDefault()
              if (!busy) list(kind, value)
            }}>
              <InlineParts>
                <Input measure="name" aria-label={`${label} app bundle ID`} placeholder="com.example.App" value={value}
                  disabled={busy || !state} onChange={event => onChange(event.target.value)} />
                <RowAction type="submit" aria-label={`Add to ${label.toLowerCase()}`} disabled={busy || !state || !value.trim()}>Add</RowAction>
              </InlineParts>
            </form>
          } />
        </Rows>
      </Section>
    })}
    {error && <ActionError>{error}{!state && <Button variant="outline" disabled={busy} onClick={() => void refresh()}>Try again</Button>}</ActionError>}
  </FormStack>
}
