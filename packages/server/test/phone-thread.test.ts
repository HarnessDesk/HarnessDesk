import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AGENT_WORD_NOTICE, deskContextContent, wrapContext, leadMessageEnvelope, leadMessageKey, itemId, runtimeId, sessionId, turnId, approvalId, type AgentItem, type Approval, type ApprovalDecision, type LeadChatControl, type PhoneWorkTurn, type Session, type Turn } from '@harnessdesk/protocol'
import { JOB_NOTICE_KIND, JOB_NOTICE_SOURCE } from '../src/job-notices.js'
import { answeredQuestion, assessApproval, buildThread, threadProjection, type AnsweredQuestion } from '../src/phone-thread.js'
import { browserDeskResult } from '../src/browser-desk.js'
import { scrubAnswer, type AnswerLstat } from '../src/phone-redact.js'

const cwd = '/Users/jane/project'
const id = 'agent:chat'
const absent: AnswerLstat = () => { throw Object.assign(new Error('Missing'), { code: 'ENOENT' }) }
const thread = (items: AgentItem[], control?: LeadChatControl, showAnswerRoutes = true) => buildThread({
  id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items }] } as Session,
  running: false, project: 'project', pending: [], decided: [], ...(control ? { leadControl: control } : {}),
  ...(showAnswerRoutes ? { projectAnswer: text => scrubAnswer(text, [cwd, '/Users/jane'], absent) } : {}),
}, { home: '/Users/jane', seat: 'Agent' })
const run = (output: string): Extract<AgentItem, { type: 'command' }> => ({ id: itemId('run'), type: 'command', command: 'pnpm test', cwd, origin: 'agent', status: 'failed', actions: [], output, exitCode: 1 })
const change = (path: string, diff: string): AgentItem => ({ id: itemId(path), type: 'fileChange', status: 'completed', changes: [{ path, kind: { type: 'update' }, diff }] })
const work = (result: ReturnType<typeof thread>) => result.turns.find(t => t.type === 'work')!
const changes = (result: ReturnType<typeof thread>) => result.turns.find(t => t.type === 'changes')!

test('phone work steps show tool names as words and keep invocation data at the desk', () => {
  const tool = (name: string, source: Extract<AgentItem, { type: 'toolCall' }>['source'] = { kind: 'builtin' }): AgentItem => ({
    id: itemId(`call-${name}`), type: 'toolCall', tool: name, source, status: 'failed',
    args: { query: 'keep this query private' }, error: 'Failed with argument: keep this query private',
  })
  const result = thread([
    tool('list_files'), tool('mcp__harnessdesk__browser_open', { kind: 'mcp', server: 'harnessdesk' }),
    tool('mcp__harnessdesk__check_conflicts', { kind: 'mcp', server: 'harnessdesk' }),
    tool('do_thing', { kind: 'mcp', server: '/Users/jane/private' }),
    tool('Write /Users/jane/private.md'), tool('sk-proj-1234567890abcdefghijklmnopqrstuv'), // hd-secrets-ok: made up
  ])
  const steps = work(result).steps
  const labels = ['List files', 'harnessdesk · Browser open', 'harnessdesk · Check who is editing these files', 'Used a tool', 'Used a tool', 'Used a tool']
  assert.deepEqual(steps.map(step => step.title), labels)
  const browser = browserDeskResult('workspace/thread/read', result, ['read']) as typeof result
  assert.deepEqual(work(browser).steps.map(step => step.title), labels)
  assert.doesNotMatch(JSON.stringify(steps), /keep this query private|\/Users\/jane|private\.md|sk-proj-/)
  assert.ok(steps.every(step => step.failed))
})

test('what the agent’s program says about a turn stands on its own line on the phone', () => {
  const said = 'Model fallback: the request was declined and done again on another model.'
  const result = thread([run('done'), { id: itemId('word'), type: 'notice', kind: AGENT_WORD_NOTICE, text: said },
    { id: itemId('answer'), type: 'assistantMessage', text: 'Reviewed.' }])
  assert.deepEqual(result.turns.map(turn => turn.type === 'agent' ? turn.markdown : turn.type), ['work', said, 'Reviewed.'])
})

test('remote session usage counts fresh input (including cache writes) and output, apart from context', () => {
  for (const [inputTokens, cachedInputTokens, outputTokens, expected] of [
    [53_000_000, 52_000_000, 500_000, 1_500_000],
    [12_000, 0, 2_000, 14_000],
    [10_000, 12_000, 600, 600],
    [10_000, 10_000, 0, 0],
  ] as const) {
    const totals = { totalTokens: inputTokens + outputTokens, inputTokens, cachedInputTokens, outputTokens, cacheWriteTokens: 100, reasoningOutputTokens: 0 }
    const result = buildThread({
      id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true, turns: [],
        usage: { total: totals, last: totals, contextWindow: 100_000, contextUsed: 28_000 } } as Session,
      running: false, project: 'project', pending: [], decided: [],
    }, { home: '/Users/jane', seat: 'Agent' })
    assert.equal(result.usedTokens, expected)
    assert.deepEqual(result.context, { used: 28_000, size: 100_000 })
    const browser = browserDeskResult('workspace/thread/read', result, ['read']) as { usedTokens?: number }
    assert.equal(browser.usedTokens, expected)
  }
})

test('the person’s own words and the final answer in a phone thread can show an API route', () => {
  const text = 'Path: `/v2/headers`'
  const result = thread([
    { id: itemId('you'), type: 'userMessage', content: [{ type: 'text', text }] },
    { id: itemId('commentary'), type: 'assistantMessage', phase: 'commentary', text },
    { id: itemId('answer'), type: 'assistantMessage', phase: 'final', text },
  ])
  assert.deepEqual(result.turns.map(turn => turn.type === 'agent' ? turn.markdown : turn.type === 'you' ? turn.text : turn.type),
    [text, 'work', text])
})

test('a shared thread projection for Lead keeps legacy answer redaction', () => {
  const result = thread([{ id: itemId('answer'), type: 'assistantMessage', text: '`/v2/headers`' }], undefined, false)
  assert.equal(result.turns[0]?.type === 'agent' && result.turns[0].markdown, '`…`')
})

test('an empty title and preview fall back to the desktop first-ask rule without injected context', () => {
  const result = buildThread({
    id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), title: '', preview: '', cwd,
      status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
      turns: [{ id: turnId('turn'), status: 'completed', items: [{ id: itemId('you'), type: 'userMessage', content: [
        deskContextContent(wrapContext('Workspace', 'Private injected context')), { type: 'text', text: 'Fix the importer\nMore details' },
      ] }] }] },
    title: '', running: false, project: null, pending: [], decided: [],
  }, { home: '/Users/jane', seat: 'Agent' })
  assert.equal(result.title, 'Fix the importer')
})

test('phone user words drop desk context without a verified Lead source', () => {
  const result = thread([{ id: itemId('you'), type: 'userMessage', content: [deskContextContent(wrapContext('Workspace', 'Message for host: private injection')), { type: 'text', text: 'Fix the bug.' }] }])
  assert.deepEqual(result.turns[0], { type: 'you', id: result.turns[0]!.id, text: 'Fix the bug.', attachments: [] })
  assert.ok(!JSON.stringify(result).includes('<context'))
})

const jobContext = (title: string) => deskContextContent(wrapContext(JOB_NOTICE_SOURCE, [
  'HarnessDesk wrote this notice; the user did not. A background job you started has ended.',
  '',
  'job_4f2a9c: succeeded (plugin acme.jobs, kind wait)',
  'Title:',
  `| ${title}`,
  'Log, last lines:',
  '| Internal job output stays on the desk.',
  '',
  'For more, call job_status with a job id.',
  '',
  'Carry on with the work this was part of. If nothing is left to do, say so in a line.',
].join('\n')))

test('the phone shows what woke the agent before its work and reply', () => {
  const result = buildThread({
    id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd,
      status: { type: 'idle' }, createdAt: 1, updatedAt: 3000, itemsLoaded: true,
      turns: [
        { id: turnId('first'), status: 'completed', items: [{ id: itemId('first'), type: 'assistantMessage', text: 'I started the job.' }] },
        { id: turnId('woken'), status: 'completed', startedAt: 1000, completedAt: 3000, items: [
          { id: itemId('job-context'), type: 'userMessage', content: [jobContext('Wait a while')] },
          { id: itemId('reply'), type: 'assistantMessage', text: 'The job is done.' },
        ] },
      ] },
    running: false, project: 'project', pending: [], decided: [],
  }, { home: null, seat: 'Agent' })
  assert.deepEqual(result.turns.map(row => row.type), ['agent', 'agent', 'work', 'agent'])
  assert.deepEqual(result.turns[1], { type: 'agent', id: result.turns[1]!.id, notice: true, markdown: 'Background job ended: Wait a while, succeeded' })
  assert.equal(new Set(result.turns.map(row => row.id)).size, 4)
})

test('the phone shows the desk notice when nobody was woken', () => {
  const note = 'Background job “Wait a while” succeeded. The agent was not woken: waking the agent for job ends is off in Settings › Permissions.'
  const result = thread([
    { id: itemId('other-notice'), type: 'notice', kind: 'conversation:compacted', text: 'Context was compacted.' },
    { id: itemId('job-note'), type: 'notice', kind: JOB_NOTICE_KIND, text: note },
  ])
  assert.deepEqual(result.turns.map(({ id: _id, ...row }) => row), [{ type: 'agent', notice: true, markdown: note }])
})

test('phone job context and notes redact a path inside the job title', () => {
  const title = 'Archive /home/jane/private/report.zip'
  const result = thread([
    { id: itemId('job-context'), type: 'userMessage', content: [jobContext(title)] },
    { id: itemId('job-note'), type: 'notice', kind: JOB_NOTICE_KIND, text: `Background job “${title}” succeeded.` },
    { id: itemId('job-short-path'), type: 'userMessage', content: [jobContext('/tmp/i')] },
  ])
  assert.deepEqual(result.turns.map(({ id: _id, ...row }) => row), [
    { type: 'agent', notice: true, markdown: 'Background job ended: Archive …, succeeded' },
    { type: 'agent', notice: true, markdown: 'Background job “Archive …” succeeded.' },
    { type: 'agent', notice: true, markdown: 'Background job ended: …, succeeded' },
  ])
})

test('verified Lead words drop unrelated injections and retain attribution', () => {
  const envelope = leadMessageEnvelope('Jane Doe', 'Run the checks.')
  const result = thread([{ id: itemId('you'), type: 'userMessage', content: [deskContextContent(envelope + '\n' + wrapContext('Workspace', 'private injection'))] }], { id, holder: 'lead', sent: [leadMessageKey(id, envelope)] })
  assert.deepEqual(result.turns[0], { type: 'you', id: result.turns[0]!.id, text: 'Run the checks.', attachments: [], lead: { name: 'Jane Doe' } })
  assert.ok(!JSON.stringify(result).includes('<context'))
})

