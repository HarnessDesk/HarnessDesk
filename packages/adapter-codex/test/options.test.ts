import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { CodexProtocol } from '@harnessdesk/codex'
import { findOption, phonePermissionValues, refuseOptionValue, type SelectOption } from '@harnessdesk/protocol'

import {
  CODEX_CEILINGS,
  CODEX_GRANT_CONTROLS,
  noteUnservedModel,
  overlayDraftValues,
  runtimeOptions,
  sameSandbox,
  sessionOptions,
  stateFromConfig,
  settingsUpdateFor,
  splitStartOptions,
  startParamsLike,
  stateFromStartResponse,
  stateFromThreadSettings,
  writeRootsReadback,
  type Catalog,
  type ThreadState,
} from '../src/mapping/options.js'

test("Codex holds read and edit with controls its own options accept, and every value it sets reads back through settingsUpdateFor", () => {
  const options = sessionOptions(state, catalog)
  for (const [level, control] of Object.entries(CODEX_CEILINGS)) {
    for (const setting of control.settings) {
      const option = findOption(options, setting.option)
      assert.ok(option, `${level}: Codex declares ${setting.option}`)
      assert.equal(refuseOptionValue(option, setting.value), null, `${level}: ${setting.option} takes ${String(setting.value)}`)
      assert.notDeepEqual(settingsUpdateFor(setting.option, setting.value, state, catalog), {}, `${level}: ${setting.option}`)
    }
    assert.ok(control.settings.some((one) => one.option === 'approvalsReviewer' && one.value === 'user'), level)
  }
  assert.deepEqual(Object.keys(CODEX_CEILINGS).sort(), ['edit', 'read'])
  assert.match(CODEX_CEILINGS.edit.how, /cannot commit/)
})

/**
 * The translation between Codex's settings and the capability surface, as
 * pure functions. The invariants that matter: a select always offers its
 * current value, the built-in profiles stand in for the legacy sandbox, and a
 * mode change carries the effort Codex would apply.
 */

const model = (overrides: Partial<CodexProtocol.v2.Model> = {}): CodexProtocol.v2.Model => ({
  id: 'gpt-6.2-sol',
  model: 'gpt-6.2-sol',
  upgrade: null,
  upgradeInfo: null,
  availabilityNux: null,
  displayName: 'GPT-6.2-Sol',
  description: 'Frontier',
  modelSpecialty: null,
  hidden: false,
  supportedReasoningEfforts: [
    { reasoningEffort: 'low', description: 'fast' },
    { reasoningEffort: 'high', description: 'deep' },
  ],
  defaultReasoningEffort: 'medium',
  inputModalities: ['text'],
  availableAccessPrograms: null,
  supportsPersonality: true,
  multiAgentVersion: null,
  additionalSpeedTiers: [],
  serviceTiers: [{ id: 'priority', name: 'Fast', description: '1.5x' }],
  defaultServiceTier: null,
  isDefault: true,
  ...overrides,
})

const catalog: Catalog = {
  models: [model(), model({ id: 'secret', model: 'secret', displayName: 'Secret', hidden: true })],
  modes: [
    { name: 'Plan', mode: 'plan', model: null, reasoning_effort: 'medium' },
    { name: 'Default', mode: 'default', model: null, reasoning_effort: null },
  ],
  profiles: [
    { id: ':read-only', description: null, allowed: true },
    { id: ':workspace', description: null, allowed: true },
    { id: ':danger-full-access', description: null, allowed: true },
    { id: 'ci', description: 'From the project', allowed: true },
  ],
}

const state: ThreadState = {
  cwd: '/w',
  workspaceRoots: ['/w'],
  model: 'gpt-6.2-sol',
  modelProvider: 'openai',
  effort: null,
  approvalPolicy: 'on-request',
  approvalsReviewer: 'user',
  permissions: ':workspace',
  sandbox: null,
  serviceTier: null,
  mode: 'default',
}

