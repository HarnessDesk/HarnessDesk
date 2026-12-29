import { CurrentPagePreview } from './page-preview'
import { useMemo, useState } from 'react'
import type { FlowEntry, FlowPolicy, FlowPreview, FlowPreviewSeat, FlowProblem, FrontDoorPreviewInput, ShapeLayout } from '@harnessdesk/protocol'
import { FrontDoor } from '../components/FrontDoor'
import { Sidebar } from '../components/Sidebar'
import { Button, Text } from '../design'
import { useTheme } from '../state/theme'
import { StoreProvider } from '../state/context'
import type { AppSnapshot, AppStore } from '../state/store'
import { previewStore, runtime as previewRuntime } from './harness'
import { usagePreviewStore } from './usage-fixture'
import { TEAM_START_POLICIES, TEAM_START_SOURCES } from './team-start-fixture'
import { PREVIEW_FLOWS, PREVIEW_FLOW_SOURCE } from './flow-fixture'

const TEAM_ROOT = '/work/storefront'

/**
 * What a seat's Agent declares beyond its brief, as the host dry-runs it
 * (#1582) — invented here so the Start frames show every line the seats
 * section draws: the seed Agent's skill and server all load, the reviewer's
 * Agent declares one skill that would not load, and an Agent that declares
 * nothing shows its runtime's defaults, the one place a defaults line appears.
 * Names are fixture personas.
 */
type SeatAttachments = NonNullable<FlowPreviewSeat['attachments']>
export const SEAT_ATTACHMENTS: Readonly<Record<'all' | 'wont' | 'defaults', SeatAttachments>> = {
  all: {
    skillsMode: 'allowlist', mcpMode: 'allowlist',
    declarations: [
      { kind: 'skill', name: 'review-checklist', identity: null, problem: null },
      { kind: 'skill', name: 'checkout-retries', identity: null, problem: null },
      { kind: 'mcp', name: 'browser', identity: null, problem: null },
    ],
    refusal: null,
  },
  wont: {
    skillsMode: 'allowlist', mcpMode: 'allowlist',
    declarations: [
      { kind: 'skill', name: 'review-checklist', identity: null, problem: null },
      { kind: 'skill', name: 'frontend-design', identity: null, problem: 'Review this content before loading it.' },
      { kind: 'mcp', name: 'browser', identity: null, problem: null },
    ],
    refusal: null,
  },
  defaults: { skillsMode: 'runtime-defaults', mcpMode: 'runtime-defaults', declarations: [], refusal: null },
}

const header = (source: string, key: string): string => {
  const value = source.match(new RegExp(`^${key}: (.+)$`, 'm'))?.[1] ?? ''
  return value.startsWith('"') ? JSON.parse(value) as string : value
}
const entries: readonly FlowEntry[] = Object.entries(TEAM_START_SOURCES).map(([id, source]) => {
  const policy: FlowPolicy = TEAM_START_POLICIES[id as keyof typeof TEAM_START_POLICIES]
  const frontDoor = (policy.layout as ShapeLayout | undefined)?.frontDoor
  return {
    id, name: header(source, 'name'), summary: header(source, 'summary'), description: header(source, 'description'),
    origin: 'builtin', path: `${id}.yml`, format: 'agents', problem: null, shadows: [], policy,
    frontDoor: frontDoor ? { order: frontDoor.order ?? null, contexts: frontDoor.contexts ?? null } : null,
  }
})

