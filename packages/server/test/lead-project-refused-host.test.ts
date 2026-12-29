import assert from 'node:assert/strict'
import { test } from 'node:test'
import { leadAgentDesk } from './fixtures/lead-agent-desk.js'

/** Folders beside the two of the desk, opened after the Lead has taken its own project. */
const FOLDERS = `
  const { mkdirSync, renameSync, rmSync, symlinkSync } = await import('node:fs')
  const beside = name => join(other, '..', name)
  const opened = async name => { mkdirSync(beside(name)); await desk.call('workspace/open', { path: beside(name) }); return beside(name) }
  const policy = (path, text) => { mkdirSync(join(path, '.harnessdesk')); writeFileSync(join(path, '.harnessdesk', 'lead.json'), text) }
  const words = window => window.thread.messages.map(one => one.text)
  const chats = async () => (await desk.call('lead/chats/control', {})).chats.length
  await thread()
`
const answers = (heard: readonly { readonly event: string; readonly [key: string]: any }[]): string[] =>
  heard.filter(one => one.event === 'answer').map(one => JSON.stringify(one['result']))
const stopped = (log: string): string[] => log.split('\n').filter(line => line.includes('Lead child stopped'))
/** What the names a call may use are in a desk summary, as the model reads it. */
const offered = (answer: string): string[] => JSON.parse(/\\"open\\":(\[.*?\])/.exec(answer)?.[1]?.replaceAll('\\"', '"') ?? '[]') as string[]

test('a project whose folder is gone is not offered, a call that names it is told so, and the Lead answers the next message', { timeout: 180_000 }, async () => {
  const { out, heard, log } = await leadAgentDesk({ turns: [
    [{ call: 'desk_summary' }, { call: 'chat_list', input: { project: 'gone' } }, { call: 'chat_start', input: { text: 'Fix it', project: 'gone' } }, { call: 'chat_list', input: { project: 'other' } }, { say: 'That folder is gone.' }],
    [{ say: 'Still here.' }],
  ], script: `${FOLDERS}
    await desk.call('workspace/open', { path: other })
    rmSync(await opened('gone'), { recursive: true })
    out.first = words(await ask('list the project locations')).at(-1)
    const next = await ask('are you there')
    out.next = [words(next).at(-1), next.waitReason]
    out.chats = await chats()
  ` })
  assert.deepEqual(stopped(log), [], 'the child is still alive')
  assert.equal(out['first'], 'That folder is gone.')
  assert.deepEqual(out['next'], ['Still here.', null])
  assert.equal(out['chats'], 0, 'nothing was started')
  const [summary, listed, started, elsewhere] = answers(heard)
  assert.deepEqual(offered(summary!).sort(), ['other', 'project'])
  for (const answer of [listed!, started!]) assert.match(answer, /folder is not on this computer any more/)
  assert.doesNotMatch(elsewhere!, /Tool failed|Tool refused/, 'the other projects answer as before')
})