const byId = (options: ReturnType<typeof sessionOptions>, id: string) => {
  const found = options.find((option) => option.id === id)
  assert.ok(found, `no option ${id}`)
  return found
}

test('a thread started with a sandbox still reports a profile, from the built-in mapping', () => {
  const fromSandbox = stateFromStartResponse({
    cwd: '/w',
    runtimeWorkspaceRoots: ['/w'],
    model: 'gpt-6.2-sol',
    modelProvider: 'openai',
    serviceTier: null,
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandbox: { type: 'readOnly', networkAccess: false },
    activePermissionProfile: null,
    reasoningEffort: null,
  })
  assert.equal(fromSandbox.permissions, ':read-only')
  assert.equal(fromSandbox.mode, 'default', 'thread/start does not report a mode; default until told')
})

test('every select offers its current value, even one set outside the interface', () => {
  const options = sessionOptions({ ...state, model: 'gpt-99', permissions: 'from-toml' }, catalog)
  const modelOption = byId(options, 'model')
  assert.ok(modelOption.type === 'select' && modelOption.choices.some((c) => c.value === 'gpt-99'))
  assert.ok(!(modelOption.type === 'select' && modelOption.choices.some((c) => c.value === 'secret')), 'hidden models are not offered')
  const permissions = byId(options, 'permissions')
  assert.ok(permissions.type === 'select' && permissions.choices.some((c) => c.value === 'from-toml'))
})

test('a configured service tier of "default" reads as Standard, not as a fourth speed', () => {
  const speed = byId(sessionOptions({ ...state, serviceTier: 'default' }, catalog), 'serviceTier')
  assert.ok(speed.type === 'select')
  assert.equal(speed.currentValue, 'standard')
  assert.deepEqual(speed.choices.map((choice) => choice.label), ['Standard', 'Fast'])
})

test('effort, speed and the mode switch appear only when the catalogue supports them', () => {
  const options = sessionOptions(state, catalog)
  assert.deepEqual(
    options.map((option) => [option.id, option.category]),
    [
      ['model', 'model'],
      ['effort', 'thought_level'],
      ['mode', 'mode'],
      ['permissions', '_permissions'],
      ['approvals', '_permissions'],
      ['approvalsReviewer', '_permissions'],
      ['serviceTier', '_speed'],
    ],
  )
  const effort = byId(options, 'effort')
  assert.equal(effort.currentValue, 'medium', 'a null effort shows the model default')

  const bare = sessionOptions(
    { ...state, model: 'unknown-model' },
    { ...catalog, modes: [] },
  )
  assert.deepEqual(
    bare.map((option) => option.id),
    ['model', 'permissions', 'approvals', 'approvalsReviewer'],
    'no known model means no effort or tier; no modes means no mode switch',
  )
})

test('a managed configuration disables the choices it forbids, keeping them visible', () => {
  const managed: Catalog = {
    ...catalog,
    // 0.149.0 moved the permission restriction onto the profile itself; the
    // rest of a managed policy still arrives on the requirements.
    profiles: catalog.profiles.map((profile) => ({
      ...profile,
      allowed: profile.id !== ':danger-full-access' && profile.id !== 'ci',
    })),
    requirements: {
      allowedApprovalPolicies: ['on-request', 'untrusted'],
      allowedApprovalsReviewers: ['user'],
      allowedSandboxModes: null,
      allowedWebSearchModes: null,
      allowManagedHooksOnly: null,
      allowAppshots: null,
      computerUse: null,
      featureRequirements: null,
      hooks: null,
      enforceResidency: null,
      network: null,
    } as never,
  }
  const options = sessionOptions(state, managed)
  const permissions = byId(options, 'permissions')
  const full = permissions.type === 'select' && permissions.choices.find((c) => c.value === ':danger-full-access')
  assert.ok(full && full.disabled, 'a forbidden permission profile is disabled, not removed')
  const workspace = permissions.type === 'select' && permissions.choices.find((c) => c.value === ':workspace')
  assert.ok(workspace && !workspace.disabled, 'an allowed one is not')
  const approvals = byId(options, 'approvals')
  assert.ok(approvals.type === 'select' && approvals.choices.find((c) => c.value === 'never')?.disabled)
  const reviewer = byId(options, 'approvalsReviewer')
  assert.ok(reviewer.type === 'select' && reviewer.choices.find((c) => c.value === 'guardian_subagent')?.disabled)
})

