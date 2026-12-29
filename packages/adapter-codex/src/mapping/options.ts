import type { CodexProtocol } from '@harnessdesk/codex'
import {
  findOption,
  OptionRefusedError,
  refuseOptionValue,
  type CeilingControl,
  type CeilingLevel,
  type ConfigOption,
  type GrantControl,
  type OptionChoice,
  type OptionValue,
  type SessionSettings,
  type WriteRootsReadback,
} from '@harnessdesk/protocol'

/**
 * Codex's controls ↔ the capability surface.
 *
 * Pure functions over two inputs: the thread's current settings, as Codex
 * reports them, and the catalogue of what Codex offers — models, collaboration
 * modes, permission profiles. Everything the renderer shows for a Codex
 * session is computed here, and nothing outside this file knows that a
 * profile is spelled `:workspace`.
 *
 * The option ids are stable and documented because presets and commands key
 * on them: `model`, `effort`, `mode`, `permissions`, `approvals`,
 * `approvalsReviewer`, `serviceTier`. Runtime-wide feature flags are
 * `feature.<name>`.
 */

type Model = CodexProtocol.v2.Model
type ModeMask = CodexProtocol.v2.CollaborationModeMask
type Profile = CodexProtocol.v2.PermissionProfileSummary
type AskForApproval = CodexProtocol.v2.AskForApproval
type ApprovalsReviewer = CodexProtocol.v2.ApprovalsReviewer
type ReasoningEffort = CodexProtocol.ReasoningEffort
type ThreadSettings = CodexProtocol.v2.ThreadSettings

/** What Codex offers, fetched once and refreshed when the account changes. */
export interface Catalog {
  readonly models: readonly Model[]
  readonly modes: readonly ModeMask[]
  readonly profiles: readonly Profile[]
  /** Tool-specific reviewer configuration, resolved by Codex for this folder. */
  readonly apps?: CodexProtocol.v2.Config['apps']
  /**
   * A managed configuration's limits on what a user may choose, or null when
   * nothing is managed. When present, a choice outside the allowed set is
   * shown disabled with a reason rather than removed — an enterprise policy is
   * information the user should see, not a silent gap.
   */
  readonly requirements?: CodexProtocol.v2.ConfigRequirements | null
  /**
   * Why Codex could not read its vendor's catalogue, when it could not — in
   * which case `models` is the fallback compiled into this build, and the
   * model option says so. See `catalogWarningIn`.
   */
  readonly warning?: string | null
  /**
   * On Windows, whether Codex's own sandbox is set up there; absent anywhere
   * else. Without it Codex cannot hold a command or an edit to the project,
   * so it asks before edits that Workspace write would otherwise make on its
   * own (#2699), and the choice says so.
   */
  readonly windowsSandbox?: CodexProtocol.v2.WindowsSandboxReadiness
}

/**
 * The thread's settings as Codex reports them, kept in Codex's own vocabulary
 * so a `thread/settings/updated` notification can replace it wholesale.
 */
export interface ThreadState {
  readonly cwd: string
  readonly workspaceRoots: readonly string[]
  readonly model: string
  readonly modelProvider: string
  readonly effort: ReasoningEffort | null
  readonly approvalPolicy: AskForApproval
  readonly approvalsReviewer: ApprovalsReviewer
  /** The active profile id, derived from the legacy sandbox field when Codex reports none. */
  readonly permissions: string
  /**
   * The sandbox Codex reports when no profile is active: one the
   * configuration's `sandbox_mode` set up, or a policy another client put the
   * thread under. Null while a profile is active. `permissions` then names
   * the built-in profile of the same kind, which is not the same sandbox: a
   * thread started on that profile loses the configuration's network access
   * and writable roots (measured on 0.145.0 and 0.155.0).
   */
  readonly sandbox: CodexProtocol.v2.SandboxPolicy | null
  readonly serviceTier: string | null
  readonly mode: CodexProtocol.ModeKind
}

type StartLike = Pick<
  CodexProtocol.v2.ThreadStartResponse,
  | 'cwd'
  | 'runtimeWorkspaceRoots'
  | 'model'
  | 'modelProvider'
  | 'serviceTier'
  | 'approvalPolicy'
  | 'approvalsReviewer'
  | 'sandbox'
  | 'activePermissionProfile'
  | 'reasoningEffort'
>