test('a project whose own rules cannot be used refuses each call with the reason, and the Lead goes on', { timeout: 180_000 }, async () => {
  const names = ['broken', 'linked', 'folder']
  const { out, heard, log } = await leadAgentDesk({ turns: [
    [...names.flatMap(project => [{ call: 'chat_list', input: { project } }, { call: 'chat_start', input: { text: 'Fix it', project } }]), { say: 'Their rules cannot be read.' }],
    [{ say: 'Still here.' }],
  ], script: `${FOLDERS}
    policy(await opened('broken'), '{ not json')
    const linked = await opened('linked'); mkdirSync(join(linked, '.harnessdesk')); writeFileSync(beside('elsewhere.json'), '{}')
    symlinkSync(beside('elsewhere.json'), join(linked, '.harnessdesk', 'lead.json'))
    mkdirSync(join(await opened('folder'), '.harnessdesk', 'lead.json'), { recursive: true })
    out.first = words(await ask('what runs in the others')).at(-1)
    const next = await ask('are you there')
    out.next = [words(next).at(-1), next.waitReason]
    out.chats = await chats()
  ` })
  assert.deepEqual(stopped(log), [])
  assert.equal(out['first'], 'Their rules cannot be read.')
  assert.deepEqual(out['next'], ['Still here.', null])
  assert.equal(out['chats'], 0, 'no work is started where the rules cannot be read')
  assert.equal(answers(heard).length, 6)
  for (const answer of answers(heard)) { assert.match(answer, /that project's rules for you/); assert.doesNotMatch(answer, /elsewhere|\/tmp|\/private|lead-/, 'no path and no code') }
})

test('a project that is not open here says so once, for a look and for a start', { timeout: 180_000 }, async () => {
  const { out, heard, log } = await leadAgentDesk({ turns: [
    [{ call: 'chat_list', input: { project: 'swapped' } }, { call: 'chat_start', input: { text: 'Fix it', project: 'swapped' } }, { say: 'It has to be opened.' }],
    [{ call: 'chat_list', input: { project: 'listed' } }, { call: 'chat_list', input: { project: 'swapped' } }, { say: 'One of them is open.' }],
  ], script: `${FOLDERS}
    const swapped = await opened('swapped'); await opened('listed')
    renameSync(swapped, swapped + '-before'); mkdirSync(swapped)
    const first = await ask('list the chats of swapped')
    out.first = [words(first).at(-1), first.waitReason]
    out.chats = await chats()
    // A project that came back with a backup is on the list and has not been opened here since.
    await close(made)
    const file = join(stateDir, 'state.json'), state = JSON.parse(readFileSync(file, 'utf8'))
    for (const one of state.workspaces) if (one.path.endsWith('/listed')) { delete one.realPath; delete one.folderIdentity; one.fromBackup = true }
    writeFileSync(file, JSON.stringify(state))
    made = await open(); desk = made.host
    await desk.call('workspace/open', { path: swapped })
    const second = await ask('and now')
    out.second = [words(second).at(-1), second.waitReason]
  ` })
  assert.deepEqual(stopped(log), [])
  assert.deepEqual(out['first'], ['It has to be opened.', null], 'not a reason to stop')
  assert.equal(out['chats'], 0)
  assert.deepEqual(out['second'], ['One of them is open.', null])
  const [listed, started, older, again] = answers(heard)
  for (const answer of [listed!, started!, older!]) { assert.match(answer, /not open on this computer/); assert.match(answer, /only the person can open it/i) }
  assert.doesNotMatch(again!, /Tool failed|Tool refused/, 'opened again, it answers')
})

test('the Lead’s own folder gone in the middle of a reply waits for it to be opened, and goes on once it is', { timeout: 180_000 }, async () => {
  const { out, heard, log } = await leadAgentDesk({ turns: [[{ wait: 1500, call: 'chat_list' }, { call: 'chat_list' }, { say: 'Here they are.' }]], script: `${FOLDERS}
    await say('list my chats')
    await until(() => turns() === 1)
    rmSync(project, { recursive: true })
    const parked = await settled(window => !window.requestInFlight && window.waitReason !== null)
    out.parked = parked.waitReason
    mkdirSync(project); await desk.call('workspace/open', { path: project })
    out.after = (await settled(window => !window.requestInFlight && words(window).includes('Here they are.'))).waitReason
  ` })
  assert.deepEqual(stopped(log), [])
  assert.equal(out['parked'], 'lead-request-project-closed')
  assert.equal(out['after'], null)
  assert.match(answers(heard)[0]!, /your project folder is not open on this computer/)
})

test('the Lead’s own rules broken after it started refuse every call, in every project, and it can still answer', { timeout: 180_000 }, async () => {
  const { out, heard, log } = await leadAgentDesk({ turns: [
    [{ say: 'Hello.' }], [{ call: 'chat_list' }, { call: 'chat_start', input: { text: 'Fix it', project: 'other' } }, { say: 'My rules cannot be read.' }],
  ], script: `${FOLDERS}
    await desk.call('workspace/open', { path: other })
    await ask('hello')
    policy(project, '{ not json')
    const next = await ask('list my chats')
    out.next = [words(next).at(-1), next.waitReason]
    out.chats = await chats()
  ` })
  assert.deepEqual(stopped(log), [])
  assert.deepEqual(out['next'], ['My rules cannot be read.', null])
  assert.equal(out['chats'], 0, 'nothing is started, in the other project neither')
  assert.equal(answers(heard).length, 2)
  for (const answer of answers(heard)) assert.match(answer, /your own project's rules/)
})

test('a message written after the Lead stopped on an older one is answered first, and the turn itself says so', { timeout: 180_000 }, async () => {
  const { out, heard, log } = await leadAgentDesk({ turns: [
    [{ say: 'Let me look.' }, ...Array.from({ length: 4 }, () => ({ call: 'chat_list', input: { project: 'gone' } })), { say: 'Never said.' }],
    [{ call: 'chat_list' }, { call: 'desk_summary' }, { say: 'Two chats.' }], [{ say: 'You are welcome.' }],
  ], script: `${FOLDERS}
    rmSync(await opened('gone'), { recursive: true })
    out.stopped = (await ask('list the project locations', window => window.waitReason !== null)).waitReason
    out.answer = words(await ask('how many chats do you have')).at(-1)
    out.after = words(await ask('thanks')).at(-1)
  ` })
  assert.deepEqual(stopped(log), [])
  assert.deepEqual(out, { stopped: 'lead-tools-refused', answer: 'Two chats.', after: 'You are welcome.' })
  const told = heard.filter(one => one.event === 'turn').map(one => JSON.stringify(one))
  assert.deepEqual(told.map(text => /Answer their newest message first/.test(text)), [false, true, false])
  assert.match(told[1]!, /This has just come in. Answer it:.*how many chats do you have/, 'the new message is what the turn is about, not an aside to the older one')
  assert.equal(heard.filter(one => one.event === 'thread').length, 2, 'the older turn was put down once, and the new one ran through its own calls')
})

test('a message into a chat the person took over is refused, and the Lead says why before its turn ends', { timeout: 180_000 }, async () => {
  const { out, heard, log } = await leadAgentDesk({
    // It works for longer than the scene takes, so no news of it wakes the Lead in between.
    workers: [{ steps: [{ wait: 120_000 }, { say: 'Counted: 3 files.' }] }],
    turns: [[{ call: 'chat_start', input: { text: 'Count the files' } }, { say: 'A chat is counting.' }]],
    script: `${FOLDERS}
      await ask('Count the files, please')
      const [{ id }] = (await desk.call('lead/chats/control', {})).chats
      await desk.call('lead/chat/takeOver', { id })
      const before = turns()
      play({ turns: [...Array.from({ length: before }, () => []), [{ call: 'chat_send', input: { id, text: 'Count them again' } }, { say: 'You took that chat over, so I sent nothing. Hand it back and I will ask it.' }]] })
      const window = await ask('Ask it to count again', one => one.waitReason !== null)
      out.said = words(window).at(-1); out.wait = window.waitReason
      out.holder = (await desk.call('lead/chats/control', {})).chats.map(one => one.holder)
      out.asked = turns() - before
    `,
  })
  assert.deepEqual(stopped(log), [])
  assert.match(answers(heard).at(-1)!, /the person has taken this chat over/)
  assert.equal(out['said'], 'You took that chat over, so I sent nothing. Hand it back and I will ask it.')
  assert.equal(out['wait'], 'lead-tools-refused', 'and it still waits: nothing was let through')
  assert.deepEqual(out['holder'], ['person'])
  assert.equal(out['asked'], 1, 'the agent\'s turn ended in words, in one turn')
})
