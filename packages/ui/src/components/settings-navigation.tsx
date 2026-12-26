import type { ReactNode } from 'react'
import { LEAD_AUTONOMY_LABELS, LEAD_RULE_TITLES, type RuntimeInfo } from '@harnessdesk/protocol'
import type { AppSnapshot } from '../state/store'
import type { Section } from './Settings'
import { agentGroups } from '../lib/accounts'
import { agentReadiness } from './SettingsAgents'
import { isBlocking, worstReadiness, type Readiness } from '../lib/readiness'
import { ArchiveIcon, BellIcon, CanvasHandIcon, ExtensionIcon, FolderIcon, GlobeIcon, KeyboardIcon,
  LeadIcon, MobileIcon, ModelIcon, HistoryIcon, ResourceIcon, RouteIcon, ServerIcon, ShieldIcon, SlidersIcon, SparkIcon, StashIcon, ThemeSystemIcon, UserIcon } from './Icons'

export interface SettingsNavEntry {
  readonly id: Section
  readonly label: string
  readonly icon: ReactNode
  readonly keywords: readonly string[]
  readonly count?: number
  readonly state?: Readiness
  readonly title?: string
}
export interface SettingsNavGroup {
  readonly label: string
  readonly entries: readonly SettingsNavEntry[]
}
/** Every row the Lead page holds, so search finds the page by any of them. The autonomy and rule titles come from
 * the protocol's own labels, so a renamed row is still found. */
