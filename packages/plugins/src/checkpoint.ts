import type { HarnessContext, HarnessPlugin } from '@harnessdesk/cordis-host'

import type { ScopeQuery } from '@harnessdesk/protocol'

import { gitRead } from './git-read.js'
import { PerSession } from './session-state.js'

/**
 * A safety net before the agent changes anything.
 *
 * DeepSeek Harness has `dsh-session-checkpoint-policy`. The value is simple: an
 * agent that edits ten files is much easier to let run when the previous state
 * is one command away.
 *
 * It is a commit on no branch, built from the working tree in an index of its
 * own. Nothing the user sees changes — not the tree, not what is staged, no
 * stray commits, no branch moves. `git stash create` does nearly this, but it
 * looks inside every submodule, and it fails where a file was added in name
 * only (`git add -N`). A submodule stays at the commit the project has for it.
 *
 * It deliberately does **not** restore. A plugin that can roll the working tree
 * back is a plugin that can destroy work; recording the sha and telling the user
 * the exact command is the honest division of labour.
 */

export interface Checkpoint {
  readonly sha: string
  readonly at: number
  readonly note: string
}

/** The command a user runs to inspect or recover a checkpoint. */
export const recoveryHint = (sha: string): string =>
  `git diff ${sha} — to see what changed since, or \`git restore --source ${sha} -- .\` to put it back.`

/** Runs one Git command on another index, the first argument. A plugin gives a program arguments and no variables, and Git takes its index from one. */
const ON_INDEX = ['-c', 'alias.on-index=!f() { GIT_INDEX_FILE="$1"; export GIT_INDEX_FILE; shift; exec git "$@"; }; f', 'on-index']
const NOT_RECORDED = 'No checkpoint was taken: Git could not record the project’s files.'
/** Who a checkpoint is by, whether or not the person has told Git who they are. */
const BY_DESK = ['-c', 'user.name=HarnessDesk Agent', '-c', 'user.email=agent@harnessdesk.app']

