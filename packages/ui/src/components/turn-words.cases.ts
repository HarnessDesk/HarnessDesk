import {
  LIMIT_BUDGETS, REJECTED_KEY_MESSAGE, itemId, noAnswerMessage, noConnectionMessage, tooManyRequestsMessage, turnId,
  type AgentError, type AgentItem, type AgentItemType, type CarryOnPhase, type ItemStatus, type LimitBudget, type Turn, type TurnError, type TurnRetry, type TurnStatus,
} from '@harnessdesk/protocol'

/**
 * Items of every kind the protocol has and turns of every ending, for the test
 * that holds what a find counts to what is drawn. The keys are read from the
 * protocol's own types, so a kind added there does not compile until it stands
 * here.
 */
type Bare<Kind extends AgentItemType> = Omit<Extract<AgentItem, { type: Kind }>, 'id' | 'type'>
type ItemCases = { readonly [Kind in AgentItemType]: Readonly<Record<string, Bare<Kind>>> }

export const CWD = '/work/storefront'
const HOME = '/work'
const diff = '@@ -10,4 +10,5 @@ export const load = () => {\n const first = 1\n-const total = sum(lines)\n+const total = sum(lines, 2)\n+const limit = 3\n return total'
const command = { command: 'pnpm test cart', cwd: CWD, origin: 'agent' as const, status: 'completed' as const, actions: [], output: 'cart passes\n12 tests', exitCode: 0, durationMs: 4_200 }
const call = { source: { kind: 'builtin' as const }, status: 'completed' as const, args: {} }
const usage = { totalTokens: 4_200, inputTokens: 4_000, cachedInputTokens: 0, outputTokens: 200, reasoningOutputTokens: 0 }
const reference = {
  kind: 'pullRequest' as const, action: 'opened' as const, repo: 'acme/storefront', number: 41, url: 'https://example.com/acme/storefront/pull/41', title: 'Keep the cart',
  state: 'open' as const, author: 'octo', additions: 3, deletions: 1, files: 2, excerpt: 'It keeps the cart.', via: 'app' as const, signature: null,
}
const statuses = <T extends object>(of: T): Record<ItemStatus, T & { status: ItemStatus }> => ({
  inProgress: { ...of, status: 'inProgress' }, completed: { ...of, status: 'completed' }, failed: { ...of, status: 'failed' }, declined: { ...of, status: 'declined' },
})
const phases: Record<CarryOnPhase, Bare<'carryOn'>> = Object.fromEntries((['switched', 'left', 'arrived', 'waiting', 'resumed', 'stopped', 'exhausted'] as const).map(phase => [phase, {
  phase, cause: 'credits', limit: { window: 'week', budget: 'group' }, from: { name: 'Assistant', model: 'Swift', account: 'Work' }, to: { name: 'Helper' }, mode: 'handoff', resetsAt: Date.now() + 7_200_000,
  link: { runtime: 'codex', sessionId: 's-9' }, note: 'Nothing else has room.',
}])) as unknown as Record<CarryOnPhase, Bare<'carryOn'>>

export const MARKDOWN = [
  '# The cart keeps its `total`', 'First **bold words**, *leaning words* and ~~gone~~; a_snake_case name & 1 < 2, "quoted".', '',
  '- one item', '- two items', '  - inside', '- [x] done already', '', '1. first', '2. second', '', '> said before', '', '| File | Lines |', '| --- | ---: |', '| `src/cart.ts` | 12 |', '',
  '```ts', 'const total: Array<number> = [1 & 2]', '', 'export { total }', '```', '', '```', 'no language', '```', '', '```mermaid', 'flowchart LR', '  a --> b', '```', '',
  '    indented code', '', '---', '', 'See [the notes](https://example.com/notes?a=1&b=2 "Notes") or https://example.com/raw, and [here][ref].', 'A second line.  ', 'A third\\* line &copy; 2026 &lt;b&gt;.',
  '', '![a picture](https://example.com/a.png)', '', 'Raw <b>html</b> and <kbd>K</kbd><br>after <script>never()</script> it.', '', '[ref]: https://example.com/ref',
].join('\n')

