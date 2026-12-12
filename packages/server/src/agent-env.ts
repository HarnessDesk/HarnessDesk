/**
 * What of the desk's own environment an agent process starts with.
 *
 * Every agent used to start from all of it: `{ ...process.env, ... }` at
 * both spawn sites (`transport-acp` and the Codex app-server). The desk is
 * most often launched from a terminal, and on Windows from a session whose
 * user variables every process inherits, so that environment is where people
 * keep their keys — `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`,
 * `XAI_API_KEY`, `GH_TOKEN`, a cloud profile. Handing all of it to every
 * agent gave each vendor's CLI, and every tool and MCP server that CLI
 * starts, every other vendor's credentials.
 *
 * So an agent now starts from an allowlist: what any program needs to run
 * on this machine (PATH, HOME, locale, terminal, temp, proxy and CA
 * settings, the OS's own variables), plus the variables its own vendor
 * documents, plus whatever the person allows for it by name. What the desk
 * itself hands the agent — its secrets from the credential broker, the row's
 * own `env`, the tool socket — is added on top by the spawn site and is not
 * filtered here: those were configured for that agent on purpose.
 *
 * Agents that bring a provider of the person's choosing (OpenCode, Cline,
 * OpenClaw, Hermes, Pi) and rows the desk has no template for cannot be
 * given a vendor list, because any provider's key may be theirs. They keep
 * inheriting until their row opts in with `envPolicy: "allowlist"` and names
 * what it reads in `envAllow`; see `agentEnvSettings`.
 */

export type AgentEnvPolicy = 'allowlist' | 'inherit'

type Env = Readonly<Record<string, string | undefined>>

/**
 * Not secrets, and needed to run at all, or to run the tools an agent runs.
 * Compared case-insensitively: Windows spells `Path` and `SystemRoot` in
 * mixed case, and the proxy variables are conventionally lower-case on Unix.
 */
const BASE_NAMES: readonly string[] = [
  // POSIX and the terminal
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'TZ', 'TERM', 'COLORTERM',
  'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'NO_COLOR', 'FORCE_COLOR', 'TMPDIR', 'TMP', 'TEMP',
  'EDITOR', 'VISUAL', 'PAGER', 'MANPATH', 'INFOPATH',
  // The desktop session: a display, and the bus the system keychain answers on (libsecret)
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS',
  // Git over SSH signs with the person's agent; the socket grants no key by itself
  'SSH_AUTH_SOCK',
  // Network: proxies and the CAs a corporate network installs
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
  // Toolchains an agent's shell commands look for
  'JAVA_HOME', 'GOPATH', 'GOROOT', 'CARGO_HOME', 'RUSTUP_HOME', 'NVM_DIR', 'NVM_BIN', 'VOLTA_HOME',
  'PNPM_HOME', 'BUN_INSTALL', 'DENO_INSTALL', 'PYENV_ROOT', 'VIRTUAL_ENV', 'CONDA_PREFIX',
  'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'DEVELOPER_DIR', 'SDKROOT',
  'HOMEBREW_PREFIX', 'HOMEBREW_CELLAR', 'HOMEBREW_REPOSITORY',
  // macOS
  '__CF_USER_TEXT_ENCODING',
  // Windows: without SystemRoot and ComSpec most programs cannot start a shell or load a DLL
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA',
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
  'PROGRAMW6432', 'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432',
  'ALLUSERSPROFILE', 'PUBLIC', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'OS',
  'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'PSMODULEPATH',
]

const BASE_PREFIXES: readonly string[] = ['LC_', 'XDG_']

interface VendorEnv {
  readonly names?: readonly string[]
  readonly prefixes: readonly string[]
  /** Variables read only when the host selects that provider, e.g. Bedrock. */
  readonly when?: readonly { readonly flag: string; readonly names?: readonly string[]; readonly prefixes: readonly string[] }[]
}

/**
 * Each vendor's own variables, keyed by the brand the agent's row carries
 * (`RuntimePresentation.brand`), with `codex` for the Codex runtime. A key
 * here is a statement that this agent talks to one vendor, so a missing key
 * is not an empty list: an agent with no entry keeps inheriting.
 */
