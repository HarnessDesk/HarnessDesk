import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type HostMethodName, type Session, type WireNotification, type WorkspaceEntry } from '@harnessdesk/protocol'

import { Toaster, toast } from '../design/ui/toast'
import type { TransportEvents } from '../lib/transport'
import { PaneProvider, StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { FolderGone } from './FolderGone'
import { Notices } from './Notices'

/**
 * What a person does to a toast, with the real store and the real toaster: the banner's **Open again** settles what was
 * refused over the folder it opens, and a toast closed with × stays closed.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const AGENT = runtimeId('codex')
const ID = sessionId('s-1')
const KEY = sessionKey(AGENT, ID)
const CHANGED = 'The project folder changed or is no longer available. Open the intended folder again.'
const HELD = 'Another window has this conversation.'
const NO_GIT = 'Git could not confirm which repository this folder belongs to. Try again.'
const BEFORE = '1:1:1', NOW = '1:1:2'
const entry = (identity: string): WorkspaceEntry => ({ path: '/repo', realPath: '/repo', folderIdentity: identity, name: 'repo', lastOpenedAt: 1 })
const conversation = (identity: string): Session => ({
  id: ID, runtime: AGENT, cwd: '/repo', folderBinding: { path: '/repo', identity }, title: null, status: { type: 'idle' },
  createdAt: 0, updatedAt: 0, turns: [], itemsLoaded: true,
}) as unknown as Session

let container: HTMLDivElement
let root: Root
let store: AppStore
let answers: Partial<Record<HostMethodName, unknown>>
let refused: Partial<Record<HostMethodName, Error>>
/** The folder that stands at the project's path. */
let standing: string

const refusal = (message: string, code?: string): Error => Object.assign(new Error(message), code ? { code } : {})
/**
 * Long enough for the toaster to draw what it was told, and to take away what it was told to. Twice: it starts to take
 * one away only once React has let it, at the end of an `act`.
 */
const pause = async () => {
  for (let turn = 0; turn < 2; turn++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
}
const does = async (what: () => unknown) => {
  await act(async () => { await what() })
  await pause()
}
const toasts = (words: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-sonner-toast]:not([data-removed="true"])')]
  .filter(one => one.querySelector('[data-title]')?.textContent?.includes(words))
const press = (label: string) => does(() => [...document.querySelectorAll('button')].find(one => one.textContent === label)!.click())
const close = (words: string) => does(() => toasts(words)[0]!.querySelector<HTMLButtonElement>('[data-close-button]')!.click())
const visitAndReturn = async () => {
  await does(() => store.openDestination({ kind: 'library', section: 'changes' }))
  await does(() => store.returnToWork())
}

beforeEach(async () => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  store = new AppStore('ws://localhost:0/')
  standing = BEFORE
  answers = {
    'runtime/sessionDefaults': [],
    'workspace/open': () => entry(standing),
    'workspace/recent': () => [entry(standing)],
    'workspace/verifyFolder': true,
    'worktree/list': [],
    'session/index': { data: [], nextCursor: null },
  }
  refused = {}
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: never) => {
    if (refused[method]) throw refused[method]
    const answer = answers[method]
    return typeof answer === 'function' ? answer(params) : (answer ?? null)
  }) as never)
  await store.selectRuntime(AGENT)
  await store.openWorkspace('/repo')
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <Notices />
        <Toaster />
        <PaneProvider scope={{ paneId: 'p1', view: { kind: 'conversation', session: KEY as never }, sessionKey: KEY as never }}>
          <FolderGone folder="/repo" said={CHANGED} binding={{ path: '/repo', identity: BEFORE }} replaced project="/repo" />
        </PaneProvider>
      </StoreProvider>,
    )
  })
})
afterEach(async () => {
  toast.dismiss()
  await pause()
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

const open = async () => {
  answers['session/read'] = conversation(BEFORE)
  answers['session/resume'] = conversation(BEFORE)
  await does(() => store.openSession(ID, { runtime: AGENT }))
}

describe('Open again, on the banner over a conversation', () => {
  /** What the desk does when the folder is opened again: the conversations there go along. */
  const reopening = () => {
    answers['workspace/open'] = ({ chosen }: { chosen?: true }) => {
      if (!chosen) return entry(standing)
      standing = NOW
      ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onNotification({ method: 'session/indexChanged', params: {
        upserted: [{ ...conversation(NOW), preview: null, folderSince: 5 }], removed: [],
      } } as unknown as WireNotification)
      return entry(NOW)
    }
  }
  const refusals = {
    'a message': async () => {
      await open()
      refused['turn/queue'] = refusal(CHANGED)
      await does(() => store.queue([{ type: 'text', text: 'Go on' }], KEY))
    },
    'a fork': async () => {
      await open()
      refused['session/fork'] = refusal(CHANGED)
      await does(() => store.forkSession(KEY))
    },
    'following it to its folder': async () => {
      // The window already holds the folder that stands there now, so the conversation's own has to be asked for.
      standing = NOW
      await does(() => store.openWorkspace('/repo'))
      answers['workspace/open'] = ({ expectedFolder }: { expectedFolder?: { identity?: string } }) => {
        if (expectedFolder?.identity === BEFORE) throw refusal(CHANGED)
        return entry(standing)
      }
      await open()
    },
    'opening it': async () => {
      answers['session/read'] = conversation(BEFORE)
      refused['session/resume'] = refusal(CHANGED)
      await does(() => store.openSession(ID, { runtime: AGENT }))
    },
  }

  it.each(Object.keys(refusals) as (keyof typeof refusals)[])('takes down what refused %s, without going anywhere else first', async what => {
    await refusals[what]()
    expect(toasts(CHANGED)).toHaveLength(1)

    reopening()
    await press('Open again')

    expect(toasts(CHANGED)).toHaveLength(0)
  })
})

describe('a toast that keeps to one place', () => {
  const held = async () => {
    answers['session/read'] = conversation(BEFORE)
    refused['session/resume'] = refusal(HELD, 'sessionBusy')
    await does(() => store.openSession(ID, { runtime: AGENT }))
  }
  const noGit = async () => {
    Object.assign(store.getSnapshot(), { workspace: { ...entry(BEFORE), repo: null, git: null } })
    refused['git/status'] = refusal(NO_GIT)
    await does(() => { store.newDraft(); return store.queue([{ type: 'text', text: 'Read this folder' }]) })
  }

  it.each([['Held elsewhere', HELD, held], ['Use Local', 'Git', noGit]] as const)('%s is back after a visit elsewhere, and stays closed once closed', async (_name, words, raise) => {
    await raise()
    expect(toasts(words)).toHaveLength(1)

    await visitAndReturn()
    expect(toasts(words)).toHaveLength(1)

    await close(words)
    await visitAndReturn()
    expect(toasts(words)).toHaveLength(0)
  })
})