test('full access and unattended approvals are marked as risks', () => {
  const options = sessionOptions(state, catalog)
  const permissions = byId(options, 'permissions')
  assert.equal(
    permissions.type === 'select' && permissions.choices.find((c) => c.value === ':danger-full-access')?.risk,
    'high',
  )
  const approvals = byId(options, 'approvals')
  assert.equal(approvals.type === 'select' && approvals.choices.find((c) => c.value === 'never')?.risk, 'high')
  const custom = permissions.type === 'select' && permissions.choices.find((c) => c.value === 'ci')
  assert.equal(custom && custom.description, 'From the project')
})

test('every approval and reviewer choice says what it does, for the menu row hover', () => {
  const options = sessionOptions(state, catalog)
  for (const id of ['approvals', 'approvalsReviewer']) {
    const option = byId(options, id)
    assert.ok(option.type === 'select')
    for (const choice of option.choices) assert.ok((choice.description ?? '').length > 20, `${id}:${choice.value} explains itself`)
  }
  const approvals = byId(options, 'approvals')
  assert.match(approvals.type === 'select' ? approvals.choices.find((c) => c.value === 'on-request')!.description! : '', /asks you when/)
  assert.match(approvals.type === 'select' ? approvals.choices.find((c) => c.value === 'on-failure')!.description! : '', /fails there/)
})

test('a granular approval policy is shown as a custom choice rather than misreported', () => {
  const granular: ThreadState = {
    ...state,
    approvalPolicy: {
      granular: { sandbox_approval: true, rules: true, skill_approval: false, request_permissions: true, mcp_elicitations: true },
    },
  }
  const approvals = byId(sessionOptions(granular, catalog), 'approvals')
  assert.equal(approvals.currentValue, 'granular')
})

test('setting a mode sends the preset effort, and the standard tier clears the field', () => {
  const mode = settingsUpdateFor('mode', 'plan', state, catalog)
  assert.deepEqual(mode.collaborationMode, {
    mode: 'plan',
    settings: { model: 'gpt-6.2-sol', reasoning_effort: 'medium', developer_instructions: null },
  })
  assert.deepEqual(settingsUpdateFor('serviceTier', 'standard', state, catalog), { serviceTier: null })
  assert.deepEqual(settingsUpdateFor('serviceTier', 'priority', state, catalog), { serviceTier: 'priority' })
  assert.deepEqual(settingsUpdateFor('permissions', ':read-only', state, catalog), { permissions: ':read-only' })
  assert.throws(() => settingsUpdateFor('nope', 'x', state, catalog), /no session option/)
  assert.throws(() => settingsUpdateFor('model', true, state, catalog), /named value/)
})

test('initial options split into what thread/start takes and what must follow', () => {
  const { start, after } = splitStartOptions({
    model: 'gpt-6.2-sol',
    permissions: ':read-only',
    approvals: 'never',
    effort: 'high',
    mode: 'plan',
    serviceTier: 'standard',
  })
  assert.deepEqual(start, {
    model: 'gpt-6.2-sol',
    permissions: ':read-only',
    approvalPolicy: 'never',
    serviceTier: null,
  })
  assert.deepEqual(after, [
    ['effort', 'high'],
    ['mode', 'plan'],
  ])
  assert.throws(() => splitStartOptions({ nope: 'x' }), /no session option/)
})

