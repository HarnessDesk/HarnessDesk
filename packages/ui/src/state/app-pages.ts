import { gitSpecifier, type PendingConsentView, type PluginInstance, type PluginJob, type PluginSource, type PluginStopCause } from '@harnessdesk/protocol'

/**
 * Plugins' own screens, as the desk draws them: which apps the sidebar lists,
 * what each row says, and what an app page shows in the page's place.
 *
 * Every state here comes from the desk's own records (the plugin's lifecycle,
 * and the asks and jobs the desk keeps for it), never from the page. A page
 * cannot set a badge, a count or a colour, and cannot replace a state the
 * desk draws (docs/plugin-isolation.md).
 */

/** An installed plugin with a screen of its own, as the sidebar lists it. */
export interface AppEntry {
  readonly id: string
  readonly name: string
  /** The manifest's icon as a data: image, drawn as a mask in the desk's ink; null draws the desk's plugin glyph. */
  readonly icon: string | null
  readonly plugin: PluginInstance
}

/**
 * The apps in the sidebar: installed, turned on, not hidden, sorted by name.
 * A hidden or turned-off app stays in Customize › Plugins.
 */
export const sidebarApps = (plugins: readonly PluginInstance[], hidden: readonly string[]): AppEntry[] =>
  plugins
    .filter(plugin => plugin.app !== undefined && plugin.enabled && !hidden.includes(plugin.identity.id))
    .map(plugin => ({ id: plugin.identity.id, name: plugin.identity.name, icon: plugin.app?.icon ?? null, plugin }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id))

/** Every installed plugin with a screen, hidden or not: ⌘K and Customize › Plugins find them all. */
export const installedApps = (plugins: readonly PluginInstance[]): AppEntry[] => sidebarApps(plugins, [])

/**
 * What the desk knows an app is doing besides its page: asks waiting for the
 * person, and its jobs. Read from the desk's ask and job records; until those
 * records carry a plugin's own asks and jobs, every app reads as quiet.
 */
export interface AppActivity {
  readonly asks: number
  readonly failed: { readonly title: string; readonly reason: string } | null
  readonly running: { readonly title: string; readonly progress: number | null; readonly left: string | null } | null
}
export const QUIET: AppActivity = { asks: 0, failed: null, running: null }

/**
 * An app's activity from the desk's job and ask records. A failed job is not
 * a mark here: nothing would take it off again, and the conversation or the
 * jobs list that ran it already says so.
 */
export const appActivity = (
  id: string, jobs: readonly PluginJob[] | null, asks: readonly Pick<PendingConsentView, 'plugin'>[] | null,
): AppActivity => {
  const running = jobs?.filter(job => job.plugin === id && job.state === 'running').sort((a, b) => b.createdAt - a.createdAt)[0]
  return {
    asks: asks?.filter(ask => ask.plugin === id).length ?? 0,
    failed: null,
    running: running ? { title: running.title, progress: running.progress?.fraction ?? null, left: null } : null,
  }
}

export type AppRowState =
  | { readonly kind: 'needs-you' }
  | { readonly kind: 'failed'; readonly title: string }
  | { readonly kind: 'running'; readonly title: string }
  | { readonly kind: 'stopped'; readonly title: string }
  | { readonly kind: 'open' }
  | { readonly kind: 'idle' }

/** "Rendering Launch cut · 42% · about 3 min left": a job, how far, and how long, in the row's hover. */
export const runningTitle = (running: NonNullable<AppActivity['running']>): string =>
  [running.title, running.progress === null ? null : `${Math.round(Math.max(0, Math.min(1, running.progress)) * 100)}%`, running.left]
    .filter((part): part is string => Boolean(part)).join(' · ')

/**
 * The row's one mark. Needs you comes first, then a failure, then a job
 * running, as for conversations; then a stopped plugin; then whether its page
 * is the one open.
 */
export const appRowState = (plugin: PluginInstance, activity: AppActivity, open: boolean): AppRowState => {
  if (activity.asks > 0) return { kind: 'needs-you' }
  if (activity.failed) return { kind: 'failed', title: `${activity.failed.title} failed: ${activity.failed.reason}` }
  if (activity.running) return { kind: 'running', title: runningTitle(activity.running) }
  const page = appPageState(plugin)
  if (page.kind === 'refused' || page.kind === 'crashed') return { kind: 'stopped', title: page.kind === 'crashed' ? `${plugin.identity.name} stopped. Open it to restart.` : `${plugin.identity.name} didn't start. Open it to see why.` }
  return open ? { kind: 'open' } : { kind: 'idle' }
}