/**
 * `thread/start` does not report the collaboration mode, and a fresh thread is
 * in Codex's default mode until told otherwise; `thread/settings/updated`
 * corrects this the first time anything changes.
 */
export const stateFromStartResponse = (response: StartLike): ThreadState => ({
  cwd: response.cwd,
  workspaceRoots: [...response.runtimeWorkspaceRoots],
  model: response.model,
  modelProvider: response.modelProvider,
  effort: response.reasoningEffort,
  approvalPolicy: response.approvalPolicy,
  approvalsReviewer: response.approvalsReviewer,
  permissions: response.activePermissionProfile?.id ?? profileForSandbox(response.sandbox),
  sandbox: response.activePermissionProfile ? null : response.sandbox,
  serviceTier: response.serviceTier,
  mode: 'default',
})

export const stateFromThreadSettings = (
  settings: ThreadSettings,
  previous: ThreadState,
): ThreadState => ({
  cwd: settings.cwd,
  workspaceRoots: previous.workspaceRoots,
  model: settings.model,
  modelProvider: settings.modelProvider,
  effort: settings.effort,
  approvalPolicy: settings.approvalPolicy,
  approvalsReviewer: settings.approvalsReviewer,
  permissions: settings.activePermissionProfile?.id ?? profileForSandbox(settings.sandboxPolicy),
  sandbox: settings.activePermissionProfile ? null : settings.sandboxPolicy,
  serviceTier: settings.serviceTier,
  mode: settings.collaborationMode.mode,
})

/**
 * The state a *new* thread would start in, from the effective configuration —
 * used to declare options before any session exists, so the composer can show
 * the model picker for the next conversation.
 *
 * The config's model can name something the installed Codex does not serve
 * (a config written for a newer CLI); the catalogue's default is used then,
 * because offering a model the backend would refuse is a trap, not a choice.
 */
export const stateFromConfig = (
  config: Pick<
    CodexProtocol.v2.Config,
    | 'model'
    | 'sandbox_workspace_write'
    | 'sandbox_mode'
    | 'model_provider'
    | 'model_reasoning_effort'
    | 'approval_policy'
    | 'approvals_reviewer'
    | 'service_tier'
  >,
  catalog: Catalog,
  cwd: string,
): ThreadState => {
  const configured = config.model
  const model =
    (configured && catalog.models.find((entry) => entry.id === configured)) ||
    catalog.models.find((entry) => entry.isDefault) ||
    catalog.models[0]
  const written = config.sandbox_workspace_write
  const sandbox: CodexProtocol.v2.SandboxPolicy =
    config.sandbox_mode === 'read-only'
      ? { type: 'readOnly', networkAccess: false }
      : config.sandbox_mode === 'danger-full-access'
        ? { type: 'dangerFullAccess' }
        : {
            type: 'workspaceWrite',
            writableRoots: [...(written?.writable_roots ?? [])],
            networkAccess: written?.network_access ?? false,
            excludeTmpdirEnvVar: written?.exclude_tmpdir_env_var ?? false,
            excludeSlashTmp: written?.exclude_slash_tmp ?? false,
          }
  return {
    cwd,
    workspaceRoots: [cwd],
    model: model?.id ?? configured ?? '',
    modelProvider: config.model_provider ?? 'openai',
    effort: config.model_reasoning_effort ?? model?.defaultReasoningEffort ?? null,
    approvalPolicy: config.approval_policy ?? 'on-request',
    approvalsReviewer: config.approvals_reviewer ?? 'user',
    permissions: profileForSandbox(sandbox),
    sandbox,
    serviceTier: config.service_tier ?? model?.defaultServiceTier ?? null,
    mode: 'default',
  }
}

/**
 * Says, on the model option, when `stateFromConfig` had to substitute.
 *
 * The shared `config.toml` is written by every Codex client on the machine,
 * and the newest one — the desktop app, usually — names models the CLI
 * HarnessDesk runs may not serve yet. Substituting the default silently
 * looks like the app ignoring the user's settings; a line on the control
 * turns it into the one fact that explains the whole list.
 */
export const noteUnservedModel = (
  options: readonly ConfigOption[],
  configured: string | null | undefined,
  catalog: Catalog,
): ConfigOption[] => {
  if (!configured || catalog.models.some((entry) => entry.id === configured)) return [...options]
  const note = `Your Codex configuration names ${configured}, which this Codex does not offer. Its default is selected instead; a newer Codex may offer it.`
  return options.map((option) =>
    option.id === 'model'
      ? { ...option, description: option.description ? `${option.description} ${note}` : note }
      : option,
  )
}

