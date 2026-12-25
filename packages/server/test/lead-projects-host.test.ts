import assert from 'node:assert/strict'
import { test } from 'node:test'
import { leadAgentDesk } from './fixtures/lead-agent-desk.js'

test('one message starts work in two projects at once, each in its own folder, on the model the person named, and both ends come back', { timeout: 180_000 }, async () => {
  const { out, heard } = await leadAgentDesk({
    workers: [{ match: 'readme', steps: [{ run: 'pwd > here.txt' }, { wait: 600 }, { say: 'The readme is written.' }] }],
    turns: [[
      { call: 'desk_summary' },
      { call: 'chat_start', input: { text: 'Write the readme' } },
      { call: 'chat_start', input: { text: 'Write the readme', project: 'Project', model: 'sol' } },
      { call: 'chat_start', input: { text: 'Write the readme', project: 'third' } },
      { call: 'chat_start', input: { text: 'Write the readme again', model: 'no such model' } },
      { call: 'chat_list', input: { project: 'project' } },
      { call: 'flow_executions' },
      { say: 'Both are being written.' },
    ], [{ say: 'Both are done.' }], [{ say: 'Both are done.' }]],
    script: `
      // The folder opened last is the selected project; the other one is reached by its name.
      await desk.call('workspace/open', { path: other })
      out.asked = (await ask('Write the readme in project and in other, the second with Sol')).thread.messages.at(-1).text
      const chats = async () => (await desk.call('lead/chats/control', {})).chats
      out.held = (await chats()).map(one => one.holder)
      out.folders = await until(() => existsSync(join(project, 'here.txt')) && existsSync(join(other, 'here.txt')))
      out.wrote = [project, other].map(path => readFileSync(join(path, 'here.txt'), 'utf8').trim() === path)
      // The end of a short task may come while the Lead still speaks: then it rides on a tool's answer, not on a turn of its own.
      const ended = chat => new RegExp('Ordinary chat states changed.{0,900}' + chat + '[^}]{0,200}idle').test(readFileSync(process.env.FAKE_CODEX_MANAGER_LOG, 'utf8'))
      out.told = await until(() => ended('other-sol') && ended('project-sol'), 15_000)
      await settled()
      out.state = (await thread()).waitReason
    `,
  })
  assert.equal(out['asked'], 'Both are being written.')
  assert.equal(out['folders'], true); assert.deepEqual(out['wrote'], [true, true], 'each chat worked in its own project')
  assert.deepEqual(out['held'], ['lead', 'lead'], 'the window is shown the chats of both')
  const answers = heard.filter(entry => entry.event === 'answer').map(entry => JSON.stringify(entry['result']))
  assert.match(answers[0]!, /open.{1,12}project.{1,12}other|open.{1,12}other.{1,12}project/, 'it knows both by name')
  assert.doesNotMatch(answers[1]!, /problem/)
  assert.match(answers[2]!, /GPT-6\.2-Sol/); assert.match(answers[2]!, /project.{1,8}project/)
  assert.match(answers[3]!, /desk_summary/, 'a name no open project has is corrected, and nothing starts')
  assert.match(answers[4]!, /no model that fits/)
  assert.match(answers[5]!, /Write the readme/)
  assert.doesNotMatch(answers[6]!, /project-scope|refus/i, 'a look that names no project is about the selected one')
  assert.equal(out['told'], true, 'both ends reach the Lead')
  const news = heard.map(entry => JSON.stringify(entry)).filter(text => text.includes('Ordinary chat states changed')).join('\n')
  assert.match(news, /project-sol[^}]{0,200}project[^a-z-]{1,12}project[^a-z-]/, 'the news names the project that is not the selected one')
  assert.equal(out['state'], null)
})
