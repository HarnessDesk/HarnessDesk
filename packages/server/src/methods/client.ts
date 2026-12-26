import { agentCalled, clientAgent, clientAgents, clientProjects, setClientAgent } from '../client-agents.js'
import { clientPlugin, clientPlugins, setClientPlugin, useClientPlugin } from '../client-plugins.js'
import { showClientProject } from '../client-show.js'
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
    ctx.assistants.show({ page: 'signIn', runtime: agentCalled(ctx, params.runtime).info.id }, ctx.assistant?.name)
    return { opened: true }
  },
  'client/projects': clientProjects,
  'client/project/show': showClientProject,
  'client/plugins': clientPlugins,
  'client/plugin': clientPlugin,
  'client/plugin/use': useClientPlugin,
  'client/plugin/set': setClientPlugin,
  'client/plugin/install': (ctx, { source }) => {
    ctx.assistants.show({ page: 'installPlugin', source }, ctx.assistant?.name)
    return { opened: true }
  },
} satisfies MethodsUnder<'client/'>
