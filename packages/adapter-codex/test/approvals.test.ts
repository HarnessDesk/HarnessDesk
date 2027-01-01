import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { CodexProtocol, ServerRequestResponder } from '@harnessdesk/codex'
import { sessionId, TYPED_ANSWERS_MAX, type AgentEvent } from '@harnessdesk/protocol'

import { ApprovalRouter } from '../src/approvals.js'
import { mapCommandApproval, mapFileChangeApproval, mapPermissionApproval, mapUserInputApproval, stdinInputOf } from '../src/mapping/approvals.js'

const params = (
  extra: Partial<CodexProtocol.v2.CommandExecutionRequestApprovalParams>,
): CodexProtocol.v2.CommandExecutionRequestApprovalParams => ({
  kind: 'command',
  threadId: 't1',
  turnId: 'turn-1',
  itemId: 'item-1',
  startedAtMs: 1,
  environmentId: null,
  ...extra,
})

test('an ordinary command approval reads as the command to run', () => {
  const { approval } = mapCommandApproval('r1', params({ command: 'npm test', cwd: '/w' }))
  assert.equal(approval.type, 'command')
  if (approval.type !== 'command') return
  assert.equal(approval.kind, undefined)
  assert.equal(approval.command, 'npm test')
  assert.equal(approval.cwd, '/w')
})

test('a command approval types only its session choice, so the desk card reads the lasting ones as it always has', () => {
  const { approval } = mapCommandApproval('r-grants', params({
    command: 'npm test',
    cwd: '/w',
    availableDecisions: ['accept', 'acceptForSession', { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['npm', 'test'] } }, 'decline', 'cancel'],
  }))
  assert.equal(approval.type, 'command')
  if (approval.type !== 'command') return
  assert.deepEqual(approval.options.map((option) => [option.label, option.intent, option.grant]), [
    ['Allow', 'approve', undefined],
    ['Allow for this session', 'approveAlways', 'session-tool'],
    // Untyped on purpose: the rule's prefix is Codex's to choose and can reach wider than this command, so no phone
    // offers it, and the desk's Approvals card keeps reading it exactly as before (no `permanent` grant on Codex).
    ['Always allow commands like this', 'approveAlways', undefined],
    ['Deny', 'deny', undefined],
    ['Cancel turn', 'cancel', undefined],
  ])
})

test('no Codex approval carries a permanent grant: the desk card’s board-tool hint and labels read as before', () => {
  const { approval } = mapCommandApproval('r-host', params({
    command: 'curl https://example.com',
    cwd: '/w',
    availableDecisions: ['accept', { applyNetworkPolicyAmendment: { network_policy_amendment: { host: 'example.com', action: 'allow' } } }, 'decline'],
  }))
  assert.equal(approval.type, 'command')
  if (approval.type !== 'command') return
  assert.deepEqual(approval.options.map((option) => [option.label, option.grant]), [['Allow', undefined], ['Allow this host', undefined], ['Deny', undefined]])
  // A permission request (the only kind the board-tool card explains) keeps its options untyped, as before.
  const permission = mapPermissionApproval('r-perm', { threadId: 't', turnId: 'u', itemId: 'i', reason: null, permissions: {} } as never).approval
  assert.equal(permission.type, 'permission')
  if (permission.type !== 'permission') return
  assert.equal(permission.options.some((option) => option.grant !== undefined), false)
})

test('a stdin approval (0.153.0) is input to the running command, never a command to run', () => {
  const { approval } = mapCommandApproval(
    'r2',
    params({
      kind: 'writeStdin',
      approvalId: 'cb-1',
      command: 'write_stdin --session-id 42 y\n',
      cwd: '/w',
      availableDecisions: ['accept', 'cancel'],
    }),
    { command: 'npm run release', cwd: '/w' },
  )
  assert.equal(approval.type, 'command')
  if (approval.type !== 'command') return
  assert.equal(approval.kind, 'stdin')
  // What is being approved is the text, and where it goes is the command
  // the item started — not the write_stdin line Codex composed.
  assert.equal(approval.input, 'y\n')
  assert.equal(approval.command, 'npm run release')
  assert.equal(approval.cwd, '/w')
  assert.deepEqual(approval.options.map((option) => option.intent), ['approve', 'deny', 'cancel'])
})