/** Why a plugin did not start, in the words the page's Refused state uses. */
export type RefusalReason = 'changed' | 'version' | 'link' | 'missing' | 'other'

export type AppPageState =
  | { readonly kind: 'off' }
  | { readonly kind: 'refused'; readonly reason: RefusalReason; readonly message: string }
  | { readonly kind: 'crashed'; readonly at: number | null; readonly code: number | null; readonly signal: string | null; readonly cause?: PluginStopCause; readonly reason?: string }
  | { readonly kind: 'starting' }
  | { readonly kind: 'running' }

const refusalOf = (message: string): RefusalReason =>
  /manifest has changed/i.test(message) ? 'changed'
    : /needs HarnessDesk|plugin API|newer HarnessDesk/i.test(message) ? 'version'
      : /link that leads outside|leads outside its folder/i.test(message) ? 'link'
        : /app file is missing|no such file|ENOENT/i.test(message) ? 'missing'
          : 'other'

/** What the main area shows for an app: its page, or the desk's own state in the page's place. */
export const appPageState = (plugin: PluginInstance): AppPageState => {
  if (!plugin.enabled) return { kind: 'off' }
  if (plugin.app?.stopped) return { kind: 'crashed', ...plugin.app.stopped }
  if (plugin.state.type === 'failed') {
    return /crashed repeatedly/i.test(plugin.state.message)
      ? { kind: 'crashed', at: null, code: null, signal: null }
      : { kind: 'refused', reason: refusalOf(plugin.state.message), message: plugin.state.message }
  }
  if (plugin.permissions.app !== true) return { kind: 'refused', reason: 'changed', message: 'It has not been agreed to show a screen of its own.' }
  return plugin.state.type === 'active' ? { kind: 'running' } : { kind: 'starting' }
}

/** The refusal's sentence, said the way the page's Refused state says it. */
export const refusalSentence = (reason: RefusalReason, message: string): string => {
  switch (reason) {
    case 'changed': return 'It changed since you installed it. Review what the new version asks for before it starts again.'
    case 'version': return message
    case 'link': return 'A link in its folder leads outside it, so it was not started.'
    case 'missing': return 'Its app file is missing.'
    case 'other': return message
  }
}

/** "Its process quit at 2:31 PM (exit code 1)." */
export const crashSentence = (state: Extract<AppPageState, { kind: 'crashed' }>, locale?: string): string => {
  const how = state.code !== null ? ` (exit code ${state.code})` : state.signal ? ` (${state.signal})` : ''
  if (state.at === null) return `Its process quit more than once${how}.`
  const at = new Date(state.at).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
  return `Its process quit at ${at}${how}.`
}

/** The Stopped state's sentence: why the desk stopped starting it, and that it waits for the person. */
export const stoppedSentence = (state: Extract<AppPageState, { kind: 'crashed' }>, locale?: string): string => {
  if (state.cause === 'would-not-stop') {
    const at = state.at === null ? '' : ` at ${new Date(state.at).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}`
    return `Calls from its page kept running after they were stopped, again and again, so HarnessDesk stopped it${at}. It waits for you.`
  }
  // Stopped for a limit — its memory, or no longer answering — twice: the host's own sentence says which.
  if ((state.cause === 'memory' || state.cause === 'unresponsive') && state.reason) {
    return `${state.reason} It was started again once and stopped again, so it waits for you.`
  }
  return `${crashSentence(state, locale)} It was started again once and stopped again, so it waits for you. If only its page fails, Reload brings the page back while the process keeps running.`
}

/** How long the page may take before the desk says it is starting, and before it says it is not answering. */
export const APP_LOADING_SHOWN_MS = 500
export const APP_NOT_ANSWERING_MS = 15_000

/**
 * Where a plugin was installed from, for the chip beside its name: the desk's
 * record of the install, never the plugin's claim, and never a publisher's
 * name, which nothing here vouches for.
 */
export const appSourceLabel = (plugin: PluginInstance): string => {
  const source = plugin.identity.source
  return source.kind === 'builtin' ? 'Built in' : source.kind === 'npm' ? 'From npm' : source.kind === 'git' ? 'From git' : 'From a folder'
}