/**
 * Draft values applied to a would-be thread, one at a time and validated
 * against the options that state declares — the same refusal a live session
 * would give. Changing the model without naming an effort resets the effort,
 * so the new model's own default shows instead of a level it may not support.
 */
export const overlayDraftValues = (
  state: ThreadState,
  values: Readonly<Record<string, OptionValue>>,
  catalog: Catalog,
): ThreadState => {
  let next = state
  for (const [id, value] of Object.entries(values)) {
    const option = findOption(sessionOptions(next, catalog), id)
    if (!option) throw new OptionRefusedError(`Codex has no session option named ${JSON.stringify(id)}.`, id, value, true)
    const refusal = refuseOptionValue(option, value)
    if (refusal) throw new OptionRefusedError(refusal, id, value, false)
    const text = value as string
    switch (id) {
      case 'model': {
        // Keep the effort when the new model supports it — Codex applies the
        // configured effort across models — and fall back to the new model's
        // default (effort: null) when it does not.
        const supported = catalog.models
          .find((entry) => entry.id === text)
          ?.supportedReasoningEfforts.some((entry) => entry.reasoningEffort === next.effort)
        next = { ...next, model: text, ...(supported ? {} : { effort: null }) }
        break
      }
      case 'effort':
        next = { ...next, effort: text as ReasoningEffort }
        break
      case 'mode':
        next = { ...next, mode: text as CodexProtocol.ModeKind }
        break
      case 'permissions':
        next = { ...next, permissions: text, sandbox: null }
        break
      case 'approvals':
        next = { ...next, approvalPolicy: text as Exclude<AskForApproval, object> }
        break
      case 'approvalsReviewer':
        next = { ...next, approvalsReviewer: text as ApprovalsReviewer }
        break
      case 'serviceTier':
        next = { ...next, serviceTier: text === STANDARD_TIER ? null : text }
        break
    }
  }
  return next
}

export const settingsFromState = (state: ThreadState): SessionSettings => ({
  cwd: state.cwd,
  workspaceRoots: state.workspaceRoots,
  model: state.model,
  modelProvider: state.modelProvider,
})

/**
 * The built-in profiles correspond one to one with the legacy sandbox modes
 * (observed from `permissionProfile/list` on 0.135.0), so a thread started
 * with a sandbox rather than a profile still has a profile id to show.
 */
const profileForSandbox = (sandbox: CodexProtocol.v2.SandboxPolicy): string => {
  switch (sandbox.type) {
    case 'readOnly':
      return ':read-only'
    case 'dangerFullAccess':
      return ':danger-full-access'
    default:
      return ':workspace'
  }
}

/**
 * Whether two policies are one sandbox. Writable roots are a set: the same
 * roots in another order are the same sandbox, and asking Codex for it again
 * would be answered by nothing, as an update that moves nothing is.
 */
export const sameSandbox = (
  a: CodexProtocol.v2.SandboxPolicy | null,
  b: CodexProtocol.v2.SandboxPolicy | null,
): boolean => a === b || (a !== null && b !== null && sandboxKey(a) === sandboxKey(b))

const sandboxKey = (policy: CodexProtocol.v2.SandboxPolicy): string => {
  const fields: Record<string, unknown> = { ...policy }
  if (policy.type === 'workspaceWrite') fields['writableRoots'] = [...new Set(policy.writableRoots)].sort()
  return JSON.stringify(Object.keys(fields).sort().map((key) => [key, fields[key]]))
}

export const profileBlocksListening = (profile: string | undefined): boolean =>
  profile === ':read-only' || profile === ':workspace'

const ASK_THE_PERSON = [
  { option: 'approvalsReviewer', value: 'user' },
  { option: 'approvals', value: 'on-request' },
] as const

export const CODEX_CEILINGS = {
  read: {
    settings: [
      { option: 'permissions', value: ':read-only' },
      { option: 'approvalsReviewer', value: 'user' },
    ],
    how: 'Read-only sandbox; anything past it asks you',
  },
  edit: {
    settings: [
      { option: 'permissions', value: ':workspace' },
      ...ASK_THE_PERSON,
    ],
    how: 'Workspace sandbox: it changes files here, but cannot commit, reach the network or listen on a port; anything past it asks you',
  },
} as const satisfies Partial<Record<CeilingLevel, CeilingControl>>