export const VENDOR_ENV: Readonly<Record<string, VendorEnv>> = {
  claudecode: {
    prefixes: ['ANTHROPIC_', 'CLAUDE_'],
    when: [
      { flag: 'CLAUDE_CODE_USE_BEDROCK', prefixes: ['AWS_'] },
      { flag: 'CLAUDE_CODE_USE_VERTEX', names: ['CLOUD_ML_REGION'], prefixes: ['GOOGLE_', 'VERTEX_REGION_'] },
    ],
  },
  codex: { prefixes: ['OPENAI_', 'CODEX_'] },
  cursor: { prefixes: ['CURSOR_'] },
  deepseek: { prefixes: ['DEEPSEEK_', 'DSH_'] },
  geminicli: { prefixes: ['GEMINI_', 'GOOGLE_'] },
  antigravity: { prefixes: ['GEMINI_', 'GOOGLE_', 'AGY_'] },
  grok: { prefixes: ['XAI_', 'GROK_'] },
  githubcopilot: { names: ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST'], prefixes: ['COPILOT_'] },
  kimi: { prefixes: ['KIMI_', 'MOONSHOT_'] },
  codebuddy: { prefixes: ['CODEBUDDY_'] },
  devin: { prefixes: ['DEVIN_'] },
}

/** What the person can set: for every agent, from the desk's environment; per agent, on its row. */
export interface AgentEnvSettings {
  readonly policy?: AgentEnvPolicy
  /** Exact names, or a prefix ending in `*` (`AWS_*`). */
  readonly allow?: readonly string[]
}

export interface AgentEnvOptions extends AgentEnvSettings {
  /** Whose vendor list applies; see `VENDOR_ENV`. */
  readonly brand?: string | null | undefined
  /**
   * The row's own `env`, which the spawn site adds on top. A provider flag set
   * there (`CLAUDE_CODE_USE_BEDROCK=1` on the row) selects that provider's
   * variables from the host just as the same flag in the host would, and a
   * row that sets it off wins over the host.
   */
  readonly agentEnv?: Env | undefined
}

/** `HARNESSDESK_AGENT_ENV=inherit` turns the allowlist off for every agent. */
export const AGENT_ENV_POLICY_VAR = 'HARNESSDESK_AGENT_ENV'
/** Names every agent may have, comma- or space-separated, on top of its own. */
export const AGENT_ENV_ALLOW_VAR = 'HARNESSDESK_AGENT_ENV_ALLOW'

const isPolicy = (value: unknown): value is AgentEnvPolicy => value === 'allowlist' || value === 'inherit'

const splitList = (value: string | undefined): string[] =>
  (value ?? '').split(/[\s,]+/).map((name) => name.trim()).filter(Boolean)

/**
 * The person's settings for one agent row, read from its stored entry in
 * `agents.json`: `"envPolicy": "allowlist" | "inherit"` and
 * `"envAllow": ["AWS_PROFILE", "AZURE_OPENAI_*"]`. Anything else is ignored
 * rather than refused: a typo must not stop an agent from starting.
 */
export const agentEnvSettings = (entry: Readonly<Record<string, unknown>> | null | undefined): AgentEnvSettings => {
  const policy = entry?.['envPolicy']
  const allow = entry?.['envAllow']
  return {
    ...(isPolicy(policy) ? { policy } : {}),
    ...(Array.isArray(allow) ? { allow: allow.filter((name): name is string => typeof name === 'string' && name.trim() !== '') } : {}),
  }
}

/** Which policy applies: the desk-wide switch, then the row, then whether the vendor is known. */
export const agentEnvPolicy = (host: Env, options: AgentEnvOptions): AgentEnvPolicy => {
  const global = host[AGENT_ENV_POLICY_VAR]?.trim().toLowerCase()
  if (global === 'inherit') return 'inherit'
  if (options.policy) return options.policy
  return options.brand && Object.hasOwn(VENDOR_ENV, options.brand) ? 'allowlist' : 'inherit'
}

const matcher = (names: readonly string[], prefixes: readonly string[]) => {
  const exact = new Set(names.map((name) => name.toUpperCase()))
  const starts = prefixes.map((prefix) => prefix.toUpperCase())
  return (key: string): boolean => {
    const upper = key.toUpperCase()
    return exact.has(upper) || starts.some((prefix) => upper.startsWith(prefix))
  }
}

const truthy = (value: string | undefined): boolean => value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false'

/**
 * The part of `host` an agent of `options.brand` starts from. Read it at
 * every spawn — the login shell's PATH lands in `process.env` after the
 * first runtimes are built — and spread the agent's own variables over it.
 */
export const agentBaseEnvironment = (host: Env, options: AgentEnvOptions = {}): Record<string, string> => {
  const keep = (key: string, value: string | undefined): value is string => value !== undefined && key !== ''
  if (agentEnvPolicy(host, options) === 'inherit') {
    return Object.fromEntries(Object.entries(host).filter(([key, value]) => keep(key, value))) as Record<string, string>
  }
  const vendor = options.brand ? VENDOR_ENV[options.brand] : undefined
  const names = [...BASE_NAMES, ...(vendor?.names ?? [])]
  const prefixes = [...BASE_PREFIXES, ...(vendor?.prefixes ?? [])]
  for (const extra of vendor?.when ?? []) {
    const flag = options.agentEnv && Object.hasOwn(options.agentEnv, extra.flag) ? options.agentEnv[extra.flag] : host[extra.flag]
    if (!truthy(flag)) continue
    names.push(...(extra.names ?? []))
    prefixes.push(...extra.prefixes)
  }
  for (const name of [...splitList(host[AGENT_ENV_ALLOW_VAR]), ...(options.allow ?? [])]) {
    if (name.endsWith('*')) {
      if (name.length > 1) prefixes.push(name.slice(0, -1))
    } else names.push(name)
  }
  const allowed = matcher(names, prefixes)
  return Object.fromEntries(
    Object.entries(host).filter(([key, value]) => keep(key, value) && allowed(key)),
  ) as Record<string, string>
}