test('a command offered only yes or the end of the turn has a plain no as well', () => {
  const { approval, raw } = mapCommandApproval('r2', params({ command: 'ls ..', cwd: '/w', availableDecisions: ['accept', 'cancel'] }))
  assert.equal(approval.type, 'command')
  if (approval.type !== 'command') return
  assert.deepEqual(approval.options.map(({ label, intent }) => [label, intent]), [['Allow', 'approve'], ['Deny', 'deny'], ['Cancel turn', 'cancel']])
  // Each answer says to Codex what its button says to the person.
  assert.deepEqual(approval.options.map((option) => raw.get(option.id)), ['accept', 'decline', 'cancel'])
})

test('a plain no is added once, and only beside the end of the turn', () => {
  const said = (availableDecisions: ('accept' | 'acceptForSession' | 'decline' | 'cancel')[]) => {
    const { approval, raw } = mapCommandApproval('r2', params({ command: 'ls', cwd: '/w', availableDecisions }))
    return approval.type === 'command' ? approval.options.map((option) => raw.get(option.id)) : []
  }
  assert.deepEqual(said(['accept', 'decline', 'cancel']), ['accept', 'decline', 'cancel'])
  assert.deepEqual(said(['accept', 'acceptForSession', 'decline']), ['accept', 'acceptForSession', 'decline'])
  assert.deepEqual(said(['accept']), ['accept'])
})

test('a stdin approval whose command was never seen still says what it is', () => {
  const { approval } = mapCommandApproval('r3', params({ kind: 'writeStdin', command: null, cwd: null }))
  assert.equal(approval.type, 'command')
  if (approval.type !== 'command') return
  assert.equal(approval.kind, 'stdin')
  assert.equal(approval.command, '(a running command)')
  assert.equal(approval.input, '')
})

test('an older server that sends no kind is read as a command', () => {
  const legacy = params({ command: 'ls', cwd: '/w' }) as Record<string, unknown>
  delete legacy['kind']
  const { approval } = mapCommandApproval(
    'r4',
    legacy as unknown as CodexProtocol.v2.CommandExecutionRequestApprovalParams,
  )
  assert.equal(approval.type === 'command' && approval.kind, undefined)
})

test('the stdin text is read out of whatever argv Codex composed, not one exact shape', () => {
  // Today's shape.
  assert.equal(stdinInputOf('write_stdin --session-id 42 y\n'), 'y\n')
  // A flag Codex has not added yet, in either spelling.
  assert.equal(stdinInputOf('write_stdin --session-id 42 --eof false yes please'), 'yes please')
  assert.equal(stdinInputOf('write_stdin --session-id=42 --encoding=utf8 yes please'), 'yes please')
  // The text keeps the whitespace it was typed with.
  assert.equal(stdinInputOf('write_stdin --session-id 42   two  spaces'), '  two  spaces')
  // A shape this code has not met is shown whole rather than in pieces.
  assert.equal(stdinInputOf('something else entirely'), 'something else entirely')
  assert.equal(stdinInputOf(''), '')
})

test('arguments with irregular whitespace do not corrupt the extracted stdin (#311)', () => {
  // Control: single-spaced arguments succeed before and after.
  assert.equal(stdinInputOf('write_stdin --session-id 42 yes'), 'yes')
  // Multiple spaces between flag and value (#311 reproduction).
  assert.equal(stdinInputOf('write_stdin --session-id   42 yes'), 'yes')
  // Multiple spaces between write_stdin and flags.
  assert.equal(stdinInputOf('write_stdin   --session-id 42 yes'), 'yes')
  // Multiple spaces across multiple flags and values.
  assert.equal(stdinInputOf('write_stdin   --session-id   42   --eof   false yes please'), 'yes please')
  assert.equal(stdinInputOf('write_stdin   --session-id=42   --encoding=utf8 yes please'), 'yes please')
  // Stdin text preserving leading whitespace even when flags have irregular spacing.
  assert.equal(stdinInputOf('write_stdin   --session-id   42   two  spaces'), '  two  spaces')
})

test('quoted flag values are refused and passed through whole (#326)', () => {
  // Quoted flag value with spaces passes through rather than corrupting boundary
  assert.equal(stdinInputOf('write_stdin --session-id "42 foo" yes'), 'write_stdin --session-id "42 foo" yes')
  assert.equal(stdinInputOf("write_stdin --session-id '42 foo' yes"), "write_stdin --session-id '42 foo' yes")
  assert.equal(stdinInputOf('write_stdin --session-id="42 foo" yes'), 'write_stdin --session-id="42 foo" yes')
  assert.equal(stdinInputOf("write_stdin --session-id='42 foo' yes"), "write_stdin --session-id='42 foo' yes")
  // Control: unquoted flag value still parses correctly
  assert.equal(stdinInputOf('write_stdin --session-id 42 yes'), 'yes')
})

