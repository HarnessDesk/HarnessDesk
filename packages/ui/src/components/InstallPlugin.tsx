import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  describePermissions,
  parsePluginVersion,
  permissionHint,
  visibleLine,
  visibleStepLine,
  visibleText,
  type PluginGrantChange,
  type PluginInstance,
  type PluginReplaces,
  type PluginReviewStep,
  type PluginSource,
  type PluginUpdateReview,
} from '@harnessdesk/protocol'

import {
  ActionError,
  Button,
  Chip,
  CodeText,
  Dialog,
  Input,
  Field,
  InlineParts,
  SectionHead,
  Rows,
  Row,
  Note,
  Switch,
  Text,
} from '../design'
import { openExternal } from '../lib/desktop'
import { loosestMode, mayStartOtherwise, projectNames, startsOtherwise, stepLines, STEP_GROUPS } from '../lib/plugin-steps'
import { projectGroupRootOf } from '../lib/projects'
import { useSnapshot, useStore } from '../state/context'
import { AlertIcon, FolderIcon } from './Icons'

/**
 * Installing a plugin.
 *
 * Two steps on purpose. The manifest is read and shown before anything is
 * installed or imported, because "what is this allowed to do" is a question the
 * user must be able to answer *before* the answer stops mattering. An install
 * flow that hides the grant defeats the permission gate it is feeding.
 *
 * The surface, Escape, focus and where the buttons go are `Dialog`'s. This
 * screen used to draw all four out of `Settings.module.css`, and got one of
 * them wrong by omission: there was no Escape handler at all, so the only ways
 * out were the × and the ground behind it.
 *
 * Updating a plugin from its source folder is the same two steps, started on
 * the second: the new manifest is what the person agrees to, and the install
 * carries back the digest of the one shown, so a manifest that changes after
 * it was read is refused rather than accepted unseen.
 *
 * Installing what a project names is the same two steps again, started from
 * the project's row: the host holds the package to the version range and the
 * build the project's `.harnessdesk/plugins.json` names, and to what this
 * computer has, and says why before Install can be pressed.
 *
 * An update of an installed plugin — one an update check found, one from the
 * index, or a folder read again — shows only what the new version changes in
 * its grants: permissions, steps that wait for a person, proposed APIs and
 * requirements. The rest of the manifest was agreed to once already.
 *
 * What a plugin saved and the secrets stored for it are kept by its id, so a
 * package from another place takes them over. Either review then names both
 * places first, before what the package asks for.
 */

interface Inspected {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly version?: string
  readonly permissions: readonly string[]
  readonly alreadyInstalled: boolean
  readonly manifestDigest: string
  /** The host's id for this review, which the install names. */
  readonly review?: string
  /** Why the host will not install it: a program this computer lacks, or a version the project does not accept. */
  readonly refused?: string
  readonly source?: PluginSource
  readonly update?: PluginUpdateReview
  readonly replaces?: PluginReplaces
  readonly packageDigest?: string
  readonly proposedApi?: readonly string[]
  readonly steps?: readonly PluginReviewStep[]
  readonly stepsUnread?: true
  readonly keptSecrets?: readonly string[]
}

/** The answer as the dialog says it: nothing the package wrote about itself stays hidden. */
const read = ({ name, description, refused, keptSecrets, ...rest }: Inspected): Inspected => ({
  ...rest, name: visibleLine(name),
  ...(description !== undefined ? { description: visibleText(description) } : {}),
  ...(refused !== undefined ? { refused: visibleText(refused) } : {}),
  ...(keptSecrets ? { keptSecrets: keptSecrets.map(visibleLine) } : {}),
})

/** What the dialog was opened for, which names it: a folder read again, an update a check found, or an index entry. */
export type InstallPurpose = 'source' | 'update' | 'index'