test('a Lead message reads as the Lead\'s on every transcript path, never as envelope text (#2090)', () => {
  const envelope = leadMessageEnvelope('Dex', 'Fix the stalled task.')
  const control: LeadChatControl = { id, holder: 'lead', sent: [leadMessageKey(id, envelope)] }
  const expected = { type: 'you', text: 'Fix the stalled task.', attachments: [], lead: { name: 'Dex' } }
  // A replay with no desk record that merged the agent's stop marker in front of it.
  const merged = thread([{ id: itemId('you'), type: 'userMessage', content: [{ type: 'text', text: '[Request interrupted by user]' }, { type: 'text', text: envelope }] }], control)
  assert.deepEqual({ ...merged.turns[0], id: undefined }, { ...expected, id: undefined })
  // A runtime whose history the adapter already peeled into the item's context.
  const peeled = thread([{ id: itemId('you'), type: 'userMessage', content: [], context: [{ label: 'Lead message from Dex', text: envelope.slice(envelope.indexOf('\n') + 1, envelope.lastIndexOf('\n')) }] }], control)
  assert.deepEqual({ ...peeled.turns[0], id: undefined }, { ...expected, id: undefined })
  assert.ok(!JSON.stringify([merged, peeled]).includes('<context'))
})

test('command output sends a scrubbed forty-line tail and keeps failure and exit code', () => {
  const result = thread([run(Array.from({ length: 45 }, (_, i) => `${i}: ${cwd}/src/a.ts sk-abcdefghijklmnop`).join('\n'))])
  const step = work(result).steps[0]!
  assert.equal(step.output.length, 40)
  assert.equal(step.output[0], '5: src/a.ts …')
  assert.equal(step.output.at(-1), '44: src/a.ts …')
  assert.equal(step.exitCode, 1)
  assert.equal(step.failed, true)
  assert.equal(threadProjection(result)?.truncated, true)
})

test('a wide table of command output can be projected within one thread refresh', () => {
  const padding = ' '.repeat(12_000)
  const output = Array.from({ length: 40 }, (_, index) => `  ${index}${padding}value\t `).join('\n')
  const started = performance.now()
  const result = thread([run(output)])
  const elapsed = performance.now() - started
  assert.ok(elapsed < 1_000, `Projecting the table took ${Math.round(elapsed)} ms`)
  assert.equal(work(result).steps[0]!.output.at(-1), '  39…')
  assert.equal(threadProjection(result)?.truncated, true)
})

test('thread refreshes reuse finished command tails and project revised output', () => {
  const finished = run('done')
  const first = work(thread([finished])).steps[0]!.output
  const next = work(thread([finished, run('more')])).steps[0]!.output
  assert.strictEqual(next, first)
  assert.deepEqual(work(thread([{ ...finished, output: 'recovered' }])).steps[0]!.output, ['recovered'])
})

test('a run step carries its whole command as an approval shows it, and none where it may hold a secret', () => {
  const ran = (command: string): AgentItem => ({ id: itemId(`run-${command.length}`), type: 'command', command, cwd, origin: 'agent', status: 'completed', actions: [], output: 'PHONE_TEAM_ONCE\n', exitCode: 0 })
  const steps = work(thread([ran(`node -e 'console.log("PHONE_TEAM_ONCE")'`), ran(`cat ${cwd}/notes.md /Users/jane/.zshrc`), ran('curl -H "Authorization: Bearer sk-abcdefghijklmnopqrstu" https://acme.dev')])).steps  // hd-secrets-ok: a lookalike the step must hide
  assert.equal(steps[0]!.title, 'node')
  assert.equal(steps[0]!.command, `node -e 'console.log("PHONE_TEAM_ONCE")'`)
  assert.equal(steps[1]!.command, 'cat ./notes.md ~/.zshrc')
  assert.equal(steps[2]!.command, undefined, JSON.stringify(steps[2]))
  const held = work(thread([ran('mysql -u root --password hunter2 app'), ran('API=abc123 node app.js'), ran('git push origin main')])).steps
  assert.deepEqual(held.map(one => one.command ?? null), [null, null, 'git push origin main'])
  assert.ok(!JSON.stringify(steps).includes('sk-abcdef'))
})

test('command output caps characters and UTF-8 bytes while keeping the tail', () => {
  const result = thread([run(Array.from({ length: 40 }, (_, i) => `${i} ${'界'.repeat(400)}`).join('\n'))])
  const output = work(result).steps[0]!.output
  assert.ok(output.length > 0)
  assert.ok(output.every(line => line.length <= 300))
  assert.ok(Buffer.byteLength(output.join('\n')) <= 8192)
  assert.match(output.at(-1)!, /^39 /)
  assert.equal(threadProjection(result)?.truncated, true)
  assert.equal(threadProjection(thread([run('done')]))?.truncated, false)
})

test('diff hunks carry old and new numbers and mark where a path or a token was', () => {
  const result = thread([change('src/a.ts', `--- a/src/a.ts\n+++ b/src/a.ts\n@@ -8,2 +10,2 @@ ${cwd}/src/a.ts\n same\n-old\n+${cwd}/src/a.ts sk-abcdefghijklmnop\n\\ No newline at end of file\n@@ -20,0 +21,1 @@\n+new`)])
  assert.deepEqual(changes(result).files[0], { path: 'src/a.ts', added: 2, removed: 1, hidden: true, hunks: [
    { header: '@@ -8,2 +10,2 @@ ‹hidden here›/src/a.ts', lines: [{ kind: 'context', number: 10, text: 'same' }, { kind: 'remove', number: 9, text: 'old' }, { kind: 'add', number: 11, text: '‹hidden here›/src/a.ts ‹hidden here›' }] },
    { header: '@@ -20,0 +21,1 @@', lines: [{ kind: 'add', number: 21, text: 'new' }] },
  ] })
  assert.equal(threadProjection(result)?.truncated, false)
})

test('diff line bounds apply across repeated file changes and across the turn without cutting totals', () => {
  const diff = (count: number) => `@@ -0,0 +1,${count} @@\n${Array.from({ length: count }, (_, i) => `+line ${i} ${'word '.repeat(90)}`).join('\n')}`
  const result = thread([change('one.ts', diff(250)), change('one.ts', diff(250)), ...['two.ts', 'three.ts', 'four.ts', 'five.ts'].map(path => change(path, diff(400)))])
  const files = changes(result).files
  assert.deepEqual(files.map(f => f.added), [500, 400, 400, 400, 400])
  assert.deepEqual(files.map(f => f.hunks.flatMap(h => h.lines).length), [400, 400, 400, 300, 0])
  assert.ok(files.every(f => f.hunks.every(h => h.lines.every(l => l.text.length <= 300))))
  assert.equal(threadProjection(result)?.truncated, true)
  assert.deepEqual(changes(thread([change('image.png', 'Binary files a/image.png and b/image.png differ'), change('missing.ts', '')])).files.map(f => f.hunks), [[], []])
})

test('phone output and diff lines preserve source indentation', () => {
  const result = thread([run('  nested output'), change('a.py', '@@ -1 +1 @@\n-    old()\n+    new()')])
  assert.equal(work(result).steps[0]!.output[0], '  nested output')
  assert.equal(changes(result).files[0]!.hunks[0]!.lines[1]!.text, '    new()')
})

test('new files expose numbered add lines including empty lines', () => {
  const result = thread([{ id: itemId('add'), type: 'fileChange', status: 'completed', changes: [{ path: 'new.py', kind: { type: 'add' }, diff: 'if ready:\n    run()\n\n' }] }])
  assert.deepEqual(changes(result).files[0], { path: 'new.py', added: 3, removed: 0, hunks: [{ header: '@@ -0,0 +1,3 @@', lines: [
    { kind: 'add', number: 1, text: 'if ready:' }, { kind: 'add', number: 2, text: '    run()' }, { kind: 'add', number: 3, text: '' },
  ] }] })
})

test('serialized phone threads stay bounded for relay transport and retain readable recent hunks', () => {
  const line = '界'.repeat(300)
  const diff = `@@ -0,0 +1,400 @@\n${Array.from({ length: 400 }, () => `+${line}`).join('\n')}`
  const initial = thread([])
  const result = buildThread({ id, running: false, project: 'project', pending: [], decided: [], session: {
    id: sessionId('chat'), runtime: runtimeId('agent'), cwd, itemsLoaded: true, status: { type: 'idle' }, createdAt: 1, updatedAt: 1,
    turns: Array.from({ length: 4 }, (_, i) => ({ id: turnId(`turn-${i}`), status: 'completed', items: Array.from({ length: 4 }, (_, j) => change(`${i}-${j}.ts`, diff)) })),
  } }, { home: null, seat: initial.agent.name })
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 512 * 1024)
  const recent = result.turns.find(t => t.type === 'changes' && t.files.some(f => f.path === '3-0.ts'))
  assert.ok(recent?.type === 'changes' && recent.files.some(f => f.hunks.some(h => h.lines.length > 0)))
  assert.equal(threadProjection(result)?.truncated, true)
})

test('diff totals count hunk content beginning with plus or minus pairs', () => {
  const result = thread([change('signs.txt', '--- a/signs.txt\n+++ b/signs.txt\n@@ -1 +1 @@\n---old\n+++new')])
  const file = changes(result).files[0]!
  assert.equal(file.added, 1)
  assert.equal(file.removed, 1)
  assert.deepEqual(file.hunks[0]!.lines.map(line => line.text), ['--old', '++new'])
})

test('the command tail byte bound includes JSON escaping', () => {
  const result = thread([run(Array.from({ length: 40 }, () => '"'.repeat(300)).join('\n'))])
  const output = work(result).steps[0]!.output
  assert.ok(Buffer.byteLength(JSON.stringify(output)) <= 8192)
  assert.ok(output.length > 0)
  assert.equal(threadProjection(result)?.truncated, true)
})

test('output and diff lines redact secret assignments and credentialed URLs', () => {
  const text = 'DATABASE_URL=postgres://u:pw@db:5432/x PASSWORD=hunter2 AWS_SECRET_ACCESS_KEY=placeholder123 Authorization: Bearer abc123'
  const result = thread([run(text), change('config.txt', `@@ -0,0 +1 @@\n+${text}`)])
  for (const [shown, mark] of [[work(result).steps[0]!.output[0]!, '…'], [changes(result).files[0]!.hunks[0]!.lines[0]!.text, '‹hidden here›']] as const) {
    assert.ok(!/u:pw|hunter2|placeholder123|abc123/.test(shown), shown)
    assert.ok(shown.includes(`PASSWORD=${mark}`), shown)
  }
})

test('output and diff lines preserve comments, regex literals and URLs, and hide where the project is', () => {
  const lines = ['// TODO fix', 's.replace(/\\d+/g, 1)', 'https://example.com/docs/page', `${cwd}/src/a.ts`]
  const expected = lines.slice(0, 3)
  const result = thread([run(lines.join('\n')), change('code.ts', `@@ -0,0 +1,4 @@\n${lines.map(line => `+${line}`).join('\n')}`)])
  assert.deepEqual(work(result).steps[0]!.output, [...expected, 'src/a.ts'])
  assert.deepEqual(changes(result).files[0]!.hunks[0]!.lines.map(line => line.text), [...expected, '‹hidden here›/src/a.ts'])
})

test('stripped blank context lines advance both numbers but final newlines terminate', () => {
  const result = thread([change('a.txt', '@@ -10,3 +20,3 @@\n first\n\n-old\n+new\n')])
  assert.deepEqual(changes(result).files[0]!.hunks[0]!.lines, [
    { kind: 'context', number: 20, text: 'first' }, { kind: 'context', number: 21, text: '' },
    { kind: 'remove', number: 12, text: 'old' }, { kind: 'add', number: 22, text: 'new' },
  ])
  const incomplete = thread([change('b.txt', '@@ -1,2 +1,2 @@\n first\n')])
  assert.equal(changes(incomplete).files[0]!.hunks[0]!.lines.length, 1)
})