export const ITEM_CASES: ItemCases = {
  userMessage: {
    words: { content: [{ type: 'text', text: 'Why does the cart retry? See https://example.com/cart/7?x=1, and `curl https://example.com`.\n\n```diff\n-old line\n+new line\n```\nThanks.' }], startedAt: 1_790_000_000_000 },
    attached: { content: [{ type: 'text', text: 'Look' }, { type: 'skill', name: 'checkout-review', path: '/skills/checkout' }, { type: 'mention', name: 'cart.ts', path: 'src/cart.ts' },
      { type: 'localImage', path: '/tmp/shots/drawer.png' }, { type: 'image', url: 'data:image/png;base64,iVBORw0KGgo=', name: 'sketch.png' }] },
    context: { content: [{ type: 'text', text: 'Go on' }], context: [{ label: 'Repository state', text: 'On **main**, two files changed.' }] },
  },
  assistantMessage: {
    answer: { text: MARKDOWN, phase: 'final' }, commentary: { text: 'Reading the cart first.', phase: 'commentary' },
    plain: { text: 'A plain sentence, with nothing to parse (yet).' }, dash: { text: 'Done - it works; see `cart`' },
  },
  reasoning: {
    summary: { summary: ['**Reading the limiter**'], content: ['It takes the `first` answer.', 'Then it **waits**.'] },
    content: { summary: [], content: ['Look at the cart first. Then the total.'] }, silent: { summary: [''], content: [] },
  },
  command: {
    ...statuses(command),
    exit: { ...command, output: 'one\n✖ failing tests:\ncart keeps its total', exitCode: 1 },
    quiet: { ...command, output: '', durationMs: 80 }, yours: { ...command, origin: 'user' }, background: { ...command, startedInBackground: true },
    read: { ...command, actions: [{ type: 'read', command: 'cat', name: 'cart.ts', path: `${CWD}/src/cart.ts` }] },
    list: { ...command, actions: [{ type: 'listFiles', command: 'ls', path: `${CWD}/src` }] },
    search: { ...command, actions: [{ type: 'search', command: 'rg', query: 'total', path: `${CWD}/src` }] },
    nothing: { ...command, command: 'rg total', actions: [{ type: 'search', command: 'rg total', query: 'total' }], output: '', exitCode: 1 },
    colours: { ...command, output: '\u001b[31mred\u001b[0m words' },
  },
  fileChange: {
    ...statuses({ changes: [{ path: `${CWD}/src/cart.ts`, kind: { type: 'update' as const }, diff }] }),
    created: { status: 'completed', changes: [{ path: 'src/new.ts', kind: { type: 'add' }, diff: 'one\ntwo\n' }] },
    deleted: { status: 'completed', changes: [{ path: 'src/old.ts', kind: { type: 'delete' }, diff: 'one\ntwo\n' }] },
    several: { status: 'completed', changes: [{ path: `${CWD}/src/a/very/long/way/down/cart.ts`, kind: { type: 'update' }, diff }, { path: '/elsewhere/total.ts', kind: { type: 'add' }, diff: 'a' }] },
    long: { status: 'completed', changes: [{ path: 'src/long.ts', kind: { type: 'add' }, diff: Array.from({ length: 460 }, (_, at) => `row ${at}`).join('\n') }] },
    none: { status: 'inProgress', changes: [] },
  },
  toolCall: {
    ...statuses({ ...call, tool: 'mcp__zoo__lookup_animal', source: { kind: 'mcp' as const, server: 'zoo' }, args: { query: 'okapi', near: { city: 'Lyon' }, limit: 3 }, result: [{ type: 'text' as const, text: 'one okapi' }], durationMs: 2_100 }),
    error: { ...call, tool: 'mcp__zoo__lookup_animal', source: { kind: 'mcp', server: 'zoo' }, status: 'failed', args: { query: 'okapi' }, error: 'The wombat index is locked.' },
    read: { ...call, tool: 'Read', args: { file_path: `${CWD}/src/cart.ts` }, result: [{ type: 'text', text: 'export const cart = 1' }] },
    readLines: { ...call, tool: 'Read', args: { file_path: `${CWD}/src/cart.ts`, offset: 12 }, result: [{ type: 'text', text: 'export const cart = 1' }] },
    shell: { ...call, tool: 'Bash', args: { command: `cat ${CWD}/src/cart.ts` }, result: [{ type: 'json', value: { output: 'cart body', isError: false } }] },
    described: { ...call, tool: 'Bash', args: { command: 'ls -la', description: 'List the cart files' }, result: [{ type: 'text', text: 'cart.ts' }] },
    record: { ...call, tool: 'run_command', args: { command: 'ls' }, result: [{ type: 'json', value: { command: 'ls', output: 'cart.ts', exitCode: 2 } }] },
    edit: { ...call, tool: 'Edit', args: { file_path: `${CWD}/src/cart.ts`, old_string: 'const a = 1', new_string: 'const a = 2' } },
    search: { ...call, tool: 'Grep', args: { pattern: 'total', path: `${CWD}/src` }, result: [{ type: 'text', text: '' }] },
    plan: { ...call, tool: 'TodoWrite', args: { todos: [{ content: 'Paint the giraffe', status: 'completed' }, { content: 'Feed it', status: 'pending', priority: 'high' }] } },
    cleared: { ...call, tool: 'TodoWrite', args: { todos: [] } },
    json: { ...call, tool: 'inspect', args: { page: 'https://example.com/cart' }, result: [{ type: 'json', value: { id: 7, status: 'open', lines: ['a', 'b'] } }, { type: 'image', url: 'https://example.com/a.pdf', mimeType: 'application/pdf' }] },
    blocks: { ...call, tool: 'Agent', args: { prompt: 'Look around' }, result: [{ type: 'json', value: [{ type: 'text', text: 'Looked around.' }] }] },
    diff: { ...call, tool: 'patch_it', args: { note: 'x' }, result: [{ type: 'json', value: { patch: diff } }] },
    ask: { ...call, tool: 'ask_agent', args: { agent: 'codex', question: 'Which cart?', context: 'Two of them.' }, result: [{ type: 'text', text: 'The second.' }] },
    site: { ...call, tool: 'network', networkAccess: { host: 'status.example.com', protocol: 'https' } as never },
  },
  subagent: {
    ...statuses({ action: 'spawn', prompt: 'Find the parser', model: 'swift', usage, members: [{ sessionId: 'child-one-1', nickname: 'Scout', role: 'explorer', state: 'completed', usage }], startedAt: 1_000, completedAt: 9_000 }),
    wait: { action: 'wait', status: 'inProgress', members: [{ sessionId: 'child-two-2', state: 'running', openable: false }, { sessionId: 'child-three-3', nickname: 'Runner', state: 'failed' }] },
  },
  webSearch: { ...statuses({ query: 'cart retry limits', results: [{ title: 'Never drawn', url: 'https://example.com' }] }) },
  plan: { written: { text: '## Steps\n\n- Keep the **cart**\n- Drop the rest' } },
  image: { seen: { path: '/work/shots/drawer.png' }, made: { path: '/work/shots/new.png', generated: { prompt: 'a drawer', status: 'completed' } } },
  compaction: { here: { summary: 'never drawn' } },
  notice: {
    plain: { text: `Ran a check in ${HOME}/storefront` }, brief: { kind: 'agentBrief', text: 'You are **the Lead**.' }, warning: { kind: 'conversation:warning', text: 'The model was changed.', count: 3 },
    long: { text: `A long note. ${'It goes on and on. '.repeat(14)}` }, longWarning: { kind: 'runtime:warning', text: `Slow start.\n${'It took a while again. '.repeat(14)}` },
    outside: { kind: 'git:outside', text: 'The branch moved outside the desk.' }, folded: { kind: undefined, fold: 'Checked the tree', text: 'Checked the tree at one' },
  },
  review: { entered: { phase: 'entered', review: 'the cart change' }, exited: { phase: 'exited', review: 'the cart change' } },
  error: { said: { message: 'The stream ended early.' } },
  publication: {
    opened: { reference }, comment: { reference: { ...reference, kind: 'comment', action: 'posted', subject: 'issue', state: 'merged' } },
    branch: { reference: { ...reference, kind: 'branch', number: undefined, ref: 'cart-total', sha: 'a'.repeat(40), previousSha: 'b'.repeat(40), commits: 2, state: null } },
  },
  carryOn: phases,
}

