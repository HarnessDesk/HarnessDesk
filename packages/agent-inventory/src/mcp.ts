/**
 * MCP servers: one canonical spec, per-agent codecs, and a `canHost`
 * preflight.
 *
 * Every agent measured stores the same idea — a name mapping to either a
 * command to run or a URL to reach — but each spells it in its own file and
 * its own dialect. The codec's job is faithful translation both ways, and
 * `canHost` is the honesty rule applied to writes: a pair the target's
 * format cannot represent is excluded and said so, never written
 * misrepresented. The example that forced this: Codex's TOML has no SSE
 * spelling, so writing an SSE server there persists a url-only entry Codex
 * loads as streamable HTTP — a silent reclassification the reader would
 * then confirm.
 */

/** The canonical shape every dialect encodes from and decodes to. */
export interface McpServerSpec {
  readonly name: string
  readonly transport: 'stdio' | 'http' | 'sse'
  readonly command?: string
  readonly args?: readonly string[]
  readonly env?: Readonly<Record<string, string>>
  /** Additional environment names forwarded by the reading agent (Codex env_vars). */
  readonly envVars?: readonly string[]
  readonly url?: string
  readonly headers?: Readonly<Record<string, string>>
}

/**
 * A stable serialization of a spec — fixed field order, env/headers as sorted
 * pairs — so the same server means the same string however its dialect spelled
 * it or its optional keys were decoded. It is what "are these two copies the
 * same server?" must digest: comparing the per-dialect *text* reports a server
 * correctly present in two agents as `differs` forever, and refuses an
 * identical install as "different settings".
 */