test('CRLF diff headers and body lines are normalized to LF', () => {
  const result = thread([change('a.txt', '@@ -1 +1 @@\r\n-old\r\n+new\r\n')])
  const hunk = changes(result).files[0]!.hunks[0]!
  assert.equal(hunk.header, '@@ -1 +1 @@')
  assert.deepEqual(hunk.lines.map(line => line.text), ['old', 'new'])
})

test('raw deleted content becomes bounded numbered removals with complete totals', () => {
  const content = ['first', '', ...Array.from({ length: 400 }, (_, i) => `line ${i}`)].join('\r\n') + '\r\n'
  const result = thread([{ id: itemId('delete'), type: 'fileChange', status: 'completed', changes: [{ path: 'old.txt', kind: { type: 'delete' }, diff: content }] }])
  const file = changes(result).files[0]!
  assert.deepEqual([file.added, file.removed], [0, 402])
  assert.equal(file.hunks[0]!.header, '@@ -1,402 +0,0 @@')
  assert.equal(file.hunks[0]!.lines.length, 400)
  assert.deepEqual(file.hunks[0]!.lines.slice(0, 2), [{ kind: 'remove', number: 1, text: 'first' }, { kind: 'remove', number: 2, text: '' }])
  assert.equal(file.hunks[0]!.lines.at(-1)!.number, 400)
  assert.equal(threadProjection(result)?.truncated, true)
})

test('unified deletion diffs retain their own old-file line numbers', () => {
  const result = thread([{ id: itemId('delete'), type: 'fileChange', status: 'completed', changes: [{ path: 'old.txt', kind: { type: 'delete' }, diff: '@@ -8,2 +0,0 @@\n-old\n-gone\n' }] }])
  const file = changes(result).files[0]!
  assert.deepEqual([file.added, file.removed], [0, 2])
  assert.deepEqual(file.hunks[0]!.lines.map(line => line.number), [8, 9])
})

for (const kind of ['add', 'delete'] as const) test(`raw ${kind} content containing a diff example stays whole-file content`, () => {
  const content = 'Example:\n@@ -1 +1 @@\n-old\n+new\n'
  const result = thread([{ id: itemId(kind), type: 'fileChange', status: 'completed', changes: [{ path: 'guide.md', kind: { type: kind }, diff: content }] }])
  const file = changes(result).files[0]!
  assert.deepEqual([file.added, file.removed], kind === 'add' ? [4, 0] : [0, 4])
  assert.deepEqual(file.hunks[0]!.lines.map(line => line.text), ['Example:', '@@ -1 +1 @@', '-old', '+new'])
})

test('Git deletion patch metadata is not counted or shown as removed content', () => {
  const diff = 'diff --git a/old.txt b/old.txt\ndeleted file mode 100644\nindex abc123..000000\n--- a/old.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n'
  const result = thread([{ id: itemId('delete'), type: 'fileChange', status: 'completed', changes: [{ path: 'old.txt', kind: { type: 'delete' }, diff }] }])
  const file = changes(result).files[0]!
  assert.deepEqual([file.added, file.removed], [0, 1])
  assert.deepEqual(file.hunks[0]!.lines, [{ kind: 'remove', number: 1, text: 'old' }])
})


test('shell-wrapped command steps expose the script title used by the phone output header', () => {
  const result = thread([{ ...run('installed'), type: 'command', command: '/bin/zsh -lc "npm install left-pad"' } as AgentItem])
  const step = work(result).steps[0]!
  assert.equal(step.title, 'npm install left-pad')
  assert.equal(step.detail, undefined)
  assert.deepEqual(step.output, ['installed'])
})

test('phone approvals display the full unwrapped script, and judge the script they display', () => {
  const ask = (command: string) => assessApproval({ id: approvalId('shell'), sessionId: sessionId('chat'), requestedAt: 1, type: 'command',
    command, cwd, actions: [], options: [{ id: 'allow', label: 'Allow', intent: 'approve' }] }, cwd, { home: '/Users/jane', seat: 'Agent' })!
  const checks = ask("bash -lc 'pnpm test && pnpm build'")
  assert.equal(checks.turn.command, 'pnpm test && pnpm build')
  assert.equal(checks.readable, true)
  assert.equal(checks.turn.highRisk, false, 'two project checks, whatever wrapper carried them')
  // The wrapper earns nothing by itself: what it runs is still judged, and one that cannot be read is high risk.
  const push = ask("bash -lc 'pnpm test && git push'")
  assert.deepEqual([push.turn.command, push.turn.highRisk], ['pnpm test && git push', true])
  assert.equal(ask('bash -lc pnpm test').turn.highRisk, true)
  assert.equal(ask("bash -lc 'pnpm test' && git push").turn.highRisk, true)
})

test('a run of reasoning with nothing to read shows as one Thinking step, as the desk folds it', () => {
  const think = (name: string, summary: string[] = []): AgentItem => ({ id: itemId(name), type: 'reasoning', summary, content: [] })
  const result = thread([think('a'), think('b', ['', 'a later line']), run('ok'), think('c'), think('d', ['  ']), think('e', ['Checking the lockfile']), think('f')])
  assert.deepEqual(work(result).steps.map(step => step.title), ['Thinking', 'pnpm test', 'Thinking', 'Checking the lockfile', 'Thinking'])
})

test('separate work folds with the same replayed tool id have unique stable phone row ids', () => {
  const reply: AgentItem = { id: itemId('reply'), type: 'assistantMessage', text: 'Done.', phase: 'final' }
  const items = [run('first'), reply, run('second')]
  const first = thread(items).turns
  const second = thread(items).turns
  assert.deepEqual(first.map(row => row.type), ['work', 'agent', 'work'])
  assert.deepEqual(first.map(row => row.id), second.map(row => row.id))
  assert.equal(new Set(first.map(row => row.id)).size, first.length, 'each projected row needs its own id')
})

test('a carry-on marker reaches the phone as its own plain line, never folded into the work or naming an email', () => {
  const marker = (phase: 'switched' | 'left', account: string): AgentItem => ({
    id: itemId(`carry-${phase}`), type: 'carryOn', phase, cause: 'credits', mode: phase === 'left' ? 'handoff' : 'sameThread',
    from: { name: 'Codex', account, model: 'Sol' }, to: phase === 'left' ? { name: 'Claude Code', model: 'Opus' } : { name: 'Codex', account: 'personal', model: 'Sol' },
    ...(phase === 'left' ? { link: { runtime: runtimeId('claude'), sessionId: sessionId('next') } } : {}),
  })
  const result = thread([run('ok'), marker('switched', 'work'), run('ok'), marker('left', 'dev@example.com')])
  const lines = result.turns.filter(one => one.type === 'agent').map(one => (one as { markdown: string }).markdown)
  assert.deepEqual(lines, [
    'Switched from Codex · work to Codex · personal · Sol. Codex · work reached its usage limit.',
    'Continued in a new conversation with Claude Code · Opus. Codex reached its usage limit.',
  ])
  // The marker splits the work into two folds rather than hiding inside one.
  assert.deepEqual(result.turns.map(one => one.type), ['work', 'agent', 'work', 'agent'])
  assert.ok(!JSON.stringify(result).includes('example.com'))
})

test('a turn that went on in another chat reads as that one line on the phone, without the refusal', () => {
  const left: AgentItem = { id: itemId('left'), type: 'carryOn', phase: 'left', cause: 'credits', mode: 'handoff', from: { name: 'Codex' }, to: { name: 'Claude', model: 'default' }, link: { runtime: runtimeId('claude'), sessionId: sessionId('next') } }
  const read = (items: AgentItem[]) => buildThread({ id, running: false, project: null, pending: [], decided: [], session: {
    id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
    turns: [{ id: turnId('t'), status: 'failed', items, error: { code: 'credits', message: 'You\'ve hit your usage limit. Visit https://example.com/usage.' } }],
  } }, { home: null, seat: 'Agent' }).turns.map(row => (row as { markdown?: string }).markdown)
  assert.deepEqual(read([left]), ['Continued in a new conversation with Claude. Codex reached its usage limit.'])
  assert.match(read([])[0] ?? '', /Something went wrong/)
})

test('projected identities survive appended turns and the forty-turn window with arbitrary source ids', () => {
  const source = (i: number) => ({ id: turnId(i < 2 ? 'same#2' : `t${i}`), status: 'completed' as const,
    items: [{ id: itemId(i % 2 ? 'e\u0301' : '\ud800'), type: 'assistantMessage' as const, text: `reply ${i}` }] })
  const read = (count: number) => buildThread({ id, running: false, project: null, pending: [], decided: [], session: {
    id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
    turns: Array.from({ length: count }, (_, i) => source(i)),
  } }, { home: null, seat: 'Agent' })
  const before = read(40), after = read(41)
  assert.equal(new Set(before.turns.map(row => row.id)).size, 40)
  assert.deepEqual(before.turns.slice(1).map(row => row.id), after.turns.slice(0, -1).map(row => row.id))
  assert.equal(threadProjection(after)?.omittedSourceTurns, 1)
})

test('long source identities stay opaque and bounded without dropping the row', () => {
  const result = buildThread({ id, running: false, project: null, pending: [], decided: [], session: {
    id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
    turns: [{ id: turnId('a'.repeat(300_000)), status: 'completed', items: [{ id: itemId('x'), type: 'assistantMessage', text: 'hello' }] }],
  } }, { home: null, seat: 'Agent' })
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 512 * 1024)
  assert.equal(result.turns.length, 1)
  assert.equal(result.turns[0]!.id.length, 47)
  assert.equal(threadProjection(result)?.truncated, false)
})

test('identity encoding distinguishes Unicode code units and work folds keep identity as they grow', () => {
  const mk = (source: string, items: AgentItem[]) => buildThread({ id, running: false, project: null, pending: [], decided: [], session: {
    id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
    turns: [{ id: turnId(source), status: 'completed', items }],
  } }, { home: null, seat: 'Agent' })
  const ids = ['é', 'e\u0301', '\ud800', '\ud801', 'same#2'].map(source => mk(source, [run('first')]).turns[0]!.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(ids.every(one => /^[\x20-\x7e]+$/.test(one)))
  const before = mk('same#2', [run('first')])
  const after = mk('same#2', [run('first'), run('second')])
  assert.equal(before.turns[0]!.id, after.turns[0]!.id)
})

test('phone row IDs do not reveal private source turn or approval IDs when decoded', () => {
  const privateTurn = '/private/example/project/sk-fixture123456789'
  const privateApproval = '/private/example/approval/sk-fixture987654321'
  const result = buildThread({ id, running: false, project: null, decided: [], pending: [{
    id: approvalId(privateApproval), sessionId: sessionId('chat'), requestedAt: 1, type: 'command', command: 'ls', cwd,
    actions: [], options: [],
  }], session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
    turns: [{ id: turnId(privateTurn), status: 'completed', items: [{ id: itemId('visible'), type: 'assistantMessage', text: 'Done' }] }],
  } }, { home: null, seat: 'Agent' })
  assert.equal(result.turns.length, 2)
  for (const row of result.turns) {
    const decoded = Buffer.from(row.id.split(':').at(-1)!, 'base64url').toString('utf16le')
    for (const secret of [privateTurn, privateApproval]) {
      assert.equal(row.id.includes(secret), false)
      assert.equal(decoded.includes(secret), false, 'the identifier must not expose its source when decoded')
    }
  }
})