test('ApprovalRouter.abandonSession fails outstanding approvals for only the target session (#412)', () => {
  const events: AgentEvent[] = []
  const router = new ApprovalRouter((event) => events.push(event))

  const failed: { id: unknown; code: number; message: string }[] = []
  const responder1: ServerRequestResponder = {
    respond: () => {},
    fail: (code, message) => failed.push({ id: 1, code, message }),
  }
  const responder2: ServerRequestResponder = {
    respond: () => {},
    fail: (code, message) => failed.push({ id: 2, code, message }),
  }

  router.handle(
    {
      id: 1,
      method: 'item/commandExecution/requestApproval',
      params: params({ threadId: 'thread-target' }),
    } as unknown as CodexProtocol.ServerRequest,
    responder1,
    () => undefined,
  )

  router.handle(
    {
      id: 2,
      method: 'item/commandExecution/requestApproval',
      params: params({ threadId: 'thread-other' }),
    } as unknown as CodexProtocol.ServerRequest,
    responder2,
    () => undefined,
  )

  assert.equal(router.size, 2)
  router.abandonSession(sessionId('thread-target'), 'The conversation was deleted.')

  assert.equal(router.size, 1)
  assert.equal(failed.length, 1)
  assert.equal(failed[0]?.id, 1)
  assert.equal(failed[0]?.message, 'The conversation was deleted.')
  const resolved = events.filter((e): e is Extract<AgentEvent, { type: 'approval/resolved' }> => e.type === 'approval/resolved')
  assert.equal(resolved.length, 1)
  assert.equal(resolved[0]?.resolution.outcome, 'abandoned')
  assert.equal(resolved[0]?.sessionId, 'thread-target')
})

test('mapPermissionApproval and ApprovalRouter handle Codex v2 permission requests and responses (#410)', () => {
  const permParams: CodexProtocol.v2.PermissionsRequestApprovalParams = {
    threadId: 't1',
    turnId: 'turn-1',
    itemId: 'item-1',
    environmentId: null,
    startedAtMs: 1,
    cwd: '/w',
    reason: 'Need write access to /w and network access',
    permissions: {
      fileSystem: { read: ['/w/read'], write: ['/w/write'] },
      network: { enabled: true },
    },
  }

  const { approval } = mapPermissionApproval('req-perm-1', permParams)
  assert.equal(approval.type, 'permission')
  if (approval.type !== 'permission') return
  assert.deepEqual(approval.filesystem, ['/w/read', '/w/write'])
  assert.deepEqual(approval.network, ['Network access'])

  const events: AgentEvent[] = []
  const router = new ApprovalRouter((event) => events.push(event))

  let respondedResult: unknown = null
  const responder: ServerRequestResponder = {
    respond: (result) => {
      respondedResult = result
    },
    fail: () => {},
  }

  router.handle(
    {
      id: 1,
      method: 'item/permissions/requestApproval',
      params: permParams,
    } as unknown as CodexProtocol.ServerRequest,
    responder,
    () => undefined,
  )

  const reqEvent = events.find((e): e is Extract<AgentEvent, { type: 'approval/requested' }> => e.type === 'approval/requested')
  assert.ok(reqEvent)
  const approvalId = reqEvent.approval.id

  // Grant for this turn
  router.respond(approvalId, { type: 'option', optionId: 'opt-grant-turn' })
  assert.deepEqual(respondedResult, {
    permissions: {
      fileSystem: { read: ['/w/read'], write: ['/w/write'] },
      network: { enabled: true },
    },
    scope: 'turn',
  })

  // Deny path returns empty permissions profile and turn scope
  let denyResult: unknown = null
  const denyResponder: ServerRequestResponder = {
    respond: (result) => {
      denyResult = result
    },
    fail: () => {},
  }
  router.handle(
    {
      id: 2,
      method: 'item/permissions/requestApproval',
      params: permParams,
    } as unknown as CodexProtocol.ServerRequest,
    denyResponder,
    () => undefined,
  )
  const denyEvent = events.filter((e): e is Extract<AgentEvent, { type: 'approval/requested' }> => e.type === 'approval/requested')[1]
  assert.ok(denyEvent)
  router.respond(denyEvent.approval.id, { type: 'option', optionId: 'opt-deny' })
  assert.deepEqual(denyResult, {
    permissions: {},
    scope: 'turn',
  })
})

