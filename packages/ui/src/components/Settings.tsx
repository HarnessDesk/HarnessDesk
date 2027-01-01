import { ComputerSettingsSection } from './ComputerSettings'
import { SimulatorSettingsSection } from './SimulatorSettings'
import { RuntimeSkillPage } from './RuntimeSkills'
import { openCustomizeSkills } from '../state/library-views'
import { GitWriteSettings } from './GitRecord'
import { LeadSettingsSection } from './LeadSettings'
import { MachinesSettings } from './MachinesSettings'
import { PhoneSettingsSection } from './PhoneSettings'
import SettingsChatNames from './SettingsChatNames'
import SettingsChatsFolder from './SettingsChatsFolder'
import { projectWorkspaces } from '../lib/chats'
import SettingsNewConversations from './SettingsNewConversations'
import { Toolbar } from '../design'
import type { SettingsRoute, SettingsSection } from '../state/destinations'
import { DestinationBar, useDestinationPage, useDestinationActive } from '../panels/destination-page'
import { Page, PageExplanation, PageControls, PageOptions, RowAction } from '../design'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  sendBackupImport,
  type ConfigOption,
  type RuntimeId,
  type Worktree,
  type WorkspaceEntry,
} from '@harnessdesk/protocol'

import { withCount } from '../lib/with-count'
import { worktreeRowNames } from '../lib/session-branches'
import { desktop, hasInlineBrowser, openExternal } from '../lib/desktop'
import { useRuntime, useSnapshot, useStore } from '../state/context'


import {
  BranchIcon,
  FolderIcon,
  HookIcon,
  KeyIcon,
  RetryIcon,
  PlusIcon,
  PresetIcon,
  RouteIcon,
  ShieldIcon,

} from './Icons'

import { brandForRuntime } from '../lib/brands'
import { ModelMark, RuntimeMark } from './RuntimeBrandIcons'

import { accountKey, agentGroups } from '../lib/accounts'
import { exportedSentence, restoredSentence } from '../lib/backup-words'

import { summarise } from '../lib/options'
import { presetsFor, snapshotValues, type AgentPreset } from '../state/presets'
import { HistorySection } from './History'
import { ArchiveSection } from './Archive'
import { StorageSection } from './Storage'
import { LibrarySection } from './Library'
import { RuntimesSection, type RuntimeSettingsView } from './SettingsAgents'

import { ExtensionsSection } from './Extensions'
import { CeilingsSection } from './SettingsCeilings'
import { QuestionWaitSection } from './SettingsQuestionWait'
import { CarryOnSection } from './SettingsCarryOn'
import { JobWakeSection } from './SettingsJobWake'
import { AssistantsSection } from './Assistants'
import { ClientAnswersSection } from './SettingsClientAnswers'
import { SavedSignIns } from './SettingsSignIns'
import { BrowserSitesSection } from './SettingsBrowserSites'
import { RemoveWorktree } from './RemoveWorktree'
import {
  Dot,
  LeftColumnGroup,
  LeftColumnRow,
  type LeftColumnTrail,
  Button,
  Chip,
  CodeText,
  Field,
  FormStack,
  Input,

  FileButton,
  Note,
  SettingsRowMenu,
  Row,
  RowButton,
  RowChoice,
  RowValue,
  Rows,
  Section,
  SectionHead,
  NativeSelect,

  Switch,
  Text,
} from '../design'
import { Dialog, ConfirmDialog, EmptyState, MiddleTruncate } from '../design'
import { FORGET_HINT, isProjectInUse, useForgetProject } from './ForgetProject'
import type { PolicyRule, RouteInfo, StoredCredential } from '../state/store'
import { HarnessDeskAccountSection } from './HarnessDeskAccount'
import { GeneralSection, AppearanceSection, NotificationsSection, ShortcutsSection } from './SettingsYou'
import { shortPath } from '../lib/paths'
import { folderName } from '../lib/projects'
import { WORKTREES_FOCUS } from '../lib/worktree-words'
import { agentDefault, defaultsFolder, startKey } from '../lib/agent-default'
import { useAskAgentStart } from '../lib/use-agent-start'
import { NewSessionDefaults } from './SettingsAgents'
import { ProjectPage } from './ProjectPage'
import { useFolderWhereabouts } from './useFolderWhereabouts'
import { absentFolder, absentFolderChip } from '../lib/folder-whereabouts'
import { LaneSettings } from './LaneSettings'
import { filterSettingsGroups, settingsGroups } from './settings-navigation'
import type { Section as SettingsDoor } from '../app/settings-destination'

/**
 * Settings.
 *
 * Read-mostly by design where the runtime is authoritative — Codex owns account,
 * MCP, and skills configuration, and duplicating those controls would create two
 * places that can disagree. What HarnessDesk owns outright is plugins, so that
 * section is fully interactive.
 */

export { resolveSection } from '../app/settings-destination'
export type Section = SettingsDoor

/**
 * A custom endpoint: this agent's conversations run against another
 * provider or proxy. The key goes to the keychain and comes back out as a
 * local gateway the agent is pointed at; the route stores only the reference.
 */
const AddRouteDialog = ({ onClose }: { onClose: () => void }) => {
  const store = useStore()
  const runtime = useRuntime()
  const [name, setName] = useState('')
  const [endpoint, setEndpoint] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const wireProtocol = runtime.supportedWireProtocols?.[0] ?? 'responses'
  const ready = name.trim() !== '' && endpoint.trim() !== '' && apiKey.trim() !== ''

  const save = async (): Promise<void> => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      const ref = await store.storeCredential(`${name.trim()} key`, apiKey.trim())
      if (!ref) {
        setError('The key could not be stored in the keychain.')
        return
      }
      await store.saveRoute({
        name: name.trim(),
        endpoint: endpoint.trim(),
        wireProtocol,
        credentialRef: ref,
        ...(model.trim() ? { model: model.trim() } : {}),
      })
      onClose()
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Add a custom endpoint"
      icon={<RouteIcon size={15} />}
      onClose={onClose}
      footer={
        <>
          <Button variant="default" disabled={busy || !ready} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Add endpoint'}
          </Button>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
        </>
      }
    >
      <FormStack>
        <Field label="Name" hint="How the composer lists it.">
          {(control) => (
            <Input
              {...control}
              value={name}
              placeholder="Claude via proxy"
              autoFocus
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label="Endpoint">
          {(control) => (
            <Input
              {...control}
              value={endpoint}
              placeholder="https://proxy.example.com/v1"
              onChange={(event) => setEndpoint(event.target.value)}
            />
          )}
        </Field>
        <Field label="Model" hint="Optional. The model name that endpoint expects.">
          {(control) => <Input {...control} value={model} onChange={(event) => setModel(event.target.value)} />}
        </Field>
        <Field label="API key" hint="Kept in the keychain, never written to a file.">
          {(control) => (
            <Input
              {...control}
              type="password"
              value={apiKey}
              autoComplete="off"
              onChange={(event) => setApiKey(event.target.value)}
            />
          )}
        </Field>
      </FormStack>
      {error ? (
        <Note key="error" tone="bad">{error}</Note>
      ) : (
        <Note key="note">
          Web search, subagents and reasoning display need the runtime’s own models. A custom
          endpoint runs plain conversations.
        </Note>
      )}
    </Dialog>
  )
}

/** The endpoints, as a section of the Models page. */
const RoutesRows = () => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const snapshot = useSnapshot()
  const runtime = useRuntime()
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<RouteInfo | null>(null)
  useEffect(() => { if (!destinationActive) { setAdding(false); setRemoving(null) } }, [destinationActive])

  return (
    <>
      <SectionHead level="label"
        name={withCount('Custom endpoints', snapshot.routes.length)}
        action={
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <PlusIcon size={13} />
            Add endpoint
          </Button>
        }
      />
      <Rows>
        {snapshot.routes.length === 0 && (
          <EmptyState variant="row" title="No custom endpoints" description="Run conversations through a proxy, a gateway or another provider." />
        )}
        {snapshot.routes.map((route) => (
          <Row
            key={route.id}
            kind="record"

            mark={<RouteIcon size={15} />}
            unavailable={route.usable === false}
            title={<span data-slot="endpoint-name">{route.name}</span>}
            titleChip={route.usable === false ? <Chip tone="neutral" size="sm">Not available</Chip> : undefined}
            desc={<>
              {route.endpoint}{route.model ? ` · ${route.model}` : ''}
              {route.usable === false && route.reason && (
                <Text as="p" role="muted" ink="muted">
                  Not available with {runtime.presentation.name}: {route.reason}{/[.!?]$/.test(route.reason) ? '' : '.'}
                </Text>
              )}
            </>}
            control={
              <SettingsRowMenu name={route.name} onRemove={() => setRemoving(route)} />
            }
          />
        ))}
      </Rows>
      {destinationActive && adding && <AddRouteDialog onClose={() => setAdding(false)} />}
      {destinationActive && removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          confirmLabel="Remove endpoint"
          tone="destructive"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            void store.deleteRoute(removing.id)
            setRemoving(null)
          }}
        >
          New sessions will no longer offer it. A conversation already running on it keeps going.
        </ConfirmDialog>
      )}
    </>
  )
}