test('a standalone plan keeps its row identity when a message is appended', () => {
  const read = (items: AgentItem[]) => buildThread({ id, running: false, project: null, pending: [], decided: [], session: {
    id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', items, plan: [{ step: 'Check the result', status: 'pending' }] }],
  } }, { home: null, seat: 'Agent' })
  const reply = (name: string): AgentItem => ({ id: itemId(name), type: 'assistantMessage', text: name })
  const before = read([reply('first')]), after = read([reply('first'), reply('second')])
  const plan = (value: ReturnType<typeof read>) => value.turns.find(one => one.type === 'work')!
  assert.equal(plan(before).id, plan(after).id)
  const merged = read([reply('first'), run('ok')])
  assert.notEqual(plan(before).id, plan(merged).id, 'a real work fold takes over the plan')
})

test('a stopped turn reaches the phone with the desk\'s Stopped line after its cut-off answer', () => {
  const stoppedThread = (turn: { status: 'interrupted' | 'failed' | 'completed'; error?: { code: 'interrupted' | 'network'; message: string } }) => buildThread({
    id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
      turns: [{ id: turnId('turn'), items: [{ id: itemId('answer'), type: 'assistantMessage', text: 'Rivers carve valleys and ri' }], ...turn }] } as Session,
    running: false, project: 'project', pending: [], decided: [],
  }, { home: '/Users/jane', seat: 'Agent' })
  const lines = (result: ReturnType<typeof buildThread>) => result.turns.flatMap(t => t.type === 'agent' ? [t.markdown] : [])
  assert.deepEqual(lines(stoppedThread({ status: 'interrupted' })), ['Rivers carve valleys and ri', 'Stopped. Send a message to continue.'])
  assert.deepEqual(lines(stoppedThread({ status: 'failed', error: { code: 'interrupted', message: 'Stopped when the app quit.' } })).at(-1), 'Stopped when the app quit.')
  assert.deepEqual(lines(stoppedThread({ status: 'completed' })), ['Rivers carve valleys and ri'])
  assert.deepEqual(lines(stoppedThread({ status: 'failed', error: { code: 'network', message: 'Offline.' } })), ['Rivers carve valleys and ri', 'Something went wrong: Offline.'])
  const blocked = lines(stoppedThread({ status: 'failed', error: { code: 'network', message: 'Every provider serving this model trains on request data. {"service":"session","status":400}' } }))
  assert.match(blocked.at(-1)!, /privacy settings block it/)
  assert.doesNotMatch(blocked.at(-1)!, /service|400/)
})

test('a stopped turn\'s fold says it stopped, never "Worked" twice (blind test round 17, P7)', () => {
  const searching: AgentItem = { id: itemId('search'), type: 'command', command: 'rg --files src', cwd, origin: 'agent', status: 'inProgress', actions: [] }
  const ran: AgentItem = { id: itemId('ran'), type: 'command', command: 'pnpm test', cwd, origin: 'agent', status: 'completed', actions: [], output: 'ok', exitCode: 0 }
  const fold = (status: 'interrupted' | 'completed', items: AgentItem[]) => buildThread({
    id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
      turns: [{ id: turnId('turn'), status, items }] } as Session,
    running: false, project: 'project', pending: [], decided: [],
  }, { home: null, seat: 'Agent' }).turns.find(t => t.type === 'work') as { summary: string }
  assert.equal(fold('interrupted', [searching]).summary, 'Stopped, nothing was written')
  assert.equal(fold('interrupted', [ran, { ...searching, id: itemId('later') }]).summary, 'Ran 1 command, then stopped')
  assert.equal(fold('completed', [ran]).summary, 'Ran 1 command', 'a finished turn is unchanged')
  // An edit that landed before the agent spoke is in an earlier fold; the last fold must not deny it (round 24).
  const said: AgentItem = { id: itemId('said'), type: 'assistantMessage', text: 'Now the tests.' }
  const folds = buildThread({
    id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
      turns: [{ id: turnId('turn'), status: 'interrupted', items: [change('a.txt', '-old\n+new\n'), said, searching] }] } as Session,
    running: false, project: 'project', pending: [], decided: [],
  }, { home: null, seat: 'Agent' }).turns
  assert.equal((folds.filter(t => t.type === 'work').at(-1) as { summary: string }).summary, 'Stopped')
  assert.ok(folds.some(t => t.type === 'changes'), 'the change card still stands for what landed')
})

test('a write a stop cut off never reads as changed: no card, no "Edited" step (blind test round 24)', () => {
  const landed = change('first.txt', '-old\n+new\n')
  const cut: AgentItem = { id: itemId('second'), type: 'fileChange', status: 'inProgress', changes: [{ path: 'second.txt', kind: { type: 'add' }, diff: 'y\n' }] }
  const turns = (items: AgentItem[]) => buildThread({
    id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
      turns: [{ id: turnId('turn'), status: 'interrupted', items }] } as Session,
    running: false, project: 'project', pending: [], decided: [],
  }, { home: null, seat: 'Agent' }).turns
  const only = turns([cut])
  assert.equal(only.find(t => t.type === 'changes'), undefined)
  const work = only.find(t => t.type === 'work') as Extract<typeof only[number], { type: 'work' }>
  assert.equal(work.summary, 'Stopped, nothing was written')
  assert.equal(work.steps[0]!.title, 'Stopped before editing second.txt')
  assert.equal(work.steps[0]!.added, undefined)
  const both = turns([landed, cut])
  const card = both.find(t => t.type === 'changes') as Extract<typeof both[number], { type: 'changes' }>
  assert.deepEqual(card.files.map(file => file.path), ['first.txt'], 'an edit that landed before the stop still counts')
})

test('a write the person declined never reads as made: its step says so, without counts, and no card', () => {
  const refused = (name: string, kind: 'add' | 'update'): AgentItem => ({ id: itemId(name), type: 'fileChange', status: 'declined', changes: [{ path: name, kind: { type: kind }, diff: '@@ -1 +1 @@\n-old\n+new\n' }] })
  const turns = thread([refused('prices.ts', 'update'), refused('tax.ts', 'add')]).turns
  assert.equal(turns.find(t => t.type === 'changes'), undefined)
  const work = turns.find(t => t.type === 'work') as Extract<typeof turns[number], { type: 'work' }>
  assert.deepEqual(work.steps.map(s => [s.title, s.added, s.removed, s.failed]), [['Declined to edit prices.ts', undefined, undefined, false], ['Declined to create tax.ts', undefined, undefined, false]])
  assert.doesNotMatch(work.summary, /file/i, 'neither made nor still wanted')
  const both = thread([change('first.txt', '@@ -1 +1 @@\n-old\n+new\n'), refused('prices.ts', 'update')]).turns
  const card = both.find(t => t.type === 'changes') as Extract<typeof both[number], { type: 'changes' }>
  assert.deepEqual(card.files.map(file => file.path), ['first.txt'])
})

test('a command the desk going cut before it finished never reads as run (#2701)', () => {
  const waited: AgentItem = { id: itemId('waited'), type: 'command', command: 'pnpm test', cwd, origin: 'agent', status: 'inProgress', actions: [] }
  const ran: AgentItem = { id: itemId('ran'), type: 'command', command: 'pnpm lint', cwd, origin: 'agent', status: 'completed', actions: [], output: 'ok', exitCode: 0 }
  const read = (turn: Partial<Turn>, items: AgentItem[]) => buildThread({
    id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
      turns: [{ id: turnId('turn'), status: 'interrupted', items, ...turn }] } as Session,
    running: false, project: 'project', pending: [], decided: [],
  }, { home: null, seat: 'Agent' }).turns.find(t => t.type === 'work') as Extract<PhoneWorkTurn, { type: 'work' }>
  const quit = { status: 'failed' as const, error: { code: 'interrupted', message: 'Stopped when HarnessDesk quit. Send a message to continue.' } }
  // Cut at the quit: the host marks the waiting command failed and names it.
  const cut = read({ ...quit, interruptedItems: [itemId('waited')] }, [ran, { ...waited, status: 'failed' }])
  assert.deepEqual(cut.steps.map(one => [one.title, one.command ?? null, one.failed]), [
    ['pnpm lint', 'pnpm lint', false],
    ['Stopped before pnpm test finished', null, false],
  ])
  assert.equal(cut.summary, 'Ran 1 command, then stopped', 'the cut command is not counted as run, or as failed')
  // Still waiting for its approval when the app quit: it never started.
  const unstarted = read({ ...quit, interruptedItems: [itemId('waited')], unstartedItems: [itemId('waited')] }, [{ ...waited, status: 'failed' }])
  assert.deepEqual(unstarted.steps.map(one => [one.title, one.detail]), [['Not run · HarnessDesk quit', 'pnpm test']])
  // Left in flight by a crash, which a later read cuts.
  const crashed = read(quit, [{ ...waited }])
  assert.equal(crashed.steps[0]!.title, 'Stopped before pnpm test finished')
  assert.equal(crashed.summary, 'Stopped, nothing was written')
  // A command that ran to its end before the stop keeps its line.
  assert.equal(read({}, [ran]).steps[0]!.title, 'pnpm lint')
})

test('a stop with no recorded end is not timed to the moment it is read, and a cut turn says why it stopped once (#2701)', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const read = (turn: Partial<Turn>) => buildThread({
    id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
      turns: [{ id: turnId('turn'), status: 'interrupted', startedAt: 900_000, items: [{ id: itemId('c'), type: 'command', command: 'pnpm test', cwd, origin: 'agent', status: 'inProgress', actions: [] }], ...turn }] } as Session,
    running: false, project: 'project', pending: [], decided: [],
  }, { home: null, seat: 'Agent' }).turns
  const before = read({})
  t.mock.timers.tick(120_000)
  assert.deepEqual(read({}), before)
  const words = 'Stopped when HarnessDesk quit. Send a message to continue.'
  const cut = read({ status: 'failed', error: { code: 'interrupted', message: words }, completedAt: 930_000, durationMs: 30_000 })
  assert.deepEqual(cut.flatMap(row => row.type === 'agent' ? [row.markdown] : []), [words])
  assert.deepEqual(cut.flatMap(row => row.type === 'work' ? [row.seconds] : []), [30])
})

test('a write with a completion time landed, even when its runtime left it marked in flight, so a stop never says nothing was written', () => {
  const landed: AgentItem = { id: itemId('w'), type: 'fileChange', status: 'inProgress', completedAt: 2, changes: [{ path: 'w.txt', kind: { type: 'add' }, diff: 'y\n' }] }
  const turns = buildThread({
    id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
      turns: [{ id: turnId('turn'), status: 'interrupted', items: [landed] }] } as Session,
    running: false, project: 'project', pending: [], decided: [],
  }, { home: null, seat: 'Agent' }).turns
  const card = turns.find(t => t.type === 'changes') as Extract<typeof turns[number], { type: 'changes' }>
  assert.deepEqual(card.files.map(file => file.path), ['w.txt'])
  const work = turns.find(t => t.type === 'work') as Extract<typeof turns[number], { type: 'work' }>
  assert.equal(work.steps[0]!.title, 'Edited w.txt')
  assert.notEqual(work.summary, 'Stopped, nothing was written')
})