test('a user-verification elicitation (0.155.0) is cancelled and said, never drawn as a form', () => {
  const events: AgentEvent[] = []
  const router = new ApprovalRouter((event) => events.push(event))
  const answers: unknown[] = []
  const responder: ServerRequestResponder = {
    respond: (result) => answers.push(result),
    fail: () => assert.fail('a verification is answered, not refused'),
  }
  const from = { threadId: 't1', turnId: 'turn-1', serverName: 'payments', environmentId: null }
  const handled = router.handle(
    {
      id: 7,
      method: 'mcpServer/elicitation/request',
      params: {
        ...from,
        mode: 'openai/userVerification',
        _meta: null,
        title: 'Confirm the transfer',
        description: 'Approve it with the key on this device.',
        challenge: 'c2lnbi1tZQ',
      },
    } satisfies CodexProtocol.ServerRequest,
    responder,
    () => undefined,
  )
  assert.equal(handled, true)
  // What Codex answers itself on a connection it has not enabled
  // verification for; the challenge is never signed or echoed.
  assert.deepEqual(answers, [{ action: 'cancel', content: null, _meta: null }])
  // Nobody is asked for what nobody here can give, and the person is told
  // why the tool call that asked is about to fail.
  assert.equal(router.size, 0)
  assert.deepEqual(events, [
    {
      type: 'notice',
      class: 'conversation',
      kind: 'conversation:verification',
      sessionId: 't1',
      level: 'warning',
      message:
        'payments asked to verify it is you ("Confirm the transfer"). HarnessDesk cannot do that, so the request was cancelled.',
    },
  ])

  // The control: a form is still a question for the person.
  const schema = { type: 'object', properties: { account: { type: 'string' } } } as const
  router.handle(
    {
      id: 8,
      method: 'mcpServer/elicitation/request',
      params: { ...from, mode: 'form', _meta: null, message: 'Which account?', requestedSchema: schema },
    } satisfies CodexProtocol.ServerRequest,
    responder,
    () => undefined,
  )
  assert.equal(router.size, 1)
  const asked = events.flatMap((event) => (event.type === 'approval/requested' ? [event.approval] : []))
  assert.equal(asked.length, 1)
  assert.equal(asked[0]?.type, 'elicitation')
  if (asked[0]?.type !== 'elicitation') return
  assert.equal(asked[0].message, 'Which account?')
  assert.deepEqual(asked[0].schema, schema)
  assert.equal(answers.length, 1, 'a form waits for the person')
})

test('a fieldless MCP tool request waits for a one-time approval and answers with an elicitation result', () => {
  const events: AgentEvent[] = []
  const router = new ApprovalRouter(event => events.push(event))
  const results: unknown[] = []
  const params = {
    threadId: 't1', turnId: 'turn-1', serverName: 'build-tools', environmentId: null,
    mode: 'form', _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: 'session_set_defaults', tool_params: { scheme: 'Example' } },
    message: 'Allow the build-tools MCP server to run tool "session_set_defaults"?', requestedSchema: { type: 'object', properties: {} },
  } as const
  for (const decision of ['approve', 'deny', 'unexpected'] as const) {
    router.handle({ id: 1, method: 'mcpServer/elicitation/request', params }, {
      respond: result => results.push(result), fail: () => assert.fail('expected an elicitation result'),
    }, () => undefined)
    const asked = events.at(-1)
    assert.ok(asked?.type === 'approval/requested' && asked.approval.type === 'permission')
    const { approval } = asked
    assert.deepEqual(approval.facts, [
      { label: 'Server', value: 'build-tools' }, { label: 'Tool', value: 'session_set_defaults' },
      { label: 'Arguments', value: 'scheme: "Example"' },
    ])
    assert.deepEqual(approval.options.map(option => [option.label, option.intent]), [['Allow once', 'approve'], ['Decline', 'deny']])
    const option = approval.options.find(option => option.intent === decision)
    router.respond(approval.id, option ? { type: 'option', optionId: option.id } : { type: 'content', value: {} })
  }
  assert.deepEqual(results, [
    { action: 'accept', content: {}, _meta: null },
    { action: 'decline', content: null, _meta: null },
    { action: 'decline', content: null, _meta: null },
  ])
})