test('a settings notification replaces the state wholesale, keeping only the roots', () => {
  const next = stateFromThreadSettings(
    {
      disabledPluginIds: [],
      environments: [],
      cwd: '/elsewhere',
      approvalPolicy: 'never',
      approvalsReviewer: 'guardian_subagent',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
      activePermissionProfile: { id: ':read-only', extends: null },
      model: 'gpt-5.4',
      modelProvider: 'openai',
      serviceTier: 'priority',
      effort: 'high',
      summary: null,
      collaborationMode: {
        mode: 'plan',
        settings: { model: 'gpt-5.4', reasoning_effort: 'high', developer_instructions: null },
      },
      multiAgentMode: 'explicitRequestOnly',
      personality: 'pragmatic',
    },
    state,
  )
  assert.deepEqual(next, {
    cwd: '/elsewhere',
    workspaceRoots: ['/w'],
    model: 'gpt-5.4',
    modelProvider: 'openai',
    effort: 'high',
    approvalPolicy: 'never',
    approvalsReviewer: 'guardian_subagent',
    permissions: ':read-only',
    sandbox: null,
    serviceTier: 'priority',
    mode: 'plan',
  })
})

test('only beta features become toggles; the rest are internal flags', () => {
  const options = runtimeOptions([
    { name: 'memories', stage: 'beta', displayName: 'Memories', description: 'Keep memories.', announcement: '', enabled: true, defaultEnabled: false },
    { name: 'x', stage: 'underDevelopment', displayName: null, description: null, announcement: null, enabled: true, defaultEnabled: true },
    { name: 'y', stage: 'removed', displayName: null, description: null, announcement: null, enabled: false, defaultEnabled: false },
  ])
  assert.deepEqual(options, [
    {
      type: 'boolean',
      id: 'feature.memories',
      category: 'other',
      label: 'Memories',
      description: 'Keep memories.',
      currentValue: true,
    },
  ])
})

// ------------------------------------------------- pre-session draft options

/** A second selectable model whose effort levels differ from the default's. */
const codexModel = model({
  id: 'gpt-5.3-codex',
  model: 'gpt-5.3-codex',
  displayName: 'Codex',
  supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'steady' }],
  defaultReasoningEffort: 'medium',
  isDefault: false,
})

const draftCatalog: Catalog = { ...catalog, models: [model(), codexModel] }

const config = (fields: Record<string, unknown> = {}): CodexProtocol.v2.Config =>
  fields as unknown as CodexProtocol.v2.Config

const emptyConfig = config()

test('an empty config drafts the catalogue default model at its own effort', () => {
  const state = stateFromConfig(emptyConfig, draftCatalog, '/repo')
  assert.equal(state.model, 'gpt-6.2-sol')
  assert.equal(state.effort, 'medium')
  assert.equal(state.permissions, ':workspace')
  assert.equal(state.approvalPolicy, 'on-request')
  // The declared options include the model select with the default current.
  const options = sessionOptions(state, draftCatalog)
  const modelOption = options.find((option) => option.id === 'model')
  assert.equal(modelOption?.currentValue, 'gpt-6.2-sol')
})

test('a config naming a model this Codex does not serve falls back to the default, and says so', () => {
  // The user's real config names a model for a newer CLI; offering it would
  // start a thread the backend then refuses. The substitution is announced on
  // the model option rather than made silently.
  const configured = config({ model: 'gpt-9-sol' })
  const state = stateFromConfig(configured, draftCatalog, '/repo')
  assert.equal(state.model, 'gpt-6.2-sol')
  const noted = noteUnservedModel(sessionOptions(state, draftCatalog), configured.model, draftCatalog)
  const modelOption = noted.find((option) => option.id === 'model')
  assert.match(modelOption?.description ?? '', /gpt-9-sol/)
  assert.match(modelOption?.description ?? '', /does not offer/)
  // Nothing else is touched, and a served model draws no note.
  assert.equal(noted.find((option) => option.id === 'permissions')?.description, 'What the agent may touch without asking.')
  const served = noteUnservedModel(sessionOptions(state, draftCatalog), 'gpt-6.2-sol', draftCatalog)
  assert.equal(served.find((option) => option.id === 'model')?.description, undefined)
})