test('only the phone thread\'s latest stopped turn says how to carry on', () => {
  const stoppedTurn = (name: string) => ({ id: turnId(name), status: 'interrupted' as const, items: [{ id: itemId(`${name}-answer`), type: 'assistantMessage' as const, text: `${name} was cut` }] })
  const result = buildThread({
    id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
      turns: [stoppedTurn('first'), stoppedTurn('second')] } as Session,
    running: false, project: 'project', pending: [], decided: [],
  }, { home: '/Users/jane', seat: 'Agent' })
  assert.deepEqual(result.turns.flatMap(t => t.type === 'agent' ? [t.markdown] : []), ['first was cut', 'Stopped.', 'second was cut', 'Stopped. Send a message to continue.'])
})

test('a write still waiting on its approval reads as a proposal, and turns into an edit only once it lands (blind test P6)', () => {
  const proposed: AgentItem = { id: itemId('hi'), type: 'fileChange', status: 'inProgress', changes: [{ path: `${cwd}/hi.txt`, kind: { type: 'add' }, diff: 'hi\n' }] }
  const asking = { id: approvalId('ask'), type: 'fileChange', sessionId: sessionId('chat'), turnId: turnId('turn'), itemId: itemId('hi'), requestedAt: 1, changes: [{ path: `${cwd}/hi.txt`, kind: { type: 'add' }, diff: 'hi\n' }], options: [] } as never
  const at = (item: AgentItem, status: 'inProgress' | 'completed', pending: never[]) => buildThread({
    id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
      turns: [{ id: turnId('turn'), status, items: [item] }] } as Session,
    running: status === 'inProgress', project: 'project', pending, decided: [],
  }, { home: '/Users/jane', seat: 'Agent' })
  const waiting = at(proposed, 'inProgress', [asking])
  const step = waiting.turns.find(t => t.type === 'work')!.type === 'work' ? (waiting.turns.find(t => t.type === 'work') as Extract<typeof waiting.turns[number], { type: 'work' }>).steps[0]! : null
  assert.equal(step?.title, 'Wants to create hi.txt')
  assert.equal(step?.added, undefined)
  assert.equal((waiting.turns.find(t => t.type === 'work') as Extract<typeof waiting.turns[number], { type: 'work' }>).summary, 'Wants to change 1 file')
  assert.equal(waiting.turns.find(t => t.type === 'changes'), undefined, 'no "1 file changed" card before the change is applied')
  const landed = at({ ...proposed, status: 'completed' }, 'completed', [])
  assert.equal((landed.turns.find(t => t.type === 'work') as Extract<typeof landed.turns[number], { type: 'work' }>).steps[0]!.title, 'Edited hi.txt')
  assert.ok(landed.turns.find(t => t.type === 'changes'))
  // Asked before naming a file: a plain proposal, never "Wants to edit 0 files".
  const blank = at({ ...proposed, changes: [] }, 'inProgress', [asking])
  const work = blank.turns.find(t => t.type === 'work') as Extract<typeof blank.turns[number], { type: 'work' }>
  assert.equal(work.steps[0]!.title, 'Wants to make changes')
  assert.equal(work.summary, 'Wants to make changes')
})

test('a command waiting on its approval is not a step that ran, and a declined one never reads as run or failed', () => {
  const waiting: AgentItem = { id: itemId('wait'), type: 'command', command: 'cat notes.md', cwd, origin: 'agent', status: 'inProgress', actions: [] }
  const ran: AgentItem = { id: itemId('ran'), type: 'command', command: 'git status', cwd, origin: 'agent', status: 'completed', actions: [], exitCode: 0 }
  const declined: AgentItem = { id: itemId('no'), type: 'command', command: 'rm -rf build', cwd, origin: 'agent', status: 'declined', actions: [] }
  const result = buildThread({ id, running: true, project: null, decided: [], pending: [{
    id: approvalId('ap-wait'), itemId: itemId('wait'), sessionId: sessionId('chat'), requestedAt: 1, type: 'command', command: 'cat notes.md', cwd,
    actions: [], options: [{ id: 'yes', label: 'Allow', intent: 'approve' }, { id: 'stop', label: 'Cancel turn', intent: 'cancel' }],
  }], session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'inProgress', items: [ran, declined, waiting] }],
  } }, { home: '/Users/jane', seat: 'Agent' })
  const steps = (result.turns.find(t => t.type === 'work') as Extract<typeof result.turns[number], { type: 'work' }>).steps
  assert.deepEqual(steps.map(s => [s.title, s.failed]), [['git status', false], ['Declined to run rm', false]])
  const ask = result.turns.find(t => t.type === 'approval') as Extract<typeof result.turns[number], { type: 'approval' }>
  assert.equal(ask.state, 'pending')
  // The desk's only refusal here ends the turn, and the phone's button says so.
  assert.equal(ask.denyLabel, 'Cancel turn')
  assert.equal(result.status, 'asksYou')
  // Once it is answered and running, it is a step again.
  const answered = buildThread({ id, running: true, project: null, decided: [], pending: [], session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd,
    status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true, turns: [{ id: turnId('turn'), status: 'inProgress', items: [waiting] }] } }, { home: '/Users/jane', seat: 'Agent' })
  assert.deepEqual((answered.turns[0] as Extract<typeof answered.turns[number], { type: 'work' }>).steps.map(s => s.title), ['cat notes.md'])
})

test('the phone never offers a lasting grant, whatever the desk’s card offers beside the session choice', () => {
  const base = { sessionId: sessionId('chat'), requestedAt: 1, type: 'command' as const, cwd, actions: [] }
  const allowOnce = { id: 'yes', label: 'Allow', intent: 'approve' as const }
  const session = { id: 'session', label: 'Allow for this session', intent: 'approveAlways' as const, grant: 'session-tool' as const }
  const always = { id: 'rule', label: 'Always allow commands like this', intent: 'approveAlways' as const, grant: 'permanent' as const }
  const deny = { id: 'no', label: 'Deny', intent: 'deny' as const }
  const context = { home: '/Users/jane', seat: 'Agent' }
  const low = assessApproval({ ...base, id: approvalId('a'), command: 'pnpm test', options: [allowOnce, session, always, deny] }, cwd, context)!
  assert.ok(low.turn.type === 'approval')
  assert.equal(low.turn.sessionGrant, 'Allow for this session')
  assert.equal('alwaysGrant' in low.turn, false)
  assert.deepEqual(Object.keys(low.options).sort(), ['deny', 'once', 'session'], 'the lasting option is not even a candidate')
  assert.equal(low.turn.denyLabel, undefined, 'a plain deny keeps the phone’s own word')
})

test('a stdin approval keeps its running command’s step: the command has already run', () => {
  const running: AgentItem = { id: itemId('run'), type: 'command', command: 'python3 repl.py', cwd, origin: 'agent', status: 'inProgress', actions: [] }
  const result = buildThread({ id, running: true, project: null, decided: [], pending: [{
    id: approvalId('ap-in'), itemId: itemId('run'), sessionId: sessionId('chat'), requestedAt: 1, type: 'command', kind: 'stdin', command: 'python3 repl.py',
    input: 'print(1)', cwd, actions: [], options: [{ id: 'yes', label: 'Allow', intent: 'approve' }, { id: 'no', label: 'Deny', intent: 'deny' }],
  }], session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'inProgress', items: [running] }],
  } }, { home: '/Users/jane', seat: 'Agent' })
  const work = result.turns.find(t => t.type === 'work') as Extract<typeof result.turns[number], { type: 'work' }>
  assert.deepEqual(work.steps.map(s => s.title), ['python3 repl.py'])
})

test('a phone stdin approval names the program after env assignments and hides the input', () => {
  const assessment = assessApproval({
    id: approvalId('stdin-env'), sessionId: sessionId('chat'), requestedAt: 1, type: 'command', kind: 'stdin',
    command: '/usr/bin/env NAME=value OTHER="two words" /usr/bin/xcrun simctl io booted recordVideo',
    input: '\x03', cwd, actions: [], options: [],
  }, cwd, { home: '/Users/jane', seat: 'Agent' })!
  assert.equal(assessment.turn.command, 'xcrun simctl io (what is typed is hidden)')
  assert.equal(assessment.readable, false)
})

test('a write approval shows which files and their first lines before Allow (blind test round 10)', () => {
  const context = { home: '/Users/jane', seat: 'Agent' }
  const body = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'
  const added = assessApproval({
    id: approvalId('write'), type: 'fileChange', sessionId: sessionId('chat'), requestedAt: 1, options: [],
    changes: [
      { path: `${cwd}/hello`, kind: { type: 'add' }, diff: 'hi\n' },
      { path: `${cwd}/src/long.txt`, kind: { type: 'add' }, diff: body },
      { path: `${cwd}/src/app.ts`, kind: { type: 'update' }, diff: '@@ -1,2 +1,2 @@\n-const a = 1\n+const a = 2\n const b = 3\n' },
      { path: `${cwd}/README.md`, kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new\n' },
    ],
  } as never, cwd, context)!
  assert.ok(added.turn.type === 'approval')
  const files = added.turn.files!
  // Paths inside the project, whole counts, at most three files and eight lines a file.
  assert.deepEqual(files.map(file => [file.path, file.added, file.removed]), [['hello', 1, 0], ['src/long.txt', 12, 0], ['src/app.ts', 1, 1]])
  assert.deepEqual(files[0]!.hunks.flatMap(hunk => hunk.lines.map(line => [line.kind, line.text])), [['add', 'hi']])
  assert.equal(files[1]!.hunks.flatMap(hunk => hunk.lines).length, 8)
  assert.deepEqual(files[2]!.hunks.flatMap(hunk => hunk.lines.map(line => line.kind)), ['remove', 'add', 'context'])
  // A command approval carries no files.
  const command = assessApproval({ id: approvalId('run'), type: 'command', sessionId: sessionId('chat'), requestedAt: 1, command: 'pwd; ls -l hello', cwd, actions: [], options: [] }, cwd, context)!
  assert.ok(command.turn.type === 'approval')
  assert.equal(command.turn.files, undefined)
  assert.equal(command.turn.command, 'pwd; ls -l hello')
})

test('an answered ask follows the turn it was asked in, in time order, and a waiting ask stays last', () => {
  const ask = (name: string, requestedAt: number, decidedAt: number) => ({ type: 'approval', id: name, title: `Run ${name}`, who: 'Agent', command: name,
    why: '', highRisk: false, state: 'allowed', requestedAt, decidedAt } as const)
  const said = (name: string, text: string): AgentItem => ({ id: itemId(name), type: 'assistantMessage', text })
  const result = buildThread({ id, running: true, project: null,
    // Out of order on purpose: the desk remembers decisions in the order they were made, not asked.
    decided: [{ turn: ask('second', 25, 26), turnId: 'two' }, { turn: ask('first', 12, 14), turnId: 'one' }, { turn: ask('by-time', 22, 23) }],
    pending: [{ id: approvalId('waiting'), sessionId: sessionId('chat'), requestedAt: 40, type: 'command', command: 'ls', cwd, actions: [], options: [] }],
    session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
      turns: [
        { id: turnId('one'), status: 'completed', startedAt: 10, items: [said('a', 'First answer')] },
        { id: turnId('two'), status: 'completed', startedAt: 20, items: [said('b', 'Second answer')] },
      ] } as Session,
  }, { home: null, seat: 'Agent' })
  const order = result.turns.map(row => row.type === 'approval' ? row.command : row.type === 'agent' ? row.markdown : row.type)
  assert.deepEqual(order, ['First answer', 'first', 'Second answer', 'by-time', 'second', 'ls'])
  const first = result.turns.find(row => row.type === 'approval' && row.command === 'first')
  assert.deepEqual(first?.type === 'approval' ? [first.requestedAt, first.decidedAt] : [], [12, 14])
  const waiting = result.turns.at(-1)
  assert.equal(waiting?.type === 'approval' ? waiting.requestedAt : undefined, 40)
})