for (const extra of [
  { additionalPermissions: { network: { enabled: true }, fileSystem: { read: null, write: ['/'] } } },
  { networkApprovalContext: { host: 'example.com', protocol: 'https' as const } },
]) test(`command approval retains extra grant ${Object.keys(extra)[0]} as runtime-neutral display facts`, () => {
  const { approval } = mapCommandApproval('extra-grant', params({ command: 'git status', cwd: '/workspace/demo', ...extra }))
  const grants = (approval as any).extraGrants
  assert.ok(grants?.length, 'extra grants must reach the person and the reusable-key guard')
  assert.ok(JSON.stringify(grants).includes('example.com') || JSON.stringify(grants).includes('write'))
  assert.equal(JSON.stringify(grants).includes(Object.keys(extra)[0]!), false, 'the adapter supplies display labels, not vendor type names')
})

const userInputParams = (questions: CodexProtocol.v2.ToolRequestUserInputQuestion[]): CodexProtocol.v2.ToolRequestUserInputParams => ({
  threadId: 't1',
  turnId: 'turn-1',
  itemId: 'item-1',
  questions,
  isBlocking: true,
  autoResolutionMs: null,
})

const answered = (params: CodexProtocol.v2.ToolRequestUserInputParams, decision: Parameters<ApprovalRouter['respond']>[1]): unknown => {
  const events: AgentEvent[] = []
  const router = new ApprovalRouter((event) => events.push(event))
  let result: unknown = null
  router.handle(
    { id: 9, method: 'item/tool/requestUserInput', params } satisfies CodexProtocol.ServerRequest,
    { respond: (value) => { result = value }, fail: () => {} },
    () => undefined,
  )
  const requested = events.find((e): e is Extract<AgentEvent, { type: 'approval/requested' }> => e.type === 'approval/requested')
  assert.ok(requested)
  router.respond(requested.approval.id, decision)
  return result
}

test('a question that takes a typed answer says so on the card; a secret one does not', () => {
  const { approval } = mapUserInputApproval('r-ask', userInputParams([
    { id: 'env', header: 'Env', question: 'Which environment?', isOther: true, isSecret: false, options: [{ label: 'Staging', description: 'Safe.' }] },
    { id: 'name', header: 'Name', question: 'What should the branch be called?', isOther: true, isSecret: false, options: null },
    { id: 'token', header: 'Token', question: 'Paste the token', isOther: true, isSecret: true, options: null },
    { id: 'plain', header: 'Plain', question: 'Proceed?', isOther: false, isSecret: false, options: [{ label: 'Yes', description: '' }] },
  ]))
  assert.equal(approval.type, 'userInput')
  if (approval.type !== 'userInput') return
  assert.deepEqual(approval.questions.map((question) => [question.id, question.text, question.options.length]), [
    ['env', true, 1],
    ['name', true, 0],
    ['token', undefined, 0],
    ['plain', undefined, 1],
  ])
})

test('no more questions take a typed answer than one decision carries; past that, a question keeps its choices only', () => {
  const asked = Array.from({ length: TYPED_ANSWERS_MAX + 1 }, (_, at) => (
    { id: `q${at}`, header: `Q${at}`, question: `Question ${at}?`, isOther: true, isSecret: false, options: [{ label: 'Yes', description: '' }] }
  ))
  const { approval } = mapUserInputApproval('r-many', userInputParams(asked))
  assert.equal(approval.type, 'userInput')
  if (approval.type !== 'userInput') return
  assert.equal(approval.questions.filter((question) => question.text).length, TYPED_ANSWERS_MAX)
  assert.equal(approval.questions.at(-1)?.text, undefined, 'the one past the cap is answered by its choices')
  assert.equal(approval.questions.length, TYPED_ANSWERS_MAX + 1)
})

test('a typed answer goes back as the question’s answer: alone with no choices, after the chosen ones beside them', () => {
  const params = userInputParams([
    { id: 'env', header: 'Env', question: 'Which environment?', isOther: true, isSecret: false, options: [{ label: 'Staging', description: '' }, { label: 'Production', description: '' }] },
    { id: 'name', header: 'Name', question: 'What should the branch be called?', isOther: true, isSecret: false, options: null },
  ])
  assert.deepEqual(
    answered(params, { type: 'answers', answers: { env: ['env:0'] }, text: { env: 'and the preview stack', name: 'jane/typed-answers' } }),
    { answers: { env: { answers: ['Staging', 'and the preview stack'] }, name: { answers: ['jane/typed-answers'] } } },
  )
  // Typed instead of a choice: the typed answer is the answer.
  assert.deepEqual(
    answered(params, { type: 'answers', answers: {}, text: { env: 'A fresh sandbox' } }),
    { answers: { env: { answers: ['A fresh sandbox'] }, name: { answers: [] } } },
  )
})