export const InstallPlugin = ({ onClose, source, purpose = 'source', pluginName, suggested, projectPlugin, gitCommit, reason }: {
  onClose: () => void
  /** Read at once: an installed plugin's source folder, an update's package, or an index entry (`index:<id>@<version>`). */
  source?: string
  /** Filled in for the person to read or change, and not looked at until they go on. */
  suggested?: string
  purpose?: InstallPurpose
  /** The name on the row, available before the package can be read. */
  pluginName?: string
  /** Started from this plugin's row of the open project: held to that plugin, and the range and build the project names for it. */
  projectPlugin?: string
  /** The commit the update check offered for this git source. */
  gitCommit?: string
  /** Why the dialog opened by itself, when the person did not open it: said above what it shows. */
  reason?: string
}) => {
  const project = projectPlugin !== undefined
  // An update or an index entry was chosen on the page: there is no address to type, change or go back to.
  const chosen = purpose === 'update' || purpose === 'index'
  const store = useStore()
  const plugins = useSnapshot().plugins
  const [specifier, setSpecifier] = useState(source ?? suggested ?? '')
  const [inspected, setInspected] = useState<Inspected | null>(null)
  const [doing, setDoing] = useState<'reading' | 'installing' | null>(null)
  const busy = doing !== null
  const [error, setError] = useState<string | null>(null)

  const look = useCallback(async (offered?: string) => {
    const value = specifier.trim()
    if (value.length === 0) return
    setDoing('reading')
    try {
      const answer = read(await store.transport.request('plugin/inspect', {
        specifier: value,
        ...(projectPlugin !== undefined ? { projectPlugin } : {}),
        ...(offered !== undefined ? { gitCommit: offered } : {}),
      }))
      setInspected(answer)
      setError(null)
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown))
      setInspected(null)
    } finally {
      setDoing(null)
    }
  }, [projectPlugin, specifier, store])

  // The host installs from the index as it last read it, so another try reads it first: that is where a refused package
  // is put right. The commit an update check offered is that check's: another try reads what the source names now.
  const again = useCallback(async () => {
    setDoing('reading')
    if (chosen) await store.readPluginIndex(true)
    await look()
  }, [chosen, look, store])

  const started = useRef(false)
  useEffect(() => {
    if (!source || started.current) return
    started.current = true
    void look(gitCommit)
  }, [gitCommit, look, source])

  const confirm = useCallback(async () => {
    if (!inspected || inspected.refused !== undefined) return
    setDoing('installing')
    setError(null)
    try {
      await store.transport.request('plugin/install', {
        specifier: specifier.trim(),
        manifestDigest: inspected.manifestDigest,
        ...(inspected.review !== undefined ? { review: inspected.review } : {}),
        ...(projectPlugin !== undefined ? { projectPlugin } : {}),
        // Git stays at the reviewed commit, and npm stays held to the bytes shown.
        ...(inspected.packageDigest ? { packageDigest: inspected.packageDigest } : {}),
        ...(inspected.source?.kind === 'git' ? { gitCommit: inspected.source.commit } : {}),
      })
      await store.loadPlugins()
      // Installed is not running: a plugin that did not start says so, and why.
      const state = store.getSnapshot().plugins.find(plugin => plugin.identity.id === inspected.id)?.state
      const done = project ? `${inspected.name} installed for this project.` : doneSentence(inspected, source, purpose)
      if (state?.type === 'failed') store.pluginStartWarning(inspected.id, `${done.replace(/\.$/, '')}, but not started. ${state.message}`)
      else store.notice('info', done)
      if (inspected.update) void store.checkPluginUpdates(inspected.id)
      onClose()
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown))
    } finally {
      setDoing(null)
    }
  }, [inspected, onClose, project, projectPlugin, purpose, source, specifier, store])

  const review = inspected?.update
  // Refused as it was read, or at the yes: either way what is shown is not installed, and reading it again is the way on.
  const refused = inspected ? (error === null ? inspected.refused : visibleText(error)) : undefined
  return (
    <Dialog
      title={project ? 'Install for this project' : inspected && (review || purpose === 'update') ? `Update ${inspected.name}`
        : !source ? 'Install a plugin'
        : purpose === 'update' ? 'Update a plugin'
          : purpose === 'index' ? 'Install from the index'
            : 'Update from source'}
      description={inspected ? undefined : chosen ? (pluginName ? visibleLine(pluginName) : undefined)
        : 'Enter a plugin folder or package to review it before installing.'}
      size="md"
      onClose={onClose}
      footer={
        inspected ? (
          <>
            {refused !== undefined ? (
              <Button variant="default" disabled={busy} onClick={() => void again()}>{busy ? 'Reading…' : 'Try again'}</Button>
            ) : (
              <Button variant="default" disabled={busy} onClick={() => void confirm()}>
                {busy ? (review ? 'Updating…' : 'Installing…') : review ? 'Update and enable' : 'Install and enable'}
              </Button>
            )}
            {chosen ? (
              <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
            ) : (
              <Button variant="secondary"
                disabled={busy}
                onClick={() => {
                  setInspected(null)
                  setError(null)
                }}
              >
                Back
              </Button>
            )}
          </>
        ) : <>
          <Button variant="default" disabled={busy || specifier.trim().length === 0} onClick={() => void again()}>
            {busy ? 'Reading…' : chosen ? 'Try again' : 'Continue'}
          </Button>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
        </>
      }
    >
      {reason && <Note ink="muted">{reason}</Note>}
      {/* Before what the package asks for, which can be longer than the dialog: it is why there is nothing to install. */}
      {refused !== undefined && <ActionError>{refused}</ActionError>}
      {!inspected ? chosen ? (
        busy && <Note ink="muted">Reading what this plugin asks for…</Note>
      ) : (
        <>
          <Field label="Plugin folder or package">{control =>
            <Input {...control}
              placeholder="/path/to/plugin  or  @scope/plugin-name"
              value={specifier}
              // What is being read is what is then shown and installed.
              readOnly={busy}
              autoFocus
              onChange={(event) => setSpecifier(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !busy) void look()
              }}
            />
          }</Field>
          <Note ink="muted" icon={<FolderIcon size={13} />}>
            A plugin folder needs a <CodeText as="code" size="inherit">harnessdesk.plugin.json</CodeText> at
            its root.
          </Note>
          <Note ink="muted">
            From git, name a tag or a full commit, and the plugin&rsquo;s folder after a colon when it is not at the
            root: <CodeText as="code" size="inherit">git+https://example.com/acme/plugins.git#v1.2.0:word-count</CodeText>.
          </Note>
        </>
      ) : review ? (
        <UpdateReview inspected={inspected} review={review} />
      ) : (
        <>
          <InlineParts>
            <Text role="subject">{inspected.name}</Text>
            {inspected.version && <Chip tone="neutral" variant="quiet" size="sm" label={named(inspected.version, undefined)!} />}
          </InlineParts>
          <Text as="p" role="muted">{inspected.description ?? 'No description provided.'}</Text>
          <FromAnotherPlace inspected={inspected} />

          <Group title="This plugin will be able to">
            {inspected.permissions.map((line, index) => {
              const hint = permissionHint(line)
              return <Row key={`${index}:${line}`} title={visibleLine(line)} {...(hint ? { desc: hint } : {})}
                {...(agreedLines(plugins, inspected)?.has(line) === false ? { titleChip: <Chip tone="info" variant="quiet" size="sm" label="New" /> } : {})} />
            })}
          </Group>

          <Steps inspected={inspected} />

          {inspected.proposedApi?.length ? <ProposedApis inspected={inspected} names={inspected.proposedApi} /> : null}

          {inspected.keptSecrets?.length ? (
            <Note ink="muted">
              {inspected.keptSecrets.length === 1
                ? `A secret kept from an earlier install of this plugin is used again: ${inspected.keptSecrets[0]}.`
                : `Secrets kept from an earlier install of this plugin are used again: ${inspected.keptSecrets.join(', ')}.`}
            </Note>
          ) : null}

          <Note ink="muted" icon={<AlertIcon size={13} />}>
            Plugins run in the HarnessDesk plugin host. Permissions are enforced at every call,
            but a plugin is still code from its author — install ones you would be willing to run.
          </Note>

          {inspected.alreadyInstalled && (
            <Note ink="muted">
              A plugin with this id is already installed and will be replaced.
            </Note>
          )}
        </>
      )}

      {!inspected && !busy && error && <ActionError>{visibleText(error)}</ActionError>}
    </Dialog>
  )
}