export const teamStartStore = (): AppStore => {
  const requestedTheme = new URLSearchParams(location.search).get('theme')
  const base = previewStore({ theme: requestedTheme === 'light' || requestedTheme === 'dark' ? requestedTheme : 'system' })
  const mutable = base as unknown as { patch: (partial: Partial<AppSnapshot>) => void }
  const workspace = { ...base.getSnapshot().workspace!, path: TEAM_ROOT, checkoutRoot: TEAM_ROOT, name: 'storefront' }
  const params = new URLSearchParams(location.search)
  const addedFlows = params.has('added-flows')
    ? [PREVIEW_FLOWS.find(entry => entry.id === 'old-fix')!, {
      ...entries.find(entry => entry.id === 'fix-and-review')!,
      id: 'plugin-checks', name: 'Release checks', origin: 'user' as const,
    }]
    : []
  const eligibility = params.get('race-entry') === 'eligibility'
  const held = { settings: [], how: 'Native guard' }
  // `unchosen`: roles nobody chose a model for, on an agent whose model has a long name. The button names what the
  // dry run holds for them (`FlowPreview.starts`), on one line.
  const unchosen = params.has('unchosen')
  const longModel = { id: 'long', displayName: 'Frontier reasoning model with an unusually long name', supportsImages: false, reasoningLevels: [{ id: 'medium', label: 'Medium' }] }
  const runtimes = [previewRuntime('codex', 'Runtime 1'), previewRuntime('claude-code', 'Runtime 2'), previewRuntime('windsurf', 'Runtime 3')].map((one, index) => ({
    ...one,
    ceilings: (eligibility && index === 2) || (params.has('unheld-read') && index !== 0) ? {} : { read: held, edit: held },
  }))
  mutable.patch({ workspace, workspaces: [workspace], runtimes, accountsByRuntime: Object.fromEntries(['codex', 'claude-code', 'windsurf'].map(id => [id, { accounts: [{ kind: 'opaque', label: 'Signed in', anonymous: true }], signInMethods: [] }])), sessions: new Map(), history: [], historyIdentity: [], teams: new Map(), goals: new Map(), lanes: [] })
  return new Proxy(base, { get(target, key, receiver) {
    if (key === 'agentCatalog' && eligibility) return async () => [{ key: 'runtime-4', name: 'Runtime 4', available: true, registered: false, requires: { found: true } }]
    if (key === 'modelsFor' && params.has('manual-seat')) return async () => [{ id: 'compact', displayName: 'Compact model', supportsImages: false, reasoningLevels: [] }]
    if (key === 'modelsFor' && unchosen) return async () => [longModel]
    if (key === 'flowCatalog') return async () => [...addedFlows, ...entries]
    if (key === 'flowSource') return async (_root: string, id: string) => id === 'old-fix' ? PREVIEW_FLOW_SOURCE['old-fix']
      : TEAM_START_SOURCES[id === 'plugin-checks' ? 'fix-and-review' : id] ?? ''
    if (key === 'renderShape') return async (policy: FlowPolicy) => ({ source: JSON.stringify(policy), issues: [] })
    if (key === 'previewFrontDoor') return async (input: FrontDoorPreviewInput, options: { readonly publish?: boolean } = {}) => {
      if (input.source === PREVIEW_FLOW_SOURCE['old-fix']) return base.previewFrontDoor(input, options)
      const id = Object.entries(TEAM_START_SOURCES).find(([, source]) => source === input.source)?.[0]
      const policy: FlowPolicy = input.source.startsWith('{') ? JSON.parse(input.source) as FlowPolicy
        : TEAM_START_POLICIES[id as keyof typeof TEAM_START_POLICIES] ?? TEAM_START_POLICIES['fix-and-review']
      const seats: FlowPreview['seats'] = policy.roles.flatMap(role => role.kind !== 'agent' ? [] : Array.from({ length: role.count ?? Math.max(role.uses.length, role.seats.length, 1) }, (_, index) => {
        const agent = role.uses[index] ?? role.uses[0] ?? 'implementer'
        if (!unchosen && id === 'fix-and-review' && (role.id === 'writer' || role.id === 'reviewer')) {
          const runtimeName = role.id === 'writer' ? 'Claude' : 'Windsurf'
          const runtime = role.id === 'writer' ? 'claude-code' : 'windsurf'
          const reason = role.id === 'writer' ? { kind: 'notInstalled' as const, added: false } : { kind: 'signedOut' as const }
          const fix = role.id === 'writer' ? { kind: 'add' as const, runtime } : { kind: 'signIn' as const, runtime }
          return { role: role.id, index, agent, isolate: role.isolate, reviews: role.grant === 'read', plan: {
            id: agent, from: 'prefer' as const, winner: null, blocked: null, ceiling: null,
            candidates: [{ seat: { runtime }, label: runtimeName, runtimeName, state: 'passed' as const, reason, fix }],
          } }
        }
        const runtime = target.getSnapshot().runtimes[role.id === policy.seed.role ? index : role.id === 'judge' ? 2 : 1]!
        const seat = role.seats[index] ?? role.seats[0] ?? (unchosen ? { runtime: runtime.id } : { runtime: runtime.id, model: 'opus', effort: 'high' })
        const presentation = target.getSnapshot().runtimes.find(one => one.id === seat.runtime)?.presentation ?? runtime.presentation
        // The seed Agent's declarations all load; the reviewer's declare one skill that would not; anything else shows runtime defaults.
        const attachments = role.id === policy.seed.role ? SEAT_ATTACHMENTS.all : role.id === 'reviewer' ? SEAT_ATTACHMENTS.wont : SEAT_ATTACHMENTS.defaults
        if (new URLSearchParams(location.search).has('unheld-read') && role.grant === 'read' && !runtimes.find(one => one.id === seat.runtime)?.ceilings.read) return { role: role.id, index, agent, isolate: role.isolate, reviews: true, plan: {
          id: agent, from: 'prefer' as const, winner: null, blocked: null, ceiling: null,
          candidates: [{ seat, label: presentation.name, runtimeName: presentation.name, state: 'passed' as const, reason: { kind: 'unheld' as const, level: 'read', required: true, detail: null }, fix: { kind: 'seats' as const } }],
        } }
        return { role: role.id, index, agent, isolate: role.isolate, reviews: role.grant === 'read', attachments, plan: {
          id: agent, from: 'prefer' as const, winner: 0, blocked: null, ceiling: { level: role.grant, hold: 'held' as const },
          candidates: [{ seat, label: presentation.name, runtimeName: presentation.name, state: 'taken' as const, reason: null, fix: null }],
        } }
      }))
      // The problems list repeats a declaration's own sentence with where it is about, as the host writes both (#1582).
      const problems: FlowProblem[] = seats.flatMap(seat => (seat.attachments?.declarations ?? [])
        .filter(one => one.problem !== null).map(one => ({
          level: 'warning' as const, at: `roles.${seat.role}.seat`,
          text: `${seat.role}[${seat.index + 1}] ${one.kind === 'mcp' ? 'server' : 'skill'} “${one.name}”: ${one.problem}`,
        })))
      // `ask=independent`: the host could not read the reviewer's provider, so
      // a person's dry run asks once, then notes the answer (#2316), in the
      // host's own words.
      if (new URLSearchParams(location.search).get('ask') === 'independent' && policy.roles.some(role => role.id === 'reviewer')) {
        const answered = (input.independent ?? target.getSnapshot().frontDoor?.independent ?? []).includes('reviewer')
        if (answered && new URLSearchParams(location.search).has('hold-validation')) {
          await new Promise<void>(resolve => window.addEventListener('show-fixture-validation', () => resolve(), { once: true }))
        }
        problems.push(answered
          ? { level: 'warning', at: 'roles.reviewer', text: 'You said Runtime 3’s model is made by a different company than Runtime 2’s. They count as independent on your word, because which company runs each model can’t be told here.' }
          : { level: 'error', at: 'roles.reviewer', confirm: { kind: 'independent', role: 'reviewer' },
            text: 'Should the agent that reviews be a different kind from the agent that writes? A second opinion from the same company’s model catches less, and this app can’t see whose model Runtime 3 uses. If Runtime 3 and Runtime 2 use different companies’ models, say so; if not, choose another agent to review.' })
      }
      const starts = unchosen ? Object.fromEntries(runtimes.map(one => [one.id, { model: longModel.id, effort: 'medium' }])) : undefined
      const flow: FlowPreview = { ...(starts ? { starts } : {}), token: problems.some(one => one.level === 'error') ? null : 'synthetic-team-start', compiled: { document: { format: 'agents', flow: policy }, bindings: [], problems: [] }, seats, // hd-secrets-ok: invented preview token, never a host credential.
        commands: policy.roles.flatMap(role => role.kind === 'check' ? [{ role: role.id, run: role.check.run, cwd: TEAM_ROOT, timeout: role.check.timeout, permission: 'read' as const }] : []),
        guards: [], messaging: 'board-only', problems }
      const preview = { flow, source: input.source, vars: input.vars, sentence: policy.name, goal: input.goal ?? null,
        ...(new URLSearchParams(location.search).has('project-check') ? { projectCheckCommand: 'pnpm test' } : {}),
        target: { label: 'this project', base: null, head: null, dirty: false, independence: 'unknown' as const } }
      const mutable = target as unknown as { patch: (partial: Partial<AppSnapshot>) => void }
      const front = target.getSnapshot().frontDoor
      if (front && options.publish !== false) mutable.patch({ frontDoor: { ...front, preview } })
      return preview
    }
    const value = Reflect.get(target, key, receiver)
    return typeof value === 'function' ? value.bind(target) : value
  } })
}

