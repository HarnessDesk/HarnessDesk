/**
 * A gateway tool result as MCP tool content.
 *
 * Apart from `main.ts`, which starts talking on stdio as soon as it's
 * imported, so that this can be tested (review of #187, round 2).
 */

export interface GatewayTool {
  namespace: string
  name: string
  description: string
  inputSchema: unknown
  /**
   * Set only for a Seat's approved external MCP server tool (phase 12): the
   * server this tool's real schema was fetched from, and the name a call
   * routes back to. Absent for the desk's own plugin tools, which call
   * `tools/invoke` instead — the one thing `main.ts` needs to route a call
   * to the right verb on the gateway socket.
   */
  mcp?: { readonly server: string }
}

export type GatewayResult =
  | { ok: true; content: ({ type: 'text'; text: string } | { type: 'image'; url: string; mimeType?: string })[] }
  | { ok: false; error: string }

/**
 * Builds a uniquely keyed map of MCP tools from gateway tools.
 * Namespaces disambiguate only on clashes. When collisions recur (e.g. three or
 * more tools sharing a name, or distinct namespaces normalizing to the same prefix),
 * suffixes with incrementing counters to ensure no tool is silently dropped (#318).
 * Sorts tools deterministically by namespace and name first so disambiguation
 * does not depend on gateway list ordering (#497). Keep the assignments for
 * the lifetime of the bridge. A name previously advertised for one tool
 * must never name another tool when the first is no longer available.
 */
export const buildToolIndex = (tools: readonly GatewayTool[], names = new Map<string, string>()): Map<string, GatewayTool> => {
  const sorted = [...tools].sort((a, b) => {
    const nsCmp = a.namespace.localeCompare(b.namespace)
    if (nsCmp !== 0) return nsCmp
    return a.name.localeCompare(b.name)
  })
  const byName = new Map<string, GatewayTool>()
  const reserved = new Set(names.values())
  for (const tool of sorted) {
    const identity = JSON.stringify([tool.mcp ? ['mcp', tool.mcp.server] : ['plugin', tool.namespace], tool.name])
    let key = names.get(identity)
    if (key === undefined) {
      key = tool.name
      if (reserved.has(key)) {
        const base = `${tool.namespace.replace(/#\d+$/, '')}_${tool.name}`
        key = base
        let count = 2
        while (reserved.has(key)) key = `${base}_${count++}`
      }
      names.set(identity, key)
      reserved.add(key)
    }
    byName.set(key, tool)
  }
  return byName
}


/**
 * An image part becomes MCP image content, which carries bytes: the data URL's
 * payload, typed by the data URL's own header before any declared type,
 * because the header is what the bytes are. A linked image has no bytes to
 * carry, so it's named as a link: as image content the URL itself went out as
 * base64, which no model decodes (#51, review of #187, round 2).
 */
export const toMcpContent = (result: GatewayResult): { content: object[]; isError?: boolean } => {
  if (!result.ok) return { content: [{ type: 'text', text: result.error }], isError: true }
  const content = result.content.map((part) => {
    if (part.type === 'text') return { type: 'text', text: part.text }
    if (!part.url.startsWith('data:')) return { type: 'text', text: `An image at ${part.url}` }
    return {
      type: 'image',
      data: part.url.slice(part.url.indexOf(',') + 1),
      mimeType: /^data:([^;,]+)/i.exec(part.url)?.[1]?.toLowerCase() ?? part.mimeType ?? 'image/png',
    }
  })
  return { content: content.length > 0 ? content : [{ type: 'text', text: '' }] }
}