export const canonicalMcp = (spec: McpServerSpec): string => {
  const sorted = (record: Readonly<Record<string, string>> | undefined): [string, string][] =>
    Object.entries(record ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return JSON.stringify({
    name: spec.name,
    transport: spec.transport,
    command: spec.command ?? null,
    url: spec.url ?? null,
    args: spec.args ?? [],
    env: sorted(spec.env),
    headers: sorted(spec.headers),
    ...(spec.envVars?.length ? { envVars: [...spec.envVars].sort() } : {}),
  })
}

/**
 * Which spelling family a configuration file uses. Derived from brand, not
 * format: Gemini's `settings.json` and Claude Code's `.claude.json` are both
 * JSON and disagree about what a bare `url` means.
 */
export type McpDialect = 'claude' | 'cursor' | 'gemini' | 'codex' | 'opencode'

/**
 * The inside of a one-line TOML inline table `key = { … }`, up to the first `}` outside a double-quoted string, so a
 * `${VAR}` value and a trailing `# {comment}` both read right. `undefined` when the key is absent, `null` when its
 * table does not close on that line.
 */
const inlineTableBody = (body: string, key: string): string | null | undefined => {
  const open = new RegExp(`^\\s*${key}\\s*=\\s*\\{`, 'm').exec(body)
  if (!open) return undefined
  let quoted = false
  for (let at = open.index + open[0].length; at < body.length; at++) {
    const char = body[at]
    if (char === '\n') return null
    if (quoted && char === '\\') { at++; continue }
    if (char === '"') quoted = !quoted
    else if (!quoted && char === '}') return body.slice(open.index + open[0].length, at)
  }
  return null
}

export const dialectFor = (brand: string): McpDialect | null => {
  if (brand === 'claudecode' || brand === 'claude') return 'claude'
  if (brand === 'cursor' || brand === 'cursoragent') return 'cursor'
  if (brand === 'geminicli' || brand === 'gemini') return 'gemini'
  if (brand === 'codex' || brand === 'openaicodex') return 'codex'
  if (brand === 'opencode') return 'opencode'
  return null
}

/**
 * OpenCode's layout, named as the location table's `key`. OpenCode 2 keeps
 * its servers under `mcp.servers`; OpenCode 1 kept them directly under `mcp`,
 * beside nothing else, and OpenCode 2 still loads those (it normalises them
 * in memory without rewriting the file). So a read takes both — a member of
 * `mcp` counts as a 1.x server only when it is an object with a `type`, the
 * one shape OpenCode 2 accepts, and `mcp.servers` wins a name both spell —
 * and a write always goes under `mcp.servers`, taking any 1.x spelling of the
 * same name with it so the file never declares one server twice.
 * https://opencode.ai/docs/mcp-servers/ and https://opencode.ai/docs/migrate-v1/
 */
export const OPENCODE_MCP_KEY = 'mcp.servers'

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** A 1.x member of OpenCode's `mcp`: an object that says which kind of server it is. */
const isOpenCodeV1Server = (name: string, value: unknown): boolean =>
  name !== 'servers' && name !== 'timeout' && isObject(value) && typeof value['type'] === 'string'

/**
 * The servers a parsed JSON configuration declares under `key`, as own keys
 * only, or null when there is no such table. The one place a JSON layout is
 * read, so the scanner, the decoder and the edit agree on what is declared.
 */
export const jsonServers = (parsed: unknown, key: string): Record<string, unknown> | null => {
  if (!isObject(parsed)) return null
  if (key === OPENCODE_MCP_KEY) {
    const mcp = Object.hasOwn(parsed, 'mcp') ? parsed['mcp'] : undefined
    if (!isObject(mcp)) return null
    const servers: Record<string, unknown> = Object.create(null)
    for (const [name, value] of Object.entries(mcp)) if (isOpenCodeV1Server(name, value)) servers[name] = value
    const v2 = Object.hasOwn(mcp, 'servers') ? mcp['servers'] : undefined
    if (isObject(v2)) for (const [name, value] of Object.entries(v2)) servers[name] = value
    return servers
  }
  const servers = Object.hasOwn(parsed, key) ? parsed[key] : undefined
  return servers && typeof servers === 'object' ? servers as Record<string, unknown> : null
}

/**
 * Reads a JSON configuration, and — only when strict JSON refuses it — the
 * JSONC spelling OpenCode also accepts: comments and trailing commas outside
 * strings. Only a read uses this; an edit parses strictly, so a file with
 * comments is refused rather than rewritten without them.
 */
export const parseJsonConfig = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch (strict) {
    let out = ''
    let quoted = false
    for (let at = 0; at < text.length; at++) {
      const char = text[at]!
      if (quoted) {
        out += char
        if (char === '\\') { out += text[at + 1] ?? ''; at++ }
        else if (char === '"') quoted = false
        continue
      }
      if (char === '"') { quoted = true; out += char; continue }
      if (char === '/' && text[at + 1] === '/') {
        while (at < text.length && text[at] !== '\n') at++
        out += '\n'
        continue
      }
      if (char === '/' && text[at + 1] === '*') {
        const end = text.indexOf('*/', at + 2)
        if (end === -1) throw strict
        at = end + 1
        continue
      }
      out += char
    }
    // A trailing comma before a closing bracket, outside strings: strings were copied whole above, so re-scan them.
    let cleaned = ''
    quoted = false
    for (let at = 0; at < out.length; at++) {
      const char = out[at]!
      if (quoted) {
        cleaned += char
        if (char === '\\') { cleaned += out[at + 1] ?? ''; at++ }
        else if (char === '"') quoted = false
        continue
      }
      if (char === '"') { quoted = true; cleaned += char; continue }
      if (char === ',') {
        const next = /^\s*([\]}])/.exec(out.slice(at + 1))
        if (next) continue
      }
      cleaned += char
    }
    try {
      return JSON.parse(cleaned)
    } catch {
      throw strict
    }
  }
}

/**
 * Transport normalisation: `streamable-http`, `streamableHttp`, `Streamable
 * HTTP` and `http` are one transport; `local` is OpenCode's spelling of
 * stdio. Everything unrecognised returns null rather than a guess.
 */
const normaliseTransport = (raw: unknown): 'stdio' | 'http' | 'sse' | null => {
  if (typeof raw !== 'string') return null
  const squeezed = raw.toLowerCase().replace(/[\s_-]/g, '')
  if (squeezed === 'stdio' || squeezed === 'local') return 'stdio'
  if (squeezed === 'http' || squeezed === 'streamablehttp' || squeezed === 'remote') return 'http'
  if (squeezed === 'sse') return 'sse'
  return null
}

/**
 * "Present, but this format's value could not be carried faithfully." A
 * decoder that hits it returns `null` so the copy is *refused* rather than
 * written with a field silently dropped — the whole point of the canonical
 * layer is that a translation it cannot make honestly is one it declines.
 */
const LOSSY = Symbol('mcp-lossy')

