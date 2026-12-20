/**
 * A gateway tool result as MCP tool content.
 *
 * Apart from `main.ts`, which starts talking on stdio as soon as it's
 * imported, so that this can be tested (review of #187, round 2).
 */

export interface GatewayTool {
  namespace: string
  name: string
  /** Host-side plugin instance, omitted by older gateways and for attachments. */
  owner?: string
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
  /** Set for a plugin step that may wait for the person's say before it runs. */
  waitsOnPerson?: true
}

export type GatewayResult =
  | { ok: true; content: ({ type: 'text'; text: string } | { type: 'image'; url: string; mimeType?: string })[] }
  | { ok: false; error: string }

/**
 * Builds a uniquely keyed map of MCP tools from gateway tools.
 * Namespaces disambiguate only on clashes. When collisions recur (e.g. three or
 * more tools sharing a name, or distinct namespaces normalizing to the same prefix),
 * suffixes with incrementing counters keep distinct routes visible (#318).
 * An exact duplicate has no unambiguous dispatch target and is withheld.
 * Sorts tools for deterministic new aliases. The bridge retains its bindings
 * across reads so a cached tool name can never move to another route.
 */
export const buildToolIndex = (
  tools: readonly GatewayTool[],
  aliases: Map<string, string> = new Map(),
): Map<string, GatewayTool> => {
  const sorted = [...tools].sort((a, b) => {
    return a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name)
      || toolRouteKey(a).localeCompare(toolRouteKey(b))
  })
  const reserved = new Set(aliases.values())
  const byName = new Map<string, GatewayTool>()
  const routes = new Map<string, GatewayTool | null>()
  for (const tool of sorted) {
    const route = toolRouteKey(tool)
    routes.set(route, routes.has(route) ? null : tool)
  }
  for (const [route, tool] of routes) {
    if (!tool) continue
    let alias = aliases.get(route)
    if (alias === undefined) {
      const base = `${tool.namespace.replace(/#\d+$/, '')}_${tool.name}`
      alias = reserved.has(tool.name) ? base : tool.name
      for (let suffix = 2; reserved.has(alias); suffix++) alias = `${base}_${suffix}`
      aliases.set(route, alias)
      reserved.add(alias)
    }
    byName.set(alias, tool)
  }
  return byName
}

const toolRouteKey = (tool: GatewayTool): string => JSON.stringify(tool.mcp
  ? ['mcp', tool.mcp.server, tool.name]
  : ['plugin', tool.owner, tool.namespace, tool.name])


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