/**
 * The secrets themselves, under the endpoints that refer to them.
 *
 * A credential is stored by one flow and released by another: adding an
 * endpoint puts a key in the keychain, and removing that endpoint takes the
 * key with it — but only while the two stayed married. A save that failed
 * after the key was stored, or an endpoint removed while a second one still
 * named the same key, leaves a secret on this machine that nothing on screen
 * mentions and nothing can remove. `credentials/delete` existed on the wire
 * the whole time with nothing to press.
 *
 * Drawn only when there is something to draw. An empty "Stored keys" heading
 * under an empty endpoint list is a permanent reminder of a state that is
 * fine.
 *
 * **Route keys only, and the rule is "the endpoint's own".** The same store
 * holds every agent's sign-in key and every gateway account's, and review
 * caught this section listing each in turn — an active
 * `agent:codex:OPENAI_API_KEY` drew as "No endpoint uses it", because no
 * endpoint ever does, and then so did a gateway account's key. Both have
 * doors of their own that do more than delete: the agent's page reloads the
 * runtime's secrets, and an account's key goes with the account. Asking "is
 * it an agent's" got the second class wrong, so the host says what *wrote*
 * each key and this lists the endpoints' own. A key whose writer this section
 * cannot name is not drawn here at all: listing whatever nobody else claimed
 * is what made a new kind of writer read as an endpoint's leftover (round 3
 * of #244).
 */
const KeysRows = () => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const snapshot = useSnapshot()
  const [keys, setKeys] = useState<readonly StoredCredential[] | null>(null)
  const [removing, setRemoving] = useState<StoredCredential | null>(null)

  const reload = useCallback(() => {
    let live = true
    void store.listCredentials().then((list) => {
      if (live) setKeys(list)
    })
    return () => {
      live = false
    }
  }, [store])

  // Re-read when the endpoints change: adding one stores a key and removing
  // one may drop it, and both happen on the section directly above this.
  useEffect(() => { if (destinationActive) reload() }, [destinationActive, reload, snapshot.routes])

  /* The endpoints' own keys, which the host marks as such. An agent's key and
     a gateway account's are different things with different verbs, each with
     a surface of its own, and a key nothing here can name is nobody's to
     remove: this used to list whatever nobody else claimed, and a new kind of
     writer then read as an endpoint's leftover. */
  const routeKeys = useMemo(
    () => (keys ?? []).filter((key) => key.owner?.kind === 'endpoint'),
    [keys],
  )

  /* Which endpoint each key is for. A key is named by whoever refers to it,
     and the ones nobody refers to are exactly the leak this section exists
     to show — so an empty answer here is a fact worth printing, not a gap. */
  const usedBy = useMemo(() => {
    const by = new Map<string, string[]>()
    for (const route of snapshot.routes) {
      by.set(route.credentialRef, [...(by.get(route.credentialRef) ?? []), route.name])
    }
    return by
  }, [snapshot.routes])
  useEffect(() => { if (!destinationActive) { setRemoving(null) } }, [destinationActive])

  if (keys === null || routeKeys.length === 0) return null

  return (
    <>
      <SectionHead level="label" name={withCount('Stored keys', routeKeys.length)} />
      <Rows>
        {routeKeys.map((key) => {
          const owners = usedBy.get(key.ref) ?? []
          return (
            <Row
              key={key.ref}
              kind="record"
              mark={<KeyIcon size={15} />}
              title={key.name}
              desc={
                owners.length > 0
                  ? `Used by ${owners.join(', ')} · stored ${storedOn(key.createdAt)}`
                  : `No endpoint uses it · stored ${storedOn(key.createdAt)}`
              }
              control={
                <SettingsRowMenu name={key.name} onRemove={() => setRemoving(key)} />
              }
            />
          )
        })}
      </Rows>
      {destinationActive && removing && (
        <ConfirmDialog
          title={`Forget ${removing.name}?`}
          confirmLabel="Forget key"
          tone="destructive"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const ref = removing.ref
            setRemoving(null)
            void store.deleteCredential(ref).then((gone) => {
              if (gone) setKeys((was) => (was ?? []).filter((one) => one.ref !== ref))
            })
          }}
        >
          {/* The consequence, and it differs: an unused key is housekeeping, a
              key an endpoint still names is that endpoint breaking. */}
          {(usedBy.get(removing.ref) ?? []).length > 0
            ? `${(usedBy.get(removing.ref) ?? []).join(' and ')} will stop working until given a new key. The value cannot be recovered.`
            : 'The value is removed from the keychain and cannot be recovered.'}
        </ConfirmDialog>
      )}
    </>
  )
}