test('reasoning levels the table has not met are shown by id, and xhigh is not called Max', () => {
  // GPT-5.6 added `max` and `ultra` above `xhigh`; a label must never collide
  // with an id the vendor may add, and an unknown id must never be dropped.
  const wide = model({
    supportedReasoningEfforts: [
      { reasoningEffort: 'xhigh', description: 'extra' },
      { reasoningEffort: 'max' as CodexProtocol.ReasoningEffort, description: 'most' },
      { reasoningEffort: 'ultra' as CodexProtocol.ReasoningEffort, description: 'delegating' },
      { reasoningEffort: 'hyper' as CodexProtocol.ReasoningEffort, description: 'new' },
    ],
  })
  const options = sessionOptions({ ...state, effort: 'xhigh' }, { ...catalog, models: [wide] })
  const effort = options.find((option) => option.id === 'effort')
  assert.equal(effort?.type, 'select')
  const labels = Object.fromEntries(
    (effort?.type === 'select' ? effort.choices : []).map((choice) => [choice.value, choice.label]),
  )
  assert.deepEqual(labels, { xhigh: 'Extra high', max: 'Max', ultra: 'Ultra', hyper: 'hyper' })
})

test('config sandbox and effort carry into the draft', () => {
  const state = stateFromConfig(
    config({ sandbox_mode: 'danger-full-access', model_reasoning_effort: 'high' }),
    draftCatalog,
    '/repo',
  )
  assert.equal(state.permissions, ':danger-full-access')
  assert.equal(state.effort, 'high')
})

test('overlaying a model keeps a supported effort and drops an unsupported one', () => {
  const base = stateFromConfig(config({ model_reasoning_effort: 'high' }), draftCatalog, '/repo')
  assert.equal(base.effort, 'high')
  // gpt-5.3-codex only offers medium: high must not survive the switch.
  const next = overlayDraftValues(base, { model: 'gpt-5.3-codex' }, draftCatalog)
  assert.equal(next.model, 'gpt-5.3-codex')
  assert.equal(next.effort, null)
  const options = sessionOptions(next, draftCatalog)
  const effort = options.find((option) => option.id === 'effort')
  assert.equal(effort?.currentValue, 'medium')
})

test('overlay refuses values a live session would refuse', () => {
  const base = stateFromConfig(emptyConfig, draftCatalog, '/repo')
  assert.throws(() => overlayDraftValues(base, { model: 'not-a-model' }, draftCatalog), /not one of the values/)
  assert.throws(() => overlayDraftValues(base, { nonsense: 'x' }, draftCatalog), /no session option named/)
})

test('a thread set up like another starts with every setting thread/start takes, as Codex reported it', () => {
  const granular: ThreadState['approvalPolicy'] = {
    granular: { sandbox_approval: true, rules: false, skill_approval: false, request_permissions: true, mcp_elicitations: false },
  }
  const like = startParamsLike({
    ...state,
    cwd: '/repo/app',
    workspaceRoots: ['/repo/app', '/repo/lib'],
    modelProvider: 'azure',
    approvalPolicy: granular,
    approvalsReviewer: 'guardian_subagent',
    permissions: 'ci',
  })
  assert.deepEqual(like, {
    cwd: '/repo/app',
    runtimeWorkspaceRoots: ['/repo/app', '/repo/lib'],
    model: 'gpt-6.2-sol',
    modelProvider: 'azure',
    // Null is the standard tier: said, so the configured one is not taken instead.
    serviceTier: null,
    // A custom policy is an object no option can spell; it goes back as it came.
    approvalPolicy: granular,
    approvalsReviewer: 'guardian_subagent',
    permissions: 'ci',
  })
})