export const BRIEF_MODES = {
  write: {
    how: 'Workspace edits with approvals',
    settings: CODEX_CEILINGS.edit.settings,
  },
  full: {
    how: 'Full access without approvals',
    settings: [{ option: 'permissions', value: ':danger-full-access' }, { option: 'approvals', value: 'never' }],
  },
} as const satisfies Record<'write' | 'full', CeilingControl>

/** How Codex holds a write list: told as the thread's folders, with approval settings and sandbox read back. */
export const CODEX_GRANT_CONTROLS = {
  write: {
    settings: ASK_THE_PERSON,
    how: 'Workspace sandbox limited to these folders; anything past it asks you',
    includesCwd: true,
    folderOff: 'Turning this off removes this folder for this agent.',
  },
} as const satisfies { readonly write: GrantControl }

const askedRoots = (why: string): WriteRootsReadback => ({ roots: [], temporary: false, helpers: 'none', why })

/**
 * The folders a thread may change, as Codex reports them. Only the legacy sandbox, which Codex reports while no profile is
 * active, names them; under any profile, HarnessDesk's own `:workspace` included, they are asked (DESIGN R2-2, probe 10b).
 * Folders told to the thread wait for its next turn, which is said outright (`queued`), and read as no folders at all until then.
 * Every reason here is shown to a person, so none of them names the agent.
 */
export const writeRootsReadback = (state: ThreadState, catalog: Pick<Catalog, 'models'>, queued: boolean): WriteRootsReadback => {
  if (queued) return { ...askedRoots('Its folders change at its next turn, and are not read back until then.'), queued: true }
  if (state.sandbox === null) return askedRoots('A permission profile is active, and this agent does not report which folders it may change under one.')
  if (state.approvalsReviewer !== 'user') return askedRoots('Another reviewer, not you, may allow what goes past its sandbox.')
  if (state.approvalPolicy === 'never') return askedRoots('It never asks, so nothing past its sandbox reaches you.')
  const multi = catalog.models.find((model) => model.id === state.model)?.multiAgentVersion ?? null
  const helpers = multi === null ? 'none' as const : 'unknown' as const
  switch (state.sandbox.type) {
    case 'readOnly': return { roots: [], temporary: false, helpers, why: null }
    case 'workspaceWrite': return {
      roots: [...new Set([...state.sandbox.writableRoots, state.cwd])],
      temporary: !state.sandbox.excludeSlashTmp || !state.sandbox.excludeTmpdirEnvVar,
      helpers,
      why: null,
    }
    default: return askedRoots('Its sandbox lets it change any folder.')
  }
}

// ----------------------------------------------------------------- vocabulary

const BUILTIN_PROFILES: Readonly<Record<string, Omit<OptionChoice, 'value'>>> = {
  ':read-only': { label: 'Read only', description: 'Can read the project but not change it.' },
  ':workspace': { label: 'Workspace write', description: 'Can edit files inside the project.' },
  ':danger-full-access': {
    label: 'Full access',
    description: 'No sandbox. Use with care.',
    risk: 'high',
  },
}

/**
 * Workspace write as it is on a Windows computer whose agent sandbox is not
 * ready: the agent cannot hold an edit to the project there, so each one asks
 * first, which is what a person saw on such a desk (#2699). The label stays,
 * because the choice is still the one made; what it does here is the fact
 * that varies.
 */
const WINDOWS_SANDBOX_NOT_READY: Readonly<Record<string, string>> = {
  notConfigured: 'Asks before each edit on this computer: the agent\'s Windows sandbox is not set up.',
  updateRequired: 'Asks before each edit on this computer: the agent\'s Windows sandbox needs an update.',
}

const profileChoice = (profile: Profile, windowsSandbox: Catalog['windowsSandbox']): Omit<OptionChoice, 'value'> => {
  const builtin = BUILTIN_PROFILES[profile.id]
  if (!builtin) {
    return { label: profile.id, group: 'Profiles', description: profile.description ?? 'A profile from your configuration.' }
  }
  const here = profile.id === ':workspace' && windowsSandbox ? WINDOWS_SANDBOX_NOT_READY[windowsSandbox] : undefined
  return here ? { ...builtin, description: here } : builtin
}

/**
 * The same fact, said once under the Permissions list. A choice's
 * description is its hover in the menu, which lists names only; this one
 * varies by computer, so it stays in view (AGENTS.md rule 9).
 */
