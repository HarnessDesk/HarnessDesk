import { expect, it } from 'vitest'

import { appAction } from './app-actions'
import { commitPrompt, resolvePrompt } from './merge-back'

it('names the step a button handed the agent, whatever branch it named', () => {
  expect(appAction(commitPrompt('main'))).toBe('Asked the agent to commit')
  expect(appAction(commitPrompt('release/2.0'))).toBe('Asked the agent to commit')
  expect(appAction(resolvePrompt('main', ['src/a.ts', 'src/b.ts']))).toBe('Asked the agent to resolve the merge conflicts')
})

it('leaves what a person wrote as theirs', () => {
  expect(appAction('Commit the work in this worktree, please')).toBeNull()
  expect(appAction(`${commitPrompt('main')}\nAnd also update the docs.`)).toBeNull()
  expect(appAction('')).toBeNull()
})
