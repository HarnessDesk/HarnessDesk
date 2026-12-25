import { join } from 'node:path'

import { applyLibrary, planLibrary, readDefinition } from '@harnessdesk/agent-inventory'
import { runtimeId, type HostParams } from '@harnessdesk/protocol'

import { openSkill, screenDefinition, screenLibrary } from '../assistant-screen.js'
import { assertAbsoluteCwd } from '../workspace.js'
import type { HostContext, MethodsUnder } from './context.js'

/**
 * Whether the library lists a skill under this name and place. That a file is
 * in an open project is not enough for an assistant to read it as one, since
 * an agent's settings, with whatever key they hold, are kept beside its skills.
 */
const listedSkill = async (ctx: HostContext, { kind, name, path, cwd }: HostParams<'library/definition'>): Promise<boolean> => {
  if (kind !== 'skill') return false
  const { entries } = await ctx.libraryUpdates().read(await ctx.runtimes.inventory(), cwd === undefined ? {} : { cwd })
  return entries.some(entry => entry.kind === 'skill' && entry.name === name && entry.copies.some(copy => copy.path === path))
}

/**
 * One library, every agent: the skills and MCP servers on the machine, which
 * agents load each one, and the plan/apply pair that writes into an agent's
 * own configuration.
 *
 * A cwd is the project whose own directories count, and each verb refuses a
 * relative one before the engine sees it: the engine resolves it against this
 * process's working directory, for what it reads and for the roots its writes
 * are held to.
 */
export const libraryMethods = {
  'library/sources/check': async (ctx, params) => ctx.libraryUpdates().check(await ctx.runtimes.inventory(), params.names),

  'library/source/file': (ctx, params) => ctx.librarySources().file(params),

  'library/source/fetch': (ctx, params) => ctx.librarySources().fetch(params),

  'library/read': async (ctx, params) => {
    assertAbsoluteCwd(params)
    const library = await ctx.libraryUpdates().read(await ctx.runtimes.inventory(), params)
    return ctx.assistant ? screenLibrary(library, ctx.assistant.projects()) : library
  },

  'library/definition': async (ctx, params) => {
    assertAbsoluteCwd(params)
    const profiles = (await ctx.runtimes.inventory()).flatMap(agent => agent.inventoryProfile ?? [])
    // Where the file is comes last, with nothing to wait for before it is read: a project can close, and a link change, while the library is.
    if (ctx.assistant && !(await listedSkill(ctx, params) && openSkill(params.path, ctx.assistant.projects()))) return null
    // Synchronous and small: one file and a bounded directory listing.
    // It is not worth a worker, and the sheet that asked for it wants it
    // in the same frame it opened in.
    const definition = readDefinition(
      { kind: params.kind, name: params.name, path: params.path },
      { home: ctx.libraryUpdates().home, cwd: params.cwd, profiles },
    )
    return ctx.assistant && definition ? screenDefinition(definition) : definition
  },

  'library/plan': async (ctx, params) => {
    assertAbsoluteCwd(params)
    // Plan touches nothing; what it answers with is the evidence the
    // person confirms. The same brand-deduped roster as the read, so a
    // column and its install target can never disagree about which
    // runtime an agent is.
    return planLibrary(await ctx.runtimes.inventory(), params.intents, {
      libraryDir: join(ctx.state.directory, 'library'),
      cwd: params.cwd,
    })
  },

  'library/apply': async (ctx, params) => {
    assertAbsoluteCwd(params)
    // Writing into another program's configuration is the most
    // destructive thing this app does. The engine re-checks every
    // target — inside a known root, not read-only, unchanged since the
    // plan's digest — because these ops crossed a socket; and every op,
    // done or failed, lands in the audit log with its backup's address.
    const results = await applyLibrary(params.ops, {
      libraryDir: join(ctx.state.directory, 'library'),
      cwd: params.cwd,
    })
    const opById = new Map(params.ops.map((one) => [one.id, one]))
    for (const result of results) {
      const op = opById.get(result.id)
      if (!op || result.outcome === 'skipped') continue
      ctx.audit.append({
        at: Date.now(),
        runtime: op.targetRuntime ?? runtimeId('host'),
        sessionId: '',
        // The workspace the write was made from, so it shows in that
        // workspace's Activity view rather than being dropped by its root
        // filter (library writes land in $HOME, not under the workspace).
        ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
        kind: 'library/write',
        op: `${op.kind}/${op.action}`,
        name: op.name,
        path: op.targetPath,
        status: result.outcome,
        ...(result.backupPath !== undefined ? { backupPath: result.backupPath } : {}),
        ...(result.detail !== undefined ? { detail: result.detail } : {}),
      })
    }
    return results
  },

  'library/usage': (ctx) => ctx.libraryUsage().read(),

  'library/mcp/test': (ctx, params) => {
    assertAbsoluteCwd(params)
    // Only the identity crosses: the host reads the command, variables, URL
    // and headers from the declaration itself, so no parameter can name what
    // runs. Anything else a caller sends is not read.
    return ctx.mcpConnectionTests().test({
      name: params.name,
      path: params.path,
      ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
      ...(params.confirmed !== undefined ? { confirmed: params.confirmed } : {}),
    })
  },
} satisfies MethodsUnder<'library/'>
