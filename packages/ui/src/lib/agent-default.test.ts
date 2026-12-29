import type { ModelInfo, OptionChoice, RepoInfo, WorkspaceEntry } from '@harnessdesk/protocol'
import { expect, it } from 'vitest'

import { agentDefault, defaultNamed, defaultsFolder, modelMarks } from './agent-default'

const models = [
  { id: 'default', displayName: 'Large', aliasOf: 'large', isDefault: true, reasoningLevels: [], supportsImages: false },
  { id: 'large', displayName: 'Large', reasoningLevels: [], supportsImages: false },
  { id: 'small', displayName: 'Small', reasoningLevels: [], supportsImages: false },
] satisfies ModelInfo[]
const choices: OptionChoice[] = [
  { value: 'default', label: 'Large', aliasOf: 'large' }, { value: 'large', label: 'Large' }, { value: 'small', label: 'Small' },
]
const start = { model: 'small', note: null, effort: 'xhigh', effortLabel: 'Extra high' }

it('is what the agent starts with, and never what its maker recommends', () => {
  expect(agentDefault(start, models)).toEqual({ model: 'small', effort: 'xhigh', effortLabel: 'Extra high' })
  // Not known yet: nothing, rather than the catalogue's guess.
  expect(agentDefault(undefined, models)).toBeNull()
  // The agent cannot say: only then the catalogue's own mark.
  expect(agentDefault(null, models)).toEqual({ model: 'default', effort: null, effortLabel: null })
})

it('does not read an effort the agent itself calls Default as a level', () => {
  expect(agentDefault({ ...start, effort: 'default', effortLabel: 'Default' }, models)).toEqual({ model: 'small', effort: null, effortLabel: null })
})

it('marks what the agent starts with Default and what the maker recommends Recommended', () => {
  const folded = [choices[0]!, choices[2]!]
  expect([...modelMarks(agentDefault(start, models), choices, folded)]).toEqual([['default', 'Recommended'], ['small', 'Default']])
  // Nothing known of the start: no Default anywhere.
  expect([...modelMarks(null, choices, folded)]).toEqual([['default', 'Recommended']])
  // The configured model is the recommended one, listed under its other value.
  expect([...modelMarks({ model: 'large', effort: null, effortLabel: null }, choices, folded)]).toEqual([['default', 'Default']])
  // Both rows listed: only the very row the agent starts on.
  expect(modelMarks({ model: 'large', effort: null, effortLabel: null }, choices, choices).get('large')).toBe('Default')
  expect(modelMarks({ model: 'large', effort: null, effortLabel: null }, choices, choices).get('default')).toBe('Recommended')
})

it('names what the default is where it is known', () => {
  expect(defaultNamed('Small')).toBe('Default · Small')
  expect(defaultNamed(null)).toBe('Default')
})

it('asks about the project, so a chat in a worktree or without a folder needs no read of its own', () => {
  const project = { path: '/project', name: 'project', lastOpenedAt: 0 } as unknown as WorkspaceEntry
  const state = { draftPlace: null, draftHandoff: null, workspace: project, workspaces: [project], worktrees: [], chatsFolderRoots: ['/chats'],
    history: [{ runtime: 'alpha', id: 'one', repo: { root: '/project', worktree: true } as RepoInfo }] } as unknown as Parameters<typeof defaultsFolder>[0]
  const session = (cwd: string, id = 'other') => ({ runtime: 'alpha', id, cwd }) as unknown as Parameters<typeof defaultsFolder>[1]
  expect(defaultsFolder(state, undefined)).toBe('/project')
  expect(defaultsFolder(state, session('/worktrees/one', 'one'))).toBe('/project')
  expect(defaultsFolder(state, session('/chats/2026'))).toBeUndefined()
  expect(defaultsFolder({ ...state, draftPlace: { kind: 'chats' } }, undefined)).toBeUndefined()
  expect(defaultsFolder(state, session('/elsewhere'))).toBe('/elsewhere')
})
