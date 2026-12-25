/**
 * A conversation that can only manage (`ManagerSession` in the protocol package), over ACP's extension channel. One for
 * each process, so ending it is ending the process. Mirrored in @harnessdesk/transport-acp.
 */
export const MANAGER_CAPABILITY = 'manager'
/** Client → agent: `{ instructions, tools, cwd, model? }`. Answers `{ model }` once nothing but those tools is in reach. */
export const MANAGER_OPEN = '_harnessdesk/manager/open'
/** Client → agent: `{ text }`. Answers `{ text, usage }` when the agent has finished answering. */
export const MANAGER_TURN = '_harnessdesk/manager/turn'
/** Agent → client: `{ id, tool, input }`. Answers `{ ok, text }`, however long that takes. */
export const MANAGER_CALL = '_harnessdesk/manager/call'
/** Agent → client, once in each turn: may the agent be asked now? Asked last, just before it is. Answers `{ ok }`; on a no the turn fails as `stopped`, `what` being `away`. */
export const MANAGER_BEGIN = '_harnessdesk/manager/begin'
/** Agent → client, no answer: the agent did something, so it is thinking and not hung. */
export const MANAGER_ACTIVITY = '_harnessdesk/manager/activity'
/** The JSON-RPC code of a refused open or a failed turn, with `{ manager: { failure, what } }` as its data. */
export const MANAGER_FAILED = -32050