/** A titled group of the review. The title is a legend over the card, never a row in it, so a line a plugin wrote cannot pass for one. */
const Group = ({ title, children, ...data }: { title: string; children: ReactNode; 'data-install-area'?: string; 'data-update-area'?: string }) => {
  const id = useId()
  return <>
    <SectionHead level="label" id={id} name={title} />
    <Rows role="group" aria-labelledby={id} {...data}>{children}</Rows>
  </>
}

const CHANGE_CHIP: Readonly<Record<PluginGrantChange['change'], { readonly label: string; readonly tone: 'info' | 'neutral' | 'warning' }>> = {
  added: { label: 'New', tone: 'info' },
  removed: { label: 'Removed', tone: 'neutral' },
  changed: { label: 'Changed', tone: 'warning' },
}

const ChangeChip = ({ change }: { change: PluginGrantChange['change'] }) =>
  <Chip tone={CHANGE_CHIP[change].tone} variant="quiet" size="sm" label={CHANGE_CHIP[change].label} />

/** What an update changes in one area. The steps are grouped by how they start instead (`Steps`). */
const UpdateArea = ({ area, title, changes }: { area: Exclude<PluginGrantChange['area'], 'action'>; title: string; changes: readonly PluginGrantChange[] }) => {
  const here = changes.filter(change => change.area === area)
  if (here.length === 0) return null
  return (
    <Group title={title} data-update-area={area}>
      {here.map((change, index) => {
        const desc = [change.note, change.was ? `Before: ${visibleLine(change.was)}` : undefined, change.change === 'added' ? permissionHint(change.line) : undefined]
          .filter(Boolean).join('. ')
        return <Row key={`${index}:${change.line}`} title={visibleLine(change.line)} titleChip={<ChangeChip change={change.change} />} {...(desc ? { desc } : {})} />
      })}
    </Group>
  )
}