/** A turn ends in one of the protocol's ways, and fails for one of its reasons: each stands here once, and some more for what else a refusal can say. */
type Reason = AgentError['code']
type Ending = Exclude<TurnStatus, 'failed'> | Reason
  | 'failedAgain' | 'silent' | 'retrying' | 'keyRejected' | 'noAnswer' | 'throttled' | 'throttledForLong' | 'oneModel' | 'billing' | 'wentOn' | `budget-${LimitBudget}`
type Ended = Omit<Turn, 'id' | 'items'>
const failed = (code: Reason, message: string, more: Partial<TurnError> = {}): Ended => ({ status: 'failed', error: { message, code, ...more } })
const LATER = Date.now() + 7_200_000
const budgets = Object.fromEntries(LIMIT_BUDGETS.map(budget => [`budget-${budget}`, failed('credits', '', { limit: { budget, askAdmin: true } })])) as Record<`budget-${LimitBudget}`, Ended>

export const TURN_CASES: Readonly<Record<Ending, Ended>> = {
  completed: { status: 'completed' },
  interrupted: { status: 'failed', error: { message: 'The app quit while this ran.', code: 'interrupted' } },
  inProgress: { status: 'inProgress' },
  auth: failed('auth', 'unexpected status 401 Unauthorized: token expired'),
  keyRejected: failed('auth', REJECTED_KEY_MESSAGE),
  credits: failed('credits', 'You’ve hit your weekly limit · resets 7pm', { resetsAt: LATER }),
  oneModel: failed('credits', '', { limit: { window: 'week', model: 'Large' }, resetsAt: LATER }),
  billing: failed('credits', 'Your last payment did not go through.', { billing: true }),
  ...budgets,
  rateLimit: failed('rateLimit', 'Slow down.', { resetsAt: LATER }),
  throttled: failed('rateLimit', ''),
  throttledForLong: failed('rateLimit', tooManyRequestsMessage('Assistant'), { resetsAt: LATER }),
  versionGate: failed('versionGate', 'This version is too old.'),
  sandboxDenied: failed('sandboxDenied', 'The sandbox refused it.'),
  network: failed('network', noConnectionMessage('Assistant'), { providerReason: `connect ECONNREFUSED 127.0.0.1:1234 from ${HOME}/storefront` }),
  noAnswer: failed('network', noAnswerMessage('Assistant')),
  runtimeUnavailable: failed('runtimeUnavailable', 'The agent did not start.'),
  modelUnavailable: failed('modelUnavailable', 'no', { providerReason: 'swift-9 is not open to you' }),
  protocol: failed('protocol', 'The agent sent something unreadable.'),
  unknown: failed('unknown', `The upstream zebra gateway refused ${HOME}/storefront.`),
  failedAgain: failed('unknown', `The upstream zebra gateway refused ${HOME}/storefront.`),
  retrying: failed('network', 'The stream broke.', { retrying: true }),
  wentOn: failed('credits', 'You’ve hit your weekly limit'),
  silent: { status: 'completed' },
}
/** The person's own Stop, which is a status and no reason. */
export const STOPPED: Ended = { status: 'interrupted' }

/** What a turn says of this second while its agent sends a failed request again. */
export const RETRIES: Readonly<Record<string, TurnRetry>> = {
  'the third of five': { attempt: 3, of: 5 }, 'one more': { attempt: 7 }, 'unsaid': {}, 'with no connection': { attempt: 3, of: 10, offline: true },
}

let made = 0
export const itemOf = <Kind extends AgentItemType>(type: Kind, of: object): AgentItem => ({ id: itemId(`item-${++made}`), type, ...of }) as unknown as AgentItem
export const turnOf = (name: string, items: readonly AgentItem[], more: Omit<Turn, 'id' | 'items'> = { status: 'completed' }): Turn =>
  ({ id: turnId(name), startedAt: 1_790_000_000_000, completedAt: 1_790_000_074_000, durationMs: 74_000, items, ...more })
export const asked = () => itemOf('userMessage', { content: [{ type: 'text', text: 'Please look at the cart' }] })
export const answered = (text = 'The cart is fine.') => itemOf('assistantMessage', { text, phase: 'final' })
