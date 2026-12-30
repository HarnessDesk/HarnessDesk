import { useMemo } from 'react'
import { MainPages } from '../app/MainPages'
import { Workbench } from '../panels/Workbench'
import { ShellProvider } from '../panels/views'
import { ShellHostsProvider, ShellOutlets } from '../panels/shell-hosts'
import { Sidebar } from '../components/Sidebar'
import { emptyWorkbench } from '../state/workbench'
import { frameDestinationStore } from './frame-destination-store'
import { StoreProvider, useSnapshot, useStore } from '../state/context'
import { createLeadState } from '../state/lead'
import { TopBarOutlet, TopBarProvider } from '../panels/top-bar'
import { DestinationPageScope } from '../panels/destination-page'
import { leadPolicyWidens } from '../components/LeadSettings'
import { Settings } from '../components/Settings'
import { LeadDecision } from '../components/LeadDecision'
import { LeadCards } from '../components/LeadCards'
import { ChangesReview } from '../components/ChangesReview'
import { LeadPage } from '../components/LeadPage'
import { LeadDetails } from '../components/LeadDetails'
import { Button, LeadAgentPicker, LeadAskOptions, LeadAvatar, LeadAwayAsk, LeadJobList, LeadNameChoice, LeadPlanFlow, LeadProof, LeadTurn, LeadWorking, Text, type LeadProofLook } from '../design'
import { AgentIcon, TeamIcon } from '../components/Icons'
import { useTheme } from '../state/theme'
import { previewStore } from './harness'
import { isLeadAgentScene, leadAgentRuntimes, leadAgentView, leadAgentWork } from './lead-agent-fixture'
import { LEAD_SCENES, pluginStepRows, leadContextFacts, leadPresenceFixture, leadStoppedWork, leadWorkFixture, leadContract, leadMemory, leadMemoryAgainView, leadMemoryView, leadProjection, leadRuntime, leadSettingsProposals, leadSettingsWordsProposal, leadSceneProjection, leadSchedule, type LeadScene } from './lead-fixture'
import { type LeadAgentChoose, type LeadAgentView, type LeadProofLine, LEAD_AUTONOMY_DEFAULTS, LEAD_LIMITS, LEAD_RULE_DEFAULTS, LEAD_RULE_SECTIONS, LEAD_RULE_TITLES, type LeadAutonomyChange, type LeadAutonomyKind, type LeadAutonomyModes, type LeadAutonomyView, type LeadRuleSectionView, type LeadSettingsProposal, type LeadRuleVersion, type HostMethodName, type LeadWorkBoard, type LeadWindowProjection, type ConsentPolicyRow, type ConsentPolicyView } from '@harnessdesk/protocol'

