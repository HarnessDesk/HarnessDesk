import { CustomizeNavigation } from '../panels/customize-navigation'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'

import {
  describePermissions,
  splitSessionKey,
  type CapabilityContribution,
  type PluginInstance,
  type PluginState,
  type ProjectPlugin,
} from '@harnessdesk/protocol'

import { DestinationBar, useDestinationPage } from '../panels/destination-page'
import { livePlugins, supersededPlugins } from '../lib/plugins'
import { useRuntime, useSnapshot, useStore } from '../state/context'
import { Slot } from '../slots/registry'
import {
  AgentIcon,
  AskAgentIcon,
  BranchIcon,
  CheckAllIcon,
  FolderIcon,
  GlobeIcon,
  HistoryIcon,
  HookIcon,
  MobileIcon,
  PanelIcon,
  PaperclipIcon,
  PinIcon,
  PlanIcon,
  PluginIcon,
  ResourceIcon,
  JobIcon,
  ResponsiveIcon,
  RetryIcon,
  SearchIcon,
  ServerIcon,
  ShieldIcon,
  SlashIcon,
  ToolIcon,
  TrashIcon,
} from './Icons'
import { InstallPlugin } from './InstallPlugin'
import { PluginSecrets } from './PluginSecrets'
import {
  Button,
  MenuItem,
  PageExplanation,
  PageOptions,
  Section,
  Card,
  CardContent,
  Chip,
  CodeText,
  EmptyState,
  Note,
  Row,
  RowValue,
  RowButton,
  Rows,
  Switch,
  Text,
  Toolbar,
} from '../design'
import { SchemaForm } from './SchemaForm'

/**
 * Plugins: a list, and a destination per plugin.
 *
 * A row is a sentence about something a plugin lets an agent do. A tool's wire
 * name — `browser_open` — is what you need to write a permission rule and not
 * what you need to read a list, so it lives behind a disclosure on this page
 * and on Permissions, the two places it is the answer, and nowhere else.
 */

/** The glyph for a contribution's kind — what it adds, at a glance. */
export const contributionIcon = (kind: CapabilityContribution['kind'], size = 14): ReactNode => {
  switch (kind) {
    case 'tool':
      return <ToolIcon size={size} />
    case 'command':
      return <SlashIcon size={size} />
    case 'context':
      return <PaperclipIcon size={size} />
    case 'hook':
      return <HookIcon size={size} />
    case 'ui':
      return <PanelIcon size={size} />
    case 'agent':
      return <AgentIcon size={size} />
    case 'resource':
      return <ResourceIcon size={size} />
    case 'flow': return <BranchIcon size={size} />
    case 'job':
      return <JobIcon size={size} />
  }
}

/** The wire name: what an agent actually calls, and what a rule is written against. */
export const describeContribution = (contribution: CapabilityContribution): string => {
  switch (contribution.kind) {
    case 'tool':
      return `${contribution.namespace.replace(/#\d+$/, '')}/${contribution.name}`
    case 'command':
      return `/${contribution.name}`
    case 'context':
      return contribution.label
    case 'hook':
      return `${contribution.event}${contribution.match ? ` · ${contribution.match.join(', ')}` : ''}`
    case 'ui':
      return `${contribution.slot} · ${contribution.label}`
    case 'agent':
      return contribution.displayName
    case 'resource':
      return contribution.label
    case 'flow': return contribution.name
    case 'job':
      return contribution.title
  }
}

/**
 * The same contribution as a sentence a person reads.
 *
 * Tools use their short title; their descriptions are model instructions.
 * Other contributions keep their description or a readable identifier.
 */