const windowsSandboxNotes = (catalog: Catalog): { notes?: readonly string[] } => {
  const here = catalog.windowsSandbox ? WINDOWS_SANDBOX_NOT_READY[catalog.windowsSandbox] : undefined
  if (!here || !catalog.profiles.some((profile) => profile.id === ':workspace')) return {}
  return { notes: [`Workspace write ${here.charAt(0).toLowerCase()}${here.slice(1)}`] }
}

const APPROVALS: readonly OptionChoice[] = [
  { value: 'untrusted', label: 'Ask for everything', description: 'Asks you before every command and edit, except known-safe reads such as ls or cat.' },
  { value: 'on-failure', label: 'Ask on failure', description: 'Runs each command in the sandbox first, and asks you only when one fails there and needs more access.' },
  { value: 'on-request', label: 'Agent decides', description: 'Works inside the sandbox, and asks you when it judges it needs more, such as the network or files outside the project.' },
  { value: 'never', label: 'Never ask', description: 'Never asks: what the sandbox refuses simply fails. Use with care.', risk: 'high' },
]

const REVIEWERS: readonly OptionChoice[] = [
  { value: 'user', label: 'You', description: 'Every approval request comes to you, in this window.' },
  {
    value: 'auto_review',
    label: 'Automatic review',
    description: 'A review step gathers context and decides by risk before asking you.',
    risk: 'elevated',
  },
  {
    value: 'guardian_subagent',
    label: 'Guardian sub-agent',
    description: 'A second agent reads each approval request and answers it in your place.',
    risk: 'elevated',
  },
]

/**
 * Display names for the reasoning levels Codex has shipped so far. A level
 * not listed here is shown by its id — never dropped — because the vendor
 * adds levels faster than this table learns them: `max` and `ultra` arrived
 * with GPT-5.6, and `xhigh` had been labelled "Max" until then. Labels must
 * therefore never borrow a word that could become a real id.
 */
export const effortLabel = (effort: string): string => EFFORT_LABELS[effort] ?? effort

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
}

const STANDARD_TIER = 'standard'
const DEFAULT_TIER = 'default'

/** Ensures the current value is always among the choices, so a select never renders blank. */
const withCurrent = (choices: readonly OptionChoice[], current: string): OptionChoice[] =>
  choices.some((choice) => choice.value === current)
    ? [...choices]
    : [...choices, { value: current, label: current, description: 'Set outside this interface.' }]

// -------------------------------------------------------------------- options

const MANAGED_REASON = 'Restricted by a managed configuration.'

/** Marks choices outside `allowed` as disabled, keeping them visible with a reason. */
const gate = (choices: OptionChoice[], allowed: readonly string[] | null | undefined): OptionChoice[] =>
  allowed == null
    ? choices
    : choices.map((choice) =>
        allowed.includes(choice.value) ? choice : { ...choice, disabled: MANAGED_REASON },
      )

