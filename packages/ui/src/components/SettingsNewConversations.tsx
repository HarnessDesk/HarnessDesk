import { useEffect, useState } from 'react'
import { runtimeId, type ConfigOption, type OptionValue, type RuntimeId } from '@harnessdesk/protocol'
import { Banner, PageOptions, Row, Rows, RowValue, Section } from '../design'
import { useSnapshot, useStore } from '../state/context'
import { defaultRuntimeOf } from '../state/snapshot'
import { explainedBySignIn } from '../lib/sign-in-refusal'

const RECOMMENDED = '\u0000recommended'

/** General and the composer use the same per-runtime picks. */
export default function SettingsNewConversations() {
  const store = useStore()
  const snapshot = useSnapshot()
  // The saved default for new sessions, not the agent in use: neither a
  // draft's own pick (#2421) nor a hand-off, which moves one conversation to
  // another agent, changes what this row says.
  const runtime = defaultRuntimeOf(snapshot)
  const [read, setRead] = useState<{ runtime: RuntimeId; options: readonly ConfigOption[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const options = read?.runtime === runtime ? read?.options ?? [] : []
  const loading = runtime !== null && read?.runtime !== runtime
  useEffect(() => {
    let current = true
    setError(null)
    if (runtime) void Promise.resolve(store.newSessionDefaultsFor(runtime)).then(answer => {
      if (current) setRead({ runtime, options: answer ?? [] })
    }).catch(async error => {
      if (!current) return
      const choices = await store.newSessionDefaultChoicesFor(runtime).catch(() => [])
      if (!current) return
      setRead({ runtime, options: choices })
      setError(error instanceof Error ? error.message : 'The runtime could not read its new-conversation defaults. Try again.')
    })
    return () => { current = false }
  }, [store, runtime])
  const permission = options.find(option => option.category === '_permissions')
    ?? options.find(option => option.category === 'mode' && option.recommendedValue !== undefined)
  const model = options.find(option => option.category === 'model')
  const effort = options.find(option => option.category === 'thought_level')
  // The default agent's saved picks, which are the draft's only while the draft runs that agent (#2421): after a
  // hand-off the open draft (`draftValues`) belongs to another agent.
  const saved = !runtime || runtime === snapshot.activeRuntime ? snapshot.draftValues : store.savedNewSessionDefaults?.(runtime) ?? {}
  const control = (option: ConfigOption, label: string) => <PageOptions choices={[{
    id: option.id, label, mode: 'menu', width: 'settings',
    value: Object.hasOwn(saved, option.id) ? String(saved[option.id]) : RECOMMENDED,
    items: [
      { value: RECOMMENDED, label: 'Recommended', title: option.type === 'select'
        ? option.choices.find(choice => choice.value === option.recommendedValue)?.label : undefined },
      ...(option.type === 'select' ? option.choices.map(choice => ({ ...choice, title: choice.description, disabled: option.disabled ?? choice.disabled }))
        : [{ value: 'false', label: 'Ask before acting' }, { value: 'true', label: 'Approve automatically' }]),
    ],
    change: value => {
      if (!runtime) return
      const next = value === RECOMMENDED ? store.clearNewSessionDefault(runtime, option.id)
        : store.setNewSessionDefault(runtime, option.id, option.type === 'boolean' ? value === 'true' : value as OptionValue)
      void next.then(async answer => {
        if (defaultRuntimeOf(store.getSnapshot()) !== runtime) return
        setRead({ runtime, options: answer })
        // A refused recommendation stays visible until an explicit pick
        // makes the complete set of start values acceptable.
        if (error) await store.newSessionDefaultsFor(runtime)
        if (defaultRuntimeOf(store.getSnapshot()) === runtime) setError(null)
      }).catch(failure => {
        if (defaultRuntimeOf(store.getSnapshot()) === runtime) setError(failure instanceof Error
          ? failure.message : 'The runtime could not read its new-conversation defaults. Try again.')
      })
    },
  }]} />
  // A signed-out default's refusal is what its banner already says (#1775).
  const shown = error !== null && runtime && explainedBySignIn(error, snapshot.accountsByRuntime[runtime]) ? null : error
  const defaults = [
    { label: 'Permission level', option: permission },
    // Not "Default": that word is what the agent starts with by itself (`lib/agent-default`), and these are the person's picks.
    { label: 'Model', option: model },
    { label: 'Reasoning effort', option: effort },
  ]
  return <Section title="New conversations">
    {shown && <Banner tone="warning">{shown}</Banner>}
    <span className="sr-only" role="status">{loading ? 'Loading…' : ''}</span>
    <Rows>
      <Row title="Default runtime" control={snapshot.runtimes.length === 0 ? <RowValue>No runtime added</RowValue> : <PageOptions choices={[{
        id: 'runtime', label: 'Default runtime', mode: 'menu', width: 'settings', value: runtime ?? '',
        items: snapshot.runtimes.map(info => ({ value: info.id, label: info.presentation.name })),
        change: value => { void store.chooseDefaultRuntime(runtimeId(value)) },
      }]} />} />
      {defaults.map(({ label, option }, index) => option || loading ? (
        <Row key={label} title={label} control={option ? control(option, label) : (
          <PageOptions choices={[{ id: label, label, mode: 'menu', width: 'settings', disabled: true,
            value: index === 0 ? 'Loading…' : '—', items: [], change: () => {} }]} />
        )} />
      ) : null)}
    </Rows>
  </Section>
}