test('a thread its configuration set a sandbox for is started in that sandbox, not on the profile named after it', () => {
  // Measured on 0.145.0 and 0.155.0: under sandbox_mode workspace-write with
  // network access and a writable root, a thread started on :workspace has
  // neither, and one started on sandbox workspace-write has both; its
  // sandbox_workspace_write keys make it that sandbox whatever config.toml says.
  const configured = stateFromStartResponse({
    cwd: '/w',
    runtimeWorkspaceRoots: ['/w'],
    model: 'gpt-6.2-sol',
    modelProvider: 'openai',
    serviceTier: null,
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandbox: { type: 'workspaceWrite', writableRoots: ['/extra'], networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: false },
    activePermissionProfile: null,
    reasoningEffort: null,
  })
  assert.equal(configured.permissions, ':workspace', 'the control still names the matching profile')
  const like = startParamsLike(configured)
  assert.equal(like.sandbox, 'workspace-write')
  assert.deepEqual(like.config, {
    'sandbox_workspace_write.writable_roots': ['/extra'],
    'sandbox_workspace_write.network_access': true,
    'sandbox_workspace_write.exclude_tmpdir_env_var': false,
    'sandbox_workspace_write.exclude_slash_tmp': false,
  })
  assert.equal('permissions' in like, false, 'thread/start refuses permissions beside a sandbox')

  // A profile chosen since is a profile.
  const chosen = startParamsLike(overlayDraftValues(configured, { permissions: ':read-only' }, catalog))
  assert.equal(chosen.permissions, ':read-only')
  assert.equal('sandbox' in chosen || 'config' in chosen, false)
})

test('a sandbox thread/start cannot spell is left to be set after it', () => {
  /** What a start of a thread under `sandbox` says of who may do what. */
  const says = (sandbox: CodexProtocol.v2.SandboxPolicy): Record<string, unknown> => {
    const { permissions, sandbox: mode, config } = startParamsLike({ ...state, permissions: ':read-only', sandbox })
    return Object.fromEntries(Object.entries({ permissions, sandbox: mode, config }).filter(([, value]) => value !== undefined))
  }
  // Read-only has no key for its network access, so a start says only the mode.
  assert.deepEqual(says({ type: 'readOnly', networkAccess: true }), { sandbox: 'read-only' })
  assert.deepEqual(says({ type: 'dangerFullAccess' }), { sandbox: 'danger-full-access' })
  // An external sandbox has no mode at all.
  assert.deepEqual(says({ type: 'externalSandbox', networkAccess: 'enabled' }), {})
})

test('two policies are one sandbox whatever order their writable roots come in', () => {
  const policy = (writableRoots: string[], networkAccess = false): CodexProtocol.v2.SandboxPolicy => ({
    type: 'workspaceWrite',
    writableRoots,
    networkAccess,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  })
  assert.equal(sameSandbox(policy(['/a', '/b']), policy(['/b', '/a'])), true)
  assert.equal(sameSandbox(policy(['/a']), policy(['/a', '/b'])), false)
  assert.equal(sameSandbox(policy(['/a']), policy(['/a'], true)), false)
  assert.equal(sameSandbox({ type: 'readOnly', networkAccess: false }, { type: 'readOnly', networkAccess: true }), false)
  assert.equal(sameSandbox(null, policy([])), false)
  assert.equal(sameSandbox(null, null), true)
})

test('a drafted sandbox is the one the configuration writes', () => {
  const state = stateFromConfig(
    config({
      sandbox_mode: 'workspace-write',
      sandbox_workspace_write: { writable_roots: ['/extra'], network_access: true, exclude_tmpdir_env_var: false, exclude_slash_tmp: true },
    }),
    draftCatalog,
    '/repo',
  )
  assert.deepEqual(state.sandbox, {
    type: 'workspaceWrite',
    writableRoots: ['/extra'],
    networkAccess: true,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: true,
  })
})