test('typed text for a question that does not take it is never passed on', () => {
  const params = userInputParams([
    { id: 'plain', header: 'Plain', question: 'Proceed?', isOther: false, isSecret: false, options: [{ label: 'Yes', description: '' }] },
    { id: 'token', header: 'Token', question: 'Paste the token', isOther: true, isSecret: true, options: null },
  ])
  assert.deepEqual(
    answered(params, { type: 'answers', answers: { plain: ['plain:0'] }, text: { plain: 'typed anyway', token: 'typed anyway' } }),
    { answers: { plain: { answers: ['Yes'] }, token: { answers: [] } } },
  )
})

test('a stopped turn closes its open approvals, so no card stays answerable on the desk or a phone', () => {
  const events: AgentEvent[] = []
  const router = new ApprovalRouter((event) => events.push(event))
  const replies: unknown[] = []
  const responder: ServerRequestResponder = { respond: (value) => replies.push(value), fail: (code) => replies.push(code) }
  const ask = (id: number, extra: Partial<CodexProtocol.v2.CommandExecutionRequestApprovalParams>) => router.handle(
    { id, method: 'item/commandExecution/requestApproval', params: params({ command: 'ls', cwd: '/w', ...extra }) } as unknown as CodexProtocol.ServerRequest,
    responder,
    () => undefined,
  )
  ask(1, { threadId: 't1', turnId: 'turn-1' })
  ask(2, { threadId: 't1', turnId: 'turn-2' })
  ask(3, { threadId: 't2', turnId: 'turn-1' })

  const asked = events.flatMap(e => e.type === 'approval/requested' ? [e.approval.id] : [])
  router.endTurn('t1', 'turn-1')

  assert.equal(router.size, 2)
  assert.equal(router.has(asked[0]!), false)
  // Codex no longer waits on a stopped turn's request: nothing is sent back to it.
  assert.deepEqual(replies, [])
  const resolved = events.filter((e): e is Extract<AgentEvent, { type: 'approval/resolved' }> => e.type === 'approval/resolved')
  assert.equal(resolved.length, 1)
  assert.equal(resolved[0]?.approvalId, asked[0])
  assert.equal(resolved[0]?.sessionId, 't1')
  assert.equal(resolved[0]?.resolution.outcome, 'abandoned')
  // A late answer to the closed card is refused rather than sent to a turn that is over.
  assert.throws(() => router.respond(asked[0]!, { type: 'option', optionId: 'x' }))
})

test('a stopped turn’s question stays on the desk; only its permission requests close', () => {
  const events: AgentEvent[] = []
  const router = new ApprovalRouter((event) => events.push(event))
  const replies: unknown[] = []
  const responder: ServerRequestResponder = { respond: (value) => replies.push(value), fail: (code) => replies.push(code) }
  router.handle(
    { id: 1, method: 'item/commandExecution/requestApproval', params: params({ command: 'ls', cwd: '/w', threadId: 't1', turnId: 'turn-1' }) } as unknown as CodexProtocol.ServerRequest,
    responder,
    () => undefined,
  )
  router.handle(
    { id: 9, method: 'item/tool/requestUserInput', params: userInputParams([
      { id: 'env', header: 'Env', question: 'Which environment?', isOther: false, isSecret: false, options: [{ label: 'Staging', description: '' }] },
    ]) } satisfies CodexProtocol.ServerRequest,
    responder,
    () => undefined,
  )

  const [command, question] = events.flatMap(e => e.type === 'approval/requested' ? [e.approval.id] : [])
  router.endTurn('t1', 'turn-1')

  const resolved = events.filter((e): e is Extract<AgentEvent, { type: 'approval/resolved' }> => e.type === 'approval/resolved')
  assert.deepEqual(resolved.map(e => e.approvalId), [command])
  assert.equal(router.has(question!), true, 'the question is still the desk’s')
  // A late answer to the question is still heard.
  router.respond(question!, { type: 'answers', answers: { env: ['env:0'] } })
  assert.deepEqual(replies, [{ answers: { env: { answers: ['Staging'] } } }])
})