const UNKNOWN_VERSION = 'Unknown version'
/** A version or a commit, as the review names it. A manifest may write anything for a version, and only one is shown as one. */
const named = (version: string | undefined, commit: string | undefined): string | null =>
  version && parsePluginVersion(version) ? `v${version.trim()}` : commit ? commit.slice(0, 7) : version ? UNKNOWN_VERSION : null

/**
 * The update dialog's body: the version it moves from and to, and only what
 * changes in what the plugin may do or needs, grouped as the manifest groups
 * it. A change keeps the sentence it replaces as its second line, the one fact
 * the row cannot carry without it.
 */
const UpdateReview = ({ inspected, review }: { inspected: Inspected; review: PluginUpdateReview }) => {
  const from = named(review.from.version, review.from.commit)
  const to = named(inspected.version, inspected.source?.kind === 'git' ? inspected.source.commit : undefined)
  return (
    <>
      {(from || to) && <Text as="div" role="subject">{from && to ? `${from} → ${to}` : `Now ${to ?? from}`}</Text>}
      <FromAnotherPlace inspected={inspected} />
      {review.apiStep && (
        <Note ink="muted" icon={<AlertIcon size={13} />}>
          Made for plugin API {review.apiStep.to}, a major step from {review.apiStep.from}.{' '}
          <Button variant="link" size="inline" onClick={() => void openExternal(review.apiStep!.guide)}>Read the upgrade guide</Button>
        </Note>
      )}
      {review.changes.length === 0 && !inspected.stepsUnread && !inspected.steps?.some(mayStartOtherwise) ? (
        <Note ink="muted">
          {inspected.replaces ? 'It asks for the same as the installed one.' : 'This version asks for nothing new, and gives up nothing it had.'}
        </Note>
      ) : <>
        <UpdateArea area="permission" title="What it may do" changes={review.changes} />
        <Steps inspected={inspected} changes={review.changes} />
        <UpdateArea area="proposal" title="Proposed APIs" changes={review.changes} />
        <UpdateArea area="requirement" title="What it needs" changes={review.changes} />
      </>}
      {inspected.proposedApi?.length ? <ProposedApis inspected={inspected} names={[]} /> : null}
    </>
  )
}

