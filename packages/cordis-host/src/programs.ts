import { AsyncLocalStorage } from 'node:async_hooks'

import { capabilityBroker, programRun, type ShellOptions, type ShellResult } from './capabilities.js'
import type { ProgramStream } from './program-output.js'
import { defineProposal } from './proposals.js'

/**
 * `ctx.programs`: a program run the way long work needs it.
 *
 * `ctx.shell.run` starts a program in the checkout, with the host's plain
 * environment, and answers when it ends. A render or an export also needs
 * variables of its own, a job's own folder to run in, and its progress while
 * it runs. The grant is the same `shell`, whole or naming programs, asked at
 * the same place.
 */
export const PROGRAMS_PROPOSAL = 'programs'

export interface ProgramRunOptions extends ShellOptions {
  /**
   * Where it runs: a folder in the checkout, as for `ctx.shell.run`, or one in
   * the running job's own folder (`job.workDir`).
   */
  readonly cwd?: string
  /** Variables added to the program's environment, up to 64 of them and 32 KB in all. */
  readonly env?: Readonly<Record<string, string>>
  /**
   * Called with what the program writes, as it writes it: pieces of text, not
   * lines. The answer still holds all of it. A promise it returns is not
   * waited for. If this throws, or that promise is rejected before the program
   * has ended, it is not called again and `run` throws the same at the end.
   */
  readonly onOutput?: (text: string, stream: ProgramStream) => void
}

export interface ProgramsApi {
  /** Runs a program with these arguments, never through a shell, and answers when it ends. */
  run(command: string, args?: readonly string[], options?: ProgramRunOptions): Promise<ShellResult>
}

declare module './proposals.js' {
  interface ProposedApis {
    /** Runs a program with its own variables, in a job's own folder, and with its output as it comes, under the `shell` grant. */
    readonly programs: ProgramsApi
  }
}

defineProposal(
  PROGRAMS_PROPOSAL,
  'Programs run with their own variables, in a job’s own folder, and with their output as it comes.',
  (scope): ProgramsApi => ({
    async run(command, args = [], options = {}) {
      const { onOutput, ...rest } = options
      let thrown: { readonly error: unknown } | undefined
      // In the caller's own context: from another process the pieces arrive outside it.
      const take = onOutput && AsyncLocalStorage.bind((text: string, stream: ProgramStream): void => {
        if (thrown) return
        const failed = (error: unknown): void => { thrown ??= { error } }
        try {
          // Its rejection is taken here, or it would end the process as one nobody handled.
          Promise.resolve<unknown>(onOutput(text, stream)).catch(failed)
        } catch (error) {
          failed(error)
        }
      })
      const broker = capabilityBroker()
      const ran = broker
        ? await broker.call({ kind: 'programs', command, args: [...args], options: rest }, take) as ShellResult
        : await programRun(scope.runtime, scope.registered, command, args, rest, {}, take)
      if (thrown) throw thrown.error
      return ran
    },
  }),
)
