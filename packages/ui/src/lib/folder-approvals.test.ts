import { describe, expect, it } from 'vitest'
import { HOST_APPROVALS_OPTION_ID, hostApprovalsOption, type ConfigOption, type WorkspaceEntry } from '@harnessdesk/protocol'
import { approvalsProjectOf, withDraftApprovals, withStartingApprovals } from './folder-approvals'

const app: WorkspaceEntry = { path: '/work/app', name: 'app', lastOpenedAt: 1, realPath: '/private/work/app' }
const chats = ['/data/chats/one']

describe('the project an Approvals choice is kept for', () => {
  it('is the saved project itself, by its saved path or the folder it was opened at', () => {
    expect(approvalsProjectOf('/work/app', null, [app], chats)).toBe('/work/app')
    expect(approvalsProjectOf('/private/work/app', null, [app], chats)).toBe('/work/app')
  })

  it('is the project a worktree was cut from, never the worktree', () => {
    expect(approvalsProjectOf('/work/app-wt/task', { root: '/work/app', worktree: true }, [app], chats)).toBe('/work/app')
    const opened: WorkspaceEntry = { path: '/work/app-wt/task', name: 'task', lastOpenedAt: 2, repo: { root: '/work/app', worktree: true } }
    expect(approvalsProjectOf('/work/app-wt/task', null, [app, opened], chats)).toBe('/work/app')
    expect(approvalsProjectOf('/work/app-wt/task', null, [opened], chats)).toBeNull()
  })

  it('is nothing for a subfolder, a chat, or a folder that is not saved', () => {
    expect(approvalsProjectOf('/work/app/packages/one', { root: '/work/app', worktree: false }, [app], chats)).toBeNull()
    expect(approvalsProjectOf('/data/chats/one', null, [app, { path: '/data/chats/one', name: 'chat', lastOpenedAt: 3 }], chats)).toBeNull()
    expect(approvalsProjectOf('/elsewhere', null, [app], chats)).toBeNull()
  })
})

describe('the value a start takes', () => {
  const agentOwn: ConfigOption = { id: HOST_APPROVALS_OPTION_ID, label: 'Approvals', category: 'other', type: 'select',
    currentValue: 'ask', choices: [{ value: 'ask', label: 'Ask' }, { value: 'allow', label: 'Allow' }] }

  it('is put in only on the host’s own control with nothing saved for the agent', () => {
    expect(withStartingApprovals({}, [hostApprovalsOption('ask')], {}, 'allow')).toEqual({ [HOST_APPROVALS_OPTION_ID]: 'allow' })
    expect(withStartingApprovals({}, [agentOwn], {}, 'allow')).toEqual({})
    expect(withStartingApprovals({ [HOST_APPROVALS_OPTION_ID]: 'ask' }, [hostApprovalsOption('ask')], { [HOST_APPROVALS_OPTION_ID]: 'ask' }, 'allow'))
      .toEqual({ [HOST_APPROVALS_OPTION_ID]: 'ask' })
  })

  it('is never an Allow the control refuses', () => {
    expect(withStartingApprovals({}, [hostApprovalsOption('ask', 'A seat under a ceiling asks you before each action.')], {}, 'allow')).toEqual({})
    expect(withDraftApprovals([hostApprovalsOption('ask', 'refused')], 'allow')[0]?.currentValue).toBe('ask')
  })
})