export const sessionOptions = (state: ThreadState, catalog: Catalog): ConfigOption[] => {
  const options: ConfigOption[] = []
  const model = catalog.models.find((entry) => entry.id === state.model)
  const req = catalog.requirements ?? null

  options.push({
    type: 'select',
    id: 'model',
    recommendedValue: catalog.models.find((entry) => entry.isDefault && !entry.hidden)?.id,
    category: 'model',
    label: 'Model',
    ...(catalog.warning
      ? {
          description: `Codex could not read its current model catalogue (${catalog.warning}), so this list is the one built into the installed Codex. A newer Codex may read it.`,
        }
      : {}),
    currentValue: state.model,
    choices: withCurrent(
      catalog.models
        .filter((entry) => !entry.hidden)
        .map((entry) => ({
          value: entry.id,
          label: entry.displayName,
          ...(entry.description ? { description: entry.description } : {}),
        })),
      state.model,
    ),
  })

  if (model && model.supportedReasoningEfforts.length > 0) {
    const current = state.effort ?? model.defaultReasoningEffort
    options.push({
      type: 'select',
      id: 'effort',
      recommendedValue: model.defaultReasoningEffort,
      category: 'thought_level',
      label: 'Reasoning effort',
      description: 'How hard the model thinks before answering.',
      currentValue: current,
      choices: withCurrent(
        model.supportedReasoningEfforts.map((entry) => ({
          value: entry.reasoningEffort,
          label: EFFORT_LABELS[entry.reasoningEffort] ?? entry.reasoningEffort,
          ...(entry.description ? { description: entry.description } : {}),
        })),
        current,
      ),
    })
  }

  if (catalog.modes.length > 0) {
    options.push({
      type: 'select',
      id: 'mode',
      category: 'mode',
      label: 'Mode',
      description: 'How the agent collaborates — planning first, or acting directly.',
      currentValue: state.mode,
      choices: withCurrent(
        catalog.modes.flatMap((mask) =>
          mask.mode
            ? [
                {
                  value: mask.mode,
                  // Codex names its ordinary mode "Default", which on a chip says
                  // nothing beside "Plan"; it is the mode that acts directly.
                  label: mask.mode === 'default' && mask.name === 'Default' ? 'Act' : mask.name,
                  ...(mask.reasoning_effort
                    ? { description: `Reasons at ${EFFORT_LABELS[mask.reasoning_effort] ?? mask.reasoning_effort} effort.` }
                    : {}),
                },
              ]
            : [],
        ),
        state.mode,
      ),
    })
  }

  options.push({
    type: 'select',
    id: 'permissions',
    recommendedValue: ':workspace',
    category: '_permissions',
    label: 'Permissions',
    description: 'What the agent may touch without asking.',
    ...windowsSandboxNotes(catalog),
    // Configured profiles have no place in this order: their reach is their own.
    carefulOrder: [':read-only', ':workspace', ':danger-full-access'],
    currentValue: state.permissions,
    choices: gate(
      withCurrent(
        catalog.profiles.map((profile) => ({ value: profile.id, ...profileChoice(profile, catalog.windowsSandbox) })),
        state.permissions,
      ),
      // 0.149.0 dropped `ConfigRequirements.allowedPermissions` for a per-profile
      // `allowed`, which Codex computes from the effective requirements. Only an
      // explicit `false` withholds a profile, so an unmanaged configuration — or
      // a Codex that predates the flag — disables nothing.
      catalog.profiles.some((profile) => profile.allowed === false)
        ? catalog.profiles.filter((profile) => profile.allowed !== false).map((profile) => profile.id)
        : null,
    ),
  })

  const approvalValue =
    typeof state.approvalPolicy === 'string' ? state.approvalPolicy : 'granular'
  options.push({
    type: 'select',
    id: 'approvals',
    recommendedValue: 'on-request',
    category: '_permissions',
    label: 'Approvals',
    description: 'How much the agent asks before acting.',
    // Ask on failure and Custom are left unranked: neither is plainly more or less careful than Agent decides.
    carefulOrder: ['untrusted', 'on-request', 'never'],
    currentValue: approvalValue,
    choices: gate(
      approvalValue === 'granular'
        ? [
            ...APPROVALS,
            { value: 'granular', label: 'Custom', description: 'Per-capability rules from your configuration.' },
          ]
        : [...APPROVALS],
      req?.allowedApprovalPolicies
        ? req.allowedApprovalPolicies.map((policy) => (typeof policy === 'string' ? policy : 'granular'))
        : null,
    ),
  })

  options.push({
    type: 'select',
    id: 'approvalsReviewer',
    recommendedValue: 'user',
    category: '_permissions',
    label: 'Reviewed by',
    description: 'Who answers when the agent asks for approval.',
    carefulOrder: ['user', 'auto_review', 'guardian_subagent'],
    ...toolReviewerNotes(catalog.apps),
    currentValue: state.approvalsReviewer,
    choices: gate(withCurrent(REVIEWERS, state.approvalsReviewer), req?.allowedApprovalsReviewers),
  })

  if (model && model.serviceTiers.length > 0) {
    // Codex's own config can name the tier "default": that is the plain tier,
    // the one Standard already stands for, not a fourth choice.
    const current = state.serviceTier && state.serviceTier !== DEFAULT_TIER ? state.serviceTier : STANDARD_TIER
    options.push({
      type: 'select',
      id: 'serviceTier',
      category: '_speed',
      label: 'Speed',
      description: 'Service tier for this model.',
      currentValue: current,
      choices: withCurrent(
        [
          { value: STANDARD_TIER, label: 'Standard' },
          ...model.serviceTiers.map((tier) => ({
            value: tier.id,
            label: tier.name,
            ...(tier.description ? { description: tier.description } : {}),
          })),
        ],
        current,
      ),
    })
  }

  return options
}