const stringRecord = (value: unknown): Record<string, string> | undefined | typeof LOSSY => {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) return LOSSY
  const entries = Object.entries(value as Record<string, unknown>)
  // A number or boolean env value (`PORT: 3000`) is meaningful; dropping it
  // would install a server that starts wrong, so refuse instead.
  if (entries.some(([, entry]) => typeof entry !== 'string')) return LOSSY
  const out: Record<string, string> = {}
  for (const [key, entry] of entries) out[key] = entry as string
  return Object.keys(out).length > 0 ? out : undefined
}

const stringArray = (value: unknown): string[] | undefined | typeof LOSSY => {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) return LOSSY
  // One non-string element (`8080`) would otherwise take the whole args list
  // with it and launch the server with no arguments at all.
  return value.every((one) => typeof one === 'string') ? (value as string[]) : LOSSY
}

/** One JSON declaration → canonical, per the dialect that wrote it. */
const decodeJsonEntry = (name: string, entry: unknown, dialect: McpDialect): McpServerSpec | null => {
  if (!entry || typeof entry !== 'object') return null
  const record = entry as Record<string, unknown>
  if (dialect === 'opencode') return decodeOpenCodeEntry(name, record)
  const declared = normaliseTransport(record['type'] ?? record['transport'])
  const command = typeof record['command'] === 'string' ? record['command'] : undefined

  if (command !== undefined && (declared === null || declared === 'stdio')) {
    const args = stringArray(record['args'])
    const env = stringRecord(record['env'])
    if (args === LOSSY || env === LOSSY) return null
    return {
      name,
      transport: 'stdio',
      command,
      ...(args ? { args } : {}),
      ...(env ? { env } : {}),
    }
  }

  // Gemini splits the meaning across two keys: `httpUrl` is streamable HTTP
  // and a bare `url` is SSE. Everyone else's bare `url` is streamable HTTP.
  const httpUrl = typeof record['httpUrl'] === 'string' ? record['httpUrl'] : undefined
  const url = typeof record['url'] === 'string' ? record['url'] : undefined
  const headers = stringRecord(record['headers'])
  if (headers === LOSSY) return null

  let transport: 'http' | 'sse' | null = declared === 'stdio' ? null : declared
  let resolved = url
  if (dialect === 'gemini' && httpUrl !== undefined) {
    transport ??= 'http'
    resolved = httpUrl
  } else if (dialect === 'gemini' && url !== undefined) {
    transport ??= 'sse'
  } else if (url !== undefined) {
    transport ??= 'http'
  }
  if (resolved === undefined || transport === null) return null
  return { name, transport, url: resolved, ...(headers ? { headers } : {}) }
}

/**
 * OpenCode spells a server its own way: `type` is `local` or `remote` and is
 * required, a local server's `command` is one array (the program, then its
 * arguments) with its environment under `environment`, and a remote server
 * negotiates its own transport from one `url`. A remote server reads as
 * streamable HTTP, which is what OpenCode tries first.
 */
const decodeOpenCodeEntry = (name: string, record: Record<string, unknown>): McpServerSpec | null => {
  const type = record['type']
  if (type === 'local') {
    const command = stringArray(record['command'])
    const env = stringRecord(record['environment'])
    if (command === LOSSY || env === LOSSY || command === undefined || command.length === 0 || command[0] === '') return null
    const [program, ...args] = command
    return {
      name,
      transport: 'stdio',
      command: program!,
      ...(args.length > 0 ? { args } : {}),
      ...(env ? { env } : {}),
    }
  }
  if (type === 'remote') {
    const url = typeof record['url'] === 'string' && record['url'] !== '' ? record['url'] : undefined
    const headers = stringRecord(record['headers'])
    if (url === undefined || headers === LOSSY) return null
    return { name, transport: 'http', url, ...(headers ? { headers } : {}) }
  }
  return null
}

