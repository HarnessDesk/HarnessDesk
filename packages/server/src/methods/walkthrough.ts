import { allowsWrite, runtimeId, sessionId, type AgentSession, type Session, type WalkthroughAddress } from '@harnessdesk/protocol'

import type { DispatchAdmission } from '../dispatch-admission.js'
import { captureSessionChange, captureWalkthrough, walkthroughInput } from '../walkthrough.js'
import { confineWorkspaceAction, readWorkspaceFolder } from '../workspace.js'
import type { HostContext, MethodsUnder } from './context.js'
import { queueTurn } from './turns.js'

const sessionOf = (address: Omit<WalkthroughAddress, 'staged'>) =>
  ({ runtime: runtimeId(address.runtime), sessionId: sessionId(address.sessionId) })

async function comparison<T extends { readonly repository: string | null }>(ctx: HostContext, address: Omit<WalkthroughAddress, 'staged'>,
  capture: (root: string, start: () => Promise<string | null>) => Promise<T>, session: Session) {
  const params = sessionOf(address)
  const root = await confineWorkspaceAction(session.cwd, session.folderBinding ?? undefined, ctx.workspaces.confineGitRoot)
  const snapshot = await capture(root, async () =>
    (await ctx.reviewBase.read(params.runtime, session.id, root, session.git?.sha)).sha)
  const blocked = () => {
    if (!snapshot.repository) return
    const { grant, pending } = ctx.grants.view(params)
    if (pending || (grant?.read === 'write' && !allowsWrite(grant, snapshot.repository))) {
      return 'This conversation does not have read access to the whole checkout.'
    }
  }
  return { params, snapshot, root, blocked }
}

const reviewed = async (ctx: HostContext, address: WalkthroughAddress) => {
  const record = ctx.sessions.record(sessionOf(address))
  return { record, ...await comparison(ctx, address, (root, start) => captureWalkthrough(root, address.staged, start), record.session) }
}

/** Everything a conversation changed in its checkout, as files named from its top: null where it may not read the whole of it, or has none. */
export async function sessionCheckout(ctx: HostContext, address: Omit<WalkthroughAddress, 'staged'>, session: Session) {
  const { snapshot: { files, repository }, blocked } = await comparison(ctx, address, captureSessionChange, session)
  return repository && !blocked() ? { files, repository } : null
}
export const sessionChanges = async (...asked: Parameters<typeof sessionCheckout>) => (await sessionCheckout(...asked))?.files ?? null

export const walkthroughMethods = {
  'walkthrough/read': async (ctx, address) => {
    const { record, snapshot, blocked } = await reviewed(ctx, address)
    return ctx.walkthroughs.read(address, snapshot, record.queue.status === 'paused', blocked())
  },

  'walkthrough/write': async (ctx, address) => {
    const { params, record, root, snapshot, blocked } = await reviewed(ctx, address)
    const assertAccess = () => {
      const reason = blocked()
      if (reason) throw new Error(reason)
    }
    assertAccess()
    if (snapshot.change !== address.change) throw new Error('The change moved. Read it again before writing a walkthrough.')
    const folder = await readWorkspaceFolder(root, record.session.folderBinding ?? undefined)
    if (ctx.sessions.record(params) !== record) throw new Error('The conversation changed. Read the change again.')
    const attempt = ctx.walkthroughs.begin(address, snapshot)
    const admit: DispatchAdmission<AgentSession> = Object.assign(async (live: AgentSession) => {
      await readWorkspaceFolder(live.settings().cwd, folder)
    }, {
      assertDispatch: assertAccess,
      fixedQueueEntry: true as const,
      dispatchStarted: attempt.started,
      dispatchAccepted: (id: string) => {
        attempt.accepted(id)
        // Very short turns can finish before send returns its ID.
        const completed = record.session.turns.find(turn => turn.id === id && turn.status !== 'inProgress')
        if (completed) void ctx.walkthroughs.complete(address, completed).catch(() => ctx.logger.warn('Could not save the walkthrough.'))
      },
      queueRemoved: attempt.removed,
      dispatchUnconfirmed: async () => attempt.failed(),
      retireUnconfirmed: true,
    })
    try {
      const sent = await queueTurn(ctx, { ...params, input: walkthroughInput(snapshot, root) }, undefined, admit, true)
      if (sent.queuedId) attempt.waiting(sent.queuedId)
    } catch {
      attempt.failed()
    }
    return ctx.walkthroughs.read(address, snapshot, record.queue.status === 'paused')
  },

  'walkthrough/cancel': async (ctx, address) => {
    const record = ctx.sessions.record(sessionOf(address))
    if (ctx.walkthroughs.canCancel(address, address.id)) {
      ctx.registry.cancelQueued(record, address.id)
      ctx.queue.push(record)
    }
    const { snapshot, blocked } = await reviewed(ctx, address)
    return ctx.walkthroughs.read(address, snapshot, record.queue.status === 'paused', blocked())
  },
} satisfies MethodsUnder<'walkthrough/'>