/** Isolated fake window facade. No connect(), Keychain or vendor requests. */
/** The settings scenes that stand on one of the inner pages, or on one row. */
const SETTINGS_FOCUS: Readonly<Partial<Record<LeadScene, string>>> = { 'settings-runs': 'repeat:repeat-repeat-plan', 'settings-plugin-steps': 'steps:shipper.upload-testing', 'settings-memory': 'memory', 'settings-triggers': 'repeat' }
export const createLeadFixtureStore = (scene: LeadScene) => {
  // A keystore that stays locked: while the key runs the Lead, both reads are refused and nothing is sent ahead of them.
  const locked = scene === 'key-locked' || scene === 'settings-key-locked'
  const store = frameDestinationStore(previewStore({ leadAvailable: true, runtimes: isLeadAgentScene(scene) || locked ? leadAgentRuntimes : [leadRuntime], theme: new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light' }))
  if (scene === 'settings-seeds') Object.assign(store.getSnapshot(), { workspaces: ['Widgets', 'Docs', 'Website'].map(name => ({ name, path: `/workspace/${name.toLowerCase()}`, git: { branch: 'main', sha: 'a'.repeat(40) } })) })
  if (scene === 'no-folder') Object.assign(store.getSnapshot(), { workspaces: [], workspace: null, goals: new Map(), teams: new Map(), boardEvidence: new Map(), flowExecutions: new Map(), flowRuns: new Map(), sessions: new Map() })
  if (scene === 'opening-jobs') Object.assign(store.getSnapshot(), {
    goals: new Map([['demo-team', { goal: { id: 'demo-team', root: '/workspace/demo', state: 'open', sentence: 'Restore keyboard focus' } }]]),
    flowExecutions: new Map([['stalled', { id: 'stalled', goal: 'demo-team', state: 'stalled', rounds: [] }], ['finished', { id: 'finished', goal: 'demo-team', state: 'settled', rounds: [] }]]),
  })
  // The Team the Work list names under Needs you, listed by its goal; the reply names it by its board, as the Lead's tools do.
  if (scene === 'work-ledger') {
    const snapshot = store.getSnapshot()
    const goal = { goal: { id: 'game-team', root: '/workspace/demo', state: 'open', sentence: 'Build a small browser game' }, board: { id: 'game-room', name: 'Build a small browser game' } }
    Object.assign(snapshot, {
      goals: new Map([...snapshot.goals, ['game-team', goal as never]]),
      teams: new Map([...snapshot.teams, ['game-team', { id: 'game-room', name: 'Build a small browser game' } as never]]),
    })
  }
  const shellRequest = store.transport.request.bind(store.transport)
  let current = leadSceneProjection(scene), schedule = leadSchedule, memory = leadMemory
  let memoryView = scene === 'memory-proposal-again' ? leadMemoryAgainView : scene === 'memory-proposal' || scene === 'settings-memory' ? leadMemoryView : { ...leadMemoryView, revision: 0, core: [], archive: [], inbox: [], history: [], coreBytes: 0 }
  let work: LeadWorkBoard = isLeadAgentScene(scene) ? leadAgentWork(scene) : scene === 'work-ledger' ? leadWorkFixture : scene === 'stopped-chat' || scene === 'stopped-chats' || scene === 'stopped-left' ? leadStoppedWork(scene) : { version: 1, items: [], more: 0 }
  let presence = scene === 'presence' || scene === 'away-digest' ? leadPresenceFixture() : { version: 1 as const, digest: null, brief: { enabled: false, at: '07:30' },
    // The desk's record: the first question answered, the newest still open after the person wrote about something else.
    asks: scene === 'ask-options' ? [{ id: 'ordinary-ask', status: 'answered' as const, answer: { option: 'Fix focus only', by: 'Desktop', at: Date.now() - 600_000 } }, { id: 'live-ask', status: 'open' as const }] : [] }
  // Autonomy and rules, as the host answers them: modes, versioned sections, and a would-have row to show.
  let modes: LeadAutonomyModes = scene === 'settings-autonomy' ? { ...LEAD_AUTONOMY_DEFAULTS, stuck: 'observe', mention: 'off' } : LEAD_AUTONOMY_DEFAULTS
  const versions: Record<string, LeadRuleVersion[]> = scene === 'settings-autonomy'
    ? { talk: [{ version: 1, text: 'Plain words. One question at a time.', at: Date.UTC(2026, 10, 2, 17, 0), how: 'edit', base: LEAD_RULE_DEFAULTS.talk, proposal: 's2' }],
        // Written against an older default, so the section shows what changed since: the real diff, Keep mine or Use new.
        delegate: [{ version: 1, text: 'Prefer the reviewer on another agent.', at: Date.UTC(2026, 10, 3, 17, 0), how: 'edit',
          base: { version: 0, text: `${LEAD_RULE_DEFAULTS.delegate.text.split('.')[0]}.\nOld line the shipped words no longer carry.` } }] } : {}
  const kept = new Set<string>()
  const observed = scene === 'settings-autonomy' ? [{ id: 'o1', at: Date.UTC(2026, 10, 9, 18, 30), kind: 'stuck' as const, note: 'Would have said a run had gone quiet.' }] : []
  const sectionView = (id: typeof LEAD_RULE_SECTIONS[number]): LeadRuleSectionView => {
    const history = versions[id] ?? [], latest = history.at(-1), custom = !!latest && latest.how !== 'reset'
    return { id, title: LEAD_RULE_TITLES[id], text: custom ? latest!.text : LEAD_RULE_DEFAULTS[id].text, version: latest?.version ?? 0, custom, default: { ...LEAD_RULE_DEFAULTS[id] },
      defaultUpdated: custom && latest!.base.text !== LEAD_RULE_DEFAULTS[id].text && !kept.has(id) ? { from: latest!.base.text, to: LEAD_RULE_DEFAULTS[id].text } : null, history: [...history].reverse() }
  }
  const rulesView = () => ({ version: 1 as const, sections: LEAD_RULE_SECTIONS.map(sectionView), prompt: LEAD_RULE_SECTIONS.flatMap(id => sectionView(id)).filter(one => one.custom).map(one => `${one.title}: ${one.text}`).join('\n') })
  // Who changed what, newest first: the host keeps them beside the versions.
  let changes: LeadAutonomyChange[] = scene === 'settings-autonomy' ? [
    { at: Date.UTC(2026, 10, 8, 17, 0), by: 'person', what: 'mode', kind: 'stuck', from: 'act', to: 'observe' },
    // Applied from the Lead's proposal: the ledger names the Lead, never the proposal's id (#2167).
    { at: Date.UTC(2026, 10, 2, 17, 0), by: 'person', what: 'rules', section: 'talk', version: 1, how: 'edit', proposal: 's2' },
  ] : []
  // The Lead's proposals, as the desk keeps them: Apply makes the change the card shows and records it as the person's.
  let proposals: LeadSettingsProposal[] = scene === 'autonomy-proposal' ? [...leadSettingsProposals] : scene === 'autonomy-proposal-words' ? [leadSettingsWordsProposal] : []
  const autonomyView = (): LeadAutonomyView => ({ version: 1 as const, modes, observed, deadline: null, changes, ...(proposals.length ? { proposals: [...proposals].reverse() } : {}),
    rules: LEAD_RULE_SECTIONS.map(id => { const one = sectionView(id); return { id, title: one.title, text: one.text, custom: one.custom, version: one.version, ...(one.history[0] ? { changedAt: one.history[0].at } : {}) } }) })
  const emit = (next: LeadWindowProjection) => { current = next; store.lead.changed({ method: 'lead/changed', params: current }) }
  // Settings › Lead › Plugin steps: the steps two installed plugins declare, one table per project. Every other scene
  // installs none, so the section is not drawn there.
  if (scene === 'settings-plugin-steps') {
    const workspaces = ['Storefront', 'Docs'].map((name, index) => ({ name, path: `/workspace/${name.toLowerCase()}`, lastOpenedAt: 2 - index }))
    Object.assign(store.getSnapshot(), { workspaces, workspace: workspaces[0] })
  }
  let steps: ConsentPolicyRow[] = scene === 'settings-plugin-steps' ? pluginStepRows : []
  const stepsView = (project: string): ConsentPolicyView => ({ project, rows: steps })
  let agents: LeadAgentView | null = isLeadAgentScene(scene) ? leadAgentView(scene)
    : locked ? { ...leadAgentView('settings-agents'), use: { kind: 'auto' }, runs: 'key', keyStored: true, model: null } : null
  store.transport.request = (async (method: HostMethodName, input: unknown) => {
    const params = input as Record<string, any>
    // What runs the Lead, as the desk answers it. A scene that is not about that has a desk that never says.
    if (method === 'lead/agent/read') { if (!agents) throw { code: 'lead-method-unavailable' }; return agents }
    if (agents && method === 'lead/agent/choose') {
      const { use, next } = params as LeadAgentChoose
      return agents = { ...agents, ...(use ? { use, ...(use.kind === 'agent' ? { current: use.agent, runs: 'agent' as const } : { runs: 'key' as const }) } : {}), ...(next ? { next } : {}) }
    }
    if (agents && method === 'lead/agent/away') return agents = { ...agents, agents: agents.agents.map(one => one.id === params.agent ? { ...one, away: params.on ? 'on' as const : 'off' as const, asked: true as const } : one) }
    if (method === 'lead/work/check' || method === 'lead/work/approve' || method === 'lead/work/judge') {
      const mark = (line: LeadProofLine): LeadProofLine => line.id !== params.line ? line : { ...line, mark: method !== 'lead/work/judge' ? { kind: 'check', passed: true, name: line.check ?? 'test', version: 'a1b2c3d4e5f6', at: Date.now() }
        : params.say === 'not-needed' ? { kind: 'waived', at: Date.now() } : { kind: 'person', version: 'a1b2c3d4e5f6', at: Date.now() } }
      work = { ...work, items: work.items.map(item => item.id === params.id && item.proof ? { ...item, proof: { ...item.proof, lines: item.proof.lines.map(mark) } } : item) }
      const card = work.items.find(item => item.id === params.id)!
      return method === 'lead/work/judge' ? card : { card }
    }
    if (method === 'consent/policy/read') return stepsView(params.project)
    if (method === 'consent/policy/set' || method === 'consent/policy/decline') {
      steps = steps.map(row => row.plugin !== params.plugin || row.action.id !== params.action ? row
        : method === 'consent/policy/decline' ? { ...row, proposed: undefined }
        : { ...row, mode: params.mode ?? row.action.defaultMode, chosen: params.mode !== null, proposed: undefined })
      return stepsView(params.project)
    }
    if (scene === 'result-person-gate' && params?.root === leadContract.project.path) {
      const file = 'src/EmptyState.tsx'
      if (method === 'git/status') return { root: params.root, branch: 'keyboard-focus', ahead: 0, behind: 0, files: [{ path: file, status: 'modified', staged: false }] }
      if (method === 'git/diff') return { diff: params.staged ? '' : [
        `diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, '@@ -1 +1 @@',
        '-export const EmptyState = () => <section>No tasks yet</section>',
        '+export const EmptyState = () => <section tabIndex={0}>No tasks yet</section>', '',
      ].join('\n') }
    }
    if (method === 'git/record/list') return { repository: current.thread.pr?.repository ?? null, counts: { all: 0, outside: 0, refused: 0 }, entries: [] }
    if (method === 'lead/settings/update') {
      const revision = current.revision + 1, cards = [...current.thread.cards]
      let settings = { ...current.settings }
      if (params.credential) settings = { ...settings, key: { ...settings.key, configured: params.credential.key !== null } }
      if (params.name) settings.name = params.name
      if (params.follow) settings.follow = params.follow
      if (params.policy) {
        if (leadPolicyWidens(settings.policy, params.policy)) cards.push({ version: 1, id: `policy-${revision}`, revision: 1, type: 'permission-change', contractDigest: current.thread.contract?.digest ?? null, previous: settings.policy, proposed: params.policy })
        else settings = { ...settings, policy: params.policy }
      }
      if (params.caps) {
        if (params.caps.usdMicros > settings.caps.usdMicros || params.caps.rounds > settings.caps.rounds) cards.push({ version: 1, id: `caps-${revision}`, revision: 1, type: 'budget-change', logicalGoalId: 'synthetic-goal', contractDigest: current.thread.contract?.digest ?? null, previous: { revision: current.revision, caps: settings.caps }, proposed: params.caps })
        else settings = { ...settings, caps: params.caps }
      }
      emit({ ...current, revision, settings, thread: { ...current.thread, cards } })
      return params.name ? { version: 1, revision, settings: { name: settings.name, nameChosen: true } } : current
    }
    if (method === 'lead/approval/revoke') {
      if (params.contractDigest !== current.thread.contract?.digest) throw { code: 'lead-card-stale' }
      const revoked = current.savedApprovals?.find(rule => rule.id === params.id)
      if (!revoked) throw { code: 'lead-approval-not-live' }
      emit({ ...current, revision: current.revision + 1, savedApprovals: current.savedApprovals?.filter(rule => rule.id !== params.id), revokedApprovals: [...current.revokedApprovals ?? [], revoked] })
      return current
    }
    if (method === 'lead/action/perform') {
      if (params.contractDigest !== current.thread.contract?.digest || !current.personActions?.some(action => action.id === params.id)) throw { code: 'lead-card-stale' }
      emit({ ...current, revision: current.revision + 1, ...(params.choice === 'yes-goal' ? { savedApprovals: [...current.savedApprovals ?? [], { id: 'rule-new', target: '/workspace/demo/src/panel.tsx', count: 0 }] } : {}), personActions: current.personActions.filter(action => action.id !== params.id), thread: { ...current.thread, cards: current.thread.cards.filter(card => card.id !== params.id) } })
      return current
    }
    if (method === 'lead/card/decide') {
      const card = current.thread.cards.find(card => card.id === params.cardId)
      if (!card || card.revision !== params.expectedRevision || card.type === 'stopped' || card.contractDigest !== params.contractDigest) throw { code: 'lead-card-stale' }
      const settings = params.choice === 'approve' && card.type === 'permission-change' ? { ...current.settings, policy: card.proposed } : params.choice === 'approve' && card.type === 'budget-change' ? { ...current.settings, caps: card.proposed } : current.settings
      const next: LeadWindowProjection = { ...current, revision: current.revision + 1, settings, wayOut: null, thread: { ...current.thread,
        state: card.type === 'result' ? params.choice === 'accept-open-pr' ? 'following' : params.choice === 'accept' ? 'accepted' : 'declined' : current.thread.state,
        decisions: [...(current.thread.decisions ?? []), { card, choice: params.choice, position: current.thread.cardPositions?.[card.id] ?? current.revision }], cards: current.thread.cards.filter(one => one.id !== card.id) } }
      emit(card.type === 'result' ? leadProjection({ ...next, stage: undefined, stageReason: undefined }) : next)
      return current
    }
    if (method === 'lead/thread/send') { const revision = current.revision + 1; emit({ ...current, revision, thread: { ...current.thread, messages: [...current.thread.messages, { version: 1, id: `message-${revision}`, revision, role: 'user', text: params.text }] } }); return { messageId: `message-${revision}`, revision } }
    if (method === 'lead/stop') { const { progress: _running, ...rest } = current; emit({ ...rest, revision: current.revision + 1, savedApprovals: [], revokedApprovals: [], requestInFlight: false, wayOut: null, waitReason: null, thread: { ...current.thread, state: 'stopped', cards: [] } }); return current }
    if (method === 'lead/resume') { emit({ ...current, revision: current.revision + 1, wayOut: null }); return current }
    if (method === 'trigger/list') return { project: '/workspace/demo', revision: 1, path: '/workspace/demo/.harnessdesk/triggers.yml', exists: true, workingCopyChanged: false, problems: [], triggers: [{ id: 'failed-checks', definition: { opens: { lead: true } } }] }
    if (method === 'trigger/preview') return { lead: { summary: 'Checks failed on acme/widgets', approvalRequired: true } }
    // A recap reads the whole work ledger, which takes the desk seconds: the rail's button says it is reading meanwhile.
    if (method === 'lead/presence/read' && params?.recap && scene === 'work-ledger') await new Promise(resolve => setTimeout(resolve, 4000))
    if (method === 'lead/presence/read') return presence
    // The desk's one inbox: in the app shell, the Lead's plan and a Team that wait on the person, listed under the bell as the phone lists it.
    if (method === 'lead/inbox/read') return scene.startsWith('app-shell')
      ? { version: 1, needsYou: 2, items: [{ id: 'lead', kind: 'lead', title: 'Dex is waiting for you', at: Date.UTC(2026, 10, 10, 10), needsYou: true }, { id: 'team:demo-team', kind: 'team', title: 'Rename the status column', project: 'demo', at: Date.UTC(2026, 10, 10, 9), needsYou: true, target: 'demo-team' }] }
      // The Work list: the item that waits on an approval, and a Team that needs the person that no item holds.
      : scene === 'work-ledger'
        ? { version: 1, needsYou: 2, items: [{ id: 'team:game-team', kind: 'team', title: 'Build a small browser game', project: 'demo', at: Date.UTC(2026, 10, 10, 9), needsYou: true, target: 'game-team' }, { id: 'chat:fixture:rename-column', kind: 'chat', title: 'Rename the status column', project: 'demo', at: Date.UTC(2026, 10, 10, 8), needsYou: true, target: 'fixture:rename-column' }] }
        : { version: 1, needsYou: 0, items: [] }
    if (method === 'lead/presence/dismiss') return presence = { ...presence, digest: presence.digest?.id === params.digest ? null : presence.digest }
    if (method === 'lead/brief/read') return presence.brief
    if (method === 'lead/brief/update') { presence = { ...presence, brief: { ...presence.brief, ...(params.enabled === undefined ? {} : { enabled: params.enabled }), ...(params.at === undefined ? {} : { at: params.at }) } }; return presence.brief }
    if (method === 'lead/autonomy/read' || method === 'lead/deadline/set') return autonomyView()
    if (method === 'lead/autonomy/set') {
      if (modes[params.kind as LeadAutonomyKind] !== params.mode) changes = [{ at: Date.now(), by: 'person', what: 'mode', kind: params.kind, from: modes[params.kind as LeadAutonomyKind], to: params.mode }, ...changes]
      modes = { ...modes, [params.kind]: params.mode }; return autonomyView()
    }
    if (method === 'lead/settings/decide') {
      const one = proposals.find(entry => entry.id === params.id && entry.state === 'pending')
      if (!one) throw { code: 'lead-proposal-decided' }
      const at = Date.now(), change = one.change
      if (params.decision === 'apply' && change.kind === 'autonomy') {
        changes = [{ at, by: 'person', what: 'mode', kind: change.autonomy, from: modes[change.autonomy], to: change.to, proposal: one.id }, ...changes]
        modes = { ...modes, [change.autonomy]: change.to }
      }
      if (params.decision === 'apply' && change.kind === 'rules') {
        const list = versions[change.section] ??= []
        list.push({ version: (list.at(-1)?.version ?? 0) + 1, text: change.text, at, how: 'edit', base: LEAD_RULE_DEFAULTS[change.section], proposal: one.id })
        changes = [{ at, by: 'person', what: 'rules', section: change.section, version: list.at(-1)!.version, how: 'edit', proposal: one.id }, ...changes]
      }
      const state = params.decision === 'apply' ? 'applied' as const : 'declined' as const
      proposals = proposals.map(entry => entry === one ? { ...entry, state, decidedAt: at, history: [...entry.history, { what: state, at }] } : entry)
      return autonomyView()
    }
    if (method === 'lead/rules/read') return rulesView()
    if (method === 'lead/rules/update') {
      const list = versions[params.section] ??= []
      if ((list.at(-1)?.version ?? 0) !== params.expectedVersion) throw { code: 'lead-rules-stale' }
      const make = (how: LeadRuleVersion['how'], text: string): LeadRuleVersion => ({ version: (list.at(-1)?.version ?? 0) + 1, text, at: Date.now(), how, base: LEAD_RULE_DEFAULTS[params.section as 'talk'] })
      if (params.action === 'edit') list.push(make('edit', params.text))
      else if (params.action === 'keep') kept.add(params.section)
      else if (params.action === 'reset') list.push(make('reset', LEAD_RULE_DEFAULTS[params.section as 'talk'].text))
      else if (params.action === 'rollback') list.push({ ...make('rollback', list.find(one => one.version === params.to)!.text), from: params.to })
      const entry = list.at(-1)
      if (params.action !== 'keep' && entry) changes = [{ at: entry.at, by: 'person', what: 'rules', section: params.section, version: entry.version, how: entry.how }, ...changes]
      // As on the desk: a saved section is an autonomy change, and the window is told to read it again.
      queueMicrotask(() => store.lead.changed({ method: 'lead/autonomy/changed', params: {} }))
      return rulesView()
    }
    if (method === 'lead/work/list') return work
    // As on the desk: a chat that was stopped leaves the running ones, and every window is told.
    if (method === 'turn/interrupt' && work.running) {
      const { running, ...rest } = work, left = running.filter(chat => chat.id !== `${params.runtime}:${params.sessionId}`)
      work = left.length ? { ...rest, running: left } : rest
      queueMicrotask(() => store.lead.changed({ method: 'lead/work/changed', params: work }))
      return {}
    }
    if (method === 'lead/work/close') {
      // As on the desk: the person's close moves the item to Done, newest first, and is never undone.
      const closed = work.items.find(item => item.id === params.id)
      if (!closed) throw { code: 'notFound' }
      if (closed.closedAt !== undefined) return work
      const done = { ...closed, stage: 'done' as const, group: 'done' as const, closedAt: Date.now(), outcome: params.outcome }
      const rest = work.items.filter(item => item.id !== params.id)
      return work = { ...work, items: [...rest.filter(item => item.group !== 'done'), done, ...rest.filter(item => item.group === 'done')] }
    }
    if (method === 'lead/reminder/cancel') {
      // As on the desk: a reminder that has not fired is marked cancelled and leaves the lists; a fired one stays as it was.
      if (!work.reminders?.some(entry => entry.id === params.id)) throw { code: 'notFound' }
      return work = { ...work, reminders: work.reminders.map(entry => entry.id === params.id && entry.state === 'set' ? { ...entry, state: 'cancelled' as const, cancelledAt: Date.now(), why: 'Cancelled' } : entry) }
    }
    if (method === 'lead/reminder/clear') {
      // As on the desk: a fired or cancelled reminder leaves the board for good; a set one must be cancelled instead.
      const entry = work.reminders?.find(found => found.id === params.id)
      if (!entry) throw { code: 'notFound' }
      if (entry.state === 'set') throw { code: 'invalidParams' }
      return work = { ...work, reminders: work.reminders!.filter(found => found.id !== params.id) }
    }
    if (method === 'lead/wakes/read') return { revision: current.revision, wakes: [] }
    if (method === 'lead/budget/raise') {
      if (params.expectedRevision !== current.revision) throw { code: 'lead-revision-stale' }
      emit({ ...current, revision: current.revision + 1, settings: { ...current.settings, caps: params.caps }, thread: { ...current.thread,
        ...(current.thread.budget && { budget: { ...current.thread.budget, caps: params.caps } }) } })
      return current
    }
    if (method === 'lead/spendLimit/set') {
      // As on the desk: the goal in hand takes the limit at once, Off as the portable ceiling, rounds untouched.
      if (params.expectedRevision !== current.revision) throw { code: 'lead-revision-stale' }
      const caps = { ...current.settings.caps, usdMicros: params.usdMicros ?? LEAD_LIMITS.maxUsdMicros }
      emit({ ...current, revision: current.revision + 1, settings: { ...current.settings, caps, spendLimitUsdMicros: params.usdMicros }, thread: { ...current.thread,
        ...(current.thread.budget && { budget: { ...current.thread.budget, caps } }) } })
      return current
    }
    if (method === 'lead/repeat/control') {
      schedule = { ...schedule, tasks: schedule.tasks.map(task => task.id !== params.taskId ? task : params.action === 'stop' ? { ...task, enabled: false } : params.action === 'pause' || params.action === 'resume' ? { ...task, paused: params.action === 'pause' } : { ...task, lastRunAt: Date.now(), runs: [...(task.runs ?? []), { slot: Date.now(), at: Date.now(), state: 'started' as const, logicalGoalId: 'repeat-run-now' }].slice(-12) }) }
      return schedule
    }
    if (method === 'lead/schedule/read') return schedule
    if (method === 'lead/schedule/update') return schedule = params.schedule
    if (method === 'lead/memory/read') return memory
    if (method === 'lead/context/read' || method === 'lead/context/compact') return leadContextFacts
    if (method === 'lead/memory/update') return memory = params.memory
    if (method === 'lead/memory/view') return memoryView
    if (method === 'lead/memory/change') {
      // Enough of the desk's answer for the frames: a decided proposal leaves the inbox, Keep puts it in Core.
      const decided = memoryView.inbox.find(item => item.id === params.id)
      memoryView = { ...memoryView, revision: memoryView.revision + 1, inbox: memoryView.inbox.filter(item => item.id !== params.id),
        ...(params.action === 'keep' && decided ? { core: [...memoryView.core, { id: 'm10', text: params.text ?? decided.text, kind: decided.kind, by: params.text ? 'person' as const : 'lead' as const, tier: 'core' as const, source: decided.source, createdAt: 10, usedAt: null, version: 1 }] } : {}),
        ...(params.action === 'auto' ? { auto: params.on } : {}) }
      return memoryView
    }
    if (method === 'workspace/locate' && scene === 'project-closed') return (input as unknown as { readonly paths: readonly string[] }).paths.map(path => ({ path, state: 'changed', message: `${path.split('/').at(-1)} at ${path} changed since you opened it. Open it again to use it.`, found: path }))
    if (method === 'lead/thread/read' || method === 'lead/settings/read') {
      // A desk with no folder open: the host has no Lead journal yet and refuses both reads, as it does live.
      if (scene === 'no-folder') throw Object.assign(new Error('lead-project-missing'), { code: 'lead-project-missing' })
      if (locked && agents?.runs === 'key') throw Object.assign(new Error('lead-key-locked'), { code: 'lead-key-locked' })
      return scene === 'loading' ? new Promise<never>(() => {}) : current
    }
    return shellRequest(method, input as never)
  }) as typeof store.transport.request
  // A real facade, so frames exercise subscription, revision fencing and actions.
  Object.assign(store, { lead: createLeadState(store.transport, () => true) })
  if (scene !== 'loading' && scene !== 'no-folder' && !locked) emit(current)
  {
    const workbench = { ...emptyWorkbench(), navigation: { current: scene.startsWith('settings-') ? { kind: 'settings' as const, route: { kind: 'section' as const, section: 'lead' as const, focus: SETTINGS_FOCUS[scene] ?? null } } : { kind: 'lead' as const }, back: [], forward: [] } }
    Object.assign(store.getSnapshot(), { workbench, layout: workbench.main, activeSessionKey: null, sessions: new Map(), sidebarCollapsed: false, sidebarFloating: false })
  }
  return store
}
const LeadSurface = ({ scene }: { readonly scene: LeadScene }) => {
  useTheme()
  const store = useStore(), snapshot = useSnapshot(), current = snapshot.workbench.navigation.current
  if (scene.startsWith('app-shell') || scene === 'no-folder' || scene === 'project-closed' || (isLeadAgentScene(scene) && !scene.startsWith('settings-') || scene === 'key-locked')) return <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}><TopBarProvider><ShellHostsProvider>
    <Workbench pageActive pages={<MainPages onSignIn={() => {}} onNewTeam={() => {}} libraryImportIntent={0} />} sidebar={<Sidebar activeDestination="lead" onOpenSettings={() => {}} onOpenLibrary={() => {}} onOpenAgents={() => {}} onOpenTeams={() => {}} onOpenUsage={() => {}} onBrowseFolders={() => {}} onSignIn={() => {}} onSearch={() => {}} />} />
    <ShellOutlets activeOwner="destination:lead" hostOwner="work" />
  </ShellHostsProvider></TopBarProvider></ShellProvider>
  const owner = `lead-${scene}`
  return <TopBarProvider><div className="flex h-full min-h-0 flex-col"><TopBarOutlet owner={owner} fallback={{ place: null, more: () => null }} /><div className="min-h-0 flex-1 overflow-auto"><DestinationPageScope owner={owner} active>{scene === 'work-ledger' ? <div className="flex h-full min-h-0"><div className="min-w-0 flex-1"><LeadPage focus={null} /></div><aside aria-label="Lead details" className="w-[320px] shrink-0 overflow-auto border-l"><LeadDetails /></aside></div> : current.kind === 'changes-review' ? <ChangesReview root={current.root} returnTo={current.returnTo} /> : current.kind === 'settings' ? <Settings route={current.route} onRoute={route => store.openDestination({ kind: 'settings', route })} onSignIn={() => {}} /> : <LeadPage focus={current.kind === 'lead' ? current.focus : null} nonce={current.kind === 'lead' ? current.nonce : undefined} initialGoal={scene === 'running-message' ? 'Also check keyboard focus' : scene === 'goal-composer' ? 'Make the empty state keyboard accessible' : ''} />}</DestinationPageScope></div></div></TopBarProvider>

}
export const LeadFrame = ({ scene, windowOnly = false }: { readonly scene: LeadScene; readonly windowOnly?: boolean }) => {
  const store = useMemo(() => createLeadFixtureStore(scene), [scene])
  if (windowOnly) return <main data-frame-id={`lead-${scene}`} className="h-dvh min-w-0 overflow-hidden bg-background text-foreground"><StoreProvider store={store}><LeadSurface scene={scene} /></StoreProvider></main>
  return <section data-frame-id={`lead-${scene}`} className="flex min-w-0 flex-col gap-3">
    <h2>{`Lead · ${scene}`}</h2>
    <div className={scene.startsWith('settings-') ? 'h-[760px] max-h-[calc(100dvh-var(--hd-space-6)*3)] min-w-0 overflow-hidden border bg-background' : scene === 'narrow' ? 'h-[760px] w-[320px] max-w-full overflow-hidden border bg-background' : 'h-[760px] min-w-0 overflow-hidden border bg-background'}>
      <StoreProvider store={store}><LeadSurface scene={scene} /></StoreProvider>
    </div>
  </section>
}
export const LeadFrames = () => {
  const requested = new URLSearchParams(window.location.search).get('lead-synthetic')
  const scenes = LEAD_SCENES.filter(scene => scene === requested)
  if (scenes[0] && new URLSearchParams(window.location.search).get('lead-view') === 'window') return <LeadFrame scene={scenes[0]} windowOnly />
  return <div className="grid min-h-screen gap-6 bg-background p-4 text-foreground">{(scenes.length ? scenes : LEAD_SCENES).map(scene => <LeadFrame key={scene} scene={scene} />)}</div>
}
const LEAD_CONTRACT_CATALOG_VARIANTS = ['default'] as const
const LEAD_CONTRACT_CATALOG_SIZES = ['default'] as const
const LEAD_CONTRACT_CATALOG_STATES = ['default', 'loading'] as const

/** The catalog renders the real pattern, including narrow action wrapping. */
export const LeadContractSpecimen = () => { const own = useMemo(() => createLeadFixtureStore('pending-plan'), []); return <StoreProvider store={own}><div className="flex flex-col gap-6">{LEAD_CONTRACT_CATALOG_STATES.map(state => <div key={state} data-variant={LEAD_CONTRACT_CATALOG_VARIANTS[0]} data-size={LEAD_CONTRACT_CATALOG_SIZES[0]} data-state={state}>
  <LeadCards cards={leadSceneProjection('pending-plan').thread.cards} onDecide={async () => {}} onChanges={() => {}} onApprovals={() => {}} placement="thread" />
  <LeadAskOptions ask={{ question: 'Start a separate fix?', options: [{ id: 'start', label: 'Start it' }, { id: 'later', label: 'Not now' }], recommended: 'start' }} disabled={state === 'loading'} onAnswer={() => {}} />
  <LeadAskOptions ask={{ question: 'Which scope?', options: [{ id: 'focus', label: 'Fix focus only' }, { id: 'all', label: 'Include the whole form' }], recommended: 'focus' }} picked="Fix focus only" />
  <LeadDecision id="specimen" title="Approve this plan?" pending={state === 'loading'} onApprove={() => {}} onDecline={() => {}} />
</div>)}</div></StoreProvider> }
const LEAD_AVATAR_CATALOG_SIZES = ['navigation', 'turn', 'header', 'popover', 'picker'] as const
export const LeadAvatarSpecimen = () => <div className="flex flex-col gap-3">{LEAD_AVATAR_CATALOG_SIZES.map(size => <div key={size} data-variant="default" data-state="default" data-size={size} className="flex items-center gap-3"><LeadAvatar name="dex" size={size} mood="working" /><LeadAvatar name="lex" size={size} mood="working" /></div>)}<LeadNameChoice value="dex" pending={false} onChange={() => {}} /></div>

const LEAD_PLAN_FLOW_CATALOG_VARIANTS = ['default'] as const
const LEAD_PLAN_FLOW_CATALOG_SIZES = ['default'] as const
const LEAD_PLAN_FLOW_CATALOG_STATES = ['default'] as const
export const LeadPlanFlowSpecimen = () => <div data-variant={LEAD_PLAN_FLOW_CATALOG_VARIANTS[0]} data-size={LEAD_PLAN_FLOW_CATALOG_SIZES[0]} data-state={LEAD_PLAN_FLOW_CATALOG_STATES[0]}><LeadPlanFlow steps={leadContract.steps} /></div>


const LEAD_WORKING_CATALOG_VARIANTS = ['default'] as const
const LEAD_WORKING_CATALOG_SIZES = ['default'] as const
const LEAD_WORKING_CATALOG_STATES = ['default'] as const

/** First-block shapes and the pending body share the same turn contract. */
export const LeadTurnSpecimen = () => <div data-variant={LEAD_WORKING_CATALOG_VARIANTS[0]} data-size={LEAD_WORKING_CATALOG_SIZES[0]} data-state={LEAD_WORKING_CATALOG_STATES[0]} className="flex flex-col gap-4">
  <LeadTurn face={<LeadAvatar name="dex" size="turn" />}><Text as="p" role="prose">The desk has one running chat.</Text></LeadTurn>
  <LeadTurn face={<LeadAvatar name="dex" size="turn" />}><Text as="p" role="prose"><strong>运行中（1 个）</strong></Text></LeadTurn>
  <LeadTurn face={<LeadAvatar name="dex" size="turn" />}><Text as="h3" role="section">Running work</Text></LeadTurn>
  <LeadTurn face={<LeadAvatar name="dex" size="turn" />}><LeadWorking label="Reading the desk" since={Date.now() - 6000} onStop={() => {}} /></LeadTurn>
</div>

const LEAD_WORK_CARDS_CATALOG_VARIANTS = ['default'] as const
const LEAD_WORK_CARDS_CATALOG_SIZES = ['default'] as const
const LEAD_WORK_CARDS_CATALOG_STATES = ['default', 'loading', 'error', 'empty'] as const
const proofRow = (look: LeadProofLook, text: string, label: string, more: { readonly detail?: string; readonly open?: boolean; readonly byLook?: boolean } = {}) => ({ id: look, look, text, label, ...more })
const PROOF_ROWS = [
  proofRow('shown', 'A coupon takes its amount off the total', 'Tests passed'),
  proofRow('person', 'The receipt names the coupon', 'You checked it'),
  proofRow('missing', 'An expired coupon says why', 'Not shown', { open: true, detail: 'No test names it.' }),
  proofRow('failed', 'Two coupons are refused', 'Coupons failed', { open: true }),
  proofRow('opinion', 'The words fit the rest of the shop', 'Beta: yes', { open: true, detail: 'Same tone as the cart.' }),
  proofRow('against', 'The field is easy to find', 'Beta: no', { open: true, byLook: true }),
  proofRow('waived', 'It works without scripts', 'Not needed'),
  proofRow('running', 'Checkout still passes', 'Checking…'),
] as const
const JOBS = [
  { id: 'coupons', title: 'Add coupons to checkout', mark: <AgentIcon size={16} />, facts: ['storefront', '2 of 5 shown'], look: 'finished' },
  { id: 'emails', title: 'Send the receipt by email', mark: <AgentIcon size={16} />, facts: ['mailer'], look: 'working' },
  { id: 'search', title: 'Search that forgives a typo', mark: <TeamIcon />, facts: ['catalogue', 'Waits for your answer'], look: 'needs-you' },
  { id: 'prices', title: 'Prices in two currencies', mark: <AgentIcon size={16} />, facts: ['storefront', '1 of 2 shown'], look: 'to-check' },
  { id: 'icons', title: 'New category icons', mark: <AgentIcon size={16} />, facts: ['storefront', '3 of 3 shown'], look: 'done' },
] as const
/** Each card with its presses, and once without: what a window that may only look is given. */
export const LeadWorkCardsSpecimen = () => <div className="flex flex-col gap-6">
  {LEAD_WORK_CARDS_CATALOG_STATES.map(state => <div key={state} data-variant={LEAD_WORK_CARDS_CATALOG_VARIANTS[0]} data-size={LEAD_WORK_CARDS_CATALOG_SIZES[0]} data-state={state}>
    {state === 'empty' ? <LeadProof id="unchecked" title="Tidy the settings page" actions={<Button>Ask Dex to check it</Button>} />
      : <LeadProof id={state} title="Add coupons to checkout" count="2 of 8 shown" rows={PROOF_ROWS} busy={state === 'loading' ? 'missing' : null} error={state === 'error' ? 'The check could not be started. Try again.' : null}
        onCheck={() => {}} onChecked={() => {}} onNotNeeded={() => {}} actions={<Button variant="outline">Open changes</Button>} />}
  </div>)}
  <LeadProof id="only-shows" title="Add coupons to checkout" count="2 of 8 shown" rows={PROOF_ROWS} />
  <LeadJobList jobs={JOBS.map(job => ({ ...job, onOpen: () => {} }))} />
  <LeadJobList jobs={JOBS.slice(0, 2)} />
</div>

const LEAD_AGENT_PICKER_CATALOG_VARIANTS = ['default'] as const
const LEAD_AGENT_PICKER_CATALOG_SIZES = ['default'] as const
const LEAD_AGENT_PICKER_CATALOG_STATES = ['default'] as const
const RUNS_ON = [
  { id: 'alpha', name: 'Alpha', mark: <AgentIcon size={16} />, selected: true },
  { id: 'beta', name: 'Beta', mark: <AgentIcon size={16} />, badge: 'Signed out' },
  { id: 'gamma', name: 'Gamma', mark: <AgentIcon size={16} />, refused: "Can't be kept from reading your files" },
] as const
export const LeadAgentPickerSpecimen = () => <div data-variant={LEAD_AGENT_PICKER_CATALOG_VARIANTS[0]} data-size={LEAD_AGENT_PICKER_CATALOG_SIZES[0]} data-state={LEAD_AGENT_PICKER_CATALOG_STATES[0]} className="flex flex-col items-start gap-4">
  <LeadAgentPicker label="Dex" name="Alpha" model="Large" mark={<AgentIcon size={13} />} agents={RUNS_ON} apiKey={{ label: 'Use an API key…', onSelect: () => {} }} onChoose={() => {}} />
  <LeadAgentPicker label="Dex" name="Alpha" model="Large" mark={<AgentIcon size={13} />} />
  <LeadAwayAsk id="alpha" agent="Alpha" label="Dex" onAnswer={() => {}} />
  <LeadAwayAsk id="shown" agent="Alpha" label="Dex" />
</div>