test('a request Codex settled itself closes here too, without a reply', () => {
  const events: AgentEvent[] = []
  const router = new ApprovalRouter((event) => events.push(event))
  const replies: unknown[] = []
  const responder: ServerRequestResponder = { respond: (value) => replies.push(value), fail: (code) => replies.push(code) }
  router.handle(
    { id: 7, method: 'item/commandExecution/requestApproval', params: params({ command: 'ls', cwd: '/w' }) } as unknown as CodexProtocol.ServerRequest,
    responder,
    () => undefined,
  )
  const asked = events.flatMap(e => e.type === 'approval/requested' ? [e.approval.id] : [])
  router.settledByServer(7)
  router.settledByServer(8)
  assert.equal(router.size, 0)
  assert.deepEqual(replies, [])
  assert.deepEqual(events.filter(e => e.type === 'approval/resolved').map(e => e.type === 'approval/resolved' && e.approvalId), asked)
})

test('a restarted agent numbers its requests from the start again, and its approvals still never share an id (#2707)', () => {
  const events: AgentEvent[] = []
  const router = new ApprovalRouter((event) => events.push(event))
  const replies: unknown[] = []
  const responder: ServerRequestResponder = { respond: (value) => replies.push(value), fail: (code) => replies.push(code) }
  const ask = () => router.handle(
    { id: 5001, method: 'item/commandExecution/requestApproval', params: params({ command: 'ls', cwd: '/w' }) } as unknown as CodexProtocol.ServerRequest,
    responder,
    () => undefined,
  )
  ask()
  const first = events.flatMap(e => e.type === 'approval/requested' ? [e.approval.id] : [])[0]!
  router.respond(first, { type: 'option', optionId: 'opt-0' })

  // The process goes; the next one asks with the same number.
  router.abandonAll('The Codex runtime restarted.')
  ask()
  const second = events.flatMap(e => e.type === 'approval/requested' ? [e.approval.id] : [])[1]!
  assert.notEqual(second, first)
  // The old id answers nothing, and the new one is the one waiting; the process's own number still settles it.
  assert.equal(router.has(first), false)
  assert.equal(router.has(second), true)
  router.settledByServer(5001)
  assert.equal(router.has(second), false)
  assert.deepEqual(events.filter(e => e.type === 'approval/resolved').map(e => e.type === 'approval/resolved' && e.approvalId), [first, second])
})

const wider = (permissions: unknown, cwd = '/w') => {
  const { approval } = mapPermissionApproval('ask', { threadId: 't', turnId: 'u', itemId: 'i', environmentId: null, startedAtMs: 1, cwd, reason: null, permissions } as unknown as CodexProtocol.v2.PermissionsRequestApprovalParams)
  assert.ok(approval.type === 'permission')
  return approval
}

test('a request for more permission in its structured form says each place and what may be done there', () => {
  const at = (path: unknown, access: string) => ({ path, access })
  const special = (kind: string, more: object = {}) => ({ type: 'special', value: { kind, ...more } })
  const approval = wider({ network: null, fileSystem: { read: null, write: null, entries: [
    at({ type: 'path', path: '/opt/tools' }, 'read'), at({ type: 'path', path: '/srv/out' }, 'write'), at({ type: 'glob_pattern', pattern: '/srv/**/*.pem' }, 'deny'),
    at(special('root'), 'write'), at(special('slash_tmp'), 'write'), at(special('tmpdir'), 'write'), at(special('minimal'), 'read'),
    at(special('project_roots', { subpath: null }), 'write'), at(special('project_roots', { subpath: 'docs' }), 'read'),
  ] } })
  assert.deepEqual(approval.access, [
    { path: '/opt/tools', may: 'read' }, { path: '/srv/out', may: 'write' }, { path: '/srv/**/*.pem', may: 'none' },
    { path: '/', may: 'write' }, { path: '/tmp', may: 'write' }, { path: 'the temporary folder', may: 'write' }, { path: 'the system folders programs need', may: 'read' },
    { path: 'the project', may: 'write' }, { path: 'docs in the project', may: 'read' },
  ])
  assert.deepEqual(approval.filesystem, approval.access!.map(one => one.path))
  assert.equal(approval.cwd, '/w')
  assert.equal(approval.extraGrants, undefined, 'all of it is said')
  assert.equal(approval.options.find(option => option.intent === 'approve')?.lasts, 'turn')
  // The older form says it as well, and one place in both lists is one place.
  const older = wider({ network: { enabled: true }, fileSystem: { read: ['/a', '/b'], write: ['/b'] } })
  assert.deepEqual([older.filesystem, older.access, older.extraGrants], [['/a', '/b'], [{ path: '/a', may: 'read' }, { path: '/b', may: 'read' }, { path: '/b', may: 'write' }], undefined])
})