/** A source as a sentence names it. */
const SourceName = ({ source }: { source: PluginSource }) => source.kind === 'builtin' ? <>HarnessDesk</>
  : source.kind === 'npm' ? <>the npm package <CodeText as="code" size="inherit">{source.specifier}</CodeText></>
    : source.kind === 'local' ? <>the folder <CodeText as="code" size="inherit">{source.path}</CodeText></>
      : <><CodeText as="code" size="inherit">{source.url}</CodeText>{source.directory ? <>, folder <CodeText as="code" size="inherit">{source.directory}</CodeText></> : null}</>

/** That this package is not the installed one's next version, and what of it passes on. Nothing for one from the same place. */
const FromAnotherPlace = ({ inspected: { replaces, source } }: { inspected: Inspected }) => replaces && source ? (
  <Note icon={<AlertIcon size={13} />} data-install-area="another-place">
    {replaces.source ? <>The installed plugin came from <SourceName source={replaces.source} />.</> : 'The desk has no record of where the installed plugin came from.'}
    {' '}This one comes from <SourceName source={source} />, and can read the data that one saved and use the secrets stored for it.
  </Note>
) : null

/**
 * The proposed APIs a plugin names, and, in a released build, the switch
 * they wait for: it starts only with Allow proposed APIs on, so the review
 * says so and offers it where it is read, rather than at the foot of the
 * plugin list after the install. An update lists only its changes above, so
 * it passes no names and keeps the switch.
 */
const ProposedApis = ({ inspected, names }: { inspected: Inspected; names: readonly string[] }) => {
  const store = useStore()
  const state = useSnapshot().proposedApi
  const offer = state?.packaged === true
  if (names.length === 0 && !offer) return null
  return (
    <Group title="Proposed APIs" data-install-area="proposal">
      {names.map(name => <Row key={name} title={`Uses the proposed API ${name}`} />)}
      {offer && (
        <Row title="Allow proposed APIs"
          desc={`${inspected.name} starts only with this on. A proposed API can change or be removed in any update.`}
          control={<Switch aria-label="Allow proposed APIs" checked={state.allowed} onCheckedChange={next => void store.setProposedApi(next)} />} />
      )}
    </Group>
  )
}

/**
 * The steps a plugin declares, grouped by how each will really start on this
 * desk: its default, and the choices the person made for it before, which
 * outlive an uninstall. An update passes its changes and lists only the steps
 * that are new, that say something else, or that start, or may start, another
 * way than they do now. The sentence is the plugin's, so nothing in it stays
 * hidden and its id, which the host checked, stands beside it.
 */
