/**
 * Whether the model in this process has asked for anything yet. Claude Code
 * runs commands of its own as it starts, and the desk asks here when it
 * refuses one: before the first tool is about to run, nothing the model did can
 * have run it. One per process, since the program starts anew with it.
 *
 * The desk asks rather than being told: a report that was lost or late would
 * leave it believing no tool had run, and hide what the model did. An answer
 * that does not come is only ever a row shown.
 */
export const FIRST_TOOL = '_harnessdesk/before_first_tool'
export const FIRST_TOOL_CAPABILITY = 'firstTool'

export class FirstToolWatch {
  #heard = false
  #used = false
  /** A hook of the desk ran, so the program is calling them. */
  heard(): void { this.#heard = true }
  /** Something asked for is about to run. There is no going back from this. */
  toolAboutToRun(): void { this.#used = true }
  /** False unless both are known: the hooks run, and none has been about a tool. */
  get beforeFirstTool(): boolean { return this.#heard && !this.#used }
}
