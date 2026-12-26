import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseLeadChatAgent, type LeadChatChoiceAgent } from '../src/lead/chat-choice.js'

const agent = (key: string, name: string, models: readonly string[], read = true): LeadChatChoiceAgent => ({ agent: key, name,
  models: async () => { if (!read) throw new Error('not signed in'); return models.map(model => ({ id: model.toLowerCase().replace(/ /g, '-'), name: model })) } })
const desk = [agent('a', 'Agent One', ['Large 5.6', 'Large 5.5', 'Small 5']), agent('b', 'Agent Two', ['Sun 6.1', 'Moon 6']), agent('b2', 'Agent Two · account 2', ['Sun 6.1'])]

test('a model named by its family starts on the newest of it, and on the agent that offers it', async () => {
  assert.deepEqual(await chooseLeadChatAgent({ model: 'large' }, desk), { agent: 'a', agentName: 'Agent One', model: 'large-5.6', modelName: 'Large 5.6' })
  assert.deepEqual(await chooseLeadChatAgent({ model: 'Large 5.5' }, desk), { agent: 'a', agentName: 'Agent One', model: 'large-5.5', modelName: 'Large 5.5' })
  assert.deepEqual(await chooseLeadChatAgent({ model: 'moon-6' }, desk), { agent: 'b', agentName: 'Agent Two', model: 'moon-6', modelName: 'Moon 6' })
  assert.deepEqual(await chooseLeadChatAgent({ agent: 'agent two', model: 'sun' }, desk), { agent: 'b', agentName: 'Agent Two', model: 'sun-6.1', modelName: 'Sun 6.1' })
  assert.deepEqual(await chooseLeadChatAgent({ agent: 'account 2', model: 'sun' }, desk), { agent: 'b2', agentName: 'Agent Two · account 2', model: 'sun-6.1', modelName: 'Sun 6.1' })
})

test('an agent named alone keeps its own model, also when it arrives as the model', async () => {
  assert.deepEqual(await chooseLeadChatAgent({ agent: 'Agent Two' }, desk), { agent: 'b', agentName: 'Agent Two' })
  assert.deepEqual(await chooseLeadChatAgent({ model: 'Agent One' }, desk), { agent: 'a', agentName: 'Agent One' })
})

test('a name that fits nothing starts nothing and says what there is', async () => {
  for (const [want, says] of [[{ model: 'Large 4' }, /no model that fits.*Agent One \(Large 5\.6, Large 5\.5, Small 5\)/s], [{ agent: 'Agent Nine' }, /no agent.*Agent One, Agent Two/s], [{ agent: 'Agent One', model: 'sun' }, /no model that fits.*Agent One \(/s], [{ model: '!!' }, /no model/]] as const) {
    const result = await chooseLeadChatAgent(want, desk)
    assert.ok('problem' in result, JSON.stringify(result)); assert.match(result.problem, says); assert.match(result.problem, /Nothing was started/)
  }
  const quiet = await chooseLeadChatAgent({ model: 'sun' }, [agent('c', 'Agent Three', [], false)])
  assert.ok('problem' in quiet && /could not read/.test(quiet.problem))
  assert.ok('problem' in await chooseLeadChatAgent({ agent: 'x' }, []))
})

test('a version is the version asked for, and never a bigger or smaller sibling of it', async () => {
  const picks = async (model: string, models: readonly string[]) => { const found = await chooseLeadChatAgent({ model }, [agent('a', 'Agent One', models)]); return 'problem' in found ? null : found.modelName }
  assert.equal(await picks('Sun 5', ['Sun 4.5', 'Sun 5.6']), 'Sun 5.6')
  assert.equal(await picks('Sun 5', ['Sun 4.5']), null)
  assert.equal(await picks('Sun 5.1', ['Sun 5.1 Coder Mini']), null)
  assert.equal(await picks('Sun 5.1', ['Sun 5.1 Coder Mini', 'Sun 5.1']), 'Sun 5.1')
  assert.equal(await picks('Sun 5.1 mini', ['Sun 5.1', 'Sun 5.1 Mini']), 'Sun 5.1 Mini')
  assert.equal(await picks('sun-5-1', ['Sun 5.1']), 'Sun 5.1')
  assert.equal(await picks('Sun 5.10', ['Sun 5.1']), null)
  assert.equal(await picks('Sun 5.5', ['Sun 55']), null)
  assert.equal(await picks('Sun 5.1', ['Sun Mini 5.1']), null)
  assert.equal(await picks('s3', ['s3-mini']), null)
  assert.equal(await picks('Sun 5.1', ['Sun 5.1 (Mini)']), null)
  assert.equal(await picks('Sun 5.1', ['Sun 5.1 (Mini)', 'Sun 5.1 (recommended)']), 'Sun 5.1 (recommended)')
  assert.equal(await picks('Large', ['Maker Large 5.6 (1M context)', 'Maker Small 5']), 'Maker Large 5.6 (1M context)')
  assert.equal(await picks('Large 5', ['Maker Large 5 latest']), 'Maker Large 5 latest')
  assert.equal(await picks('Large', ['Maker Large Fast 5.6']), null)
})
