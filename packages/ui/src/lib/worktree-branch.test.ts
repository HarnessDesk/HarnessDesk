import { describe, expect, it } from 'vitest'

import { automaticWorktreeName } from './worktree-branch'

// UX round 12-15: "Read the project README and …" named a worktree read-the-project-readme-and, which said nothing
// about the blank lines and final newlines the task was about.
describe('automaticWorktreeName', () => {
  it('skips an orienting first clause and the filler words', () => {
    expect(automaticWorktreeName('Read the project README and add tests for blank lines and final newlines'))
      .toBe('add-tests-blank-lines-final')
    expect(automaticWorktreeName('Look at the code, then make the build cache survive a restart')).toBe('build-cache-survive-restart')
  })

  it('names the task by its own words, whole words only, within the limit', () => {
    expect(automaticWorktreeName('Add a README to the project, with install steps')).toBe('add-readme-install-steps')
    expect(automaticWorktreeName('Could you please fix the third bug in the parser?')).toBe('fix-third-bug-parser')
    expect(automaticWorktreeName('Read the README')).toBe('read-readme')
    for (const name of [automaticWorktreeName('Refactor everything about authentication middleware handlers and sessions')]) {
      expect(name.length).toBeLessThanOrEqual(32)
      expect(name.endsWith('-')).toBe(false)
    }
  })

  it('keeps the plain words when every one is filler, and the id name when nothing can be spelled', () => {
    expect(automaticWorktreeName('do it now')).toBe('do-it-now')
    expect(automaticWorktreeName('ok')).toMatch(/^session-[0-9a-f-]{36}$/)
    expect(automaticWorktreeName('修复这个错误')).toMatch(/^session-[0-9a-f-]{36}$/)
  })
})
