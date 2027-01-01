import { approvalId, type Approval, type ApprovalOption, type ApprovalType, type BrowserAsk } from '@harnessdesk/protocol'

/**
 * One request of every kind the protocol has, with what a person must have in
 * view before a yes. `Shape` is read from the protocol's own types, so a kind
 * added there does not compile until it stands here, and what stands here is
 * checked on the card (`Approvals.essential.test.tsx`) and in a pane of every
 * height (`e2e/ui-system/approval-room.spec.ts`).
 */
type Kind<T extends ApprovalType> = Extract<Approval, { type: T }>
type Permission = Kind<'permission'>
type Shape =
  | Exclude<ApprovalType, 'command' | 'permission'>
  | NonNullable<Kind<'command'>['kind']>
  | `asks-${NonNullable<Permission['asks']>}`
  | `browser-${BrowserAsk['kind']}`
  // One type of request carries these, told apart by what it holds.
  | 'sentence' | 'command-extra' | 'questions' | 'edit-folder' | 'edit-spaces' | 'access' | 'network' | 'site-input' | 'push' | 'computer' | 'form-address'

export interface ApprovalCase {
  readonly approval: Approval
  /** Text the evidence must show; empty where the title alone says all of it. */
  readonly must: readonly string[]
  readonly title: string
}

const base = { id: approvalId('case'), sessionId: 'case' as Approval['sessionId'], requestedAt: 1 }
const NO: ApprovalOption = { id: 'no', label: 'Deny', intent: 'deny' }
const YES: ApprovalOption = { id: 'yes', label: 'Allow', intent: 'approve' }
const once = [NO, YES]
const cwd = '/work/storefront'
const why = 'Check the checkout before submitting changes. '.repeat(6)
const permission = (rest: Partial<Permission> & Pick<Permission, 'summary'>): Permission => ({ ...base, type: 'permission', options: once, ...rest })
const browser = (ask: BrowserAsk, summary: string, reason: string, rest: Partial<Permission> = {}): Permission => permission({ summary, reason, browser: ask, ...rest })
const address = [{ label: 'Address', value: 'https://status.example.com/orders/2041' }]