test('reasoning levels and speed tiers declare no model status', () => {
  for (const effort of ['low', 'high'] as const) {
    const options = sessionOptions({ ...state, effort, serviceTier: 'priority' }, catalog)
    assert.equal(byId(options, 'effort').currentValue, effort)
    assert.ok(options.every((option) => option.modelStatus === undefined))
  }
})

test('permission profiles from configuration have a named group and keep their state', () => {
  const option = byId(sessionOptions({ ...state, permissions: 'ci' }, catalog), 'permissions')
  assert.ok(option.type === 'select')
  assert.equal(option.currentValue, 'ci')
  const profile = option.choices.find(choice => choice.value === 'ci')!
  assert.equal(profile.group, 'Profiles')
  assert.equal(profile.description, 'From the project')
})


test('new-conversation recommendations come from the catalogue, independent of live settings', () => {
  const options = sessionOptions({ ...state, model: 'secret', effort: 'high', permissions: ':danger-full-access' }, catalog)
  assert.equal((findOption(options, 'model') as { recommendedValue?: string }).recommendedValue, 'gpt-6.2-sol')
  assert.equal((findOption(options, 'effort') as { recommendedValue?: string }).recommendedValue, 'medium')
  assert.equal((findOption(options, 'permissions') as { recommendedValue?: string }).recommendedValue, ':workspace')
  assert.equal(findOption(options, 'permissions')?.currentValue, ':danger-full-access')
})

const started = (over: Partial<Parameters<typeof stateFromStartResponse>[0]> = {}) => stateFromStartResponse({
  cwd: '/w', runtimeWorkspaceRoots: ['/w'], model: 'gpt-6.2-sol', modelProvider: 'openai', serviceTier: null,
  approvalPolicy: 'on-request', approvalsReviewer: 'user',
  sandbox: { type: 'workspaceWrite', writableRoots: ['/w/extra'], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: true },
  activePermissionProfile: null, reasoningEffort: null, ...over,
})
const single = { models: [{ id: 'gpt-6.2-sol', multiAgentVersion: null }] } as unknown as Pick<Catalog, 'models'>

test('write roots read back from the kept sandbox when no profile is active: its writable roots and the working folder', () => {
  assert.deepEqual(writeRootsReadback(started(), single, false), { roots: ['/w/extra', '/w'], temporary: true, helpers: 'none', why: null })
  const noTmp = started({ sandbox: { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true } })
  assert.equal(writeRootsReadback(noTmp, single, false).temporary, false)
})
test('any profile, a reviewer other than the person, never-ask, a wider sandbox or a queued change: write is asked, with a reason', () => {
  const asked = (state: ThreadState, queued = false) => writeRootsReadback(state, single, queued).why
  assert.match(asked(started({ activePermissionProfile: { id: ':workspace' } as never })) ?? '', /profile/)
  assert.match(asked(started({ approvalsReviewer: 'auto_review' as never })) ?? '', /reviewer/)
  assert.match(asked(started({ approvalPolicy: 'never' })) ?? '', /never asks/)
  assert.match(asked(started({ sandbox: { type: 'dangerFullAccess' } })) ?? '', /any folder/)
  assert.match(asked(started({ sandbox: { type: 'externalSandbox', networkAccess: 'restricted' as never } })) ?? '', /any folder/)
  assert.match(asked(started(), true) ?? '', /next turn/)
})
test('a read-only sandbox writes nothing: no roots, held by the list trivially', () => {
  assert.deepEqual(writeRootsReadback(started({ sandbox: { type: 'readOnly', networkAccess: false } }), single, false), { roots: [], temporary: false, helpers: 'none', why: null })
})
test('a model that can start helpers makes write asked: they are not shown to keep the folders', () => {
  const multi = { models: [{ id: 'gpt-6.2-sol', multiAgentVersion: 'v1' }] } as unknown as Pick<Catalog, 'models'>
  assert.equal(writeRootsReadback(started(), multi, false).helpers, 'unknown')
})
test('the write control sets the approval policy and reviewer, needs the working folder, and says what turning a folder off does', () => {
  assert.deepEqual(CODEX_GRANT_CONTROLS.write.settings, [
    { option: 'approvalsReviewer', value: 'user' },
    { option: 'approvals', value: 'on-request' },
  ])
  assert.equal(CODEX_GRANT_CONTROLS.write.includesCwd, true)
  assert.equal(CODEX_GRANT_CONTROLS.write.folderOff, 'Turning this off removes this folder for this agent.')
})