/** The day a key was stored — a date, never a time: nothing here turns on the hour. */
const storedOn = (at: number): string =>
  new Date(at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

/** What a rule applies to, as the words a person would use. */
const RULE_KINDS = [
  { value: '', label: 'Any request' },
  { value: 'command', label: 'Commands' },
  { value: 'fileChange', label: 'File changes' },
  { value: 'permission', label: 'Access requests' },
] as const

const kindWords = (type: string | undefined): string =>
  type === 'command'
    ? 'commands'
    : type === 'fileChange'
      ? 'file changes'
      : type === 'permission'
        ? 'access requests'
        : 'any request'

/**
 * A rule, written in a dialog rather than an always-open form. The pattern
 * is checked here: the host treats one that will not compile as matching
 * nothing, so a "Deny rm -rf" saved with a stray bracket would sit in the
 * list looking like protection and never fire.
 */
const AddRuleDialog = ({
  onAdd,
  onClose,
}: {
  onAdd: (rule: PolicyRule) => Promise<void>
  onClose: () => void
}) => {
  const [name, setName] = useState('')
  const [type, setType] = useState<(typeof RULE_KINDS)[number]['value']>('')
  const [pattern, setPattern] = useState('')
  const [action, setAction] = useState<'approve' | 'deny'>('deny')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const patternError = ((): string | null => {
    const raw = pattern.trim()
    if (!raw) return null
    try {
      new RegExp(raw)
      return null
    } catch (error) {
      return error instanceof Error ? error.message : 'Not a valid pattern.'
    }
  })()
  const ready = name.trim() !== '' && !patternError

  const add = async (): Promise<void> => {
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      await onAdd({
        id: `rule_${Date.now().toString(36)}`,
        name: name.trim(),
        match: {
          ...(type ? { type } : {}),
          ...(pattern.trim() ? { pattern: pattern.trim() } : {}),
        },
        action,
      })
      onClose()
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Add a rule"
      icon={<ShieldIcon size={15} />}
      onClose={onClose}
      footer={
        <>
          <Button variant="default" disabled={busy || !ready} onClick={() => void add()}>
            {busy ? 'Adding…' : 'Add rule'}
          </Button>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
        </>
      }
    >
      <FormStack>
        <Field label="Name">
          {(control) => (
            <Input
              {...control}
              value={name}
              placeholder="Never delete recursively"
              autoFocus
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label="Applies to">
          {(control) => (
            <NativeSelect {...control} aria-label="Applies to" value={type} onChange={(event) => setType(event.target.value as (typeof RULE_KINDS)[number]['value'])}>
              {RULE_KINDS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </NativeSelect>
          )}
        </Field>
        <Field
          label="Matching"
          hint="Text the request must contain. Leave it empty to match every request of that kind."
          {...(patternError ? { error: `Not a valid pattern: ${patternError}` } : {})}
        >
          {(control) => (
            <Input
              {...control}
              value={pattern}
              placeholder="rm -rf"
              onChange={(event) => setPattern(event.target.value)}
            />
          )}
        </Field>
        <Field label="Then">
          {(control) => (
            <NativeSelect
              {...control}
              aria-label="What the rule does"
              value={action}
              onChange={(event) => setAction(event.target.value as 'approve' | 'deny')}
            >
              <option value="deny">Deny it</option>
              <option value="approve">Approve it without asking</option>
            </NativeSelect>
          )}
        </Field>
      </FormStack>
      {error && <Note tone="bad">{error}</Note>}
      {action === 'approve' && (
        <Note tone="warn">
          Anything this matches runs without you seeing it. Keep the match narrow.
        </Note>
      )}
    </Dialog>
  )
}

/** An option is about access when its name says so. */
const isAccessOption = (option: ConfigOption): boolean =>
  /approv|sandbox|permission|network|access|trust|yolo|full/i.test(`${option.id} ${option.label}`)

/**
 * One permission policy, whichever agent asks. What each agent starts with
 * comes first, because that is what a person means by "permissions"; the
 * rules that answer for you come second, and are written in a dialog.
 */
const PermissionsSection = ({ focus = null }: { readonly focus?: string | null }) => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const snapshot = useSnapshot()
  const [rules, setRules] = useState<readonly PolicyRule[] | null>(null)
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<PolicyRule | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    if (!destinationActive) return

    let live = true
    void store.loadPolicyRules().then(value => { if (live) setRules(value) })
    return () => { live = false }
  }, [destinationActive, store])

  /*
   * Optimistic, and honest about it: the list shows the new rules at once,
   * and a write that fails puts the old ones back and says so — a rule shown
   * as applied that was never persisted is the one lie this page must not
   * tell. The dialog that asked for the write sees the rejection too.
   */
  const save = async (next: readonly PolicyRule[]): Promise<void> => {
    const before = rules
    setRules(next)
    setSaveError(null)
    try {
      await store.savePolicyRules(next)
    } catch (thrown) {
      setRules(before)
      setSaveError(
        `The rules could not be saved: ${thrown instanceof Error ? thrown.message : String(thrown)}`,
      )
      throw thrown
    }
  }

  const groups = agentGroups(snapshot.runtimes)
  useEffect(() => { if (!destinationActive) { setAdding(false); setRemoving(null) } }, [destinationActive])

  return (
    <>
      <CeilingsSection focus={focus} />

      <QuestionWaitSection />
      <CarryOnSection />
      <JobWakeSection />
      <GitWriteSettings />

      <AssistantsSection />
      <ClientAnswersSection />

      {groups.length > 0 && (
        <Section title="Approvals" description="What a new session starts with. A runtime that decides this per conversation says so.">
          {/* Each runtime's head is a sub-head of this section — a step
              tighter than a section's — so twelve runtimes read as twelve
              groups of one section rather than twelve sections. */}
          {groups.map((group) => (
            <NewSessionDefaults
              key={group.info.id}
              info={group.info}
              heading={group.info.presentation.name}
              mark={<RuntimeMark runtime={group.info} size={13} />}
              only={isAccessOption}
              empty="Decided when a session starts"
            />
          ))}
        </Section>
      )}

      <Section
        title={withCount('Rules', rules?.length ?? 0)}
        description="They answer a request before it reaches you, for every runtime alike; a question a runtime asks you directly always comes through."
        action={
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <PlusIcon size={13} />
            Add rule
          </Button>
        }
      >
        {saveError && <Note tone="bad">{saveError}</Note>}
        <Rows>
          {rules === null ? (
            <Row title="Loading…" />
          ) : rules.length === 0 ? (
            <EmptyState variant="row" title="No rules yet" description="Every request reaches you." />
          ) : (
            rules.map((rule) => (
              <Row
                key={rule.id}
                mark={<ShieldIcon size={15} />}
                title={rule.name}
                desc={`${rule.action === 'approve' ? 'Approves' : 'Denies'} ${kindWords(rule.match.type)}${
                  rule.match.pattern ? ` containing “${rule.match.pattern}”` : ''
                }.`}
                control={
                  <Button size="sm" variant="ghost" onClick={() => setRemoving(rule)}>
                    Remove…
                  </Button>
                }
              />
            ))
          )}
        </Rows>
      </Section>
      {destinationActive && adding && (
        <AddRuleDialog onAdd={(rule) => save([...(rules ?? []), rule])} onClose={() => setAdding(false)} />
      )}
      {destinationActive && removing && (
        <ConfirmDialog
          title={`Remove “${removing.name}”?`}
          confirmLabel="Remove rule"
          tone="destructive"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            // The page reports a refused write; the dialog has already gone.
            void save((rules ?? []).filter((entry) => entry.id !== removing.id)).catch(() => null)
            setRemoving(null)
          }}
        >
          Requests it used to answer will reach you again.
        </ConfirmDialog>
      )}
    </>
  )
}

/** The current session's controls, saved under a name. */
const SavePresetDialog = ({
  options,
  onClose,
}: {
  options: readonly ConfigOption[]
  onClose: () => void
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const preferences = options.filter((option) => !option.modelStatus)
  const ready = name.trim() !== '' && snapshot.activeRuntime !== null

  const save = async (): Promise<void> => {
    if (!ready || !snapshot.activeRuntime || busy) return
    const preset: AgentPreset = {
      id: `custom-${Date.now().toString(36)}`,
      name: name.trim(),
      description: summarise(preferences),
      runtime: snapshot.activeRuntime,
      values: snapshotValues(preferences),
    }
    setBusy(true)
    setError(null)
    try {
      await store.saveCustomPresets([...snapshot.customPresets, preset])
      onClose()
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Save as a preset"
      icon={<PresetIcon size={15} />}
      onClose={onClose}
      footer={
        <>
          <Button variant="default" disabled={!ready || busy} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save preset'}
          </Button>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
        </>
      }
    >
      <FormStack>
        <Field label="Name" hint={summarise(preferences) || 'The current session’s controls.'}>
          {(control) => (
            <Input
              {...control}
              value={name}
              placeholder="High effort, asks first"
              autoFocus
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void save()
              }}
            />
          )}
        </Field>
      </FormStack>
      {error && <Note tone="bad">{error}</Note>}
    </Dialog>
  )
}