const LEAD_KEYWORDS: readonly string[] = [
  'feature', 'features', 'enable lead', 'disable lead', 'enabling lead', 'disabling lead', 'turn on lead', 'turn off lead',
  'dex', 'lex', 'who runs your desk', 'runs on', 'agent', 'when it runs out', 'work when i\'m away', 'away', 'on its own', 'always allowed', 'api key', 'provider key', 'model', 'limits', 'allowances', 'spending limit', 'round allowance', 'plan consent',
  'permissions', 'permission mode', 'rules', 'triggers', 'checks failed', 'review comment', 'follow pull requests',
  'autonomy', 'unasked', 'goal deadline', 'recent changes',
  ...Object.values(LEAD_AUTONOMY_LABELS).map(label => label.title.toLowerCase()), 'mention', 'stuck', 'repeat',
  ...Object.values(LEAD_RULE_TITLES).map(title => title.toLowerCase()), 'morning brief', 'brief',
  'scheduled tasks', 'reminder', 'reminders', 'quiet hours', 'memory', 'notes', 'remember', 'forget',
]
const MOBILE_KEYWORDS: readonly string[] = [
  'feature', 'features', 'enable mobile', 'disable mobile', 'enable phone', 'disable phone',
  'enabling mobile', 'disabling mobile', 'enabling phone', 'disabling phone', 'turn on mobile', 'turn off mobile',
  'nearby phone', 'nearby mobile', 'phone', 'pair', 'pairing', 'qr', 'code', 'mobile', 'devices', 'allow', 'remove',
  'linked phones', 'linked devices', 'browser', 'reachable', 'relay', 'account', 'iphone', 'connect a phone', 'add a phone', 'use apps', 'this computer\'s apps',
]
export const settingsGroups = (snapshot: AppSnapshot, runtime: RuntimeInfo, interval?: import('../lib/host-clock').HostTimeInterval | null): readonly SettingsNavGroup[] => {
  const accountCount = snapshot.runtimes.reduce((n, info) => n + (snapshot.accountsByRuntime[info.id]?.accounts.length ?? 0), 0)
  const worst = worstReadiness(agentGroups(snapshot.runtimes).map(group => agentReadiness(group.siblings, snapshot, interval)))
  const scoped = (page: string) => `${page} belongs to ${runtime.presentation.name}, the runtime the active conversation is with.`
  return [
    { label: 'Preferences', entries: [
      { id: 'profile', label: 'Account', icon: <UserIcon size={16} />, keywords: ['sign in', 'sign out', 'phone', 'linked phones', 'reachable', 'pair', 'nickname', 'display name', 'account name', 'picture'] },
      { id: 'general', label: 'General', icon: <SlidersIcon size={16} />, keywords: ['backup', 'restore', 'export', 'diagnostics', 'support', 'data', 'sync', 'account', 'transcripts', 'this mac', 'this desk', 'desk name', 'rename'] },
      { id: 'appearance', label: 'Appearance', icon: <ThemeSystemIcon size={16} />, keywords: ['app icon', 'dock icon', 'artwork', 'avatar', 'theme', 'dark', 'light', 'system', 'accent', 'colour', 'color', 'corners', 'radius', 'surface', 'cards', 'sheet', 'faces', 'avatar shape', 'round', 'font', 'text size', 'zoom', 'bigger', 'larger', 'smaller', 'line numbers', 'wrap', 'indent', 'tab', 'density', 'sort', 'code editor'] },
      { id: 'notifications', label: 'Notifications', icon: <BellIcon size={16} />, keywords: ['banner', 'message', 'mute', 'silence', 'alert', 'stop showing', 'remind', 'finished turns', 'failures', 'approvals', 'needs you', 'quota', 'rate limit', 'macos'] },
      // A phone is set up once from here, so it sits with the desk's own preferences rather than at the list's end.
      { id: 'phone', label: 'Mobile', icon: <MobileIcon size={16} />, keywords: MOBILE_KEYWORDS },
      { id: 'machines', label: 'Machines', icon: <StashIcon size={16} />, keywords: ['ssh', 'remote', 'hosts', 'linux', 'server', 'computer'] },
      { id: 'shortcuts', label: 'Keyboard shortcuts', icon: <KeyboardIcon size={16} />, keywords: ['keys', 'bindings', 'command', 'new session', 'open folder', 'close pane', 'sidebar', 'changes', 'palette', 'send', 'new line'] },
    ] },
    { label: 'Agents', entries: [
      { id: 'runtimes', label: 'Runtimes', icon: <ServerIcon size={16} />, keywords: ['runtimes', 'installed', 'cli', 'accounts', 'sign in', 'sign out', 'add runtime', 'registry', 'nickname', 'ring', 'usage', 'plan', 'new sessions', 'defaults', 'update', 'remove'],
        ...(accountCount > 0 ? { count: accountCount } : {}), ...(isBlocking(worst) ? { state: worst } : {}) },
      { id: 'models', label: 'Models', icon: <RouteIcon size={16} />, keywords: ['endpoint', 'api', 'provider', 'proxy', 'gateway', 'route', 'presets', 'hide', 'composer', 'effort', 'thinking'] },
      { id: 'lead', label: 'Lead', icon: <LeadIcon size={16} />, keywords: LEAD_KEYWORDS },
      { id: 'hooks', label: 'Hooks', icon: <SparkIcon size={16} />, title: scoped('Hooks'), keywords: ['hooks', 'events', 'lifecycle'] },
      { id: 'extensions' as const, label: 'Extensions', icon: <ExtensionIcon size={16} />, title: scoped('Extensions'), keywords: ['mcp', 'servers', 'apps', 'connect', 'marketplace', 'install'] },
    ] },
    { label: 'Conversations', entries: [
      { id: 'workspaces', label: 'Workspaces', icon: <FolderIcon size={16} />, keywords: ['folders', 'projects', 'worktrees', 'forget', 'open folder', 'checkout', 'branch'] },
      { id: 'history', label: 'Imported', icon: <HistoryIcon size={16} />, keywords: ['history', 'imported', 'import', 'other runtimes', 'past conversations'] },
      { id: 'archive', label: 'Archive', icon: <ArchiveIcon size={16} />, keywords: ['archived', 'history', 'restore', 'delete', 'trash', 'old sessions'] },
      { id: 'storage', label: 'Storage', icon: <ResourceIcon size={16} />, keywords: ['storage', 'disk', 'space', 'clean up', 'worktrees', 'cache'] },
    ] },
    { label: 'Access', entries: [
      { id: 'permissions', label: 'Permissions', icon: <ShieldIcon size={16} />, keywords: ['git', 'push', 'pull request', 'gateway', 'record', 'approve', 'approval', 'sandbox', 'rules', 'deny', 'allow', 'commands', 'file changes', 'network', 'ceiling', 'ceilings', 'held', 'asked', 'clients', 'command-line', 'answer', 'assistant', 'assistants', ...(snapshot.harnessDeskAccount?.assistants ? ['connect an assistant'] : []), 'starts a day'] },
      { id: 'computer', label: 'Computer use', icon: <CanvasHandIcon size={16} />, keywords: ['mac', 'native apps', 'accessibility', 'screen recording', 'allow', 'deny', 'permissions', 'computer', 'desktop', 'stop'] },
      { id: 'simulator', label: 'Simulator', icon: <ModelIcon size={16} />, keywords: ['ios', 'iphone', 'ipad', 'xcode', 'devices', 'default simulator', 'boot', 'runtime'] },
      { id: 'browser', label: 'Browser', icon: <GlobeIcon size={16} />, keywords: ['pane', 'chrome', 'links', 'window', 'profile', 'cookies', 'logins', 'saved sign-ins', 'password', 'one-time code', 'browsing data'] },
    ] },
  ]
}
export const filterSettingsGroups = (groups: readonly SettingsNavGroup[], query: string): readonly SettingsNavGroup[] => {
  const needle = query.trim().toLowerCase()
  return groups.map(group => ({ ...group, entries: group.entries.filter(entry =>
    [entry.label, ...entry.keywords].join(' ').toLowerCase().includes(needle)) })).filter(group => group.entries.length > 0)
}