const contributionSentence = (contribution: CapabilityContribution): string => {
  if (contribution.kind === 'tool') return toolLabel(contribution)
  const described =
    'description' in contribution && typeof contribution.description === 'string'
      ? contribution.description.trim()
      : ''
  if (described) return described
  const bare =
    contribution.kind === 'command'
      ? contribution.name
      : describeContribution(contribution)
  const words = bare.replace(/[_/-]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** A tool's label is a name to scan; its description is the sentence below. */
const toolLabel = (contribution: Extract<CapabilityContribution, { kind: 'tool' }>): string => {
  const title = contribution.title?.trim()
  if (title) return title
  const words = contribution.name.replace(/[_-]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const KIND_LABEL: Record<CapabilityContribution['kind'], [string, string]> = {
  tool: ['tool', 'tools'],
  command: ['command', 'commands'],
  context: ['context source', 'context sources'],
  hook: ['hook', 'hooks'],
  ui: ['panel', 'panels'],
  agent: ['agent', 'agents'],
  resource: ['resource', 'resources'],
  flow: ['Flow', 'Flows'],
  job: ['job', 'jobs'],
}

const kindLabel = (kind: CapabilityContribution['kind'], count: number): string =>
  `${count} ${KIND_LABEL[kind][count === 1 ? 0 : 1]}`

/** What each kind is called as a heading — what the plugin lets someone do. */
const KIND_HEADING: Record<CapabilityContribution['kind'], string> = {
  tool: 'Tools',
  command: 'Commands',
  context: 'Context added to every turn',
  hook: 'Hooks',
  ui: 'Panels',
  agent: 'Agents',
  resource: 'Resources',
  flow: 'Flows',
  job: 'Jobs it can run',
}

/** When the desk last stopped a plugin for a limit, as its page says it. */
export const lastStopTime = (at: number, locale?: string): string =>
  new Date(at).toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export const stateLabel = (state: PluginState): string => {
  switch (state.type) {
    case 'unavailable':
      return 'Unavailable on this computer'
    case 'pending':
      return state.waitingFor.length > 0 ? `Waiting for ${state.waitingFor.join(', ')}` : 'Waiting'
    case 'failed':
      return 'Failed'
    case 'active':
      return 'Active'
    case 'loading':
      return 'Loading'
    case 'unloading':
      return 'Unloading'
    case 'disposed':
      return 'Disposed'
  }
}

/**
 * The glyph for a built-in plugin.
 *
 * Twelve identical puzzle pieces is a list you have to read every row of. A
 * plugin that draws what it does is findable at a glance, and the puzzle piece
 * goes back to meaning what it should: something that came from outside.
 */
const PLUGIN_GLYPH: Record<string, (props: { size?: number }) => ReactNode> = {
  consult: (props) => <AskAgentIcon {...props} />,
  computer: (props) => <PanelIcon {...props} />,
  servers: (props) => <ServerIcon {...props} />,
  android: (props) => <MobileIcon {...props} />,
  browser: (props) => <GlobeIcon {...props} />,
  checkpoint: (props) => <HistoryIcon {...props} />,
  files: (props) => <FolderIcon {...props} />,
  git: (props) => <BranchIcon {...props} />,
  guardrails: (props) => <ShieldIcon {...props} />,
  search: (props) => <SearchIcon {...props} />,
  simulator: (props) => <ResponsiveIcon {...props} />,
  tests: (props) => <CheckAllIcon {...props} />,
  todo: (props) => <PlanIcon {...props} />,
  web: (props) => <GlobeIcon {...props} />,
}

const pluginGlyph = (plugin: PluginInstance, size: number): ReactNode => {
  const draw = PLUGIN_GLYPH[plugin.identity.id]
  return draw ? draw({ size }) : <PluginIcon size={size} />
}

const originLabel = (plugin: PluginInstance): string =>
  plugin.identity.source.kind === 'builtin'
    ? 'Built in'
    : plugin.identity.source.kind === 'npm'
      ? 'npm'
      : 'Installed'

/** What a plugin contributes, counted by kind, in a stable order. */
const contributionCounts = (plugin: PluginInstance): [CapabilityContribution['kind'], number][] => {
  const counts = new Map<CapabilityContribution['kind'], number>()
  for (const contribution of plugin.contributions) {
    counts.set(contribution.kind, (counts.get(contribution.kind) ?? 0) + 1)
  }
  const order: CapabilityContribution['kind'][] = ['tool', 'command', 'context', 'hook', 'ui', 'agent', 'resource', 'job', 'flow']
  return order.filter((kind) => counts.has(kind)).map((kind) => [kind, counts.get(kind) ?? 0])
}

const PluginToggle = ({ plugin }: { plugin: PluginInstance }) => {
  const store = useStore()
  return (
    <span onClick={(event) => event.stopPropagation()}>
      <Switch
        aria-label={plugin.enabled ? `Disable ${plugin.identity.name}` : `Enable ${plugin.identity.name}`}
        checked={plugin.enabled}
        onCheckedChange={(next) => void store.setPluginEnabled(plugin.identity.id, next)}
      />
    </span>
  )
}

/**
 * Allow proposed APIs: whether plugins that ask for APIs still being worked
 * out may run. A released build asks the person; a build run from source
 * always lets them, and says so rather than offering a switch that does
 * nothing.
 */
const ProposedApiSection = () => {
  const store = useStore()
  const { proposedApi: state, pluginReload: reload } = useSnapshot()
  if (!state && !reload) return null
  return (
    <Section title="Developer" level="heading" data-plugin-section="developer">
      <Rows>
        {state && (
          <Row
            title="Allow proposed APIs"
            desc={state.packaged
              ? 'Plugins that ask for them may use APIs that can change or be removed in any update.'
              : 'Always on in a build run from source.'}
            control={
              <Switch
                aria-label="Allow proposed APIs"
                checked={state.allowed}
                disabled={!state.packaged}
                onCheckedChange={(next) => void store.setProposedApi(next)}
              />
            }
          />
        )}
        {reload && (
          <Row
            title="Reload from the command line"
            desc={reload.packaged
              ? <>Each save of a plugin you installed from a folder loads when <CodeText as="code">harnessdesk plugin dev</CodeText> asks. A changed manifest still asks you first.</>
              : 'Always on in a build run from source.'}
            control={
              <Switch
                aria-label="Reload from the command line"
                checked={reload.allowed}
                disabled={!reload.packaged}
                onCheckedChange={(next) => void store.setPluginReload(next)}
              />
            }
          />
        )}
      </Rows>
    </Section>
  )
}

/** The word for where a project's plugin stands, in its row's chip; a ready one has none. */
const PROJECT_STATE: Record<Exclude<ProjectPlugin['state'], 'ready'>, string> = {
  builtin: 'Built in',
  missing: 'Not installed',
  outOfRange: 'Other version',
  mismatch: 'Other build',
  refused: 'Refused',
}

/** A host reason, written to follow a plugin's id, as a row's sentence: "it is not installed" reads "It is not installed." */
const reasonSentence = (reason: string): string =>
  `${/^[a-z]+\s/.test(reason) ? `${reason[0]!.toUpperCase()}${reason.slice(1)}` : reason}.`

/**
 * This project: the plugins the open project's `.harnessdesk/plugins.json`
 * names, each as it stands on this desk. A row that is not ready says why,
 * and one the project says where to get carries Install — the same consent
 * dialog as any install, held to the project's range and build.
 */
const ProjectPluginsSection = ({ marked, onInstall }: { marked: boolean; onInstall: (row: { readonly id: string; readonly source: string }) => void }) => {
  const { projectPlugins: project, plugins } = useSnapshot()
  if (!project || (!project.exists && !project.problem)) return null
  const installed = (id: string) => plugins.find((plugin) => plugin.identity.id === id)
  return (
    <Section title="This project" level="heading" description=".harnessdesk/plugins.json" data-plugin-section="project">
      <Rows>
        {project.problem && <Row kind="record" title="The file does not read" desc={reasonSentence(project.problem)}
          titleChip={<Chip state="broken" label="Refused" />} />}
        {project.plugins.map((entry) => {
          const plugin = installed(entry.id)
          // A missing plugin with somewhere to get it from is said by its chip and its Install button.
          const desc = entry.reason && !(entry.state === 'missing' && entry.install) ? reasonSentence(entry.reason) : null
          const chip = entry.state === 'ready' ? null
            : entry.state === 'refused' ? <Chip state="broken" label={PROJECT_STATE.refused} />
            : entry.state === 'builtin' ? <Chip tone="neutral" label={PROJECT_STATE.builtin} />
            : <Chip tone="warning" label={PROJECT_STATE[entry.state]} />
          return (
            <Row
              key={entry.id}
              data-project-plugin={entry.id}
              data-project-state={entry.state}
              kind="record"
              mark={marked ? (plugin ? pluginGlyph(plugin, 16) : <PluginIcon size={16} />) : undefined}
              title={plugin?.identity.name ?? entry.id}
              {...(chip ? { titleChip: chip } : {})}
              {...(desc ? { desc } : {})}
              control={
                <>
                  {entry.state === 'ready' && entry.installedVersion && <RowValue>{entry.installedVersion}</RowValue>}
                  {entry.install && (entry.state === 'missing' || entry.state === 'outOfRange' || entry.state === 'mismatch') && (
                    <Button variant="outline" size="sm" title={`Install from ${entry.install}`}
                      onClick={() => onInstall({ id: entry.id, source: entry.install! })}>Install</Button>
                  )}
                </>
              }
            />
          )
        })}
      </Rows>
    </Section>
  )
}

/**
 * A copy on disk that the app now ships itself.
 *
 * It carries no toggle: turning it on is not a thing the user should be able
 * to do, because the built-in of the same id would then be shadowed by an
 * older revision. The one honest action is to remove it, and the row says why
 * it is here so that removing it does not feel like guesswork.
 */
const SupersededRow = ({ plugin, marked }: { plugin: PluginInstance; marked: boolean }) => {
  const store = useStore()
  const [busy, setBusy] = useState(false)
  const where = plugin.identity.source.kind === 'local' ? plugin.identity.source.path : null
  return (
    <Row
      mark={marked ? pluginGlyph(plugin, 16) : undefined}
      kind="record"
      title={plugin.identity.name}
      desc={`Superseded by the built-in ${plugin.identity.name}, which does the same job. This copy is switched off${
        where ? ` and still on disk, installed from ${where}` : ''
      }.`}
      control={
        <>
          <RowValue>Superseded</RowValue>
          <Button variant="outline" size="sm"
            disabled={busy}
            onClick={() => {
              setBusy(true)
              void store.uninstallPlugin(plugin.identity.id).finally(() => setBusy(false))
            }}
          >
            {busy ? 'Removing…' : 'Remove'}
          </Button>
        </>
      }
    />
  )
}

/* --- one plugin ---------------------------------------------------------- */

const PluginPage = ({ plugin, onBack }: { plugin: PluginInstance; onBack: () => void }) => {
  const store = useStore()
  const projectOpen = useSnapshot().projectPlugins !== null
  // The wire names are off until asked for. They are the answer on exactly two
  // screens; everywhere else they teach a vocabulary nobody needs.
  const [wire, setWire] = useState(false)
  const [updating, setUpdating] = useState<string | null>(null)
  const localSource = plugin.identity.source.kind === 'local' ? plugin.identity.source.path ?? null : null
  const unavailable = plugin.state.type === 'unavailable' ? plugin.state : null
  const counts = contributionCounts(plugin)
  const grants = describePermissions(plugin.permissions)
  const byKind = useMemo(() => {
    const groups = new Map<CapabilityContribution['kind'], CapabilityContribution[]>()
    for (const contribution of plugin.contributions) {
      groups.set(contribution.kind, [...(groups.get(contribution.kind) ?? []), contribution])
    }
    return counts.map(([kind]) => [kind, groups.get(kind) ?? []] as const)
  }, [plugin.contributions, counts])

  return (
    <>
      <DestinationBar place={plugin.identity.name}
        more={close => <>
          {localSource && <MenuItem
            label="Update from source" icon={<RetryIcon size={16} />}
            title={`Reinstall from ${localSource}`}
            onSelect={() => { setUpdating(localSource); close() }} />}
          {plugin.identity.source.kind !== 'builtin' && projectOpen && <MenuItem
            label="Pin to this project" icon={<PinIcon size={16} />}
            title="Writes its version range, build and source into this project's .harnessdesk/plugins.json, so another computer installs the same one"
            onSelect={() => { void store.pinPluginToProject(plugin.identity.id); close() }} />}
          {plugin.identity.source.kind !== 'builtin' && <MenuItem label="Uninstall" icon={<TrashIcon size={16} />} danger
            onSelect={() => { void store.uninstallPlugin(plugin.identity.id); onBack(); close() }} />}
        </>} />
      <PageOptions title={plugin.identity.name}><Toolbar><Button variant="ghost" size="sm" onClick={onBack}>Back to Plugins</Button>{pluginGlyph(plugin, 16)}</Toolbar></PageOptions>
      {plugin.identity.description && <PageExplanation>{plugin.identity.description}</PageExplanation>}
      {updating && <InstallPlugin source={updating} onClose={() => setUpdating(null)} />}
      <Rows><Row
        title={stateLabel(plugin.state)}
        desc={unavailable?.reason}
        {...(plugin.identity.source.kind === 'builtin' ? { titleChip: <Chip tone="neutral">Built in</Chip> } : {})}
        control={unavailable ? undefined : <PluginToggle plugin={plugin} />}
      /></Rows>
      {(plugin.identity.source.kind === 'builtin'
        ? plugin.identity.version && `Version ${plugin.identity.version}`
        : `${originLabel(plugin)}${plugin.identity.version ? ` · ${plugin.identity.version}` : ''}`) && (
        <PageExplanation>{plugin.identity.source.kind === 'builtin'
          ? `Version ${plugin.identity.version}`
          : `${originLabel(plugin)}${plugin.identity.version ? ` · ${plugin.identity.version}` : ''}`}</PageExplanation>
      )}

      {plugin.state.type === 'failed' && (
        <Section level="heading" title="Why it did not load">
          <Rows>
            <Row title={stateLabel(plugin.state)} desc={plugin.state.message} />
          </Rows>
        </Section>
      )}

      {/* The desk stopped its process for a limit and started it again: why
          stays here until the plugin is turned off, updated or removed. Once
          it waits for the person instead, the failure above says it. */}
      {plugin.lastStop && plugin.state.type !== 'failed' && (
        <Section level="heading" title="Last stopped">
          <Rows>
            <Row title={plugin.lastStop.reason} desc={`${lastStopTime(plugin.lastStop.at)}, then started again`} />
          </Rows>
        </Section>
      )}

      {byKind.some(([kind]) => kind === 'tool' || kind === 'command') && <Section title="Display">
        <Rows><Row title="Tool names" control={<Switch aria-label="Show tool names" checked={wire} onCheckedChange={setWire} />} /></Rows>
      </Section>}
      {byKind.map(([kind, entries]) => (
        <Section level="heading" key={kind} title={KIND_HEADING[kind]}>
          <Rows>
            {entries.map((contribution) => (
              contribution.kind === 'tool' ? (
                <Row
                  key={contribution.id}
                  title={wire ? <CodeText>{describeContribution(contribution)}</CodeText> : toolLabel(contribution)}
                  desc={contribution.description}
                />
              ) : (
                <Row
                  key={contribution.id}
                  title={contributionSentence(contribution)}
                  control={
                    wire && contribution.kind === 'command' ? (
                      <Text role="meta"><CodeText>{describeContribution(contribution)}</CodeText></Text>
                    ) : undefined
                  }
                />
              )
            ))}
          </Rows>
        </Section>
      ))}

      <Section title="Access" level="heading">
        <Rows>
          {/* `describePermissions` never answers with nothing — a plugin holding
              no grant gets the sentence saying so — so there is no empty case to
              carry here. The key takes the index because two identical lines are
              still reachable: two secrets may share a label. */}
          {grants.map((grant, at) => (
            <Row key={`${at}-${grant}`} title={grant} />
          ))}
        </Rows>
      </Section>

      <PluginSecrets plugin={plugin} />

      {plugin.configSchema && (
        <Section title="Configuration">
          <Card radius="lg">
            <CardContent>
              <SchemaForm
                schema={plugin.configSchema}
                value={plugin.config ?? {}}
                onSubmit={(next) => void store.configurePlugin(plugin.identity.id, next)}
              />
            </CardContent>
          </Card>
        </Section>
      )}

      <Section level="heading" title="About">
        <Rows>
          <Row title="Identifier" control={<Text role="meta"><CodeText>{plugin.identity.id}</CodeText></Text>} />
          <Row
            title="Source"
            control={
              <RowValue>
                {originLabel(plugin)}
                {plugin.identity.source.kind === 'local' && plugin.identity.source.path
                  ? ` · ${plugin.identity.source.path}`
                  : ''}
              </RowValue>
            }
          />
        </Rows>
      </Section>
    </>
  )
}

/**
 * Every kind of contribution, once.
 *
 * The kind filter's options and the list of kinds asked of the host are the
 * same list, and were about to be two: a kind added to one and not the other
 * is a kind that quietly stops being listed under "here".
 */
const CAP_KINDS: readonly { readonly value: CapabilityContribution['kind']; readonly label: string }[] = [
  { value: 'tool', label: 'Tools' },
  { value: 'hook', label: 'Hooks' },
  { value: 'context', label: 'Context' },
  { value: 'command', label: 'Commands' },
  { value: 'ui', label: 'Panels' },
  { value: 'agent', label: 'Agents' },
  { value: 'resource', label: 'Resources' },
]

/** Where a contribution applies, as the words on the row. */
const scopeSentence = (scope: CapabilityContribution['scope']): string => {
  switch (scope.kind) {
    case 'global':
      return 'everywhere'
    case 'workspace':
      return `only in ${scope.root}`
    case 'agent':
      return `only for ${scope.runtime}`
    case 'session':
      return 'only in one conversation'
    case 'turn':
      return 'only for one turn'
  }
}

/* --- the page ------------------------------------------------------------ */

export interface PluginsSectionProps {
  readonly section: 'installed' | 'capabilities'
  readonly id: string | null
  readonly onSection: (section: 'installed' | 'capabilities') => void
  readonly onPlugin: (id: string | null) => void
}

export const PluginsSection = (props: PluginsSectionProps) => <PluginsBody {...props} />

const PluginsBody = ({ section, id: openId, onSection, onPlugin: setOpenId }: PluginsSectionProps) => {
  const { owner, active } = useDestinationPage()
  const store = useStore()
  const tab = section === 'installed' ? 'list' : 'capabilities'
  const setTab = (next: 'list' | 'capabilities'): void => onSection(next === 'list' ? 'installed' : 'capabilities')
  const snapshot = useSnapshot()
  const [query, setQuery] = useState('')
  const [capQuery, setCapQuery] = useState('')
  const [capKind, setCapKind] = useState<CapabilityContribution['kind'] | 'all'>('all')
  /**
   * Whether the list is everything plugins contribute or only what applies
   * where you are standing.
   *
   * Two different questions, and until now only the first had an answer. A
   * contribution carries a scope, and the renderer is pushed every one of
   * them without regard to it — so a tool a plugin offers to one conversation
   * has always been listed here as though every agent could call it. `here`
   * asks the host, which is the only thing that evaluates a scope.
   */
  const [capWhere, setCapWhere] = useState<'anywhere' | 'here'>('anywhere')
  const [capHere, setCapHere] = useState<readonly CapabilityContribution[] | null>(null)
  const [installing, setInstalling] = useState(false)
  useEffect(() => { if (!active) setInstalling(false) }, [active])
  // What the open project names, asked again when the project changes.
  const [projectInstall, setProjectInstall] = useState<{ readonly id: string; readonly source: string } | null>(null)
  const projectRoot = snapshot.workspace?.path
  useEffect(() => {
    if (!active) { setProjectInstall(null); return }
    void store.loadProjectPlugins()
  }, [active, projectRoot, store])

  // What the roster is, and what a built-in of the same id has taken over.
  // Both come from one place, so the count in the sidebar, the count in the
  // settings nav and the count on this tab cannot drift apart.
  const supersededIds = useMemo(
    () => new Set(supersededPlugins(snapshot.plugins).map((plugin) => plugin.instanceId)),
    [snapshot.plugins],
  )

  const matching = useMemo(
    () =>
      snapshot.plugins
        .filter((plugin) =>
          `${plugin.identity.name} ${plugin.identity.id} ${plugin.identity.description ?? ''}`
            .toLowerCase()
            .includes(query.toLowerCase()),
        )
        .sort((a, b) => a.identity.name.localeCompare(b.identity.name, undefined, { numeric: true })),
    [snapshot.plugins, query],
  )
  const plugins = matching.filter((plugin) => !supersededIds.has(plugin.instanceId))
  const superseded = matching.filter((plugin) => supersededIds.has(plugin.instanceId))
  const builtins = plugins.filter((plugin) => plugin.identity.source.kind === 'builtin')
  const sourcedPlugins = plugins.filter((plugin) => plugin.identity.source.kind !== 'builtin')
  const marked = snapshot.plugins.some((plugin) => Boolean(PLUGIN_GLYPH[plugin.identity.id]))

  const open = openId ? (snapshot.plugins.find((plugin) => plugin.instanceId === openId) ?? null) : null
  // A plugin removed while its page is up goes back to the list.
  useEffect(() => {
    if (!active || !openId || open) return
    if (owner === 'destination:plugins') store.replaceDestination({ kind: 'plugins', section, id: null })
    else setOpenId(null)
  }, [active, owner, openId, open, section, store, setOpenId])

  const runtime = useRuntime()
  const pluginToolsReach = runtime.capabilities.pluginTools
  const pluginRow = (plugin: PluginInstance) => {
    const unavailable = plugin.state.type === 'unavailable' ? plugin.state : null
    return (
      <RowButton
        key={plugin.instanceId}
        data-plugin-id={plugin.instanceId}
        data-plugin-name={plugin.identity.name}
        mark={marked ? pluginGlyph(plugin, 16) : undefined}
        onClick={() => setOpenId(plugin.instanceId)}
        kind="record"
        title={plugin.identity.name}
        titleChip={unavailable ? <Chip tone="neutral" label="Unavailable" /> : undefined}
        desc={unavailable?.reason ?? plugin.identity.description}
        action={unavailable ? undefined : <PluginToggle plugin={plugin} />}
        control={
          <>
            {plugin.state.type === 'failed' && <Chip state="broken" label="Failed" />}
            {plugin.identity.source.kind !== 'builtin' && <RowValue>{originLabel(plugin)}</RowValue>}
          </>
        }
      />
    )
  }

  /* The host's answer for "here", fetched when the question changes.
     `capability/list` takes one kind, so "all kinds" is a fan-out — these are
     local calls on a settings page, made when a filter moves rather than on
     every render, and one refusal must not leave the list looking empty. */
  const workspaceRoot = snapshot.workspace?.path
  const activeRuntime = snapshot.activeRuntime
  /* From the key, not from the session map. A conversation is the active one
     before its session object has been read in, and the map's answer is
     `undefined` for that whole window — so the scope went to the host without
     a `sessionId` and session-scoped contributions were quietly left out of
     the answer. The key carries the id; splitting it cannot be early. */
  const activeSessionId = snapshot.activeSessionKey
    ? splitSessionKey(snapshot.activeSessionKey).id
    : undefined
  useEffect(() => {
    if (!active) return
    if (capWhere !== 'here') {
      setCapHere(null)
      return
    }
    let live = true
    const scope = {
      ...(workspaceRoot ? { workspaceRoot } : {}),
      ...(activeRuntime ? { runtime: activeRuntime } : {}),
      ...(activeSessionId ? { sessionId: activeSessionId } : {}),
    }
    const wanted = capKind === 'all' ? CAP_KINDS.map((one) => one.value) : [capKind]
    void Promise.all(wanted.map((kind) => store.listCapabilities(kind, scope))).then((answers) => {
      if (live) setCapHere(answers.flat())
    })
    return () => {
      live = false
    }
  }, [active, store, capWhere, capKind, workspaceRoot, activeRuntime, activeSessionId])

  const filteredContributions = useMemo(() => {
    /* `here` is the host's list, already scoped and already of the right
       kind; `anywhere` is the pushed one, which has to be narrowed by kind
       here. A pending `here` shows nothing rather than the unscoped list —
       drawing the wrong answer while the right one is in flight is how a
       filter comes to be distrusted. */
    let list = capWhere === 'here' ? (capHere ?? []) : snapshot.contributions
    /* Filtered by kind either way. Skipping it under `here` on the grounds
       that the host had already filtered was true only once the answer
       landed: changing the kind leaves the *previous* kind's answer in hand
       until the new request returns, and for that window the list showed
       hooks and panels under "Tools". Both reviewers found it. Filtering
       again is a no-op on a fresh answer and the whole fix on a stale one. */
    if (capKind !== 'all') list = list.filter((c) => c.kind === capKind)
    if (capQuery.trim()) {
      const needle = capQuery.toLowerCase()
      list = list.filter((c) =>
        contributionSentence(c).toLowerCase().includes(needle)
        || ('description' in c && typeof c.description === 'string' && c.description.toLowerCase().includes(needle))
        || ('name' in c && typeof c.name === 'string' && c.name.toLowerCase().includes(needle))
        || c.owner.toLowerCase().includes(needle),
      )
    }
    return list
  }, [snapshot.contributions, capHere, capWhere, capKind, capQuery])

  const byKind = useMemo(() => {
    const groups = new Map<CapabilityContribution['kind'], CapabilityContribution[]>()
    for (const contribution of filteredContributions) {
      groups.set(contribution.kind, [...(groups.get(contribution.kind) ?? []), contribution])
    }
    return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [filteredContributions])

  const pluginName = useCallback(
    (owner: string) =>
      snapshot.plugins.find((plugin) => plugin.instanceId === owner)?.identity.name ?? owner,
    [snapshot.plugins],
  )

  if (open) return <PluginPage plugin={open} onBack={() => setOpenId(null)} />

  return (
    <>
      <DestinationBar place="Customize" />
      <PageOptions title="Customize" action={tab === 'list' ? { label: 'Add plugin', run: () => setInstalling(true) } : undefined} />
      <CustomizeNavigation section="plugins" />
      <PageOptions search={tab === 'list' ? { label: 'Search plugins', value: query, change: setQuery }
          : { label: 'Search capabilities', value: capQuery, change: setCapQuery }}
        choices={[
          { id: 'section', label: 'Plugin sections', value: section, mode: 'menu', showCount: true,
            items: [
              { value: 'installed', label: 'Installed', count: livePlugins(snapshot.plugins).length },
              { value: 'capabilities', label: 'Capabilities', count: snapshot.contributions.length },
            ], change: value => setTab(value === 'installed' ? 'list' : 'capabilities') },
          ...(tab === 'list' ? [] : [
            { id: 'kind', label: 'Filter by kind', value: capKind, items: [{ value: 'all', label: 'All kinds' }, ...CAP_KINDS],
              change: (value: string) => setCapKind(value as CapabilityContribution['kind'] | 'all') },
            { id: 'where', label: 'Where it applies', value: capWhere,
              items: [{ value: 'anywhere', label: 'Anywhere' }, { value: 'here', label: 'Applies here' }],
              change: (value: string) => setCapWhere(value as 'anywhere' | 'here') },
          ]),
        ]} />
      <PageExplanation>{pluginToolsReach
        ? 'Tools, guardrails, context and panels for every runtime in this workspace.'
        : `Tools, guardrails, context and panels. ${runtime.presentation.name} does not take them in the session request, so they reach it only through its own configuration.`}</PageExplanation>

      {active && installing && <InstallPlugin onClose={() => setInstalling(false)} />}
      {active && projectInstall && <InstallPlugin source={projectInstall.source} projectPlugin={projectInstall.id} onClose={() => setProjectInstall(null)} />}

      {tab === 'list' ? (
        <>
          {!query && <ProjectPluginsSection marked={marked} onInstall={setProjectInstall} />}
          {builtins.length > 0 && <>
            <Section title="Built in" level="heading" data-plugin-origin-group="builtin"><Rows>{builtins.map(pluginRow)}</Rows></Section>
          </>}
          {sourcedPlugins.length > 0 && <Rows>{sourcedPlugins.map(pluginRow)}</Rows>}
          {plugins.length === 0 && superseded.length === 0 && (
            <Rows><EmptyState variant="row" title={query ? 'No plugin matches' : 'No plugins are loaded'} /></Rows>
          )}
          {superseded.length > 0 && (
            <Rows>{superseded.map((plugin) => <SupersededRow key={plugin.instanceId} plugin={plugin} marked={marked} />)}</Rows>
          )}
          {!query && <ProposedApiSection />}
        </>
      ) : (
        <>
          <PageExplanation>Everything plugins add right now.</PageExplanation>
          {byKind.length === 0 && (
            <Rows>
              <EmptyState variant="row"
                title={
                  capWhere === 'here' && capHere === null
                    ? 'Asking the host…'
                    : capWhere === 'here'
                      ? 'Nothing applies here'
                      : capQuery || capKind !== 'all'
                        ? 'Nothing matches'
                        : 'Nothing is contributed'
                }
              />
            </Rows>
          )}
          {byKind.map(([kind, entries]) => (
            <Section level="heading" key={kind} title={kindLabel(kind, entries.length)}
              description={kind === 'tool' && pluginToolsReach ? 'Reaches runtime' : undefined}>
              <Rows>
                {entries.map((contribution) => (
                  <RowButton
                    key={contribution.id}
                    onClick={() => {
                      const owner = snapshot.plugins.find(
                        (plugin) => plugin.instanceId === contribution.owner,
                      )
                      if (owner) setOpenId(owner.instanceId)
                    }}
                    kind="record"
                    mark={contributionIcon(contribution.kind, 15)}
                    title={contribution.kind === 'tool'
                      ? <span title={contribution.description}>{toolLabel(contribution)}</span>
                      : contributionSentence(contribution)}
                    /* A narrowed scope varies; global rows only name their owner. */
                    desc={
                      contribution.scope.kind === 'global'
                        ? pluginName(contribution.owner)
                        : `${pluginName(contribution.owner)} · ${scopeSentence(contribution.scope)}`
                    }
                    titleChip={contribution.kind === 'tool' && !pluginToolsReach
                      ? <Chip state="available" label="Own config only" />
                      : undefined}
                  />
                ))}
              </Rows>
            </Section>
          ))}
        </>
      )}
      <Slot name="settings.section" />
    </>
  )
}