/** Only explicit tool settings: inherited account/app defaults are not tool overrides. */
const toolReviewerNotes = (apps: Catalog['apps']): { notes?: readonly string[] } => {
  const tools = Object.entries(apps ?? {}).flatMap(([app, config]) => {
    if (app === '_default' || !config || !('tools' in config)) return []
    return Object.entries(config?.tools ?? {}).flatMap(([tool, settings]) => {
      const reviewer = settings?.approvals_reviewer
      return reviewer == null ? [] : [`${app} / ${tool}: ${REVIEWERS.find(choice => choice.value === reviewer)?.label ?? reviewer}`]
    })
  }).sort()
  return tools.length ? { notes: [
    'Tool reviewers override the session, app and account defaults. Managed policy still applies.',
    ...tools,
  ] } : {}
}

/**
 * The `thread/settings/update` fields that set one option, or an error for an
 * id this adapter does not declare. The caller has already checked the value
 * against the declared choices.
 */
export const settingsUpdateFor = (
  id: string,
  value: OptionValue,
  state: ThreadState,
  catalog: Catalog,
): Omit<CodexProtocol.v2.ThreadSettingsUpdateParams, 'threadId'> => {
  if (typeof value !== 'string') {
    throw new Error(`Codex option ${JSON.stringify(id)} takes a named value, not ${typeof value}.`)
  }
  switch (id) {
    case 'model':
      return { model: value }
    case 'effort':
      return { effort: value as ReasoningEffort }
    case 'mode': {
      const mask = catalog.modes.find((entry) => entry.mode === value)
      return {
        collaborationMode: {
          mode: value as CodexProtocol.ModeKind,
          settings: {
            model: state.model,
            reasoning_effort: mask?.reasoning_effort ?? state.effort,
            developer_instructions: null,
          },
        },
      }
    }
    case 'permissions':
      return { permissions: value }
    case 'approvals':
      return { approvalPolicy: value as Exclude<AskForApproval, object> }
    case 'approvalsReviewer':
      return { approvalsReviewer: value as ApprovalsReviewer }
    case 'serviceTier':
      return { serviceTier: value === STANDARD_TIER ? null : value }
    default:
      throw new OptionRefusedError(`Codex has no session option named ${JSON.stringify(id)}.`, id, value, true)
  }
}

/** The option values `thread/start`, `thread/resume` and `thread/fork` all take directly. */
export type StartOptionParams = Pick<
  CodexProtocol.v2.ThreadStartParams,
  'model' | 'permissions' | 'approvalPolicy' | 'approvalsReviewer' | 'serviceTier'
>

/**
 * Splits initial option values into what the thread verbs accept directly and
 * what must follow as a settings update, because `thread/start` takes a model
 * and a profile but not an effort or a mode.
 */
export const splitStartOptions = (
  options: Readonly<Record<string, OptionValue>>,
): {
  readonly start: StartOptionParams
  readonly after: readonly (readonly [string, OptionValue])[]
} => {
  const start: {
    model?: string
    permissions?: string
    approvalPolicy?: Exclude<AskForApproval, object>
    approvalsReviewer?: ApprovalsReviewer
    serviceTier?: string | null
  } = {}
  const after: (readonly [string, OptionValue])[] = []
  for (const [id, value] of Object.entries(options)) {
    if (typeof value !== 'string') {
      throw new Error(`Codex option ${JSON.stringify(id)} takes a named value, not ${typeof value}.`)
    }
    switch (id) {
      case 'model':
        start.model = value
        break
      case 'permissions':
        start.permissions = value
        break
      case 'approvals':
        start.approvalPolicy = value as Exclude<AskForApproval, object>
        break
      case 'approvalsReviewer':
        start.approvalsReviewer = value as ApprovalsReviewer
        break
      case 'serviceTier':
        start.serviceTier = value === STANDARD_TIER ? null : value
        break
      case 'effort':
      case 'mode':
        after.push([id, value])
        break
      default:
        throw new OptionRefusedError(`Codex has no session option named ${JSON.stringify(id)}.`, id, value, true)
    }
  }
  return { start, after }
}

/** The `thread/start` fields `startParamsLike` fills — a folder always among them. */
export type LikeParams = Pick<
  CodexProtocol.v2.ThreadStartParams,
  | 'runtimeWorkspaceRoots'
  | 'model'
  | 'modelProvider'
  | 'serviceTier'
  | 'approvalPolicy'
  | 'approvalsReviewer'
  | 'permissions'
  | 'sandbox'
  | 'config'
