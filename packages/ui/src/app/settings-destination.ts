import type { RuntimeId } from '@harnessdesk/protocol'
import { SETTINGS_SECTIONS, type PageDestination, type SettingsSection } from '../state/destinations'

export type Section = SettingsSection | 'library' | 'plugins'

/**
 * The pages that used to exist, mapped to where their rows went.
 *
 * A route is a string other code holds — the composer's model menu, a saved
 * banner, a ⌘K entry written months ago — and a page that moves must keep
 * answering to its old name, or the link lands on an empty window.
 */
const MOVED: Readonly<Record<string, Section>> = {
  account: 'general',
  nickname: 'profile',
  'display-name': 'profile',
  'account-name': 'profile',
  'desk-name': 'general',
  'app-icon': 'appearance',
  'dock-icon': 'appearance',
  preferences: 'general',
  presets: 'models',
  // Permanent: `agents` named the installed CLIs, and that page is
  // `runtimes` now. The roster of Agents lives in its own left-menu window,
  // never in Settings, so this id is never handed back to a page here.
  agents: 'runtimes',
}
const SECTIONS: readonly string[] = [...SETTINGS_SECTIONS, 'library', 'plugins']
export const resolveSection = (name: string | null | undefined, fallback: Section = 'runtimes', _leadAvailable = false): Section =>
  name && SECTIONS.includes(name)
    ? (name as Section)
    : (name && MOVED[name]) || fallback

export const destinationForSettings = (name: string | null | undefined, focus: string | null = null, leadAvailable = false): PageDestination => {
  const section = resolveSection(name, 'runtimes', leadAvailable)
  if (section === 'library' || section === 'skills') return {kind:'library',section:'skill'}
  if (section === 'plugins') return {kind:'plugins',section:'installed',id:null}
  if (section === 'workspaces' && focus === 'triggers') return {kind:'flows',root:null,id:null,origin:null}
  if (section === 'workspaces' && focus && focus !== 'triggers') return {kind:'settings',route:{kind:'project',root:focus}}
  if (section === 'runtimes' && focus === 'add') return {kind:'settings',route:{kind:'add-runtime'}}
  if (section === 'runtimes' && focus) return {kind:'settings',route:{kind:'runtime',runtime:focus as RuntimeId}}
  return {kind:'settings',route:{kind:'section',section,focus}}
}