const answeredAsk = (name: string, requestedAt: number, decidedAt: number, over: { turnId?: string; itemId?: string } = {}) => ({ turnId: 'turn', ...over,
  turn: { type: 'approval', id: name, title: 'Make this change?', who: 'Agent', command: name, why: '', highRisk: false, state: 'denied', requestedAt, decidedAt } as const })
const askedThread = (items: AgentItem[], decided: ReturnType<typeof answeredAsk>[], turn: Partial<Turn> = {}, over: Partial<Parameters<typeof buildThread>[0]> = {}) => buildThread({
  id, running: false, project: null, pending: [], decided,
  session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
    turns: [{ id: turnId('turn'), status: 'completed', startedAt: 1_000, completedAt: 101_000, items, ...turn }] } as Session,
  ...over,
}, { home: null, seat: 'Agent' })
const rowsOf = (result: ReturnType<typeof buildThread>) => result.turns.map(row => row.type === 'approval' ? row.command : row.type === 'agent' ? row.markdown : row.type === 'you' ? row.text : row.type)
const wrote = (name: string, startedAt?: number, over: Partial<Extract<AgentItem, { type: 'assistantMessage' }>> = {}): AgentItem => ({ id: itemId(name), type: 'assistantMessage', text: name, ...(startedAt !== undefined ? { startedAt } : {}), ...over })
const told = (name: string, startedAt?: number): AgentItem => ({ id: itemId(name), type: 'userMessage', content: [{ type: 'text', text: name }], ...(startedAt !== undefined ? { startedAt } : {}) })
const used = (name: string, startedAt?: number, over: Partial<Extract<AgentItem, { type: 'toolCall' }>> = {}): AgentItem => ({ id: itemId(name), type: 'toolCall', tool: 'edit', source: { kind: 'builtin' }, args: {}, status: 'completed', ...(startedAt !== undefined ? { startedAt } : {}), ...over })

test('an answered ask stands where it was asked, before the words that came after it', () => {
  const items = [
    told('Add a comment', 1_000), used('look', 2_000, { completedAt: 5_000 }), wrote('I will edit the file', 6_000),
    used('edit', 10_000, { completedAt: 57_000, status: 'declined' }), told('I declined that'), used('again', 60_000, { completedAt: 62_000 }), wrote('The final answer', 70_000),
  ]
  assert.deepEqual(rowsOf(askedThread(items, [answeredAsk('declined', 11_000, 56_000)])),
    ['Add a comment', 'work', 'I will edit the file', 'work', 'declined', 'I declined that', 'work', 'The final answer'])
  // Two asks in one stretch of work keep the order they were asked in; one asked while an answer was written follows the whole answer.
  assert.deepEqual(rowsOf(askedThread(items, [answeredAsk('later', 71_000, 72_000), answeredAsk('second', 12_000, 13_000), answeredAsk('first', 11_000, 14_000)])),
    ['Add a comment', 'work', 'I will edit the file', 'work', 'first', 'second', 'I declined that', 'work', 'The final answer', 'later'])
  // Asked before the agent did anything that is timed: after the person's own words, never above them.
  assert.deepEqual(rowsOf(askedThread([told('Add a comment'), used('edit', 10_000, { completedAt: 20_000 }), wrote('Done', 30_000)], [answeredAsk('early', 9_000, 9_500)])),
    ['Add a comment', 'early', 'work', 'Done'])
  // The step it is about counts as before it, even where the agent only named that step once it was answered.
  assert.deepEqual(rowsOf(askedThread([told('Add a comment'), used('edit', 10_000, { completedAt: 20_000 }), wrote('Done', 30_000)], [answeredAsk('early', 9_000, 9_500, { itemId: 'edit' })])),
    ['Add a comment', 'work', 'early', 'Done'])
})

test('what closes a turn stays last, below an ask the person answered in it', () => {
  const edit: AgentItem = { ...change('src/app.ts', '@@ -1 +1 @@\n-a\n+b'), startedAt: 2_000, completedAt: 3_000 }
  assert.deepEqual(rowsOf(askedThread([told('Go', 1_000), edit, used('push', 10_000)], [answeredAsk('declined', 11_000, 20_000)], { status: 'interrupted' })).slice(0, 4),
    ['Go', 'work', 'declined', 'changes'])
  // The one answer of a turn that shows no step still has its time above it.
  assert.deepEqual(rowsOf(askedThread([told('Go', 1_000), wrote('Done', 30_000)], [answeredAsk('allowed', 11_000, 20_000)])), ['Go', 'work', 'allowed', 'Done'])
  assert.deepEqual(rowsOf(askedThread([told('Go', 1_000), wrote('Done', 30_000)], [answeredAsk('allowed', 31_000, 40_000)])), ['Go', 'work', 'Done', 'allowed'])
})

test('a turn kept without times shows its answered asks after it, and no row changes its id for an ask', () => {
  const untimed = [told('Go'), used('look'), wrote('First'), used('edit'), wrote('Last')]
  assert.deepEqual(rowsOf(askedThread(untimed, [answeredAsk('allowed', 11_000, 20_000, { itemId: 'look' })])), ['Go', 'work', 'First', 'work', 'Last', 'allowed'])
  const items = [told('Go', 1_000), used('look', 2_000), wrote('First', 5_000), used('edit', 10_000), wrote('Last', 50_000)]
  const plain = askedThread(items, []), asked = askedThread(items, [answeredAsk('allowed', 11_000, 20_000)])
  assert.deepEqual(asked.turns.filter(row => row.type !== 'approval').map(row => row.id), plain.turns.map(row => row.id))
  assert.equal(asked.turns.find(row => row.type === 'approval')?.id, askedThread(untimed, [answeredAsk('allowed', 11_000, 20_000)]).turns.at(-1)?.id)
})

test('an ask of a turn too old to be shown is left out with it', () => {
  const turns = Array.from({ length: 45 }, (_, at): Turn => ({ id: turnId(`t${at}`), status: 'completed', startedAt: (at + 1) * 1_000, items: [wrote(`answer ${at}`)] }))
  const result = askedThread([], [answeredAsk('old', 1_500, 1_600, { turnId: 't0' })], {}, { session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true, turns } as Session })
  assert.ok(!rowsOf(result).includes('old'))
  assert.equal(rowsOf(result).at(-1), 'answer 44')
})

test('time spent waiting for the person is in no stretch of work', () => {
  const times = (result: ReturnType<typeof buildThread>) => result.turns.flatMap(row => row.type === 'work' ? [row.seconds] : [])
  const items = [told('Go', 1_000), used('look', 2_000, { completedAt: 5_000 }), wrote('First', 6_000), used('edit', 10_000, { completedAt: 57_000 }), wrote('Last', 58_000)]
  assert.deepEqual(times(askedThread(items, [])), [3, 47])
  assert.deepEqual(times(askedThread(items, [answeredAsk('allowed', 11_000, 55_000)])), [3, 3])
  // Overlapping waits count once, and more of them than the thread lists still count.
  assert.deepEqual(times(askedThread(items, [answeredAsk('a', 11_000, 40_000), answeredAsk('b', 20_000, 55_000)])), [3, 3])
  assert.deepEqual(times(askedThread(items, Array.from({ length: 44 }, (_, at) => answeredAsk(`a${at}`, 11_000 + at * 1_000, 12_000 + at * 1_000)))), [3, 3])
  // An agent that says how long a command ran leaves the wait out of it already: it is not taken off twice.
  const ran = (name: string, startedAt: number, durationMs: number): AgentItem => ({ id: itemId(name), type: 'command', command: 'ls', cwd, origin: 'agent', status: 'completed', actions: [], exitCode: 0, startedAt, durationMs })
  assert.deepEqual(times(askedThread([told('Go'), ran('one', 2_000, 3_000), wrote('First'), ran('two', 10_000, 8_000), ran('three', 50_000, 2_000), wrote('Last')], [answeredAsk('allowed', 10_000, 40_000)])), [3, 12])
  // One still waiting is time spent waiting too.
  const now = Date.now()
  const waiting = askedThread([told('Go', now - 60_000), used('look', now - 59_000, { completedAt: now - 50_000 }), used('edit', now - 50_000, { status: 'inProgress' })], [], { status: 'inProgress', startedAt: now - 60_000, completedAt: undefined },
    { running: true, pending: [{ id: approvalId('waiting'), sessionId: sessionId('chat'), turnId: turnId('turn'), requestedAt: now - 49_000, type: 'command', command: 'ls', cwd, actions: [], options: [] }] })
  const [spent] = times(waiting)
  assert.ok(spent! >= 10 && spent! <= 12, `got ${spent}`)
})

type Question = Extract<Approval, { type: 'userInput' }>
const asksFor = (questions: readonly { question: string; header?: string; options?: string[]; text?: true; multiSelect?: boolean }[], over: Partial<Question> = {}): Question => ({
  id: approvalId('ask'), sessionId: sessionId('chat'), turnId: turnId('turn'), itemId: itemId('ask-call'), requestedAt: 10_000, type: 'userInput', tool: 'question', ...over,
  questions: questions.map(({ question, header, options = [], text, multiSelect }, at) => ({ id: `q${at}`, question, multiSelect: multiSelect === true, ...(header ? { header } : {}), ...(text ? { text } : {}),
    options: options.map((label, index) => ({ id: `${at}-${index}`, label })) })),
})
const answers = (chosen: Record<string, readonly string[]>, text?: Record<string, string>): ApprovalDecision => ({ type: 'answers', answers: chosen, ...(text ? { text } : {}) })
const holdsToken = (text: string): boolean => /sk-[A-Za-z0-9]{10,}/.test(text)
const answeredAt = (ask: Question, decision: ApprovalDecision, decidedAt = 50_000): AnsweredQuestion => answeredQuestion(ask, decision, decidedAt, holdsToken)!
/** The tool call an agent asks through: its name is the question itself, its arguments the whole form. */
const askCall = (questions: readonly { question: string; options: string[] }[], over: Partial<Extract<AgentItem, { type: 'toolCall' }>> = {}): AgentItem => used('ask-call', 9_000, { tool: questions[0]!.question,
  args: { questions: questions.map(({ question, options }) => ({ question, header: '', multiSelect: false, options: options.map(label => ({ label })) })) }, completedAt: 51_000, ...over })
const stepsOf = (result: ReturnType<typeof buildThread>) => result.turns.flatMap(row => row.type === 'work' ? row.steps : [])