test('a part of a permission request that is not read is on the card as it came', () => {
  const one = { path: { type: 'path', path: '/opt/tools' }, access: 'read' }
  const fileSystem = (more: object) => ({ network: null, fileSystem: { read: null, write: null, entries: [one], ...more } })
  for (const [name, asked] of [
    ['a place of a new kind', fileSystem({ entries: [one, { path: { type: 'device', id: 3 }, access: 'write' }] })],
    ['a folder it has no name for', fileSystem({ entries: [one, { path: { type: 'special', value: { kind: 'unknown', path: 'x', subpath: null } }, access: 'write' }] })],
    ['a place of the project that leaves it', fileSystem({ entries: [{ path: { type: 'special', value: { kind: 'project_roots', subpath: '../other' } }, access: 'write' }] })],
    ['a use it has no word for', fileSystem({ entries: [{ ...one, access: 'execute' }] })],
    ['a path with no use', fileSystem({ entries: ['/opt/tools'] })],
    ['more beside a place', fileSystem({ entries: [{ ...one, recursive: true }] })],
    ['a limit beside the places', fileSystem({ globScanMaxDepth: 2 })],
    ['a list that is none', fileSystem({ write: 'all' })],
    ['another kind of permission', { ...fileSystem({}), devices: ['camera'] }],
    ['more about the network', { fileSystem: null, network: { enabled: true, domains: ['example.com'] } }],
    ['nothing at all', { fileSystem: null, network: null }],
    ['no permissions', undefined],
  ] as const) {
    assert.deepEqual(wider(asked).extraGrants, [{ label: 'Additional permissions', value: JSON.stringify(asked ?? null) }], name)
  }
})

test('a yes to an edit that also opens a folder says that it holds for the conversation', () => {
  const ask = (grantRoot: string | null) => {
    const { approval } = mapFileChangeApproval('ask', { threadId: 'thread', turnId: 'turn', itemId: 'item', grantRoot } as unknown as CodexProtocol.v2.FileChangeRequestApprovalParams, [])
    assert.ok(approval.type === 'fileChange')
    return approval.options.map(option => [option.label, option.lasts])
  }
  assert.deepEqual(ask('/work/shared'), [['Apply', 'conversation'], ['Apply and allow for this session', undefined], ['Reject', undefined]])
  assert.deepEqual(ask(null), [['Apply', undefined], ['Apply and allow for this session', undefined], ['Reject', undefined]])
})

test('a request that leaves out its command or a file’s text says that it does', () => {
  const params = { threadId: 't', turnId: 'u', itemId: 'i', startedAtMs: 1, cwd: '/w' }
  const command = (command: string | null) => mapCommandApproval('ask', { ...params, command } as unknown as CodexProtocol.v2.CommandExecutionRequestApprovalParams).approval
  assert.deepEqual([command(null).unsaid, command(' ').unsaid, command('ls').unsaid], [true, true, undefined])
  const change = (...changes: unknown[]) => mapFileChangeApproval('ask', params as unknown as CodexProtocol.v2.FileChangeRequestApprovalParams, changes as never).approval
  const add = { path: '/w/a.ts', kind: { type: 'add' } }
  assert.deepEqual([change({ ...add, diff: '' }).unsaid, change({ ...add, diff: '' }, add).unsaid, change(null).unsaid], [undefined, true, true])
})

test('a command whose request leaves its folder out has the one its item said', () => {
  const asked: AgentEvent[] = []
  const router = new ApprovalRouter(event => asked.push(event))
  const responder = { reply: () => {}, fail: () => {} } as unknown as ServerRequestResponder
  const folder = (over: object, item = true): string | undefined => {
    router.handle({ id: asked.length, method: 'item/commandExecution/requestApproval', params: params({ command: 'pnpm test', ...over }) } as unknown as CodexProtocol.ServerRequest,
      responder, () => undefined, (_, id) => item && id === 'item-1' ? { command: 'pnpm test', cwd: '/w' } : undefined)
    const last = asked.at(-1)
    return last?.type === 'approval/requested' && last.approval.type === 'command' ? last.approval.cwd : undefined
  }
  assert.equal(folder({}), '/w')
  assert.equal(folder({ cwd: null }), '/w')
  assert.equal(folder({ cwd: '/w/web' }), '/w/web', 'the request goes first')
  // A step inside a command can have moved since, and neither says where to.
  assert.equal(folder({ approvalId: 'step-1' }), '')
  assert.equal(folder({}, false), '', 'neither says it')
})