/** Read a TOML string array without treating quoted brackets or comments as syntax. */
const tomlStringArray = (text: string): string[] | null => {
  if (text[0] !== '[') return null
  let i = 1
  const values: string[] = []
  const skip = () => {
    for (;;) {
      while (i < text.length && /\s/.test(text[i]!)) i++
      if (text[i] !== '#') break
      while (i < text.length && text[i] !== '\n') i++
    }
  }
  const finish = (): string[] | null =>
    /^[ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)/.test(text.slice(i + 1)) ? values : null
  for (;;) {
    skip()
    if (text[i] === ']') return finish()
    const quote = text[i++]
    if (quote !== '"' && quote !== "'") return null
    let value = ''
    let closed = false
    while (i < text.length) {
      const char = text[i++]!
      if (char === quote) { closed = true; break }
      if (char < ' ' || char === '\x7f') return null
      if (quote === '"' && char === '\\') {
        const escape = text[i++]
        const escapes: Record<string, string> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' }
        if (escape !== undefined && Object.hasOwn(escapes, escape)) value += escapes[escape]
        else if (escape === 'u' || escape === 'U') {
          const length = escape === 'u' ? 4 : 8
          const hex = text.slice(i, i + length)
          if (hex.length !== length || !/^[0-9a-f]+$/i.test(hex)) return null
          const point = Number.parseInt(hex, 16)
          if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return null
          value += String.fromCodePoint(point)
          i += length
        } else return null
      } else value += char
    }
    if (!closed) return null
    values.push(value)
    skip()
    if (text[i] === ']') return finish()
    if (text[i++] !== ',') return null
  }
}