/**
 * Presets, as a section of the Models page. A preset is a snapshot of one
 * session's controls under a name, so the section appears once there is a
 * session to snapshot or a preset to apply — and not before.
 */
const PresetsRows = () => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const snapshot = useSnapshot()
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState<AgentPreset | null>(null)

  const session = snapshot.activeSessionKey
    ? snapshot.sessions.get(snapshot.activeSessionKey)
    : undefined
  const options = session?.options
  const presets = presetsFor(snapshot.activeRuntime, snapshot.customPresets)
  const elsewhere = snapshot.customPresets.length - presets.length
  useEffect(() => { if (!destinationActive) { setSaving(false); setRemoving(null) } }, [destinationActive])

  if (presets.length === 0 && !options) return null

  return (
    <>
      <SectionHead level="label"
        name={withCount('Presets', presets.length)}
        action={
          <Button variant="outline" size="sm" disabled={!options} onClick={() => setSaving(true)}>
            <PlusIcon size={13} />
            Save current session
          </Button>
        }
      />
      <Note>A preset is a session’s model, effort and permissions saved under a name, for the composer to apply in one click.</Note>
      <Rows>
        {presets.length === 0 && (
          <EmptyState variant="row" title="No presets yet" description="Set a session up the way you like, then save it here." />
        )}
        {presets.map((preset) => (
          <Row
            key={preset.id}
            kind="record"
            mark={<PresetIcon size={15} />}
            title={preset.name}
            desc={preset.description || 'Saved preset'}
            control={
              <>
                <Button variant="outline" size="sm" disabled={!session} onClick={() => void store.applyPreset(preset)}>
                  Apply
                </Button>
                <SettingsRowMenu name={preset.name} onRemove={() => setRemoving(preset)} />
              </>
            }
          />
        ))}
      </Rows>
      {elsewhere > 0 && (
        <Note>
          {elsewhere} more saved for other runtimes; they appear when one of them is selected.
        </Note>
      )}
      {destinationActive && saving && options && <SavePresetDialog options={options} onClose={() => setSaving(false)} />}
      {destinationActive && removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          confirmLabel="Remove preset"
          tone="destructive"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            void store.saveCustomPresets(
              snapshot.customPresets.filter((entry) => entry.id !== removing.id),
            )
            setRemoving(null)
          }}
        >
          Sessions it was applied to keep their settings.
        </ConfirmDialog>
      )}
    </>
  )
}

/**
 * Which models the composer offers, and the endpoints and presets that go
 * with them.
 *
 * The list is the agent's, whole: two hundred rows on a Cursor account, a
 * handful on Codex's. What the switch decides is which of them the composer's
 * picker shows — a picker is a choice you make in a second, a catalogue is a
 * search. Hiding is HarnessDesk's own bookkeeping and reaches no agent.
 */
const ModelsSection = () => {
  const store = useStore()
  const snapshot = useSnapshot()
  const runtime = useRuntime()
  const agentBrand = brandForRuntime(runtime)
  const [query, setQuery] = useState('')

  const hidden = snapshot.hiddenModels[runtime.id] ?? []
  const needle = query.trim().toLowerCase()
  const folder = defaultsFolder(snapshot, null)
  useAskAgentStart(runtime.id, folder, useDestinationActive())
  // No model is marked before the agent has said what it starts with.
  const start = agentDefault(snapshot.startModels[startKey(runtime.id, folder)], snapshot.models)?.model
  const labels = new Map(snapshot.models.map(model => [model.id, model.displayName]))
  const models = snapshot.models.map(model => {
    const label = model.aliasOf ? `Recommended (now ${labels.get(model.aliasOf) ?? model.displayName})` : model.displayName
    const divider = model.aliasOf ? -1 : label.indexOf(' / ')
    return { model, label, provider: divider > 0 ? label.slice(0, divider) : '', name: divider > 0 ? label.slice(divider + 3) : label,
      effort: model.reasoningLevels.map(level => level.label.charAt(0).toUpperCase() + level.label.slice(1)).join(', ') }
  })
  const providers = new Map<string, number>()
  for (const { provider } of models) providers.set(provider, (providers.get(provider) ?? 0) + 1)
  const groups = new Map<string, typeof models>()
  for (const entry of models) {
    const { provider } = entry
    const group = (providers.get(provider) ?? 0) > 1 ? provider : ''
    const entries = groups.get(group)
    if (entries) entries.push(entry)
    else groups.set(group, [entry])
  }
  const listed = [...groups].flatMap(([provider, entries]) => {
    const matches = entries.filter(({ model, label }) => label.toLowerCase().includes(needle) || model.id.toLowerCase().includes(needle))
    if (!matches.length) return []
    const efforts = new Map<string, number>()
    for (const { effort } of entries) if (effort) efforts.set(effort, (efforts.get(effort) ?? 0) + 1)
    const common = [...efforts].find(([, count]) => count > 1 && count > entries.length / 2)
    const effortNote = common ? common[1] === entries.length ? `Reasoning effort · ${common[0]}` : `Most models offer ${common[0]} reasoning effort.` : undefined
    return [{ provider, matches, commonEffort: common?.[0], effortNote }]
  })
  const shown = snapshot.models.filter(model => !hidden.includes(model.id)).length
  const total = snapshot.models.length

  return (
    <>
      <PageExplanation>{`Which of ${runtime.presentation.name}’s models the message box offers.`}</PageExplanation>
      <SectionHead level="label"
        name={withCount('Models', total)}
        action={
          <>
            {total > 0 && (
              <Text role="muted" ink="muted">
                {`${shown} of ${total} shown in the composer`}
              </Text>
            )}
            {total > 4 && shown > 0 && (
              <Button size="sm" variant="outline" onClick={() => store.setAllModelsHidden(runtime.id, true)}>
                Hide all
              </Button>
            )}
            {shown < total && (
              <Button size="sm" variant="outline" onClick={() => store.setAllModelsHidden(runtime.id, false)}>
                Show all
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={snapshot.catalogRefreshing}
              title="Ask the runtime for its models again"
              onClick={() => void store.refreshCatalog(undefined, { pressed: true })}
            >
              <RetryIcon size={13} />
              {snapshot.catalogRefreshing ? 'Refreshing…' : 'Refresh'}
            </Button>
          </>
        }
      />

      {/* A handful of models is a list you read; a hundred is one you search. */}
      {total > 8 && (
        <PageControls search={{label:"Search models",placeholder:"Search models",value:query,change:setQuery}}/>
      )}

      <Rows>
        {total === 0 && (
          <EmptyState
            variant="row"
            title="No models yet"
            description={`${runtime.presentation.name} has not reported any. Refresh once it is signed in.`}
          />
        )}
        {total > 0 && listed.length === 0 && (
          <EmptyState variant="row" title="No matches" description={`Nothing ${runtime.presentation.name} offers matches “${query.trim()}”.`} />
        )}
      </Rows>
      {listed.map(({ provider, matches, commonEffort, effortNote }) => {
        const groupLabel = provider || (groups.size > 1 ? 'Other models' : '')
        const modelRows = <Rows>{matches.map(({ model, label, name, effort }) => <Row
            key={model.id}
            kind="record"
            // A model wears the mark of whoever trained it, not of the agent
            // reselling it: Cursor offers Claude and GPT and Grok side by
            // side, and its own cube beside "GPT-5.2" would say the wrong
            // thing. The generic glyph is what "we do not know this one"
            // looks like.
            mark={<ModelMark model={`${model.id} ${model.displayName}`} agent={agentBrand} size={15} />}
            title={provider ? name : label}
            // No badge, no chip slot: an empty one still takes its gap from the title.
            titleChip={model.id === start || model.thinking ? (
              <>
                {model.id === start && <Chip tone="neutral" size="sm" >Default</Chip>}
                {model.thinking && <Chip tone="neutral" size="sm" >{model.thinking === 'always' ? 'Always thinks' : 'Thinking'}</Chip>}
              </>
            ) : undefined}
            desc={[model.description, effort !== commonEffort && (effort || (commonEffort && 'No reasoning levels reported'))].filter(Boolean).join(' · ')}
            balanceDesc
            control={
              <Switch
                aria-label={`Show ${label} in the composer`}
                checked={!hidden.includes(model.id)}
                onCheckedChange={(next) => store.setModelHidden(runtime.id, model.id, !next)}
              />
            }
          />)}</Rows>
        return groupLabel ? <Section key={provider} title={groupLabel} description={effortNote}>
          {modelRows}
        </Section> : <Fragment key={provider}>{effortNote && <Note ink="secondary">{effortNote}</Note>}{modelRows}</Fragment>
      })}

      <PresetsRows />
      <RoutesRows />
      <KeysRows />
    </>
  )
}

/**
 * Runtime-wide options, drawn generically. Feature flags are the usual
 * occupant; the section knows only that an option is a toggle or a choice.
 */
/**
 * The runtime's configured hooks, read-only, with trust shown honestly: a
 * managed hook says so and cannot be toggled here, an untrusted or modified
 * one is flagged rather than hidden.
 */
const HooksList = () => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const runtime = useRuntime()
  const snapshot = useSnapshot()
  const cwd = snapshot.workspace?.path
  const [read, setRead] = useState<{ runtime: RuntimeId; cwd: string | undefined; hooks: readonly import('@harnessdesk/protocol').HookInfo[] | null } | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!destinationActive) return

    if (!runtime.capabilities.hooks) return
    let live = true
    setRead(null)
    void store.loadHooks().then(
      hooks => { if (live) setRead({ runtime: runtime.id, cwd, hooks }) },
      () => { if (live) setRead({ runtime: runtime.id, cwd, hooks: null }) },
    )
    return () => { live = false }
  }, [destinationActive, store, runtime.id, runtime.capabilities.hooks, cwd, attempt])

  if (!runtime.capabilities.hooks) return <Rows><EmptyState variant="row" title="Hooks are not available" description={`${runtime.presentation.name} does not report hooks.`} /></Rows>
  const hooks = read?.runtime === runtime.id && read.cwd === cwd ? read.hooks : undefined
  if (hooks === undefined) return <EmptyState variant="inline" title="Reading hooks…" />
  if (hooks === null) return <Rows><EmptyState variant="row" title="Hooks could not be read"><RowAction onClick={() => setAttempt(value => value + 1)}>Try again</RowAction></EmptyState></Rows>
  if (hooks.length === 0) return <Rows><EmptyState variant="row" title="No hooks configured" /></Rows>
  return (
    <>
      <SectionHead level="label" name={withCount('Hooks', hooks.length)} />
      <Note>Run by {runtime.presentation.name} around the runtime’s work, configured on disk.</Note>
      <Rows>
        {hooks.map((hook) => (
          <Row
            key={hook.id}
            mark={<HookIcon size={15} />}
            title={hook.event}
            desc={`${hook.source}${hook.managed ? ' · managed' : ''}`}
            control={
              <Chip
                state={hook.trust === 'trusted' || hook.trust === 'managed' ? 'ready' : 'broken'}
                label={hook.trust.charAt(0).toUpperCase() + hook.trust.slice(1)}
              />
            }
          />
        ))}
      </Rows>
    </>
  )
}