const TeamStartExample = ({ scene, onClose }: { readonly scene: string; readonly onClose: () => void }) => {
  useTheme()
  if (scene === 'usage') return <CurrentPagePreview page={{kind:'dashboard',view:'projects',scope:null}} />
  const initial = scene === 'comparison' || scene === 'fix-and-review' ? { id: scene, origin: 'builtin' as const } : undefined
  return scene === 'menu' ? <div className="h-screen w-60"><Sidebar onOpenSettings={() => {}} onOpenAgents={() => {}} onOpenTeams={() => {}} onBrowseFolders={() => {}} onSignIn={() => {}} onOpenUsage={() => {}} onSearch={() => {}} /></div>
    : <FrontDoor context={{ kind: 'project', root: TEAM_ROOT }} initial={initial} onClose={onClose} onStarted={onClose} />
}

export const TeamStartFrames = () => {
  const scene = new URLSearchParams(location.search).get('team-start') ?? 'picker'
  const store = useMemo(() => scene === 'usage' ? usagePreviewStore() : teamStartStore(), [scene])
  const [open, setOpen] = useState(true)
  return <StoreProvider store={store}><div className="min-h-screen bg-background text-foreground">{open && <TeamStartExample scene={scene} onClose={() => setOpen(false)} />}</div></StoreProvider>
}

export const TeamStartCases = () => {
  const store = useMemo(teamStartStore, [])
  const [scene, setScene] = useState<string | null>(null)
  return <StoreProvider store={store}><div className="flex flex-wrap gap-2" data-catalog-state="default">
    <Text>Open the shipped start surface:</Text>{['picker', 'comparison', 'fix-and-review', 'menu'].map(one => <Button key={one} variant="outline" onClick={() => setScene(one)}>{one === 'comparison' ? 'Side by side' : one === 'fix-and-review' ? 'Write and review' : one === 'menu' ? 'Menu' : 'Picker'}</Button>)}
    {scene && (scene === 'menu' ? <TeamStartExample scene={scene} onClose={() => setScene(null)} />
      : <FrontDoor key={scene} context={{ kind: 'project', root: TEAM_ROOT }} initial={scene === 'picker' ? undefined : { id: scene, origin: 'builtin' }} onClose={() => setScene(null)} onStarted={() => setScene(null)} />)}
  </div></StoreProvider>
}