export const checkpointPlugin: HarnessPlugin = {
  manifest: {
    id: 'checkpoint',
    name: 'Checkpoints',
    description:
      'Records a recoverable snapshot of the working tree before the agent starts changing files.',
    permissions: { workspace: { read: true, write: false }, shell: true },
  },
  plugin: {
    name: 'checkpoint',
    inject: ['tools', 'hooks', 'context', 'shell', 'workspace', 'harness'],
    apply(ctx: HarnessContext) {
      /* Per conversation: the kernel is one instance for the whole
         application, so a shared list meant `list_checkpoints` — documented as
         "taken during this session" — answered with every session's, and one
         conversation starting a turn cleared another's `takenThisTurn`,
         suppressing the checkpoint it was about to take. */
      const sessions = new PerSession(() => ({
        checkpoints: [] as Checkpoint[],
        takenThisTurn: false,
      }))

      const git = async (args: readonly string[]): Promise<string | null> => {
        if (!ctx.workspace.root) return null
        const result = await gitRead(ctx.shell, args)
        return result.exitCode === 0 ? result.stdout.trim() : null
      }

      const made = async (...args: readonly string[]): Promise<string> => {
        const answer = await git(args)
        if (answer === null) throw new Error(NOT_RECORDED)
        return answer
      }

      /** Writes changed files down. One whose filter is not used here is not written as it is: it would come back as another file. */
      const add = async (...args: readonly string[]): Promise<void> => {
        const result = await gitRead(ctx.shell, args, true)
        if (result.exitCode === 0) return
        throw new Error(/ filter '.*' failed/.test(result.stderr)
          ? 'No checkpoint was taken: Git could not pass a changed file through its filter. A filter that only the project’s own settings name is not used here: set it up for all your projects (for Git LFS, git lfs install).'
          : NOT_RECORDED)
      }

      /** The project's files as they are now: HEAD where nothing changed, null where there is no commit yet. */
      const snapshot = async (): Promise<string | null> => {
        const head = await git(['rev-parse', 'HEAD'])
        if (!head) return null
        const staged = await git(['write-tree'])
        if (!staged) {
          throw new Error(await git(['ls-files', '--unmerged', '--', ':/'])
            ? 'No checkpoint was taken: this merge still has conflicts.'
            : 'No checkpoint was taken: Git could not read what is staged. Another Git command may be at work in this project; try again.')
        }
        const folders = (await made('ls-tree', '-r', '-d', '-z', '--full-tree', staged)).split('\0')
        const inner = folders.filter((entry) => entry.startsWith('160000 ')).map((entry) => entry.slice(entry.indexOf('\t') + 1))
        // Beside the project's own, which is only read, and written over each time.
        const index = `${await made('rev-parse', '--absolute-git-dir')}/harnessdesk-checkpoint-index`
        const read = [staged, `--index-output=${index}`]
        // `-m` keeps what Git knows of each file, so only changed ones are read again. It refuses a file added in name only.
        if (await git(['read-tree', '-m', ...read]) === null) await made('read-tree', ...read)
        await add(...ON_INDEX, index, 'add', '--update', '--', ':/', ...inner.map((path) => `:(top,exclude,literal)${path}`))
        const tree = await made(...ON_INDEX, index, 'write-tree')
        return tree === await made('rev-parse', 'HEAD^{tree}') ? head : made(...BY_DESK, 'commit-tree', '-p', head, '-m', 'Checkpoint', tree)
      }

      let turn: Promise<unknown> = Promise.resolve()
      const take = async (scope: ScopeQuery | undefined, note: string): Promise<Checkpoint | null> => {
        // One after another: they write to the same index, and Git lets one command at a time read what is staged.
        const mine = turn.then(snapshot)
        turn = mine.catch(() => null)
        const sha = await mine
        if (!sha) return null
        const checkpoint = { sha: sha.slice(0, 12), at: Date.now(), note }
        sessions.get(scope).checkpoints.push(checkpoint)
        return checkpoint
      }

      ctx.hooks.register({
        event: 'preTurn',
        handle: (invocation) => void (sessions.get(invocation.scope).takenThisTurn = false),
      })

      ctx.hooks.register({
        event: 'preToolUse',
        // Runs before anything that might deny, so a checkpoint exists even for
        // an operation the user goes on to refuse.
        priority: 10,
        handle: async (invocation) => {
          const state = sessions.get(invocation.scope)
          if (state.takenThisTurn) return
          const name = invocation.toolName ?? ''
          // Only for tools that can change the tree; a search does not need one.
          if (!/write|edit|patch|apply|replace|delete|move|shell|bash|exec/i.test(name)) return
          state.takenThisTurn = true
          try {
            await take(invocation.scope, `before ${name}`)
          } catch (error) {
            ctx.harness.log('warn', `Could not take an automatic checkpoint: ${error instanceof Error ? error.message : String(error)}`)
          }
          return { decision: 'allow' }
        },
      })

      ctx.tools.register({
        name: 'create_checkpoint',
        title: 'Create a checkpoint',
        description:
          'Record a recoverable snapshot of the working tree. Useful before a risky change.',
        inputSchema: {
          type: 'object',
          properties: { note: { type: 'string', description: 'What you are about to do.' } },
        },
        execute: async (args: { note?: string }, scope: ScopeQuery) => {
          const checkpoint = await take(scope, args?.note?.trim() || 'manual')
          if (!checkpoint) return 'This workspace is not a git repository, so no checkpoint was taken.'
          return `Checkpoint ${checkpoint.sha} recorded. ${recoveryHint(checkpoint.sha)}`
        },
      })

      ctx.tools.register({
        name: 'list_checkpoints',
        title: 'List checkpoints',
        description: 'List the recoverable snapshots taken during this session.',
        inputSchema: { type: 'object', properties: {} },
        execute: (_args: unknown, scope: ScopeQuery) => {
          const { checkpoints } = sessions.get(scope)
          return checkpoints.length === 0
            ? 'No checkpoints have been taken.'
            : checkpoints
                .map(
                  (entry) =>
                    `${entry.sha}  ${new Date(entry.at).toLocaleTimeString()}  ${entry.note}`,
                )
                .join('\n')
        },
      })

      ctx.context.register({
        label: 'Checkpoints',
        resolve: (scope: ScopeQuery) => {
          const { checkpoints } = sessions.get(scope)
          const latest = checkpoints[checkpoints.length - 1]
          return latest
            ? `A recoverable snapshot of the working tree was taken at ${latest.sha}. If a change goes wrong, tell the user: ${recoveryHint(latest.sha)}`
            : ''
        },
      })
    },
  },
}