/** Legacy skill routes retain command details; management has one destination. */
export const SkillsSection = ({name,onUse}: {readonly name:string|null;readonly onUse:()=>void}) => {
  const snapshot = useSnapshot()
  const store = useStore()
  const runtime = useRuntime()
  const skill = name ? snapshot.skills.find(one => one.name === name) : null
  const { active } = useDestinationPage()
  const openSkills = () => {
    const previous = snapshot.workbench.navigation.back.at(-1)
    if (previous?.kind === 'library' && previous.section === 'skill') void store.navigateBack()
    else store.replaceDestination({ kind: 'library', section: 'skill' })
  }
  useEffect(() => { if (active && name === null) openCustomizeSkills(store, runtime.id, 'replace') }, [active, name, store, runtime.id])
  if (skill) return <RuntimeSkillPage skill={skill} listLabel="Customize" onBack={openSkills} onUse={onUse} />
  return name === null ? null : <EmptyState title="Command not found"><Button variant="ghost" size="sm" onClick={openSkills}>Back to Customize</Button></EmptyState>
}

/**
 * Where an agent's pages open, and in which browser.
 *
 * Three placements, each with a real cost, so each is a row with a sentence.
 * The one thing this cannot offer is the browser the person actually uses,
 * signed in as themselves: Chrome refuses remote control of its normal
 * profile, so an agent's browser is always a profile of its own.
 */
const PLACEMENTS = [
  {
    value: 'pane',
    name: 'In HarnessDesk',
    why: 'Beside the conversation, where you can watch every click.',
  },
  {
    value: 'window',
    name: 'In a separate window',
    why: 'A window of its own. Runtimes can still read and click the page.',
  },
  {
    value: 'system',
    name: 'In your default browser',
    why: 'Runtimes can open a page there, but not read or click it.',
  },
] as const