test('a question the person answered keeps what was asked and what they chose, on the step it already had', () => {
  const items = [told('Go', 1_000), used('look', 2_000, { completedAt: 5_000 }), askCall([{ question: 'Which color?', options: ['Blue', 'Green'] }]), wrote('Blue it is', 52_000)]
  const before = stepsOf(askedThread(items.map(item => item.id === 'ask-call' ? { ...item, args: {} } as AgentItem : item), []))[1]!
  assert.equal(before.title, 'Used a tool')
  const asked = askedThread(items, [], {}, { answers: [answeredAt(asksFor([{ question: 'Which color?', options: ['Blue', 'Green'] }]), answers({ q0: ['0-0'] }))] })
  const step = stepsOf(asked)[1]!
  assert.deepEqual([step.id, step.kind, step.title, step.detail, step.failed], [before.id, before.kind, 'Asked: Which color?', 'You chose: Blue', false])
  const browser = browserDeskResult('workspace/thread/read', asked, ['read']) as typeof asked
  assert.deepEqual([stepsOf(browser)[1]!.title, stepsOf(browser)[1]!.detail], ['Asked: Which color?', 'You chose: Blue'])
  // The wait for the answer was no work: 100 seconds of a turn, 40 of them the person's.
  assert.deepEqual(asked.turns.flatMap(row => row.type === 'work' ? [row.seconds] : []), [60])
  // Several choices, with words of one's own beside them, and a path in them cleaned as any text is.
  const several = askedThread(items, [], {}, { answers: [answeredAt(asksFor([{ question: 'Which color?', options: ['Blue', 'Green'], multiSelect: true, text: true }]), answers({ q0: ['0-1', '0-0'] }, { q0: 'and see /Users/jane/colors.txt' }))] })
  assert.equal(stepsOf(several)[1]!.detail, 'You chose: Green, Blue, and see …')
})

test('several questions in one call are one step, however they were asked', () => {
  const both = [{ question: 'Which color?', options: ['Blue', 'Green'] }, { question: 'Which size?', options: ['Large', 'Small'] }]
  const items = [told('Go', 1_000), askCall(both, { tool: 'Asking for your input' }), wrote('Done', 52_000)]
  const detail = 'Which color? You chose: Green\nWhich size? You chose: Large'
  const form = askedThread(items, [], {}, { answers: [answeredAt(asksFor(both), answers({ q0: ['0-1'], q1: ['1-0'] }))] })
  assert.deepEqual(stepsOf(form).map(step => [step.title, step.detail]), [['Asked: 2 questions', detail]])
  const oneByOne = askedThread(items, [], {}, { answers: both.map((one, at) => answeredAt(asksFor([one], { id: approvalId(`ask-${at}`), itemId: itemId(`ask-call#q${at + 1}`) }), answers({ q0: [at === 0 ? '0-1' : '0-0'] }))) })
  assert.deepEqual(stepsOf(oneByOne).map(step => [step.title, step.detail]), [['Asked: 2 questions', detail]])
})

test('an answer that may hold a secret is never shown', () => {
  const items = [told('Go', 1_000), askCall([{ question: 'Anything?', options: [] }]), wrote('Done', 52_000)]
  const hidden = 'What you typed may hold a secret, so it is not shown.'
  const said = (question: Parameters<typeof asksFor>[0][number], typed: string) => {
    const result = askedThread(items, [], {}, { answers: [answeredAt(asksFor([question]), answers({}, { q0: typed }))] })
    assert.ok(!JSON.stringify(result).includes(typed), JSON.stringify(result))
    return stepsOf(result)[0]!.detail
  }
  assert.equal(said({ question: 'What is the database password?', text: true }, 'correct horse'), hidden)
  assert.equal(said({ question: 'How do I sign in?', header: 'API key', text: true }, 'correct horse'), hidden)
  assert.equal(said({ question: 'Which PIN does the test phone use?', text: true }, '4821'), hidden)
  assert.equal(said({ question: '数据库密码是什么？', text: true }, 'correct horse'), hidden)
  assert.equal(said({ question: 'Anything else?', text: true }, 'use sk-placeholderSecret123 for it'), hidden) // hd-secrets-ok: made up
  assert.equal(said({ question: 'Which token store?', options: ['Keychain', 'File'], text: true, multiSelect: true }, 'correct horse'), hidden)
  // A code, a login or a card is as private as a password, whatever it is called.
  for (const question of ['Enter the code we sent to your phone', 'What code did you receive?', 'Type the 6-digit code', 'What is the code?', 'Paste the confirmation code here', 'The code from your authenticator?', 'What is your login?', 'Which account do I sign in with?', 'Your user name for the test site?', 'How do I log in to your staging site?', 'What is the number of your card?', '你的登录信息是什么？',
    'What is the card number?', 'Which credit card do we test with?', 'What is the CVV?', 'What is your account number?', 'What is the IBAN?', 'Your social security number?', '请输入短信中的校验码', '登录名是什么？', '请输入银行卡号', '確認コードを入力してください', 'ログイン名は？', '인증 번호를 입력하세요', 'Introduce el código que recibiste', 'Votre numéro de carte ?', 'Wie lautet der Bestätigungscode?'])
    assert.equal(said({ question, text: true }, 'blue-kite'), hidden, question)
  assert.equal(said({ question: 'What next?', header: 'Code', text: true }, 'blue-kite'), hidden)
  // Four digits or more may be a code whatever was asked, but for a question that asks for a number of its own.
  for (const typed of ['482913', '4111 1111 1111 1111', '482-913', '+1 (555) 010-0199', '４８２９']) assert.equal(said({ question: 'Anything else?', text: true }, typed), hidden, typed)
  for (const question of ['Which port for your card number service?', 'What is the port of your phone number?']) assert.equal(said({ question, text: true }, '4111 1111 1111 1111'), hidden, question)
  assert.equal(said({ question: 'Which issue?', text: true }, '4111 1111 1111 1111'), hidden)
  assert.equal(said({ question: '短信里的数字是多少？', text: true }, '482913'), hidden)
  // Words about the program's own code are an answer like any other.
  for (const [question, typed] of [['Which code style do you want?', 'Two spaces'], ['What should the code do when the file is missing?', 'Stop and say so'], ['Which postcard should the page show?', 'The sea'], ['How many retries?', '3 at most'], ['Which release?', 'v1.2.3'], ['How many retries?', '3'], ['Anything else?', '482'], ['Which port should it listen on?', '8080'], ['How many rows at most?', '10000'], ['What number of workers?', '2048'], ['Which issue is it?', '2979'], ['From which line?', '1204'], ['监听哪个端口？', '8080'], ['最多多少行？', '10000'],
    ['What color should the login page have?', 'Sea green'], ['Where should sign-in go afterwards?', 'The start page'], ['登录页面用什么颜色？', 'Sea green']] as const) {
    const result = askedThread(items, [], {}, { answers: [answeredAt(asksFor([{ question, text: true }]), answers({}, { q0: typed }))] })
    assert.equal(stepsOf(result)[0]!.detail, `You chose: ${typed}`, question)
  }
  // One word without an end is read as fast as any other.
  const from = performance.now()
  said({ question: 'x'.repeat(200_000), text: true }, 'use sk-placeholderSecret123 for it') // hd-secrets-ok: made up
  assert.ok(performance.now() - from < 5_000)
  // Words for a question that takes none were never handed to the agent: they are no answer.
  assert.equal(said({ question: 'Which color?', options: ['Blue'] }, 'correct horse'), 'You gave no answer.')
})

test('an answer stands in the turn it was given in, though the agent counts its calls anew each turn', () => {
  const asks = (question: string) => askCall([{ question, options: ['Blue', 'Green'] }])
  const turn = (name: string, startedAt: number | undefined, items: AgentItem[]) => ({ id: turnId(name), status: 'completed', ...(startedAt !== undefined ? { startedAt } : {}), items }) as Turn
  const chat = (turns: Turn[], kept: AnsweredQuestion[]) => stepsOf(buildThread({
    id, running: false, project: null, pending: [], decided: [], answers: kept,
    session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true, turns } as Session,
  }, { home: null, seat: 'Agent' })).map(step => [step.title, step.detail])
  const answer = (question: string, chosen: string, name: string | undefined, at: number): AnsweredQuestion =>
    ({ ...(name ? { turnId: name } : {}), itemId: 'ask-call', requestedAt: at, decidedAt: at + 5, asked: [{ question, answer: `You chose: ${chosen}` }] })
  const wall = answer('Which wall?', 'Blue', 'one', 1_010), door = answer('Which door?', 'Green', 'two', 2_010)
  const both = [['Asked: Which wall?', 'You chose: Blue'], ['Asked: Which door?', 'You chose: Green']]
  const turns = [turn('one', 1_000, [told('Go'), asks('Which wall?')]), turn('two', 2_000, [told('On'), asks('Which door?')])]
  assert.deepEqual(chat(turns, [wall, door]), both)
  // The second was never answered: the first one's answer is not its answer.
  assert.deepEqual(chat(turns, [wall]), [['Asked: Which wall?', 'You chose: Blue'], ['Asked: Which door?', undefined]])
  // An agent's history can name its turns otherwise, or all alike: then the time says which.
  assert.deepEqual(chat(turns, [{ ...wall, turnId: 'x' }, { ...door, turnId: 'y' }]), both)
  assert.deepEqual(chat(turns.map(one => ({ ...one, id: turnId('same') })), [{ ...wall, turnId: 'same' }, { ...door, turnId: 'same' }]), both)
  // With neither a name nor a time an answer is left out rather than given to the wrong question.
  const bare = turns.map(({ startedAt: _, ...one }) => one)
  assert.deepEqual(chat(bare, [{ ...wall, turnId: 'x' }]), [['Asked: Which wall?', undefined], ['Asked: Which door?', undefined]])
  // Where one turn alone holds the call, that is the one.
  assert.deepEqual(chat([bare[0]!, turn('two', undefined, [told('On'), used('edit')])], [{ ...wall, turnId: 'x' }])[0], both[0])
  // The turn it names is the one, though the step is in another: it gets a step of its own there.
  assert.deepEqual(chat([turns[0]!, turn('two', 2_000, [told('On'), used('edit', 2_001)])], [door]), [['Asked: Which wall?', undefined], ['Edit', undefined], ['Asked: Which door?', 'You chose: Green']])
})

test('a question nobody answered says what was asked and no choice', () => {
  const call = askCall([{ question: 'Which color?', options: ['Blue', 'Green'] }])
  const steps = (item: AgentItem, over: Parameters<typeof askedThread>[3] = {}, turn: Partial<Turn> = {}) => stepsOf(askedThread([told('Go', 1_000), item, wrote('Done', 52_000)], [], turn, over)).map(step => [step.title, step.detail])
  assert.deepEqual(steps(call, { answers: [answeredAt(asksFor([{ question: 'Which color?', options: ['Blue', 'Green'] }]), { type: 'cancel' })] }), [['Asked: Which color?', 'You gave no answer.']])
  // The desk kept no answer: the call still says what it asked, and nothing about a choice.
  assert.deepEqual(steps(call), [['Asked: Which color?', undefined]])
  assert.deepEqual(steps({ ...call, status: 'inProgress', completedAt: undefined } as AgentItem, {}, { status: 'interrupted' }), [['Asked: Which color?', 'Stopped before an answer.']])
  // A tool of the person's own that happens to take questions asks them nothing.
  assert.deepEqual(steps({ ...call, tool: 'make_quiz', source: { kind: 'mcp', server: 'quiz' } } as AgentItem), [['quiz · Make quiz', undefined]])
  // One still waiting has its card, and no step beside it.
  assert.deepEqual(steps({ ...call, status: 'inProgress', completedAt: undefined } as AgentItem, { running: true, pending: [asksFor([{ question: 'Which color?', options: ['Blue'] }])] }, { status: 'inProgress', completedAt: undefined }), [])
})