/** The chip's hover: the package or folder it was installed from. */
export const appSourceTitle = (plugin: PluginInstance): string => {
  const source = plugin.identity.source
  return source.kind === 'builtin' ? 'Comes with HarnessDesk'
    : source.kind === 'npm' ? `Installed from the npm package ${source.specifier}`
      : source.kind === 'git' ? gitSourceTitle(source)
        : `Installed from ${source.path}`
}

/** A git install in words: the repository, the tag or commit named, the commit installed, and the folder. */
export const gitSourceTitle = (source: Extract<PluginSource, { kind: 'git' }>): string =>
  `Installed from ${source.url}${source.directory ? `, folder ${source.directory}` : ''}, at ${
    source.ref === source.commit ? `commit ${source.commit.slice(0, 12)}` : `${source.ref} (commit ${source.commit.slice(0, 12)})`}`

/** Why the desk closed a page, as the shell reports it (`app-bridge.mjs`, `PAGE_CLOSED`). */
export type AppPageClosed = 'not-text' | 'too-large' | 'flood' | 'stale' | 'lost'

/** The closed page's sentence. Its process runs on unless the cause was its plugin changing. */
export const pageClosedSentence = (cause: AppPageClosed | undefined): string => {
  switch (cause) {
    case 'too-large': return 'It sent a message over 1 MB, so HarnessDesk closed it. Its process is still running.'
    case 'flood': return 'It sent more messages, or more text, in a second than a page may, so HarnessDesk closed it. Its process is still running.'
    case 'not-text': return 'It sent something other than text, so HarnessDesk closed it. Its process is still running.'
    case 'stale': return 'Its plugin was stopped, changed or installed again since the page opened.'
    case 'lost': return 'HarnessDesk could no longer read what it sent, so it closed it. Its process is still running.'
    default: return 'HarnessDesk closed it.'
  }
}

/** The folder or package to read again when the person reviews a changed plugin; null when it has none. */
export const appReviewSource = (plugin: PluginInstance): string | null => {
  const source = plugin.identity.source
  // A git install is read again at the commit installed: the version the person agreed to, wherever its tag has moved since.
  return source.kind === 'local' ? source.path : source.kind === 'npm' ? source.specifier
    : source.kind === 'git' ? gitSpecifier({ url: source.url, ref: source.commit, ...(source.directory ? { directory: source.directory } : {}) })
      : null
}

/** Hidden apps as the preference stores them: plugin ids, each once. */
export const readHiddenApps = (raw: unknown): string[] =>
  Array.isArray(raw) ? [...new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 64))] : []

/**
 * The desk's look, lent to app pages (kit 1): these tokens' current values,
 * resolved in the desk's own document, sent whenever the theme changes. The
 * list is part of the plugin API; a page reads them as `var(--hd-…)` through
 * the kit's `tokens.css`, and never sees anything else of the desk's.
 */
export const APP_TOKENS = [
  '--hd-background', '--hd-foreground', '--hd-secondary-foreground', '--hd-muted', '--hd-muted-foreground',
  '--hd-card', '--hd-card-foreground', '--hd-card-divider', '--hd-border', '--hd-border-strong', '--hd-border-width',
  '--hd-input', '--hd-hover', '--hd-accent', '--hd-primary', '--hd-primary-foreground', '--hd-primary-hover',
  '--hd-ring', '--hd-ring-offset', '--hd-ring-width', '--hd-shadow-xs',
  '--hd-danger-dim', '--hd-danger-ink', '--hd-warning-dim', '--hd-warning-ink', '--hd-success-dim', '--hd-success-ink',
  '--hd-font-family', '--hd-font-code', '--hd-text-xs', '--hd-text-sm', '--hd-text', '--hd-text-lg', '--hd-line',
  '--hd-weight-medium', '--hd-weight-semibold',
  '--hd-radius-sm', '--hd-radius-md', '--hd-radius-lg', '--hd-radius-full',
  '--hd-control-h', '--hd-control-h-sm', '--hd-panel-row-h',
  '--hd-space-0-5', '--hd-space-1', '--hd-space-1-5', '--hd-space-2', '--hd-space-2-5', '--hd-space-3', '--hd-space-4', '--hd-space-6',
  '--hd-duration-fast', '--hd-ease',
] as const

/** The lent tokens' values as the desk's document resolves them now; an unset one is left out. */
export const deskTokens = (style: Pick<CSSStyleDeclaration, 'getPropertyValue'>): Record<string, string> =>
  Object.fromEntries(APP_TOKENS.flatMap(name => {
    const value = style.getPropertyValue(name).trim()
    return value ? [[name, value]] : []
  }))