> & { readonly cwd: string }

/**
 * What a new thread is started with to be set up like one that exists: every
 * setting `thread/start` takes, as Codex last reported it for that thread —
 * never as that thread was opened, since a model or profile changed since is
 * the one the person is looking at.
 *
 * Codex's own values, passed back as they came: a custom approval policy is
 * an object no option can spell, and a null tier is the standard one. Who
 * may do what is the profile when one is active, and otherwise the sandbox
 * itself (`sandboxParams`) — never the profile named after its mode, which
 * is a narrower sandbox (`ThreadState.sandbox`). Effort and mode have no
 * field on the verb and are not here; they follow as settings updates, as
 * does a sandbox the verb cannot spell.
 */
export const startParamsLike = (state: ThreadState): LikeParams => ({
  cwd: state.cwd,
  runtimeWorkspaceRoots: [...state.workspaceRoots],
  model: state.model,
  modelProvider: state.modelProvider,
  serviceTier: state.serviceTier,
  approvalPolicy: state.approvalPolicy,
  approvalsReviewer: state.approvalsReviewer,
  ...(state.sandbox === null ? { permissions: state.permissions } : sandboxParams(state.sandbox)),
})

/**
 * A sandbox as `thread/start` takes it: its mode, and a workspace sandbox's
 * details as the `config` keys that set them in `config.toml`, which stand in
 * for the configuration's own — so the thread starts in exactly this sandbox,
 * whatever the configuration says (measured on 0.145.0 and 0.155.0).
 * `thread/settings/update` is not the way for those details: given a
 * workspace sandbox, it adds the configuration's writable roots to the ones
 * it was asked for. A read-only sandbox's network access has no key, and an
 * external sandbox no mode; those are set once the thread has started
 * (`CodexSession.setSandbox`).
 */
const sandboxParams = (policy: CodexProtocol.v2.SandboxPolicy): Pick<LikeParams, 'sandbox' | 'config'> => {
  switch (policy.type) {
    case 'readOnly':
      return { sandbox: 'read-only' }
    case 'dangerFullAccess':
      return { sandbox: 'danger-full-access' }
    case 'externalSandbox':
      return {}
    case 'workspaceWrite':
      return {
        sandbox: 'workspace-write',
        // Every key of Codex's own `[sandbox_workspace_write]` table, and no
        // other: a key Codex renames stops this compiling.
        config: {
          'sandbox_workspace_write.writable_roots': [...policy.writableRoots],
          'sandbox_workspace_write.network_access': policy.networkAccess,
          'sandbox_workspace_write.exclude_tmpdir_env_var': policy.excludeTmpdirEnvVar,
          'sandbox_workspace_write.exclude_slash_tmp': policy.excludeSlashTmp,
        } satisfies Record<`sandbox_workspace_write.${keyof CodexProtocol.v2.SandboxWorkspaceWrite}`, unknown>,
      }
  }
}

// ------------------------------------------------------- runtime-wide options

export const FEATURE_PREFIX = 'feature.'

/**
 * Experimental features as toggles. Only `beta` features carry a display name
 * and description — the other stages are internal flags Codex's own
 * interface hides too — so only those are offered.
 */
export const runtimeOptions = (
  features: readonly CodexProtocol.v2.ExperimentalFeature[],
): ConfigOption[] =>
  features
    .filter((feature) => feature.stage === 'beta')
    .map((feature) => ({
      type: 'boolean',
      id: `${FEATURE_PREFIX}${feature.name}`,
      category: 'other',
      label: feature.displayName ?? feature.name,
      ...(feature.description ? { description: feature.description } : {}),
      currentValue: feature.enabled,
    }))

export const featureNameOf = (optionId: string): string | null =>
  optionId.startsWith(FEATURE_PREFIX) ? optionId.slice(FEATURE_PREFIX.length) : null

/**
 * A thread's options as the desk decides on them, never as a window draws them: the mode control names its planning
 * mode, so that the desk knows a thread left planning may come back planning, and that leaving it lets the agent do more.
 */
export const markCodexOptions = (options: readonly ConfigOption[]): readonly ConfigOption[] => options.map(option =>
  option.type === 'select' && option.id === 'mode' && !option.collaboration &&
    option.choices.some(choice => choice.value === 'plan') && option.choices.some(choice => choice.value === 'default')
    ? { ...option, collaboration: { planValue: 'plan', actValue: 'default' } } : option)
