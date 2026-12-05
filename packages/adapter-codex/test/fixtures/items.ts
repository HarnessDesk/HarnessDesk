import type { CodexProtocol } from '@harnessdesk/codex'

/**
 * Item fixtures.
 *
 * Shapes mirror what a real `codex app-server` emits — verified against
 * `codex app-server generate-ts` output and against live traffic on
 * codex-cli 0.149.0 — but the content is synthetic. Recording a user's actual
 * sessions into the repo would commit their source code.
 */

type ThreadItem = CodexProtocol.v2.ThreadItem

export const userMessage: ThreadItem = {
  type: 'userMessage',
  id: 'item-1',
  clientId: null,
  content: [
    { type: 'text', text: 'List the files here, then summarise.', text_elements: [] },
    { type: 'mention', name: 'README.md', path: '/w/README.md' },
  ],
}

export const agentCommentary: ThreadItem = {
  type: 'agentMessage',
  moderation: null,
  id: 'item-2',
  text: 'I will start by listing the directory.',
  phase: 'commentary',
  memoryCitation: null,
  delivery: null,
  questions: null,
}

export const agentFinal: ThreadItem = {
  type: 'agentMessage',
  moderation: null,
  id: 'item-3',
  text: 'The directory holds a README and a source folder.',
  phase: null,
  memoryCitation: null,
  delivery: null,
  questions: null,
}

// 0.172 encodes replacement under hide and annotation under show. These are
// synthetic server shapes, also sent by fake-codex through its real transport.
export const moderationCases: {
  name: string
  item: Extract<ThreadItem, { type: 'agentMessage' }>
  expected: string
}[] = (() => {
  const text = 'Original answer <script>untrusted()</script>.'
  const base = { ...agentFinal, text } as Extract<ThreadItem, { type: 'agentMessage' }>
  const cases: { name: string; moderation: Pick<NonNullable<typeof base.moderation>, 'moderated' | 'display'> | null; expected: string }[] = [
    { name: 'no moderation', moderation: null, expected: text },
    { name: 'no display', moderation: { moderated: true, display: null }, expected: text },
    { name: 'show', moderation: { moderated: true, display: { mode: 'show', version: 1, trustedContacts: 'skip' } }, expected: text },
    { name: 'annotate answer', moderation: { moderated: true, display: { mode: 'show', version: 1, trustedContacts: 'check', annotation: { kind: 'wellbeingHelpline', subject: 'answer' } } }, expected: `${text}\n\nNote: A wellbeing helpline can offer support with this response.` },
    { name: 'annotate prompt', moderation: { moderated: true, display: { mode: 'show', version: 1, trustedContacts: 'skip', annotation: { kind: 'wellbeingHelpline', subject: 'prompt' } } }, expected: `${text}\n\nNote: A wellbeing helpline can offer support with what you shared.` },
    { name: 'hide with replacement', moderation: { moderated: true, display: { mode: 'hide', version: 1, replacement: { kind: 'wellbeingPromptHelpline' } } }, expected: 'This message was withheld.\n\nA wellbeing helpline can offer support with what you shared.' },
    { name: 'display overrides moderated flag', moderation: { moderated: false, display: { mode: 'hide', version: 1, replacement: { kind: 'wellbeingPromptHelpline' } } }, expected: 'This message was withheld.\n\nA wellbeing helpline can offer support with what you shared.' },
    { name: 'block protection', moderation: { moderated: true, display: { mode: 'block', version: 1, reason: { kind: 'protection', protectionType: 'example-protection' } } }, expected: 'This message was withheld.\n\nReason: example-protection' },
    { name: 'block cyber', moderation: { moderated: true, display: { mode: 'block', version: 1, reason: { kind: 'cyber' } } }, expected: 'This message was withheld.\n\nReason: Cyber safety.' },
    { name: 'block cyber trusted', moderation: { moderated: true, display: { mode: 'block', version: 1, reason: { kind: 'cyber', trustedAccess: true } } }, expected: 'This message was withheld.\n\nReason: Cyber safety.' },
    { name: 'block cyber untrusted', moderation: { moderated: true, display: { mode: 'block', version: 1, reason: { kind: 'cyber', trustedAccess: false } } }, expected: 'This message was withheld.\n\nReason: Cyber safety.' },
  ]
  return cases.map(({ name, moderation, expected }, index) => ({
    name, item: { ...base, id: `moderated-${index}`, moderation: moderation && { promptWellbeingResults: null, ...moderation } }, expected,
  }))
})()

