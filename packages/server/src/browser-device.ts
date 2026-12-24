import type { BrowserWorkItem, BrowserWorkSnapshot, PhoneRunState, PhoneWorkPhase } from '@harnessdesk/protocol'
import type { DeviceSurface } from '@harnessdesk/phone-link'

/**
 * A paired browser: a device that only reads, and reads less than a phone.
 *
 * The page a browser shows is served by the account's site, so its promise is weaker than a phone app's. The desk
 * therefore holds a browser to a table of its own, whatever tiers it carries: the work's rows, one Team's Flow run and
 * its change, and removing itself. And of the work it is sent only what is named here. A browser is never sent the
 * phone's snapshot, which also carries usage, the Lead's board, its autonomy table and memory, models, agents and
 * plugin jobs; a field added to that snapshot later reaches no browser unless it is added here by name.
 */

const PHASES: ReadonlySet<string> = new Set<PhoneWorkPhase>(['running', 'needsYou', 'watching', 'done'])
const RUN_STATES: ReadonlySet<string> = new Set<PhoneRunState>(['running', 'needs-you', 'checks-failed', 'changes-requested', 'ready', 'stopped', 'done'])

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
const words = (value: unknown, limit: number): string => typeof value === 'string' ? value.slice(0, limit) : ''

/** One row, or null for anything that is not a row a browser can be shown. Every field is read by name and by type. */
const browserItem = (value: unknown): BrowserWorkItem | null => {
  const item = record(value)
  if (!item) return null
  const id = words(item['id'], 300), kind = item['kind'], phase = item['phase']
  if (!id || (kind !== 'session' && kind !== 'team') || typeof phase !== 'string' || !PHASES.has(phase) || typeof item['updatedAt'] !== 'number') return null
  const project = words(item['project'], 120)
  const run = record(record(item['team'])?.['run'])
  const runId = words(run?.['id'], 128), state = run?.['state'], needs = run?.['needs']
  const light = run && runId && typeof state === 'string' && RUN_STATES.has(state) && typeof needs === 'number' && Number.isSafeInteger(needs) && needs >= 0
    ? { id: runId, state: state as PhoneRunState, needs } : null
  return {
    id, kind, title: words(item['title'], 300), ...(project ? { project } : {}), ...(item['archived'] === true ? { archived: true } : {}),
    phase: phase as PhoneWorkPhase, line: words(item['line'], 120), updatedAt: item['updatedAt'],
    ...(light ? { team: { run: light } } : {}),
  }
}

/**
 * The phone's snapshot of the work as a browser is sent it: the desk's name and each row's named fields, and nothing
 * else. Whatever it is handed that is not a snapshot comes out as an empty one, never as what it was.
 */
export const browserWorkSnapshot = (snapshot: unknown): BrowserWorkSnapshot => {
  const from = record(snapshot)
  const items = Array.isArray(from?.['items']) ? from['items'] : []
  return {
    deskName: words(from?.['deskName'], 60),
    items: items.flatMap(item => { const row = browserItem(item); return row ? [row] : [] }),
  }
}

/**
 * What a browser may ask for and hear. `workspace/read` and the `workspace` event are both the projection above;
 * `phone/unpair` removes the browser that asks and no other. Everything else is not on a browser's surface.
 */
export const BROWSER_SURFACE: DeviceSurface = {
  methods: {
    'workspace/read': 'read',
    'workspace/team/run/read': 'read',
    'workspace/team/changes': 'read',
    'phone/unpair': 'read',
  },
  topics: { workspace: 'read' },
  event: (topic, data) => topic === 'workspace' ? browserWorkSnapshot(data) : undefined,
}

/** A browser's answer to a call in its table, where a phone's answer holds more than a browser is sent. */
export const browserResult = (method: string, result: unknown): unknown => method === 'workspace/read' ? browserWorkSnapshot(result) : result

/**
 * What a browser's call is run with. `workspace/read` takes nothing from a browser: its one option, `refreshUsage`,
 * has the desk read usage again, for a section a browser is never sent.
 */
export const browserParams = (method: string, params: unknown): unknown => method === 'workspace/read' ? {} : params