const BrowserSection = () => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const snapshot = useSnapshot()
  const prefs = snapshot.browserPrefs
  const [found, setFound] = useState<readonly { name: string; path: string }[]>([])
  const [clearing, setClearing] = useState(false)

  useEffect(() => {
    if (!destinationActive) return

    let live = true
    void store.listBrowsers().then(value => { if (live) setFound(value) })
    return () => { live = false }
  }, [destinationActive, store])

  return (
    <>
      <SectionHead level="label" name="Pages open" />
      <Rows role="radiogroup" aria-label="Pages open">
        {PLACEMENTS.map((option) => (
          <RowChoice
            key={option.value}
            title={option.name}
            desc={option.why}
            selected={prefs.placement === option.value}
            onClick={() => store.setBrowserPrefs({ placement: option.value })}
          />
        ))}
      </Rows>

      {prefs.placement === 'window' && (
        <>
          <SectionHead level="label" name="Which browser" />
          <Rows role="radiogroup" aria-label="Which browser">
            <RowChoice
              title="Whichever is installed"
              desc={found[0] ? `Today that is ${found[0].name}.` : 'None found yet.'}
              selected={prefs.externalBinary === ''}
              tabStop={prefs.externalBinary !== '' && !found.some((browser) => browser.path === prefs.externalBinary)}
              onClick={() => store.setBrowserPrefs({ externalBinary: '' })}
            />
            {found.map((browser) => (
              <RowChoice
                key={browser.path}
                title={browser.name}
                desc={browser.path} truncateDesc
                selected={prefs.externalBinary === browser.path}
                onClick={() => store.setBrowserPrefs({ externalBinary: browser.path })}
              />
            ))}
            <Row
              title="Another Chromium browser"
              desc="Chrome, Chromium, Brave or Edge. Safari and Firefox cannot be driven."
              control={
                <Input
                  measure="path"
                  value={
                    found.some((browser) => browser.path === prefs.externalBinary)
                      ? ''
                      : prefs.externalBinary
                  }
                  placeholder="/Applications/…"
                  aria-label="Path to a browser"
                  onChange={(event) => store.setBrowserPrefs({ externalBinary: event.target.value })}
                />
              }
            />
            <Row
              title="Keep its profile between runs"
              desc={
                prefs.keepExternalProfile
                  ? 'Logins survive a restart. The profile is the runtime’s own, never yours.'
                  : 'A fresh profile each time; nothing survives the session.'
              }
              control={
                <Switch
                  aria-label="Keep the runtime’s browser profile"
                  checked={prefs.keepExternalProfile}
                  onCheckedChange={(next) => store.setBrowserPrefs({ keepExternalProfile: next })}
                />
              }
            />
          </Rows>
        </>
      )}

      {prefs.placement === 'pane' && (
        <>
          <SectionHead level="label" name="The pane" />
          <Rows>
            <Row
              title="Open links in the pane"
              desc="Otherwise a page’s new windows go to your default browser."
              control={
                <Switch
                  aria-label="Open links in the pane"
                  checked={prefs.linksInPane}
                  onCheckedChange={(next) => store.setBrowserPrefs({ linksInPane: next })}
                />
              }
            />
            <Row
              title="Keep logins between runs"
              desc={
                prefs.persistSession
                  ? 'Cookies and logins survive a restart.'
                  : 'Pages reload signed out.'
              }
              control={
                <Switch
                  aria-label="Keep sessions"
                  checked={prefs.persistSession}
                  onCheckedChange={(next) => store.setBrowserPrefs({ persistSession: next })}
                />
              }
            />
            <Row
              title="Browsing data"
              desc="Cookies, storage and caches for all conversation browser panes."
              control={
                <Button variant="secondary"
                  size="sm"
                  disabled={clearing || !hasInlineBrowser()}
                  onClick={() => {
                    setClearing(true)
                    void desktop()
                      ?.clearAllBrowserData?.()
                      .then(() =>
                        store.notice('info', 'All conversation browser panes’ cookies, storage and caches were cleared.'),
                      )
                      .catch((error: unknown) =>
                        store.notice('error', error instanceof Error ? error.message : String(error)),
                      )
                      .finally(() => setClearing(false))
                  }}
                >
                  {clearing ? 'Clearing…' : 'Clear'}
                </Button>
              }
            />
          </Rows>
        </>
      )}

      <SavedSignIns />
      <BrowserSitesSection />
    </>
  )
}

/**
 * The project folders HarnessDesk has opened, each a way into its project's
 * page — and Settings opened on a project (`focus`, from the sidebar's project
 * menu) goes straight there. A row's one action is Forget; the project in use
 * has none. It asks first only where something goes with the folder.
 */
export const WorkspacesSection = ({focus=null,project,onProject}: {readonly focus?:string|null;readonly project:string|null;readonly onProject:(root:string|null)=>void}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const destinationActive = useDestinationActive()
  const workspaces = projectWorkspaces(snapshot.workspaces, snapshot.chatsFolderRoots)
  const open=project,setOpen=onProject
  const { forget, question } = useForgetProject(open)
  // Which of two rows for one project is real: the one whose folder is gone says so.
  const whereabouts = useFolderWhereabouts(open ? [] : workspaces.map(workspace => workspace.path))
  if (open) return <ProjectPage key={open} root={open} onBack={() => setOpen(null)} />

  return (
    <>
      <PageExplanation>Forgetting a folder touches nothing on disk.</PageExplanation>

      <Section title={withCount('Folders', workspaces.length)}>
      <Rows>
        {workspaces.length === 0 && (
          <EmptyState variant="row" title="No folders opened yet" description="Open one from File › Open Folder, or ⌘O." />
        )}
        {workspaces.map((workspace) => {
          const absent = absentFolder(whereabouts(workspace.path))
          const current = isProjectInUse(snapshot.workspace, workspace)
          return <RowButton
            key={workspace.path}
            kind="record"
            mark={<FolderIcon size={16} />}
            title={workspace.name}
            titleChip={absent ? <Chip tone="warning" size="sm" title={absent.message}>{absentFolderChip(absent)}</Chip>
              : current ? <Chip tone="neutral" size="sm">Current</Chip> : undefined}
            /* A checkout is told apart by the end of its path, so the middle gives way, and the whole path is on hover. */
            desc={<MiddleTruncate fit="line" title={workspace.path}>{shortPath(workspace.path, snapshot.home)}</MiddleTruncate>} truncateDesc
            onClick={() => setOpen(workspace.path)}
            chevron={false}
            action={current ? undefined : <RowAction aria-label={`Forget ${workspace.name} at ${shortPath(workspace.path, snapshot.home)}`}
              title={FORGET_HINT} onClick={() => forget(workspace)}>Forget</RowAction>}
          />
        })}
      </Rows>
      </Section>
      {question}
      <WorktreeRows project={focus?.startsWith(WORKTREES_FOCUS) ? focus.slice(WORKTREES_FOCUS.length) : null} />
      <Section title="Lanes">
        <LaneSettings root={snapshot.workspace?.path} />
      </Section>
    </>
  )
}

/**
 * What this copy of HarnessDesk keeps, and how to take it elsewhere.
 *
 * There is no HarnessDesk account, and this page says so by saying what is
 * true instead: everything lives on this Mac, a backup carries it, and a
 * diagnostics bundle is the way to ask for help.
 */
export const GeneralSectionRows = () => (
  <>
    <SettingsNewConversations />
    <Section title="Conversation folders"><SettingsChatsFolder /></Section>
    <Section title="Conversation names"><SettingsChatNames /></Section>
    <PrivacyRows />
    <Section title="Backup"><BackupRows /></Section>

    <Section title="Support"><Rows>
      <Row
        title="Diagnostics"
        desc="Versions, runtime health, plugin state and the recent log, scrubbed."
        control={<DiagnosticsButton />}
      />
      <Row
        title="Get help"
        control={<RowAction title={SUPPORT_URL.replace('https://', '')} onClick={() => openExternal(SUPPORT_URL)}>Open</RowAction>}
      />
    </Rows></Section>
  </>
)

/**
 * For a desk on a shared screen or in a recording: the agents' accounts go
 * by the names you gave them (or the part of the address before the @), and
 * the full address is not drawn or put in a hover anywhere.
 */
export const PrivacyRows = () => {
  const store = useStore()
  const hide = useSnapshot().hideAccountAddresses
  return (
    <>
      <Section title="Privacy">
      <Rows>
        <Row
          title="Hide account addresses"
          desc="Accounts show by name. Useful when sharing your screen."
          control={
            <Switch
              aria-label="Hide account addresses"
              checked={hide}
              onCheckedChange={(next) => store.setHideAccountAddresses(next)}
            />
          }
        />
      </Rows></Section>
    </>
  )
}

/**
 * Export and restore, side by side, with what a person needs to know before
 * pressing either. Export never includes credentials — they live in the OS
 * keystore and would not decrypt elsewhere. Restore adds what is missing:
 * agents already registered and conversations with a newer local copy are
 * left alone. Preferences are the exception, they take the file's values, so
 * the row says so first and counts what happened afterwards.
 */