/** One `[mcp_servers.<name>]` table body → canonical. */
const decodeTomlEntry = (name: string, body: string): McpServerSpec | null => {
  const { tables, assignments } = scanToml(body.split('\n'))
  if (tables.length > 1 || tables.some(table => table.array || table.path.length !== 2 || table.path[1] !== name)) return null
  if (assignments.some(({ section, path }) => path.length !== section.length + 1)) return null
  const fields = new Set(assignments.map(({ path }) => path.at(-1)!))
  if (fields.size !== assignments.length) return null

  const string = (key: string): string | undefined => {
    const start = new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*`, 'm').exec(body)
    const value = start && /^("(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*')[ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)/.exec(body.slice(start.index + start[0].length))?.[1]
    return value ? tomlStringArray(`[${value}]`)?.[0] : undefined
  }
  const command = string('command')
  if (command !== undefined && fields.has('command')) {
    const supported = new Set(['command', 'args', 'env', 'env_vars'])
    if ([...fields].some(field => !supported.has(field))) return null
    // Refuse rather than decode a partial server: a field this reader cannot
    // parse faithfully (a multi-line array, a sub-table `env`, an unusual key)
    // must not be silently dropped and then written as a different server.
    let args: string[] | undefined
    const argsRaw = /^\s*args\s*=\s*(\[[^\]]*\])/m.exec(body)?.[1]
    if (argsRaw !== undefined) {
      let parsed: unknown
      try {
        // A TOML array of double-quoted strings is JSON-compatible.
        parsed = JSON.parse(argsRaw)
      } catch {
        return null
      }
      const cleaned = stringArray(parsed)
      if (cleaned === LOSSY) return null
      args = cleaned
    } else if (fields.has('args')) {
      // An args line we could not even bracket-match (a multi-line array).
      return null
    }

    const env = new Map<string, string>()
    const envRaw = inlineTableBody(body, 'env')
    if (envRaw === null) return null
    if (envRaw !== undefined) {
      for (const pair of envRaw.split(',').map((one) => one.trim()).filter(Boolean)) {
        const match = /^([A-Za-z0-9_]+)\s*=\s*("[^"]*")$/.exec(pair)
        if (!match || match[1] === undefined || match[2] === undefined) return null
        const value = tomlStringArray(`[${match[2]}]`)?.[0]
        if (value === undefined || env.has(match[1])) return null
        env.set(match[1], value)
      }
    } else if (fields.has('env')) {
      // An env line in a shape this reader does not carry (a sub-table, or a
      // key spelling like `API-KEY` the encoder would mangle).
      return null
    }

    let envVars: string[] | undefined
    const envVarsStart = /^\s*env_vars\s*=\s*/m.exec(body)
    if (envVarsStart) {
      const parsed = tomlStringArray(body.slice(envVarsStart.index + envVarsStart[0].length))
      if (parsed === null) return null
      envVars = parsed
    } else if (fields.has('env_vars')) return null

    return {
      name,
      transport: 'stdio',
      command,
      ...(args ? { args } : {}),
      ...(env.size > 0 ? { env: Object.fromEntries(env) } : {}),
      ...(envVars ? { envVars } : {}),
    }
  }
  const url = string('url')
  // A url-only table is how Codex spells streamable HTTP — there is no SSE
  // spelling in this format at all, which is exactly why canHost refuses it.
  if (url !== undefined && fields.size === 1 && fields.has('url')) return { name, transport: 'http', url }
  return null
}

/** `${NAME}`, `${env:NAME}` or `$NAME`: how every agent but OpenCode refers to an environment variable. */
const DOLLAR_REFERENCE = /\$(?:\{[^}]*\}|[A-Za-z_][A-Za-z0-9_]*)/
/** OpenCode's `{env:NAME}`, not part of Cursor's `${env:NAME}`. */
const OPENCODE_REFERENCE = /(?:^|[^$])\{env:[A-Za-z_][A-Za-z0-9_]*\}/

/** Every string a server's declaration carries, where an environment reference could sit. */
const specStrings = (spec: McpServerSpec): string[] => [
  ...(spec.command === undefined ? [] : [spec.command]),
  ...(spec.args ?? []),
  ...(spec.url === undefined ? [] : [spec.url]),
  ...Object.values(spec.env ?? {}),
  ...Object.values(spec.headers ?? {}),
]

/**
 * Whether this dialect can say what the spec means — not whether it would
 * accept the bytes. Refusals carry the sentence the cell shows.
 */
export const canHostMcp = (
  dialect: McpDialect | null,
  spec: McpServerSpec,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } => {
  if (dialect === null) {
    return { ok: false, reason: 'No configuration location is known for this agent, so nothing can be written for it.' }
  }
  if (spec.envVars?.length && dialect !== 'codex') {
    return { ok: false, reason: 'This agent’s format cannot carry a list of environment variable names to pass through.' }
  }
  if (dialect === 'codex') {
    if (spec.transport === 'sse') {
      return {
        ok: false,
        reason:
          'Codex’s config.toml has no SSE spelling — a url-only entry would be loaded as streamable HTTP, a different server than the one configured.',
      }
    }
    if (spec.headers && Object.keys(spec.headers).length > 0) {
      return {
        ok: false,
        reason: 'This server sends custom headers, and no header spelling has been measured in Codex’s config.toml.',
      }
    }
  }
  // OpenCode expands only {env:NAME}; every other agent here spells a reference with a dollar sign. A copy across
  // that line would hand the server the literal text instead of the value, so it is refused rather than mistranslated.
  const words = specStrings(spec)
  if (dialect === 'opencode' && words.some(text => DOLLAR_REFERENCE.test(text))) {
    return {
      ok: false,
      reason: 'This server reads environment variables with a $ reference, which OpenCode does not expand. Add it to OpenCode by hand with {env:NAME}.',
    }
  }
  if (dialect !== 'opencode' && words.some(text => OPENCODE_REFERENCE.test(text))) {
    return {
      ok: false,
      reason: 'This server reads environment variables with OpenCode’s {env:NAME} reference, which this agent does not expand.',
    }
  }
  if (dialect === 'opencode' && spec.transport === 'sse') {
    return {
      ok: false,
      reason:
        'OpenCode’s remote servers carry no transport field, so an SSE server cannot be spelled unambiguously there.',
    }
  }
  if (dialect === 'cursor' && spec.transport === 'sse') {
    return {
      ok: false,
      reason:
        'Cursor’s mcp.json carries no explicit transport field, so an SSE server cannot be spelled unambiguously there.',
    }
  }
  if (spec.transport === 'stdio' && spec.command === undefined) {
    return { ok: false, reason: 'A stdio server without a command cannot be written anywhere.' }
  }
  if (spec.transport !== 'stdio' && spec.url === undefined) {
    return { ok: false, reason: 'A remote server without a URL cannot be written anywhere.' }
  }
  return { ok: true }
}

/** Canonical → one dialect's JSON declaration. Call `canHostMcp` first. */
export const encodeJsonEntry = (spec: McpServerSpec, dialect: McpDialect): Record<string, unknown> => {
  if (dialect === 'opencode') {
    if (spec.transport === 'stdio') {
      return {
        type: 'local',
        command: [spec.command, ...(spec.args ?? [])],
        ...(spec.env && Object.keys(spec.env).length > 0 ? { environment: spec.env } : {}),
      }
    }
    return { type: 'remote', url: spec.url, ...(spec.headers && Object.keys(spec.headers).length > 0 ? { headers: spec.headers } : {}) }
  }
  if (spec.transport === 'stdio') {
    return {
      command: spec.command,
      ...(spec.args && spec.args.length > 0 ? { args: spec.args } : {}),
      ...(spec.env && Object.keys(spec.env).length > 0 ? { env: spec.env } : {}),
    }
  }
  const headers = spec.headers && Object.keys(spec.headers).length > 0 ? { headers: spec.headers } : {}
  if (dialect === 'gemini') {
    return spec.transport === 'http'
      ? { httpUrl: spec.url, ...headers }
      : { url: spec.url, ...headers }
  }
  if (dialect === 'claude') {
    return { type: spec.transport, url: spec.url, ...headers }
  }
  // Cursor: a bare url is streamable HTTP; SSE was refused by the preflight.
  return { url: spec.url, ...headers }
}

/** Canonical → a `[<key>.<name>]` TOML block. Call `canHostMcp` first. */
export const encodeTomlBlock = (spec: McpServerSpec, key: string): string => {
  const lines = [`[${key}.${escapeTomlKey(spec.name)}]`]
  if (spec.transport === 'stdio') {
    lines.push(`command = ${JSON.stringify(spec.command ?? '')}`)
    if (spec.args && spec.args.length > 0) {
      lines.push(`args = [${spec.args.map((one) => JSON.stringify(one)).join(', ')}]`)
    }
    if (spec.envVars?.length) lines.push(`env_vars = ${JSON.stringify(spec.envVars)}`)
    if (spec.env && Object.keys(spec.env).length > 0) {
      const pairs = Object.entries(spec.env).map(([k, v]) => `${k} = ${JSON.stringify(v)}`)
      lines.push(`env = { ${pairs.join(', ')} }`)
    }
  } else {
    lines.push(`url = ${JSON.stringify(spec.url ?? '')}`)
  }
  return lines.join('\n')
}

/** A bare key where TOML allows it; quoted where it does not. */
const escapeTomlKey = (name: string): string =>
  /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name)

const dottedTomlKey = (text: string): { path: string[]; tail: string } | null => {
  const path: string[] = []
  let tail = text.trimStart()
  for (;;) {
    const part = /^([A-Za-z0-9_-]+)|^("(?:\\.|[^"\\])*"|'[^']*')/.exec(tail)
    if (!part) return null
    const name = part[1] ?? tomlStringArray('[' + part[2] + ']')?.[0]
    if (name === undefined) return null
    path.push(name)
    tail = tail.slice(part[0].length).trimStart()
    if (!tail.startsWith('.')) return { path, tail }
    tail = tail.slice(1).trimStart()
  }
}

interface TomlTable {
  readonly index: number
  readonly path: readonly string[]
  readonly array: boolean
}

/** Read table paths rather than matching their textual spellings. */
const scanToml = (lines: readonly string[]) => {
  const tables: TomlTable[] = []
  const assignments: { section: readonly string[]; path: readonly string[] }[] = []
  let section: readonly string[] = []
  let multiline = ''
  let arrayDepth = 0
  for (const [index, line] of lines.entries()) {
    const code = line.trimStart()
    const betweenValues = !multiline && arrayDepth === 0
    if (betweenValues && code.startsWith('[')) {
      const array = code.startsWith('[[')
      const entry = dottedTomlKey(code.slice(array ? 2 : 1))
      const close = array ? ']]' : ']'
      if (entry?.tail.startsWith(close) && /^(?:#|$)/.test(entry.tail.slice(close.length).trimStart())) {
        section = entry.path
        tables.push({ index, path: section, array })
        continue
      }
    }
    if (betweenValues) {
      const entry = dottedTomlKey(code)
      if (entry?.tail.startsWith('=')) assignments.push({ section, path: [...section, ...entry.path] })
    }
    // Multiline strings and arrays can contain lines that look like headers.
    let quote = multiline
    for (let at = 0; at < line.length; at++) {
      const char = line[at]
      if (!quote) {
        if (char === '#') break
        if (char === '[') arrayDepth++
        if (char === ']' && arrayDepth > 0) arrayDepth--
        if (char !== '"' && char !== "'") continue
        const triple = char.repeat(3)
        quote = line.startsWith(triple, at) ? triple : char
        at += quote.length - 1
      } else if (quote.startsWith('"') && char === '\\') {
        at++
      } else if (line.startsWith(quote, at)) {
        at += quote.length - 1
        if (quote.length === 3) {
          while (line[at + 1] === char) at++
        }
        quote = ''
      }
    }
    multiline = quote.length === 3 ? quote : ''
  }
  return { tables, assignments }
}

export const tomlTables = (lines: readonly string[]): readonly TomlTable[] => scanToml(lines).tables

/** The server's table and subtables, even when another server sits between them. */
const tomlBlockRanges = (
  lines: readonly string[],
  key: string,
  name: string,
  forWrite = false,
): readonly { readonly start: number; readonly end: number }[] => {
  const { tables, assignments } = scanToml(lines)
  const own = (path: readonly string[]) => path[0] === key && path[1] === name
  const owned = tables.filter(table => own(table.path))
  const direct = owned.filter(table => table.path.length === 2 && !table.array)
  if (forWrite && (
    direct.length > 1 ||
    owned.some(table => table.array && table.path.length === 2) ||
    tables.some(table => table.array && table.path.length === 1 && table.path[0] === key) ||
    assignments.some(({ section, path }) => section.length < 2 && (
      (path.length === 1 && path[0] === key) || own(path)
    ))
  )) {
    throw new Error('This MCP declaration is not a single editable TOML table. Edit it in the agent’s configuration.')
  }
  const ranges: { start: number; end: number }[] = []
  for (let at = 0; at < tables.length; at++) {
    const table = tables[at]!
    if (!own(table.path)) continue
    while (tables[at + 1] && own(tables[at + 1]!.path)) at++
    const following = tables[at + 1]
    let end = following?.index ?? lines.length
    // Leave the following table's blank lines and comments in place.
    if (following) {
      while (end > table.index + 1 && /^(?:#|$)/.test((lines[end - 1] ?? '').trim())) end--
    }
    ranges.push({ start: table.index, end })
  }
  return ranges
}

const readTomlEntry = (text: string, key: string, name: string, forWrite = false): string | null => {
  const lines = text.split('\n')
  const ranges = tomlBlockRanges(lines, key, name, forWrite)
  return ranges.length === 0 ? null : ranges.map(({ start, end }) => lines.slice(start, end).join('\n').trimEnd()).join('\n')
}

/**
 * One server's declaration as it currently sits in the file — the guard
 * digest's input, and the "before" half of every preview. Null when absent
 * or unreadable, which reads as absent on purpose: a file this cannot parse
 * is one this must not edit either, and `applyMcpEdit` refuses it too.
 */
export const readRawMcpEntry = (
  text: string | null,
  format: 'json' | 'toml',
  key: string,
  name: string,
): string | null => {
  if (text === null) return null
  if (format === 'json') {
    try {
      const servers = jsonServers(parseJsonConfig(text), key)
      // Own-key only: a server named `constructor` or `toString` would
      // otherwise read a value off Object.prototype and return `undefined`
      // from JSON.stringify, which the callers then digest and crash on.
      if (!servers || !Object.hasOwn(servers, name)) return null
      const entry = servers[name]
      return entry === undefined ? null : JSON.stringify(entry, null, 2)
    } catch {
      return null
    }
  }
  return readTomlEntry(text, key, name)
}

/**
 * Decode one raw declaration on its own — the text `readRawMcpEntry` returns
 * and the backups keep — without the file around it. What a restore parses.
 */
export const decodeRawMcpEntry = (
  raw: string,
  format: 'json' | 'toml',
  name: string,
  dialect: McpDialect,
): McpServerSpec | null => {
  if (format === 'json') {
    try {
      return decodeJsonEntry(name, JSON.parse(raw), dialect)
    } catch {
      return null
    }
  }
  return decodeTomlEntry(name, raw)
}

/** Decode whatever spelling the file uses into the canonical spec. */
export const decodeMcpEntry = (
  text: string | null,
  format: 'json' | 'toml',
  key: string,
  name: string,
  dialect: McpDialect | null,
): McpServerSpec | null => {
  if (text === null) return null
  if (format === 'json') {
    if (dialect === null) return null
    try {
      const servers = jsonServers(parseJsonConfig(text), key)
      if (!servers || !Object.hasOwn(servers, name)) return null
      return decodeJsonEntry(name, servers[name], dialect)
    } catch {
      return null
    }
  }
  try {
    const raw = readTomlEntry(text, key, name, true)
    const spec = raw === null ? null : decodeTomlEntry(name, raw)
    // A read-only TOML profile can compare the shared command, args, env
    // and URL spelling. env_vars belongs to the established Codex dialect.
    return dialect === null && spec?.envVars ? null : spec
  } catch {
    return null
  }
}

/** OpenCode's file with one server written under `mcp.servers`, or removed, and any 1.x spelling of it taken out. */
const withOpenCodeServer = (parsed: Record<string, unknown>, name: string, spec: McpServerSpec | null): Record<string, unknown> => {
  const existingMcp = Object.hasOwn(parsed, 'mcp') ? parsed['mcp'] : undefined
  if (existingMcp !== undefined && !isObject(existingMcp)) throw new Error('OpenCode’s mcp setting is not an object.')
  const mcp: Record<string, unknown> = Object.assign(Object.create(null), existingMcp ?? {})
  const existingServers = Object.hasOwn(mcp, 'servers') ? mcp['servers'] : undefined
  if (existingServers !== undefined && !isObject(existingServers)) throw new Error('OpenCode’s mcp.servers setting is not an object.')
  const servers: Record<string, unknown> = Object.assign(Object.create(null), existingServers ?? {})
  if (isOpenCodeV1Server(name, mcp[name])) delete mcp[name]
  if (spec === null) delete servers[name]
  else servers[name] = encodeJsonEntry(spec, 'opencode')
  // An empty `servers` that was never there stays out, so removing the last server leaves the file as it was.
  if (Object.keys(servers).length > 0 || existingServers !== undefined) mcp['servers'] = servers
  return { ...parsed, mcp: { ...mcp } }
}

/**
 * The whole edit, functionally: the file's text in, the file's text out,
 * with exactly one server added, replaced, or removed (`entry: null`).
 *
 * JSON files are re-serialised — which is what the owning agents themselves
 * do to them — preserving the file's indent and every other key untouched.
 * A JSON file that does not parse is refused with a thrown error rather
 * than clobbered: an unparseable configuration is the person's problem to
 * see, never this function's licence to rewrite it.
 */
export const applyMcpEdit = (
  text: string | null,
  format: 'json' | 'toml',
  key: string,
  name: string,
  spec: McpServerSpec | null,
  dialect: McpDialect,
): string => {
  if (format === 'json') {
    let parsed: Record<string, unknown> = {}
    let indent: string | number = 2
    if (text !== null && text.trim() !== '') {
      parsed = JSON.parse(text) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('The configuration file is not a JSON object.')
      }
      const sniffed = /\n(\s+)"/.exec(text)?.[1]
      if (sniffed !== undefined) indent = sniffed.includes('\t') ? '\t' : sniffed.length
    }
    // A null-prototype carrier so a server named `__proto__` becomes an own
    // key we can write and serialise, rather than invoking the object's
    // prototype setter and silently changing nothing on disk.
    if (key === OPENCODE_MCP_KEY) return `${JSON.stringify(withOpenCodeServer(parsed, name, spec), null, indent)}\n`
    const existing = Object.hasOwn(parsed, key) ? parsed[key] : undefined
    const servers: Record<string, unknown> = Object.assign(
      Object.create(null),
      existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {},
    )
    if (spec === null) delete servers[name]
    else servers[name] = encodeJsonEntry(spec, dialect)
    const next = { ...parsed, [key]: servers }
    return `${JSON.stringify(next, null, indent)}\n`
  }

  const lines = text === null ? [] : text.split('\n')
  const ranges = tomlBlockRanges(lines, key, name, true)
  const block = spec === null ? [] : encodeTomlBlock(spec, key).split('\n')
  if (ranges.length === 0 && spec === null) return text ?? ''
  for (let index = ranges.length - 1; index >= 0; index--) {
    const { start, end } = ranges[index]!
    lines.splice(start, end - start, ...(index === 0 ? block : []))
  }
  const next = ranges.length > 0 ? lines.join('\n')
    : [(text ?? '').replace(/\n+$/, ''), block.join('\n')].filter(Boolean).join('\n\n') + '\n'
  const edited = readRawMcpEntry(next, 'toml', key, name)
  if (edited !== (spec === null ? null : block.join('\n'))) {
    throw new Error('The TOML edit could not be verified before writing.')
  }
  return next
}
