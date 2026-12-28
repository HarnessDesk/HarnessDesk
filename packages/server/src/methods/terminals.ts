import { sessionId as makeSessionId, type HostParams } from '@harnessdesk/protocol'

import { within } from '../seat-reads.js'
import { terminalOwner } from '../terminals.js'
import { confine, workspaceActionPath } from '../workspace.js'
import type { HostContext, MethodsUnder } from './context.js'

export const TERMINAL_ACCOUNT_READ_DEADLINE_MS = 2_000

type TerminalTarget = Pick<HostParams<'terminal/open'>, 'runtime' | 'sessionId' | 'cwd' | 'expectedFolder'>

export async function terminalProvider(ctx: HostContext, params: Pick<TerminalTarget, 'runtime'>) {
  const requested = ctx.runtimes.resolve(params)
  // Prefer the conversation’s own sandbox. Otherwise try ready providers
  // first, then starting ones, then idle ones. Only compare accounts in
  // the ready tier because an account read can wait for startup.
  let provider = requested.processes ? requested : undefined
  if (!provider) {
    const candidates = ctx.runtimes.all().filter((candidate) => candidate.processes)
    for (const state of ['ready', 'starting', 'idle'] as const) {
      const tier = candidates.filter((candidate) => candidate.health().state === state)
      if (tier.length === 0) continue
      if (state !== 'ready' || tier.length === 1) {
        provider = tier[0]
        break
      }

      let answered: typeof requested | undefined
      for (const candidate of tier) {
        const result = await within(async () => {
          const account = await candidate.getAccount()
          return account.accounts.length === 0 && account.signInMethods.length > 0 && !account.unchecked
        }, TERMINAL_ACCOUNT_READ_DEADLINE_MS)
        if (result.settled !== 'value') {
          ctx.logger.warn('a terminal provider account read did not answer, so other providers are preferred', {
            runtime: candidate.info.id,
            ...(result.settled === 'late'
              ? { afterMs: TERMINAL_ACCOUNT_READ_DEADLINE_MS }
              : { error: String(result.error) }),
          })
          continue
        }
        answered ??= candidate
        if (!result.value) {
          provider = candidate
          break
        }
      }
      provider ??= answered ?? tier[0]
      break
    }
  }
  if (!provider?.processes) {
    throw new Error(
      `${requested.info.presentation.name} does not run commands for the interface, ` +
        'and no other runtime is available to host a terminal.',
    )
  }
  return { runtime: provider.info.id, processes: provider.processes, own: provider === requested }
}

export async function terminalDirectory(ctx: HostContext, params: TerminalTarget) {
  const requested = ctx.runtimes.resolve(params)
  const expectedFolder = params.sessionId
    ? await ctx.sessions.terminalFolder(requested.info.id, makeSessionId(params.sessionId), params.cwd, params.expectedFolder)
    : params.expectedFolder
  const target = params.sessionId && expectedFolder ? expectedFolder.path : params.cwd
  // A replaced directory has already fallen out of openRoots. Explain the
  // lost selection and still confine the spelling the caller actually named.
  if (expectedFolder) await workspaceActionPath(target, expectedFolder)
  const admitted = await confine(target, await ctx.workspaces.openRoots(target), { openedAlias: ctx.workspaces.openedAlias, physical: true })
  return workspaceActionPath(admitted, expectedFolder)
}

/** PTYs that outlive a client reload, hosted by whichever runtime runs processes. */
export const terminalMethods = {
  'terminal/open': async (ctx, params) => {
    const browserRun = params.purpose === 'browser-run'
    if (browserRun && (typeof params.command !== 'string' || !params.command.trim())) {
      throw new Error('Browser Run needs a project command.')
    }
    const provider = await terminalProvider(ctx, params)
    const owner = params.sessionId ? { runtime: ctx.runtimes.resolve(params).info.id, sessionId: makeSessionId(params.sessionId) } : null
    // The folder it is about to open in counts as in use from before it is looked at.
    const terminalId = await ctx.stillRunning.starting(params.cwd, owner, async () => ctx.terminals.open({
      runtime: provider.runtime,
      processes: provider.processes,
      cwd: await terminalDirectory(ctx, params),
      size: params.size,
      // Pressing Run authorizes this process alone. The renderer door does
      // not grant permission to server_start or change the session profile.
      ...(browserRun ? { outsideSandbox: true } : params.sessionId && provider.own ? { sessionId: makeSessionId(params.sessionId) } : {}),
      // Shell text stays text until the terminal host selects its platform's shell.
      ...(params.command !== undefined ? { command: params.command } : {}),
      ...(owner ? { owner: terminalOwner(owner.runtime, owner.sessionId) } : {}),
    }), 'terminal')
    return { terminalId, runtime: provider.runtime }
  },

  'terminal/attach': (ctx, params) => ctx.terminals.attach(params.terminalId),

  'terminal/write': async (ctx, params) => {
    await ctx.terminals.write(params.terminalId, Buffer.from(params.data, 'base64'))
    return null
  },

  'terminal/resize': async (ctx, params) => {
    await ctx.terminals.resize(params.terminalId, params.size)
    return null
  },

  'terminal/stop': async (ctx, params) => {
    await ctx.terminals.stop(params.terminalId)
    return null
  },

  'terminal/close': async (ctx, params) => {
    await ctx.terminals.close(params.terminalId)
    return null
  },
} satisfies MethodsUnder<'terminal/'>