export const BackupRows = () => {
  const store = useStore()
  const [busy, setBusy] = useState<'export' | 'restore' | false>(false)
  const [outcome, setOutcome] = useState<string | null>(null)

  const exportBackup = async (): Promise<void> => {
    setBusy('export')
    try {
      const backup = await store.transport.request('backup/export', {})
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `harnessdesk-backup-${new Date().toISOString().slice(0, 10)}.json`
      anchor.click()
      URL.revokeObjectURL(url)
      setOutcome(exportedSentence(backup))
    } catch (error) {
      setOutcome(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const restoreBackup = async (file: File): Promise<void> => {
    setBusy('restore')
    try {
      const backup: unknown = JSON.parse(await file.text())
      const report = await sendBackupImport((method, params) => store.transport.request(method, params), backup)
      setOutcome(restoredSentence(report))
      // The host publishes no update for what a restore adds: the sidebar's
      // projects and the history's names are read again here (#2403).
      if ((report.projects?.restored ?? 0) > 0) void store.loadWorkspaces()
      if ((report.names?.restored ?? 0) > 0) void store.loadHistory({ reset: true })
    } catch (error) {
      setOutcome(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Rows>
      <Row
        title="Back up this Mac’s HarnessDesk"
        desc="Runtimes, your Agents and their seats on this Mac, preferences, transcripts and work evidence, in one file — sign in again after restoring."
        control={
          <RowAction disabled={busy !== false} onClick={() => void exportBackup()}>
            {busy === 'export' ? 'Exporting…' : 'Export…'}
          </RowAction>
        }
      />
      <Row
        title="Restore from a backup"
        desc={outcome ?? 'Adds the runtimes, Agents and conversations that are not here yet. Your preferences on this Mac are replaced by the ones in the file.'}
        control={
          <FileButton
            label={busy === 'restore' ? 'Restoring…' : 'Restore…'}
            accept="application/json,.json"
            disabled={busy !== false}
            onFile={(file) => void restoreBackup(file)}
          />
        }
      />
    </Rows>
  )
}

/** The product's own help page, opened in the browser. */
const SUPPORT_URL = 'https://harnessdesk.app/support'

/** Assembles the bundle host-side and hands it over as a JSON file. */
const DiagnosticsButton = () => {
  const store = useStore()
  const [busy, setBusy] = useState(false)
  const save = async (): Promise<void> => {
    setBusy(true)
    try {
      const bundle = await store.transport.request('diagnostics/bundle', {})
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `harnessdesk-diagnostics-${new Date().toISOString().slice(0, 10)}.json`
      anchor.click()
      URL.revokeObjectURL(url)
    } catch (thrown) {
      // A row button has no dialog to speak in; the app's own toast does.
      store.notice(
        'error',
        `The diagnostics bundle could not be made: ${thrown instanceof Error ? thrown.message : String(thrown)}`,
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <RowAction disabled={busy} onClick={() => void save()}>
      {busy ? 'Collecting…' : 'Save bundle…'}
    </RowAction>
  )
}

/**
 * The current workspace's managed worktrees: the disposable checkouts
 * HarnessDesk made for "new session in a worktree", and the one place to
 * clean them up. Nothing renders when there are none.
 *
 * `project`: a notice sent the person here for the worktrees of that project,
 * open or not. They are read for it, brought into view, and said to be empty
 * rather than left out.
 */
const WorktreeRows = ({ project }: { readonly project: string | null }) => {
  const destinationActive = useDestinationActive()

  const store = useStore()
  const snapshot = useSnapshot()
  const [removing, setRemoving] = useState<Worktree | null>(null)
  /** The named project's. `trees` is null when they could not be listed. */
  const [theirs, setTheirs] = useState<{ readonly project: string; readonly trees: readonly Worktree[] | null } | null>(null)
  const [read, setRead] = useState(0)
  const listed = project === null ? snapshot.worktrees : theirs?.project === project ? theirs.trees : undefined
  const managed = (listed ?? []).filter((entry) => entry.managed)
  const names = worktreeRowNames(snapshot, managed)
  useEffect(() => { if (!destinationActive) { setRemoving(null) } }, [destinationActive])

  useEffect(() => {
    if (!destinationActive) return
    if (project === null) {
      void store.loadWorktrees()
      return
    }
    let live = true
    void store.transport.request('worktree/list', { root: project }).then(
      trees => { if (live) setTheirs({ project, trees: trees ?? [] }) },
      () => { if (live) setTheirs({ project, trees: null }) },
    )
    return () => { live = false }
  }, [destinationActive, store, snapshot.workspace?.path, project, read])

  // Below the folders, which can be long: whoever was sent here for this list sees it.
  const here = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (destinationActive && project !== null && listed !== undefined) here.current?.scrollIntoView?.({ block: 'start' })
  }, [destinationActive, project, listed === undefined])

  if (project === null && managed.length === 0) return null
  return (
    <div ref={here}>
    <Section title={project === null ? withCount('Worktrees', managed.length) : withCount(`Worktrees in ${folderName(project)}`, managed.length)}>
      <Note>
        Separate checkouts on their own branches, so agents can edit side by side. Branches are
        never deleted from here.
      </Note>
      {project !== null && managed.length === 0 && (
        <Note role="status">{listed === undefined ? 'Reading…' : listed === null ? 'They could not be listed.' : 'None are there now.'}</Note>
      )}
      <Rows>
        {managed.map((worktree) => (
          <Row
            key={worktree.path}
            kind="record"
            mark={<BranchIcon size={16} />}
            title={names.label(worktree)} tooltip={worktree.branch ?? undefined}
            desc={<MiddleTruncate fit="line" title={worktree.path}>{shortPath(worktree.path, snapshot.home)}</MiddleTruncate>} truncateDesc
            control={
              <SettingsRowMenu name={names.label(worktree) === '(detached)' ? 'Worktree' : names.label(worktree)} location={shortPath(worktree.path, snapshot.home)} onRemove={() => setRemoving(worktree)} />
            }
          />
        ))}
      </Rows>
      {destinationActive && removing && <RemoveWorktree worktree={removing} onClose={() => { setRemoving(null); setRead(was => was + 1) }} />}
    </Section>
    </div>
  )
}

/**
 * Settings is a window, not a sheet.
 *
 * It takes the whole frame: the window's own traffic lights sit at the top of
 * its nav, the Back row is where a sidebar's first row would be, and there is
 * no dimmed backdrop, because this is somewhere you come to read rather than
 * a question to dismiss. The nav groups the pages by what a person is
 * thinking about — themselves, the work they have put away, the agents, what
 * those agents can do, and what they are allowed to reach.
 */
/**
 * Settings, with the page it is on owned by whoever opened it.
 *
 * The page is a route, and every part of the app can ask for one: the app
 * menu, ⌘K opened over this very window, the import banner, a deep
 * `askSettings` from a composer menu. Holding it here as well as there gave
 * two copies of one fact that could disagree, and a request that named the
 * page the parent already held — Library, then Plugins from the nav rail,
 * then Library again — died in the gap between them, because the parent's
 * state never changed and so neither did the prop.
 *
 * One copy, in the parent, and both halves of that stop being possible: a
 * repeat request either moves the window or was already where it asked for.
 * The nav rail's own clicks go up through `onSection` and come back down as
 * this prop, which is also what lets the page arrive in the same commit as
 * the props that belong with it — `libraryImport` is set beside the section
 * and read by `LibrarySection` on its own first render.
 */
/** What each page is for, on its name's hover: the page itself starts with what it holds. */
const SETTINGS_ABOUT: Partial<Record<SettingsSection, string>> = {
  profile: 'Manage your HarnessDesk account and access from your phone.',
  general: 'Defaults for new conversations, and what this Mac’s HarnessDesk keeps.',
  appearance: 'How HarnessDesk looks. Every change shows as you make it.',
  notifications: 'Where HarnessDesk tells you things, and which ones.',
  shortcuts: 'What the window answers to. Keys inside a pane belong to whatever has focus.',
  workspaces: 'Your project folders, each with its own page.',
  archive: 'Conversations taken out of the list. Nothing here has been deleted; restore one and it goes back where it was.',
  storage: 'What takes up space. Clean up cached previews or inactive worktrees.',
  runtimes: 'What your Agents run on: the runtimes HarnessDesk can start, and the accounts each is signed in as.',
  permissions: 'Ceilings set the most a seat may do. Approvals ask you about an action; rules answer recurring permission requests.',
  browser: 'Where the pages runtimes open appear, and what those pages may keep.',
  phone: 'Pair a phone with this desk, and work from it.',
}
const SETTINGS_LABELS = {
  profile: 'Account', general: 'General', appearance: 'Appearance', notifications: 'Notifications', shortcuts: 'Keyboard shortcuts',
  workspaces: 'Workspaces', archive: 'Archive', history: 'Imported', storage: 'Storage', runtimes: 'Runtimes', models: 'Models',
  skills: 'Skills', hooks: 'Hooks', extensions: 'Extensions', permissions: 'Permissions', browser: 'Browser', computer: 'Computer use', simulator: 'Simulator', lead: 'Lead', phone: 'Mobile', machines: 'Machines',
} as const
export const Settings = ({ route, onRoute, onSignIn }: {
  readonly route: SettingsRoute; readonly onRoute: (route: SettingsRoute) => void; readonly onSignIn: (runtime: RuntimeId) => void
}) => {
  const destinationActive = useDestinationActive()

  const store = useStore(), runtime = useRuntime(), snapshot = useSnapshot()
  const { active } = useDestinationPage()
  const section: SettingsSection = route.kind === 'section' ? route.section : route.kind === 'project' ? 'workspaces' : route.kind === 'skill' ? 'skills' : 'runtimes'
  const focus = route.kind === 'section' ? route.focus : null, nonce = route.kind === 'section' ? route.nonce : undefined
  const sectionRoute = (next: SettingsSection, nextFocus: string | null = null): void => onRoute({ kind: 'section', section: next, focus: nextFocus })
  const runtimeExists = (id: RuntimeId) => snapshot.runtimes.some(info => info.id === id)
  const runtimeView: RuntimeSettingsView = route.kind === 'runtime' && runtimeExists(route.runtime) ? { kind: 'agent', runtime: route.runtime }
    : route.kind === 'account' && runtimeExists(route.runtime) && snapshot.accountsByRuntime[route.runtime]?.accounts.some(account => accountKey(route.runtime, account) === route.key)
      ? { kind: 'account', runtime: route.runtime, key: route.key }
    : route.kind === 'add-runtime' ? { kind: 'add' } : { kind: 'list' }
  // A runtime's page, and an account's under it, is titled by the runtime, and a project's by the project:
  // "Runtimes" over one runtime's page named the list the person had left.
  const viewed = runtimeView.kind === 'agent' || runtimeView.kind === 'account'
    ? snapshot.runtimes.find(info => info.id === runtimeView.runtime) : undefined
  const settingsTitle = route.kind === 'project' ? snapshot.workspaces.find(one => one.path === route.root)?.name ?? folderName(route.root)
    : route.kind === 'skill' || section === 'skills' ? runtime.presentation.skillsLabel ?? SETTINGS_LABELS.skills
    : viewed ? viewed.presentation.name : SETTINGS_LABELS[section]
  const setRuntimeView = (view: RuntimeSettingsView): void => {
    if (view.kind === 'list') sectionRoute('runtimes')
    else if (view.kind === 'add') onRoute({ kind: 'add-runtime' })
    else if (view.kind === 'agent') onRoute({ kind: 'runtime', runtime: view.runtime })
    else onRoute({ kind: 'account', runtime: view.runtime, key: view.key })
  }
  return <Page width="settings">
    {runtimeView.kind !== 'agent' && <PageOptions title={settingsTitle} about={route.kind === 'section' ? SETTINGS_ABOUT[section] : undefined} action={section === 'runtimes' && runtimeView.kind === 'list'
      ? { label: 'Add a runtime', icon: <PlusIcon />, run: () => onRoute({ kind: 'add-runtime' }) }
      : undefined} />}
    {route.kind === 'section' && section !== 'runtimes' && section !== 'skills' && <DestinationBar place={SETTINGS_LABELS[section]}
      more={() => null} />}
    {section === 'profile' && <HarnessDeskAccountSection />}
    {section === 'general' && <GeneralSection rows={<GeneralSectionRows />} />}
    {section === 'appearance' && <AppearanceSection />}
    {section === 'notifications' && <NotificationsSection />}
    {section === 'shortcuts' && <ShortcutsSection />}
    {section === 'workspaces' && <WorkspacesSection focus={focus} project={route.kind === 'project' ? route.root : null}
      onProject={root => root ? onRoute({ kind: 'project', root }) : sectionRoute('workspaces')} />}
    {section === 'archive' && <ArchiveSection focus={focus} />}
    {section === 'storage' && <StorageSection />}
    {section === 'history' && <HistorySection focus={focus} onOpen={() => store.returnToWork()}
      onOpenAgent={id => onRoute({ kind: 'runtime', runtime: id as RuntimeId })} />}
    {section === 'runtimes' && <RuntimesSection onSignIn={onSignIn} view={runtimeView} onView={setRuntimeView} showAddRuntimeAction={false}
      onBrowseHistory={id => sectionRoute('history', id)} />}
    {section === 'models' && <ModelsSection />}
    {section === 'hooks' && <HooksList />}
    {section === 'extensions' && <ExtensionsSection />}
    {section === 'skills' && <SkillsSection name={route.kind === 'skill' ? route.name : null}
      onUse={() => store.returnToWork()} />}
    {section === 'permissions' && <PermissionsSection focus={focus} />}
    {section === 'browser' && <BrowserSection />}
    {section === 'computer' && <ComputerSettingsSection />}
    {section === 'simulator' && <SimulatorSettingsSection />}
    {section === 'lead' && <LeadSettingsSection focus={focus} nonce={nonce} />}
    {section === 'phone' && <PhoneSettingsSection />}
    {section === 'machines' && <MachinesSettings />}
  </Page>
}

export const SettingsNavigationRows = ({ section, onSection, query }: {
  section: Section; onSection: (section: Section) => void; query: string
}) => {
  const snapshot = useSnapshot(), runtime = useRuntime(), store = useStore()
  const groups = filterSettingsGroups(settingsGroups(snapshot, runtime, store.hostTime?.() ?? null), query)
  const open = section === 'skills' ? 'runtimes' : section
  const hidesOpen = query.trim() !== '' && !groups.some(group => group.entries.some(entry => entry.id === open))
  return <>
    {groups.map(group => <LeftColumnGroup key={group.label} label={group.label}>
      {group.entries.map(entry => {
        const trailing: LeftColumnTrail | undefined = entry.state
          ? { kind: 'mark', icon: <Dot state={entry.state} />, label: `Runtimes: ${entry.state}` }
          : entry.count !== undefined ? { kind: 'count', value: entry.count, label: `${entry.count} accounts` } : undefined
        return <LeftColumnRow key={entry.id} label={entry.label} icon={entry.icon} title={entry.title ?? entry.label}
          selected={open === entry.id} trailing={trailing} onClick={() => onSection(entry.id)} />
      })}
    </LeftColumnGroup>)}
    {groups.length === 0 && <Text as="p" role="meta">Nothing in settings matches “{query.trim()}”.{hidesOpen && ' The filter hides the open page.'}</Text>}
    {groups.length > 0 && hidesOpen && <Text as="p" role="meta">The filter hides the open page.</Text>}
  </>
}
