import { clientAgent, clientAgents, clientProjects, setClientAgent } from '../client-agents.js'
import type { MethodsUnder } from './context.js'

const refuse = async (): Promise<never> => {
  throw Object.assign(new Error('This method is available only through the client door.'), { wireCode: 'clientDoorOnly' })
}

export const clientMethods = {
  'client/hello': refuse,
  'client/subscribe': refuse,
  'client/agents': clientAgents,
  'client/agent': clientAgent,
  'client/agent/set': setClientAgent,
  'client/agent/signIn': (ctx, params) => {
    ctx.assistants.show({ page: 'signIn', runtime: ctx.runtimes.resolve(params).info.id })
    return { opened: true }
  },
  'client/projects': clientProjects,
} satisfies MethodsUnder<'client/'>
