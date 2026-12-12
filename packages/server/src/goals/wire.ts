import type { GoalView } from '@harnessdesk/protocol'

import { cardsForWire } from '../team.js'
import { folderGoneAt } from '../path-identity.js'

/** Send the same captured board the host used for placement, stripping each claim's private dirty paths. */
export const goalViewForWire = (view: GoalView): GoalView => {
  const board = view.board
  return { ...view, board: { ...board, folderGone: board.folderGone ?? folderGoneAt(board.root), intents: cardsForWire(board.intents) } }
}