const Steps = ({ inspected: { steps = [], stepsUnread, alreadyInstalled }, changes }: { inspected: Inspected; changes?: readonly PluginGrantChange[] }) => {
  // The host keeps choices by a repository's main checkout, whichever folder of it is open.
  const workspace = useSnapshot().workspace, open = workspace?.repo?.root ?? projectGroupRootOf(workspace)
  const changed = (changes ?? []).filter(change => change.area === 'action')
  const changeOf = (step: PluginReviewStep) => changed.find(change => change.step?.id === step.action.id)
  const listed = changes ? steps.filter(step => changeOf(step) || mayStartOtherwise(step)) : steps
  const removed = changed.filter(change => change.change === 'removed')
  // A host from before this review names a changed step and not how it starts, so neither does the heading.
  const unsaid = changed.filter(change => change.change !== 'removed' && !steps.some(step => changeOf(step) === change))
  const name = projectNames(steps, open)
  const row = (key: string, id: string | undefined, sentence: string, chips: ReactNode, lines: readonly (string | undefined)[], tooltip?: string) => {
    const desc = lines.filter(Boolean).join('. ')
    return <Row key={key} title={visibleStepLine(sentence)} titleChip={<>{id && <CodeText as="code">{id}</CodeText>}{chips}</>} {...(desc ? { desc } : {})} {...(tooltip ? { tooltip } : {})} />
  }
  const said = (change: PluginGrantChange | undefined) => [change?.note, change?.was ? `Before: ${visibleStepLine(change.was)}` : undefined]
  return <>
    {stepsUnread && <Note icon={<AlertIcon size={13} />} data-install-area="steps-unread">Its list of steps cannot be read, so it asks you before each one, every time.</Note>}
    {STEP_GROUPS.map(({ mode, title }) => {
      const here = listed.filter(step => loosestMode(step) === mode)
      return here.length > 0 && <Group key={mode} title={title} data-install-area={`steps-${mode}`}>
        {here.map(step => {
          const change = changeOf(step)
          return row(step.action.id, step.action.id, step.action.sentence, <>
            {!step.action.undoable && <Chip tone="neutral" variant="quiet" size="sm" label="Cannot be undone" />}
            {changes && (change || startsOtherwise(step)) && <ChangeChip change={change?.change ?? 'changed'} />}
          </>, [...stepLines(step, open, name, change?.step), ...said(change)], step.chosen.map(choice => choice.project).join('\n'))
        })}
      </Group>
    })}
    {unsaid.length > 0 && <Group title="Steps it declares" data-install-area="steps-unsaid">
      {unsaid.map((change, index) => row(String(index), change.step?.id, change.line, <ChangeChip change={change.change} />, said(change)))}
    </Group>}
    {removed.length > 0 && <Group title="Steps it no longer declares" data-install-area="steps-removed">
      {removed.map((change, index) => row(String(index), change.step?.id, change.line, <ChangeChip change="removed" />, []))}
    </Group>}
    {listed.some(step => loosestMode(step) !== 'ask' || step.chosen.length > 0) && <Note ink="muted">
      {/* The table lists the steps of installed plugins, so there is no row for this one before it is. */}
      {alreadyInstalled ? 'Change' : 'Once it is installed, change'} how a step starts in Settings › Lead › Plugin steps.
    </Note>}
  </>
}

/** What the notice says once it is done. */
const doneSentence = (inspected: Inspected, source: string | undefined, purpose: InstallPurpose): string => {
  if (inspected.update) {
    const to = named(inspected.version, inspected.source?.kind === 'git' ? inspected.source.commit : undefined)
    if (source && purpose === 'source') return `${inspected.name} updated from ${source}.`
    return to && to !== UNKNOWN_VERSION ? `${inspected.name} updated to ${to}.` : `${inspected.name} updated.`
  }
  return source && purpose === 'source' ? `${inspected.name} updated from ${source}.` : `${inspected.name} installed.`
}

/**
 * What the installed copy was agreed to do, when an update replaces one that
 * is running as agreed: a line the new version adds is marked New, and the
 * plugin stays stopped until this dialog is agreed to. Null when there is
 * nothing agreed to compare with.
 */
const agreedLines = (plugins: readonly PluginInstance[], inspected: Inspected): ReadonlySet<string> | null => {
  if (!inspected.alreadyInstalled) return null
  const installed = plugins.find(one => one.identity.id === inspected.id)
  return installed && installed.enabled && installed.state.type !== 'failed' ? new Set(describePermissions(installed.permissions)) : null
}
