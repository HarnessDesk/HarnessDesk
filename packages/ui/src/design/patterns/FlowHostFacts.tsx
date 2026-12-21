import type { ReactNode } from 'react'
import { hostOutcomeWords } from '@harnessdesk/client/views'
import type { FlowConsentFact, FlowPreview, FlowStepOutput, PendingConsentAnswer, PendingConsentView } from '@harnessdesk/protocol'
import { PluginIcon, ShieldIcon } from '../../components/Icons'
import { ROLE_KIND_WORDS } from '../../lib/shapes'
import { escapeControls } from '../../lib/escape-controls'
import { Button } from '../ui/button'
import { Chip, Text } from './Settings'

const visible = (value: string) => escapeControls(value, { keepLayout: false })
const Json = ({ value }: { value: unknown }) => <pre className="whitespace-pre-wrap break-all">{escapeControls(JSON.stringify(value, null, 2), { keepLayout: true })}</pre>

/** The host-owned part of a Task, including the job or decision and its result. */
export const FlowHostFacts = ({ children }: { children: ReactNode }) =>
  <div className="grid min-w-0 gap-2 whitespace-normal">{children}</div>

/** What the host will run and how the project's consent policy will apply. */
export const FlowHostPreview = ({ preview }: { preview?: FlowPreview | null }) => {
  if (!preview?.hostSteps?.length) return null
  const policy = preview.compiled.document.flow
  const roles = new Map(policy.roles.map(role => [role.id, role]))
  const ordered = new Set<string>([policy.seed.role])
  for (const id of ordered) for (const rule of policy.rules) if (rule.on === id) ordered.add(rule.then.role)
  return <ol className="grid min-w-0 gap-3">
    {[...ordered].map(id => {
      const role = roles.get(id)
      if (!role) return null
      const step = preview.hostSteps?.find(item => item.role === role.id)
      if (!step) return <li key={role.id}>{visible(role.id)} · {ROLE_KIND_WORDS[role.kind]}</li>
      const Mark = step.kind === 'job' ? PluginIcon : ShieldIcon
      return <li key={role.id} className="grid min-w-0 gap-1 wrap-anywhere">
        <Text><Mark size={16} /> {visible(step.role)} · {step.kind === 'job' ? 'Job' : 'Consent'} · {visible(step.plugin)} {step.version && visible(step.version)}</Text>
        {!step.available && <Chip tone="warning">Unavailable</Chip>}
        <Text>{visible(step.description)}{step.target && ' → ' + visible(step.target)}</Text>
        <Json value={step.input} />
        {step.unresolved.length > 0 && <Text>Resolved at run time · {step.unresolved.map(visible).join(', ')}</Text>}
        {step.kind === 'consent' && step.available && <Text>
          {step.mode === 'off' ? 'Off · This Run stops before the job.'
            : step.mode === 'observe' ? 'Observe · This Run stops before the job.'
              : step.mode === 'act' ? step.standingAt !== undefined
                ? `Runs without asking. Standing answer from ${new Date(step.standingAt).toLocaleDateString()}.`
                : 'Runs without asking. Act is enabled for this project.'
                : 'Will ask before running the job. No answer stops the Run.'}
        </Text>}
        <Text role="meta">Time limit · {step.timeout} seconds</Text>
      </li>
    })}
  </ol>
}

/** The recorded action and its target, with decisions offered only on a live question. */
export const FlowConsentFacts = ({ fact, pending, answer, busy }: {
  fact: FlowConsentFact
  pending?: PendingConsentView
  answer?: (input: PendingConsentAnswer) => void
  busy?: boolean
}) => {
  const send = (choice: 'allow' | 'refuse', standing = false) => {
    if (pending && answer && !busy) answer({ id: pending.id, expectedRevision: pending.revision, answer: choice, ...(standing ? { fromNowOn: true } : {}) })
  }
  return <div className="grid min-w-0 gap-2 wrap-anywhere">
    <Text><ShieldIcon size={16} /> {visible(fact.sentence)}</Text>
    <Text>{[fact.plugin, fact.action, fact.target, fact.job].map(visible).join(' · ')}</Text>
    {fact.details.map(detail => <Text key={detail.key}>{visible(detail.label)} · {visible(detail.full ?? detail.value)}</Text>)}
    <Json value={fact.input} />
    <Text>{fact.undoable ? 'Can be undone' : 'Cannot be undone'} · Deadline {new Date(fact.deadlineAt).toLocaleString()}</Text>
    {pending && <Text>No answer stops this run.</Text>}
    {pending && answer && <div className="flex flex-wrap gap-2">
      <Button disabled={busy} onClick={() => send('allow')}>Allow once</Button>
      <Button variant="outline" disabled={busy} onClick={() => send('refuse')}>Refuse</Button>
      {pending.fromNowOn && <Button variant="outline" disabled={busy} onClick={() => send('allow', true)}>From now on</Button>}
    </div>}
  </div>
}

/** The recorded outcome with result data and artifact availability. */
export const FlowOutputFacts = ({ output }: { output: FlowStepOutput }) => <div className="grid min-w-0 gap-1 wrap-anywhere">
  <Text>{hostOutcomeWords(output)}{output.outcome === 'observed' && ' · No action taken'}{output.fromNowOn === true ? ' · From now on' : output.fromNowOn === false ? ' · Allowed once' : ''}</Text>
  {output.reason && <Text>{visible(output.reason)}</Text>}
  {output.result !== undefined && <Json value={output.result} />}
  {output.artifacts.filter(ref => !output.artifactFacts?.some(item => item.reference === ref)).map(ref =>
    <Text key={ref}>{visible(ref)} · Availability unknown</Text>)}
  {output.artifactFacts?.map(item => <Text key={item.reference}>{visible(item.name)} · {item.kind} · {item.size} bytes · {item.sha256} · {visible(item.reference)}{item.available === false ? ' · Unavailable' : item.available ? ' · Available' : ' · Availability unknown'}</Text>)}
</div>