// A phone may only make a session more careful: run the rule over this mapping's own permission controls.
test('a phone can only tighten Codex permissions, approvals and reviewer, and never touches a configured profile', () => {
  const pick = (over: Partial<ThreadState>, id: string) => {
    const options = sessionOptions({ ...state, ...over }, catalog)
    return phonePermissionValues(options, byId(options, id) as SelectOption)
  }
  const options = sessionOptions(state, catalog)
  assert.deepEqual((byId(options, 'permissions') as SelectOption).carefulOrder, [':read-only', ':workspace', ':danger-full-access'])
  assert.deepEqual((byId(options, 'approvals') as SelectOption).carefulOrder, ['untrusted', 'on-request', 'never'])
  assert.deepEqual((byId(options, 'approvalsReviewer') as SelectOption).carefulOrder, ['user', 'auto_review', 'guardian_subagent'])
  // Workspace → read only is allowed; read only → workspace is not.
  assert.deepEqual(pick({}, 'permissions'), [':read-only', ':workspace'])
  assert.deepEqual(pick({ permissions: ':read-only' }, 'permissions'), [':read-only'])
  // Full access can come back down, and is never a target.
  assert.deepEqual(pick({ permissions: ':danger-full-access' }, 'permissions'), [':read-only', ':workspace', ':danger-full-access'])
  // A configured profile has no rank: from it nothing, and it is never offered.
  assert.equal(pick({ permissions: 'ci' }, 'permissions'), null)
  assert.ok(!pick({}, 'permissions')!.includes('ci'))
  // Ask for everything → Agent decides is refused; Agent decides → Ask for everything is allowed.
  assert.deepEqual(pick({ approvalPolicy: 'untrusted' }, 'approvals'), ['untrusted'])
  assert.deepEqual(pick({}, 'approvals'), ['untrusted', 'on-request'])
  assert.deepEqual(pick({ approvalPolicy: 'never' }, 'approvals'), ['untrusted', 'on-request', 'never'])
  // Ask on failure and a custom policy are unranked either way.
  assert.equal(pick({ approvalPolicy: 'on-failure' as never }, 'approvals'), null)
  assert.ok(!pick({}, 'approvals')!.includes('on-failure'))
  assert.equal(pick({ approvalPolicy: { granular: { sandbox_approval: true, rules: true, skill_approval: true, request_permissions: true, mcp_elicitations: true } } }, 'approvals'), null)
  // A reviewer can only come back to you.
  assert.deepEqual(pick({}, 'approvalsReviewer'), ['user'])
  assert.deepEqual(pick({ approvalsReviewer: 'guardian_subagent' }, 'approvalsReviewer'), ['user', 'guardian_subagent'])
  // While a reviewer answers in the person's place, asking more would put more to it: approvals and the sandbox
  // stay as they are until the reviewer is you again.
  assert.equal(pick({ approvalPolicy: 'never', approvalsReviewer: 'auto_review' }, 'approvals'), null)
  assert.equal(pick({ approvalsReviewer: 'guardian_subagent' }, 'permissions'), null)
})
