import { NO_CAPABILITIES, runtimeId, type LeadAgentChoice, type LeadAgentView, type LeadProofLine, type LeadWindowProjection, type LeadWorkBoard, type LeadWorkCard, type LeadWorkStage, leadWorkGroup, type RuntimeInfo } from '@harnessdesk/protocol'

/** The Lead on a signed-in agent: what runs it, what it has handed out, and what shows each asked-for thing is done. */
export const LEAD_AGENT_SCENES = ['agent-home', 'agent-needed', 'agent-first-wake', 'agent-out', 'agent-stand-in', 'agent-long-model', 'work-proof', 'work-unchecked', 'settings-agents', 'settings-agents-key-unreadable'] as const
export type LeadAgentScene = typeof LEAD_AGENT_SCENES[number]
export const isLeadAgentScene = (scene: string): scene is LeadAgentScene => (LEAD_AGENT_SCENES as readonly string[]).includes(scene)

const named = (id: string, name: string): RuntimeInfo => ({ id: runtimeId(id), name, capabilities: NO_CAPABILITIES, presentation: { name } })
export const leadAgentRuntimes: RuntimeInfo[] = [named('alpha', 'Alpha'), named('beta', 'Beta'), named('gamma', 'Gamma')]

const back = () => { const at = new Date(); at.setHours(at.getHours() + 2, 40, 0, 0); return at.getTime() }
const agents = (alpha: Partial<LeadAgentChoice> = {}, beta: Partial<LeadAgentChoice> = {}): LeadAgentChoice[] => [
  { id: 'alpha', name: 'Alpha', manages: true, away: 'on', ...alpha }, { id: 'beta', name: 'Beta', manages: true, away: 'never', ...beta },
  { id: 'gamma', name: 'Gamma', manages: false, away: 'off' }]
const view = (extra: Partial<LeadAgentView> = {}): LeadAgentView => ({ version: 1, use: { kind: 'agent', agent: 'alpha' }, next: { kind: 'auto' }, runs: 'agent', keyStored: false,
  current: 'alpha', model: 'Large', agents: agents(), ...extra })
export const leadAgentView = (scene: LeadAgentScene): LeadAgentView => scene === 'agent-needed' ? view({ use: { kind: 'auto' }, current: null, model: null, agents: agents({ problem: 'signed-out' }, { problem: 'signed-out' }) })
  : scene === 'agent-first-wake' ? view({ agents: agents({ away: 'off' }) })
  : scene === 'agent-out' ? view({ next: { kind: 'wait' }, agents: agents({ problem: 'limit', retryAt: back() }) })
  : scene === 'agent-stand-in' ? view({ current: 'beta', model: 'Small', agents: agents({ problem: 'limit', retryAt: back() }) })
  // A model whose name is longer than the composer's one-word agent place: cut short, it names another model.
  : scene === 'agent-long-model' ? view({ model: 'GPT-6.2-Sol' })
  // Moved to an agent with a saved key this computer can no longer read: only this view says so.
  : scene === 'settings-agents-key-unreadable' ? view({ keyStored: true, keyUnreadable: true })
  : view()

const card = (n: number, runtime: string, title: string, project: string, stage: LeadWorkStage, extra: Partial<LeadWorkCard> = {}): LeadWorkCard => ({ id: `work-${n}`, title, project, stage, group: leadWorkGroup(stage),
  links: { chats: [`${runtime}:chat-${n}`], teams: [], prs: [], issues: [] }, createdAt: Date.now() - (9 - n) * 600_000, updatedAt: Date.now() - n * 60_000, ...extra })
const version = 'a1b2c3d4e5f6', at = Date.now() - 300_000
const line = (n: number, text: string, need: LeadProofLine['need'], extra: Partial<LeadProofLine> = {}): LeadProofLine => ({ id: `line-${n}`, text, need, ...extra })
const proof: LeadProofLine[] = [
  line(1, 'Coupons apply at checkout', 'check', { check: 'test', mark: { kind: 'check', passed: true, name: 'test', version, at } }),
  line(2, 'Nothing outside checkout changes', 'files', { paths: ['src/checkout'], mark: { kind: 'files', passed: true, others: [], version, at } }),
  line(3, 'An expired coupon says why', 'check', { check: 'coupons' }),
  line(4, 'The total never goes below zero', 'opinion', { mark: { kind: 'opinion', yes: true, agent: 'Beta', said: 'The total is clamped at zero before tax is added.', version, at } }),
  line(5, 'The coupon field looks right on a phone', 'look')]
export const leadAgentWork = (scene: LeadAgentScene): LeadWorkBoard => ({ version: 1, more: 0, items: scene === 'work-proof' || scene === 'agent-out'
  ? [card(1, 'alpha', 'Add coupons to checkout', 'storefront', 'in-review', { proof: { lines: proof, version } }), card(2, 'beta', 'Speed up the calendar page', 'bookings', 'working'),
      card(3, 'alpha', 'Fix the login test', 'bookings', 'done', { closedAt: Date.now() - 900_000, outcome: 'done', proof: { lines: [line(1, 'The login test passes', 'check', { check: 'test', mark: { kind: 'check', passed: true, name: 'test', version, at } })], version } })]
  : scene === 'work-unchecked' ? [card(1, 'alpha', 'Add coupons to checkout', 'storefront', 'in-review'), card(4, 'beta', 'Update the price table', 'storefront', 'needs-you', { blocker: 'An approval waits for you' })]
  : scene === 'agent-first-wake' || scene === 'agent-stand-in' ? [card(4, 'beta', 'Update the price table', 'storefront', 'needs-you', { blocker: 'An approval waits for you' }),
      card(1, 'alpha', 'Add coupons to checkout', 'storefront', 'working'), card(2, 'beta', 'Speed up the calendar page', 'bookings', 'working')] : [] })

/** The conversation each scene stands on. */
export const leadAgentProjection = (scene: LeadAgentScene, base: LeadWindowProjection): LeadWindowProjection => {
  const say = (id: string, revision: number, role: 'user' | 'assistant', text: string, refs?: readonly { readonly kind: 'work'; readonly id: string }[]) => ({ version: 1 as const, id, revision, role, text, ...(refs ? { refs } : {}) })
  const handed = [say('ask', 1, 'user', 'Add coupons to checkout in storefront, and make the calendar page faster in bookings.'),
    say('handed', 2, 'assistant', 'Both are under way.', [{ kind: 'work', id: 'work-1' }, { kind: 'work', id: 'work-2' }])]
  const messages = scene === 'agent-home' || scene === 'agent-needed' || scene === 'agent-long-model' || scene === 'settings-agents' || scene === 'settings-agents-key-unreadable' ? []
    : scene === 'agent-first-wake' || scene === 'agent-stand-in' ? handed
    : [...handed, say('done', 3, 'assistant', scene === 'work-unchecked' ? 'The coupons are written. Nobody has checked them yet.' : 'The coupons are finished. Two of the five things you asked for are shown.', [{ kind: 'work', id: 'work-1' }])]
  return { ...base, wayOut: scene === 'agent-out' ? 'resume' : null, ...(scene === 'agent-out' ? { waitReason: 'lead-request-agent-limit' as const } : {}),
    // The host's words: on an agent there is no key to miss, so it says one is configured. `keyStored` says there is none.
    settings: { ...base.settings, key: { ...base.settings.key, configured: true } }, thread: { ...base.thread, messages, ...(scene === 'agent-out' ? { state: 'waiting-for-user' as const } : {}) } }
}