export const reasoning: ThreadItem = {
  type: 'reasoning',
  id: 'item-4',
  summary: ['Deciding how to inspect the directory'],
  content: ['`ls` is enough here; no need to read files yet.'],
}

export const commandRunning: ThreadItem = {
  type: 'commandExecution',
  id: 'call-cmd-1',
  pluginId: null,
  scriptPath: null,
  command: 'ls -la',
  cwd: '/w',
  processId: 'pty-9',
  source: 'agent',
  status: 'inProgress',
  commandActions: [{ type: 'listFiles', command: 'ls -la', path: '/w' }],
  aggregatedOutput: null,
  exitCode: null,
  durationMs: null,
}

export const commandDone: ThreadItem = {
  ...(commandRunning as Extract<ThreadItem, { type: 'commandExecution' }>),
  status: 'completed',
  aggregatedOutput: 'README.md\nsrc\n',
  exitCode: 0,
  durationMs: 42,
}

export const userShellCommand: ThreadItem = {
  ...(commandDone as Extract<ThreadItem, { type: 'commandExecution' }>),
  id: 'call-cmd-2',
  source: 'userShell',
}

export const fileChange: ThreadItem = {
  type: 'fileChange',
  id: 'call-patch-1',
  status: 'completed',
  changes: [
    { path: '/w/src/a.ts', kind: { type: 'update', move_path: null }, diff: '@@ -1 +1 @@\n-a\n+b\n' },
    { path: '/w/src/new.ts', kind: { type: 'add' }, diff: 'export const x = 1\n' },
    { path: '/w/src/old.ts', kind: { type: 'delete' }, diff: '' },
    {
      path: '/w/src/moved.ts',
      kind: { type: 'update', move_path: '/w/src/renamed.ts' },
      diff: '@@ -1 +1 @@\n',
    },
  ],
}

export const mcpToolCall: ThreadItem = {
  type: 'mcpToolCall',
  environmentId: null,
  id: 'call-mcp-1',
  server: 'xcodebuildmcp',
  tool: 'session_show_defaults',
  status: 'completed',
  arguments: { scope: 'default' },
  appContext: null,
  mcpAppUi: null,
  pluginId: 'build-ios-apps@openai-curated-remote',
  readOnlyHint: null,
  result: {
    content: [{ type: 'text', text: 'projectPath: (not set)' }],
    structuredContent: null,
    _meta: null,
  },
  error: null,
  durationMs: 120,
}

export const mcpToolCallFailed: ThreadItem = {
  type: 'mcpToolCall',
  environmentId: null,
  id: 'call-mcp-2',
  server: 'github',
  tool: 'list_issues',
  status: 'failed',
  arguments: {},
  appContext: null,
  mcpAppUi: null,
  pluginId: null,
  readOnlyHint: null,
  result: null,
  error: { message: 'GITHUB_PAT_TOKEN is not set' } as CodexProtocol.v2.McpToolCallError,
  durationMs: 8,
}

export const dynamicToolCall: ThreadItem = {
  type: 'dynamicToolCall',
  id: 'call-dyn-1',
  namespace: 'local',
  tool: 'format',
  arguments: { path: '/w/src/a.ts' },
  status: 'completed',
  contentItems: [{ type: 'inputText', text: 'formatted 1 file' }],
  success: true,
  durationMs: 15,
}

export const webSearch: ThreadItem = {
  type: 'webSearch',
  id: 'item-ws-1',
  query: 'codex app-server protocol',
  action: null,
  results: null,
}

export const imageView: ThreadItem = {
  type: 'imageView',
  id: 'item-img-1',
  path: '/w/shot.png',
}

export const compaction: ThreadItem = { type: 'contextCompaction', id: 'item-compact-1' }

export const enteredReview: ThreadItem = {
  type: 'enteredReviewMode',
  id: 'item-rev-1',
  review: 'Reviewing the diff for correctness',
}

export const plan: ThreadItem = {
  type: 'plan',
  id: 'item-plan-1',
  text: '1. Inspect the tree\n2. Summarise',
}

/** A shape from a hypothetical newer Codex, to prove forward tolerance. */
export const unknownFuture = {
  type: 'somethingCodexAddedLater',
  id: 'item-future-1',
  payload: { note: 'from a newer runtime' },
} as unknown as ThreadItem

export const allItems: readonly ThreadItem[] = [
  userMessage,
  agentCommentary,
  agentFinal,
  reasoning,
  commandRunning,
  commandDone,
  userShellCommand,
  fileChange,
  mcpToolCall,
  mcpToolCallFailed,
  dynamicToolCall,
  webSearch,
  imageView,
  compaction,
  enteredReview,
  plan,
  unknownFuture,
]