export const APPROVAL_CASES: Readonly<Record<Shape, ApprovalCase>> = {
  command: { title: 'Run this command?', must: ['storefront', 'pnpm test'],
    approval: { ...base, type: 'command', command: 'pnpm test', cwd, actions: [], reason: why, options: once } },
  'command-extra': { title: 'Run this command?', must: ['Additional permissions', '/work/shared', 'storefront', 'printf'],
    approval: { ...base, type: 'command', cwd, actions: [], reason: why, options: once,
      command: Array.from({ length: 60 }, (_, at) => `printf 'cart case ${at + 1}\\n'`).join('\n'),
      extraGrants: [{ label: 'Additional permissions', value: JSON.stringify({ fileSystem: { write: ['/work/shared'] }, network: { enabled: true } }) }] } },
  stdin: { title: 'Send this input to the running command?', must: ['storefront', 'npm create storefront', 'y'],
    approval: { ...base, type: 'command', kind: 'stdin', command: 'npm create storefront', input: 'y\n', cwd, actions: [], options: once } },
  fileChange: { title: 'Apply these changes?', must: ['src/cart.ts', 'return 1'],
    approval: { ...base, type: 'fileChange', options: once, reason: why,
      changes: [{ path: 'src/cart.ts', kind: { type: 'update' }, diff: ['@@ -1,0 +1,40 @@', ...Array.from({ length: 40 }, (_, at) => `+return ${at + 1}`)].join('\n') }] } },
  'edit-folder': { title: 'Apply these changes?', must: ['Write anywhere in, for this session', '/work/shared', 'src/cart.ts'],
    approval: { ...base, type: 'fileChange', options: [NO, { ...YES, label: 'Apply', lasts: 'conversation' }], grantRoot: '/work/shared',
      changes: [{ path: 'src/cart.ts', kind: { type: 'update' }, diff: '@@ -1,1 +1,1 @@\n-return 1\n+return 2' }] } },
  'edit-spaces': { title: 'Apply these changes?', must: ['src/cart.py', 'return··total', '→'],
    approval: { ...base, type: 'fileChange', options: once,
      changes: [{ path: 'src/cart.py', kind: { type: 'update' }, diff: '@@ -1,3 +1,3 @@\n def total(items):\n-    return total\n-    count = 1\r\n+\treturn  total\n+    count = 1 ' }] } },
  userInput: { title: 'Assistant has a question', must: ['How many items should the cart keep?', 'Keep 1', 'Keep 2'],
    approval: { ...base, type: 'userInput', tool: 'question', questions: [
      { id: 'quantity', question: 'How many items should the cart keep?', multiSelect: false, options: [{ id: '1', label: 'Keep 1' }, { id: '2', label: 'Keep 2' }] },
    ] } },
  questions: { title: 'Assistant has a question', must: ['Where does the cart keep its items?', 'In the browser', 'On the server'],
    approval: { ...base, type: 'userInput', tool: 'question', questions: [
      { id: 'where', question: 'Where does the cart keep its items?', multiSelect: false, options: [{ id: 'browser', label: 'In the browser' }, { id: 'server', label: 'On the server' }] },
      { id: 'how-many', question: 'How many may one order hold?', multiSelect: false, text: true, options: [{ id: '10', label: 'Ten' }, { id: '50', label: 'Fifty' }] },
      { id: 'expiry', question: 'What happens to a cart nobody comes back to?', multiSelect: false, options: [{ id: 'keep', label: 'It stays' }, { id: 'week', label: 'It goes after a week' }] },
    ] } },
  elicitation: { title: 'A tool needs some information', must: ['Which storefront should the catalogue be read from?'],
    approval: { ...base, type: 'elicitation', server: 'catalogue', message: 'Which storefront should the catalogue be read from?', schema: { type: 'object' } } },
  'form-address': { title: 'A tool needs some information', must: ['https://status.example.com/connect', 'Connect the status page.'],
    approval: { ...base, type: 'elicitation', server: 'catalogue', message: 'Connect the status page.', schema: { url: 'https://status.example.com/connect' } } },
  access: { title: 'Grant additional access?', must: ['/work/storefront/build (write)', '/work/shared (read)', 'Network access'],
    approval: permission({ summary: 'The build needs more room.', cwd, options: [{ id: 'no', label: 'Deny', intent: 'deny' },
      { id: 'session', label: 'Grant for this session', intent: 'approveAlways' }, { id: 'turn', label: 'Grant for this turn', intent: 'approve', lasts: 'turn' }],
    filesystem: ['/work/storefront/build', '/work/shared'], network: ['Network access'],
    access: [{ path: '/work/storefront/build', may: 'write' }, { path: '/work/shared', may: 'read' }] }) },
  sentence: { title: 'Grant additional access?', must: ['write', 'Turn the sandbox off for the build'],
    approval: permission({ summary: 'write', itemId: 'step' as never, reason: 'Turn the sandbox off for the build, which writes outside the project.' }) },
  network: { title: 'Allow access to status.example.com?', must: [],
    approval: permission({ summary: 'Allow access to status.example.com?', networkAccess: { host: 'status.example.com' }, network: ['status.example.com'] }) },
  'site-input': { title: 'Use the catalogue server\'s New page tool', must: ['https://status.example.com/orders/2041', 'desktop'],
    approval: permission({ summary: 'catalogue__new_page', itemId: 'step' as never, reason: why, facts: [...address, { label: 'Window', value: 'desktop' }] }) },
  push: { title: 'Push checkout to example/storefront', must: ['example/storefront', 'checkout', '2041aa7', 'This rewrites the branch.'],
    approval: permission({ gateway: true, summary: 'Push checkout to example/storefront',
      reason: 'This rewrites the branch. Push the reviewed head from HarnessDesk’s own copy, as you, and keep a record.',
      facts: [{ label: 'Repository', value: 'example/storefront' }, { label: 'Branch', value: 'checkout' }, { label: 'Head', value: '2041aa7'.repeat(5) }],
      options: [{ id: 'allow', label: 'Push', intent: 'approve' }, { id: 'refuse', label: "Don't push", intent: 'deny' }] }) },
  computer: { title: 'Allow computer use of Notes?', must: ['com.example.notes', 'Full', 'Access lasts for this conversation.'],
    approval: permission({ gateway: true, summary: 'Allow computer use of Notes?',
      reason: 'This agent can see and operate this app on your Mac. Access lasts for this conversation.',
      facts: [{ label: 'App', value: 'com.example.notes' }, { label: 'Access', value: 'Full' }],
      options: [{ id: 'allow', label: 'Allow for this conversation', intent: 'approve', lasts: 'conversation' }, NO] }) },
  'asks-command': { title: 'Run this command?', must: ['storefront', 'pnpm test'],
    approval: permission({ summary: '`pnpm test`', asks: 'command', command: 'pnpm test', cwd, itemId: 'step' as never, reason: why }) },
  'asks-plan': { title: 'Approve this plan?', must: ['Ready to code: move the retry into a wrapper'],
    approval: permission({ summary: 'Ready to code: move the retry into a wrapper', asks: 'plan', itemId: 'step' as never }) },
  'asks-tool': { title: 'Run this tool?', must: ['catalogue', 'publish_item', 'price: 20'],
    approval: permission({ summary: 'Allow the catalogue MCP server to run tool "publish_item"?', asks: 'tool', facts: [
      { label: 'Server', value: 'catalogue' }, { label: 'Tool', value: 'publish_item' },
      { label: 'Arguments', value: ['name: "Mug"', 'price: 20', ...Array.from({ length: 30 }, (_, at) => `tag ${at + 1}: "kitchen"`)].join('\n') }] }) },
  'asks-action': { title: 'Approve this step?', must: ['Publish the catalogue to', 'the live shop', '2041', 'It cannot be undone.'],
    approval: permission({ summary: 'Publish the catalogue to the live shop', asks: 'action',
      reason: 'Catalogue waits for your say before this step. It cannot be undone. It waits for your answer.',
      facts: [{ label: 'Order', value: '2041', key: 'order' }],
      step: { plugin: 'Catalogue', undoable: false, parts: [{ text: 'Publish the catalogue to ' }, { name: 'target', value: 'the live shop' }] } }) },
  'browser-site': { title: 'Allow the agent to use status.example.com?', must: ['https://status.example.com/orders/2041', 'open, read and act in pages'],
    approval: browser({ kind: 'site', site: 'status.example.com' }, 'Allow the agent to use status.example.com?', 'It will be able to open, read and act in pages on this site.', { facts: address }) },
  'browser-download': { title: 'Allow the agent to download files from status.example.com?', must: ['saved to your Downloads folder'],
    approval: browser({ kind: 'download', site: 'status.example.com' }, 'Allow the agent to download files from status.example.com?', 'Files are saved to your Downloads folder.', { facts: address }) },
  'browser-upload': { title: 'Allow the agent to upload files to status.example.com?', must: ['send files from this computer'],
    approval: browser({ kind: 'upload', site: 'status.example.com' }, 'Allow the agent to upload files to status.example.com?', 'It will be able to send files from this computer to the site.', { facts: address }) },
  'browser-devtools': { title: 'Allow the agent developer access on status.example.com?', must: ['run its own code'],
    approval: browser({ kind: 'devtools', site: 'status.example.com' }, 'Allow the agent developer access on status.example.com?', "It will be able to run its own code in this site's pages.", { facts: address }) },
  'browser-browser': { title: "Allow the agent full developer access to this conversation's browser?", must: ['https://status.example.com/orders', 'Run JavaScript in the page', 'document.title', 'change every site'],
    approval: browser({ kind: 'browser' }, "Allow the agent full developer access to this conversation's browser?", 'It can read and change every site open in it, including sign-ins.', { facts: [
      { label: 'Page', value: 'https://status.example.com/orders', full: 'https://status.example.com/orders?id=2041' },
      { label: 'Requested action', value: 'Run JavaScript in the page' }, { label: 'Expression', value: 'document.title' }] }) },
  'browser-signIn': { title: 'Sign in to status.example.com as jane?', must: ['fills the saved sign-in'],
    approval: browser({ kind: 'signIn', site: 'status.example.com', username: 'jane' }, 'Sign in to status.example.com as jane?', 'The browser fills the saved sign-in and submits the form. The site can read what is typed.') },
  'browser-handoff': { title: 'The agent needs you', must: ['Confirm the order on the page.'],
    approval: browser({ kind: 'handoff', reason: 'Confirm the order on the page.' }, 'The agent needs you', 'Confirm the order on the page.', {
      options: [{ id: 'back', label: 'Return control', intent: 'approve' }, { id: 'cancel', label: 'Cancel', intent: 'cancel' }] }) },
}
