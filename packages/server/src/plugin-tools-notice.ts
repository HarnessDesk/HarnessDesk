/**
 * Telling a conversation that a plugin installed while it is open has not
 * reached its agent.
 *
 * Some agents take their tool list once, as a conversation opens, and cannot
 * be handed another one mid-conversation; their runtime implements
 * `AgentSession.unofferedTools`. An agent that hears of a change by itself
 * (MCP's `tools/list_changed`) gets the new tools at its next turn, and its
 * runtime leaves the method out. After a plugin change the host asks every
 * open conversation, and puts one note in each that names a tool it has not
 * been told about yet: no turn starts, the note is for the person. Once the
 * conversation is back within what it was offered, a later install is told
 * afresh.
 */

/** The kind of the note, which the window's notice policy names. */
export const PLUGIN_TOOLS_NOTICE_KIND = 'plugin:next-conversation'
/** The note itself: one line, saying where the new tools are. */
export const PLUGIN_TOOLS_NOTICE = 'Plugin tools added since this conversation started arrive in your next conversation.'
/** Registry events arrive in bursts as a plugin loads; one look after the burst. */
export const PLUGIN_TOOLS_SETTLE_MS = 150

/** What each open conversation has already been told is missing from it. */
export class PluginToolsTold {
  #told = new Map<string, ReadonlySet<string>>()

  /**
   * One look at every open conversation. `conversations` gives each one's key
   * and what it is missing now; a conversation that answers with a tool it
   * was not told about is returned, to be told. A conversation not listed has
   * closed or caught up, and forgets what it was told.
   */
  look(conversations: Iterable<{ readonly key: string; readonly unoffered: readonly string[] }>): string[] {
    const next = new Map<string, ReadonlySet<string>>()
    const tell: string[] = []
    for (const { key, unoffered } of conversations) {
      if (unoffered.length === 0) continue
      const told = this.#told.get(key)
      if (!told || unoffered.some((name) => !told.has(name))) tell.push(key)
      next.set(key, new Set(unoffered))
    }
    this.#told = next
    return tell
  }
}