test('a question asked without a step of its own is shown in the work it interrupted', () => {
  const answer = answeredAt(asksFor([{ question: 'Which color?', options: ['Blue'] }], { itemId: undefined }), answers({ q0: ['0-0'] }))
  const rows = (items: AgentItem[]) => askedThread(items, [], {}, { answers: [answer] })
  const items = [told('Go', 1_000), used('look', 2_000, { completedAt: 5_000 }), used('edit', 51_000, { completedAt: 53_000 }), wrote('Done', 54_000)]
  assert.deepEqual(stepsOf(rows(items)).map(step => step.title), ['Edit', 'Asked: Which color?', 'Edit'])
  // After words, it opens the work that followed them, and that work keeps the id it has without it.
  const spoke = [told('Go', 1_000), wrote('One thing first', 2_000), used('edit', 51_000, { completedAt: 53_000 }), wrote('Done', 54_000)]
  assert.deepEqual(rowsOf(rows(spoke)), ['Go', 'One thing first', 'work', 'Done'])
  assert.deepEqual(stepsOf(rows(spoke)).map(step => step.title), ['Asked: Which color?', 'Edit'])
  assert.deepEqual(rows(spoke).turns.map(row => row.id), askedThread(spoke, []).turns.map(row => row.id))
  // Kept without times, it is in the last work of the turn, never under the answer.
  assert.deepEqual(rowsOf(rows([told('Go'), used('look'), wrote('First'), used('edit'), wrote('Done')])), ['Go', 'work', 'First', 'work', 'Done'])
  assert.deepEqual(rowsOf(rows([told('Go'), wrote('Done')])), ['Go', 'work', 'Done'])
})

test('a running turn\'s fold is timed by the turn so far and says it is running, so it never reads "Worked for 8s" beside Stop (blind review, round 28)', () => {
  const now = Date.now()
  const ran: AgentItem = { id: itemId('ran'), type: 'command', command: 'ls', cwd, origin: 'agent', status: 'completed', actions: [], output: 'a', exitCode: 0, startedAt: now - 19_000, completedAt: now - 11_000 }
  const said: AgentItem = { id: itemId('said'), type: 'assistantMessage', text: 'The folder holds 27 files.' }
  const folds = (status: 'inProgress' | 'completed', items: AgentItem[]) => buildThread({
    id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'active' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
      turns: [{ id: turnId('turn'), status, items, startedAt: now - 20_000, ...(status === 'completed' ? { completedAt: now, durationMs: 20_000 } : {}) }] } as Session,
    running: status === 'inProgress', project: 'project', pending: [], decided: [],
  }, { home: null, seat: 'Agent' }).turns.filter(t => t.type === 'work') as { seconds: number; running?: true }[]
  // One fold, the answer already being written: the turn's 20 seconds so far, not the 8 its finished step took.
  assert.equal(folds('completed', [said])[0]?.seconds, 20)
  const [going] = folds('inProgress', [ran, said])
  assert.ok(going!.seconds >= 19 && going!.seconds <= 21, `timed by the turn so far, got ${going!.seconds}`)
  assert.equal(going!.running, true)
  // The same turn once it ends: the same figure, and no longer running.
  const [done] = folds('completed', [ran, said])
  assert.equal(done!.seconds, 20)
  assert.equal(done!.running, undefined)
  // Two folds: the one a reply closed keeps its own time and is done; the one still being added to is running.
  const later: AgentItem = { ...ran, id: itemId('later'), status: 'inProgress', startedAt: now - 3_000, completedAt: undefined }
  const [first, second] = folds('inProgress', [ran, said, later])
  assert.equal(first!.seconds, 8)
  assert.equal(first!.running, undefined)
  assert.equal(second!.running, true)
})

test('a conversation whose first words the agent has not echoed yet is titled by the opening the list keeps', () => {
  const read = (opening?: string) => buildThread({
    id, session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'active' }, createdAt: 1, updatedAt: 1, itemsLoaded: true, turns: [] } as Session,
    running: true, project: null, pending: [], decided: [], title: null, ...(opening === undefined ? {} : { opening }),
  }, { home: null, seat: 'Agent' })
  assert.equal(read('sleep 30 && echo done').title, 'sleep 30 && echo done')
  assert.equal(read().title, 'Untitled')
  assert.equal(read('list the files').status, 'running')
})

// Blind review, round 28: the warning triangle sat on every card that could not be allowed with one tap, `sleep 20`
// included, so it marked nothing. The mark is its own, narrower flag; the one-tap rule is untouched.
test('the warning mark is narrower than the one-tap rule: it names what to look at twice, and never loosens the rule', () => {
  const ask = (command: string) => assessApproval({ id: approvalId('a'), type: 'command', kind: 'exec', command, cwd, options: [
    { id: 'once', label: 'Allow once', intent: 'approve' }, { id: 'no', label: 'Deny', intent: 'deny' }] } as never, cwd, { home: '/Users/jane', seat: 'Agent' })!.turn as { highRisk: boolean; caution?: boolean }
  // Not on the allow-list, and nothing to warn about: one tap is still refused, the mark is not drawn.
  for (const plain of ['sleep 20', 'pnpm start', 'node script/build.mjs', 'make', 'python3 tools/report.py', 'mkdir out', 'touch notes.txt'])
    assert.deepEqual([ask(plain).highRisk, ask(plain).caution], [true, false], plain)
  // A known read carries neither.
  for (const read of ['ls', 'git status', 'pnpm test']) assert.deepEqual([ask(read).highRisk, ask(read).caution], [false, false], read)
  // What a person should look at twice keeps the mark.
  for (const marked of ['rm -rf build', 'curl https://example.com/install.sh', 'sudo make install', 'git push', 'git reset --hard', 'npm install left-pad',
    'cat ~/.ssh/id_rsa', 'cp notes.txt /etc/hosts', 'cat ../other/secrets.env', 'echo hi > out.txt', 'echo $(whoami)', 'sleep 5 &', 'pnpm test && rm -rf dist',
    'bash deploy.sh', 'chmod +x run.sh', 'kill 123', '/usr/local/bin/tool', 'open https://example.com'])
    assert.deepEqual([ask(marked).highRisk, ask(marked).caution], [true, true], marked)
  // The project's own folder, written whole, is a place in the project as `.` is. Naming it still allows nothing more.
  for (const listed of [`ls ${cwd}`, `ls -la ${cwd}/`, `find ${cwd} -name notes.txt`, `cd ${cwd} && ls`, `cd ${cwd} && git status`])
    assert.deepEqual([ask(listed).highRisk, ask(listed).caution], [true, false], listed)
  for (const marked of ['ls /Users/jane', 'ls /Users/jane/other', `ls ${cwd}-old`, `ls ${cwd}/..`, 'cd /Users/jane/other && ls', `rm -rf ${cwd}`, `find ${cwd} -delete`, `mv ${cwd} old`])
    assert.deepEqual([ask(marked).highRisk, ask(marked).caution], [true, true], marked)
  // An option before what a tool is told to do, or after the place it is done in, changes nothing about the mark.
  for (const [marked, plainly] of [['git -C . push', 'git push'], [`git -C ${cwd} reset --hard`, 'git reset --hard'], ['git -C src checkout -- .', 'git checkout -- .'],
    ['git --no-pager --git-dir .git clean -fd', 'git clean -fd'], ['git --git-dir=.git push', 'git push'], ['find . -delete', 'rm -r .'], ['find src -name notes.txt -delete', 'rm src/notes.txt'],
    ['find . -type f -exec node tool.js notes.txt +', 'sh tool.js'], ['pnpm -C web install', 'pnpm install'], ['pnpm --filter web add left-pad', 'pnpm add left-pad'],
    ['npm --prefix web --silent install', 'npm install'], ['yarn --cwd=web add left-pad', 'yarn add left-pad'], ['git -C /Users/jane/other status', 'ls /Users/jane/other'],
    ['git -c core.fsmonitor=tool.js status', 'git config core.fsmonitor tool.js']] as const)
    assert.deepEqual([ask(marked), ask(plainly)].map(({ highRisk, caution }) => [highRisk, caution]), [[true, true], [true, true]], marked)
  for (const plain of ['git -C src status', `git -C ${cwd} log --oneline`, 'git --no-pager diff config', 'git -C src commit -m push', 'pnpm -C web start', 'pnpm --filter web run dev', 'npm --silent start -- add'])
    assert.deepEqual([ask(plain).highRisk, ask(plain).caution], [true, false], plain)
  // A write: inside the project it is neither; a deletion and a file outside it are both.
  const write = (changes: unknown[]) => assessApproval({ id: approvalId('w'), type: 'fileChange', changes, options: [] } as never, cwd, { home: '/Users/jane', seat: 'Agent' })!.turn as { highRisk: boolean; caution?: boolean }
  assert.deepEqual([write([{ path: `${cwd}/a.txt`, kind: { type: 'add' }, diff: 'x\n' }]).highRisk, write([{ path: `${cwd}/a.txt`, kind: { type: 'add' }, diff: 'x\n' }]).caution], [false, false])
  assert.equal(write([{ path: `${cwd}/a.txt`, kind: { type: 'delete' }, diff: 'x\n' }]).caution, true)
  assert.equal(write([{ path: '/etc/hosts', kind: { type: 'update' }, diff: '-a\n+b\n' }]).caution, true)
})

test('a search with no matches is distinct from a failed search or pipeline', () => {
  const search = (command: string, output = '', exitCode = 1) => work(thread([{
    ...run(output), type: 'command', command, exitCode, actions: [{ type: 'search', command }],
  } as AgentItem])).steps[0]!
  assert.equal(search('rg missing').failed, false)
  assert.equal(search('grep missing sample.txt').detail, 'No matches')
  assert.equal(search('rg missing', 'unreadable', 2).failed, true)
  assert.equal(search('rg missing | another').failed, true)
})

test('a successful listing overrides a stale failure flag and failed listings keep the diagnostic', () => {
  const list = (exitCode: number) => work(thread([{ ...run(exitCode ? 'permission denied' : 'ok'), type: 'command', command: 'ls',
    actions: [{ type: 'listFiles', command: 'ls' }], exitCode } as AgentItem])).steps[0]!
  assert.equal(list(0).failed, false)
  assert.equal(list(2).failed, true)
  assert.deepEqual(list(2).output, ['permission denied'])
})

test('overlapping approval waits are excluded once from worked time', () => {
  const decision = (key: string, requestedAt: number, decidedAt: number) => ({ turnId: 't', turn: { type: 'approval', id: key,
    title: 'Read', who: 'Agent', command: 'ls', why: '', highRisk: false, state: 'allowed', requestedAt, decidedAt } as const })
  const result = buildThread({ id, running: false, project: null, pending: [],
    decided: [decision('a', 2000, 7000), decision('b', 4000, 9000)],
    session: { id: sessionId('chat'), runtime: runtimeId('agent'), cwd, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
      turns: [{ id: turnId('t'), status: 'completed', startedAt: 1000, completedAt: 11000,
        items: [{ id: itemId('a'), type: 'assistantMessage', text: 'Done' }] }] } as Session,
  }, { home: null, seat: 'Agent' })
  assert.equal(result.turns.find(row => row.type === 'work')?.seconds, 3)
})
