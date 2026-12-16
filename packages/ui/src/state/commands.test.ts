import { describe, expect, it, test } from 'vitest'

import { sessionKey, type ConfigOption, type RuntimeId, type Session } from '@harnessdesk/protocol'

import { emptyLayout } from './layout'

import { BUILTIN_COMMANDS, availableCommands, matchCommands, optionCommands, typedCommand, type CommandDefinition } from './commands'
import type { AppSnapshot, AppStore } from './store'

/**
 * Command resolution. The property that matters most: a plugin-contributed
 * command is indistinguishable from a built-in one at the point of use.
 */

const snapshot = (overrides: Partial<AppSnapshot> = {}): AppSnapshot =>
  ({
    status: 'open',
    runtimes: [],
    activeRuntime: null,
    health: null,
    account: null,
    limits: null,
    models: [],
    runtimeOptions: [],
    sessions: new Map(),
    history: [],
    historyLoading: false,
    historyCursor: null,
    layout: emptyLayout(),
    activeSessionKey: null,
    activeSessionId: null,
    loadingSessions: new Set(),
    approvals: [],
    notices: [],
    worktrees: [],
    workspaces: [],
    workspace: null,
    skills: [],
    goals: new Map(),
    plugins: [],
    contributions: [],
    detailsTab: null,
    sidebarCollapsed: false,
    theme: 'system',
    fatal: null,
    ...overrides,
  }) as AppSnapshot

/** A session whose runtime declared two controls the interface has never heard of. */
const withOptions = (options: readonly ConfigOption[]): AppSnapshot => {
  const session = {
    id: 's1',
    runtime: 'r',
    cwd: '/w',
    status: { type: 'idle' },
    createdAt: 0,
    updatedAt: 0,
    turns: [],
    itemsLoaded: true,
    options,
  } as unknown as Session
  const key = sessionKey(session.runtime, session.id)
  return snapshot({
    activeSessionKey: key,
    activeSessionId: session.id as never,
    sessions: new Map([[key, session]]),
  })
}

const OPTIONS: ConfigOption[] = [
  {
    type: 'select',
    id: 'flavour',
    label: 'Flavour',
    description: 'Pick a flavour',
    currentValue: 'mild',
    choices: [
      { value: 'mild', label: 'Mild' },
      { value: 'hot', label: 'Hot', description: 'Spicy' },
    ],
  },
  { type: 'boolean', id: 'shout', label: 'Shout', currentValue: false },
]

describe('optionCommands', () => {
  test('every declared option becomes a slash command, named by its id', () => {
    const names = optionCommands(withOptions(OPTIONS)).map((command) => command.name)
    expect(names).toEqual(['flavour', 'shout'])
  })

  test('a select opens a chooser listing the runtime’s choices with the current one marked', () => {
    const snap = withOptions(OPTIONS)
    const flavour = optionCommands(snap).find((command) => command.name === 'flavour')
    expect(flavour?.kind.type).toBe('choose')
    if (flavour?.kind.type !== 'choose') return
    expect(flavour.kind.choices(snap)).toEqual([
      { id: 'mild', label: 'Mild', selected: true },
      { id: 'hot', label: 'Hot', hint: 'Spicy', selected: false },
    ])
  })

  test('a toggle runs directly, and says which way it will flip', () => {
    const shout = optionCommands(withOptions(OPTIONS)).find((command) => command.name === 'shout')
    expect(shout?.kind.type).toBe('action')
    expect(shout?.description).toMatch(/^Turn on/)
  })

  test('no session, no option commands', () => {
    expect(optionCommands(snapshot())).toEqual([])
  })
})

describe('matchCommands', () => {
  test('prefix matches rank above substring matches', () => {
    const matched = matchCommands(BUILTIN_COMMANDS, 'n')
    expect(matched[0]?.name).toBe('new')
  })

  test('an empty query returns everything, unreordered', () => {
    expect(matchCommands(BUILTIN_COMMANDS, '')).toHaveLength(BUILTIN_COMMANDS.length)
  })

  test('descriptions are searchable, but rank last', () => {
    const matched = matchCommands(BUILTIN_COMMANDS, 'folder')
    expect(matched.map((c) => c.name)).toContain('workspace')
  })

  test('no match returns nothing rather than everything', () => {
    expect(matchCommands(BUILTIN_COMMANDS, 'zzzz')).toEqual([])
  })

  // #2417: `/comp` put `/rename`, `/run` and `/agents` above `/compact`, and padded the list with weak matches.
  test('exact, then prefix, then a part that starts with it, then substring, and descriptions only when no name matches', () => {
    const command = (name: string, description = '') => ({ name, description, kind: { type: 'action' as const, run: () => {} } })
    const commands = [
      command('rename', 'Rename the conversation, compactly'),
      command('agents', 'Configure agents; compare them'),
      command('legal:compliance-check'),
      command('autocompact'),
      command('compact-all'),
      command('compact'),
      command('anthropic-skills:deep-research', 'Comprehensive research'),
    ]
    expect(matchCommands(commands, 'comp').map((c) => c.name)).toEqual(['compact', 'compact-all', 'legal:compliance-check', 'autocompact'])
    expect(matchCommands(commands, 'compact').map((c) => c.name)).toEqual(['compact', 'compact-all', 'autocompact'])
    expect(matchCommands(commands, 'research').map((c) => c.name)).toEqual(['anthropic-skills:deep-research'])
    expect(matchCommands(commands, 'compare').map((c) => c.name)).toEqual(['agents'])
  })
})

describe('availableCommands', () => {
  test('session-scoped commands are hidden with no session open', () => {
    const names = availableCommands(snapshot()).map((command) => command.name)
    expect(names).not.toContain('fork')
    // Commands that work without a session stay available.
    expect(names).toContain('new')
    expect(names).toContain('workspace')
  })

  // #2417: `/autocompact` was listed twice, once as the app's and once as the runtime's, with no way to tell them apart.
  test('one row per name: the app’s own command wins over a runtime command of the same name', () => {
    const shadowing = 'new'
    const builtin = BUILTIN_COMMANDS.find((command) => command.name === shadowing)!
    const withSkills = snapshot({
      skills: [
        { name: shadowing, description: 'The runtime’s own', enabled: true },
        { name: 'review', description: 'Review the diff', enabled: true },
      ],
    })
    const commands = availableCommands(withSkills)
    expect(commands.filter((command) => command.name === shadowing)).toHaveLength(1)
    expect(commands.find((command) => command.name === shadowing)?.description).toBe(builtin.description)
    expect(commands.filter((command) => command.name === 'review')).toHaveLength(1)
  })

  // One agent's commands were listed over another agent's conversation.
  test('the agent’s commands are offered only over a conversation with that agent', () => {
    const skills = [{ name: 'review', description: 'Review the diff', enabled: true }]
    const over = (key: string | null) => availableCommands(snapshot({ activeRuntime: 'alpha', skills, activeSessionKey: key } as unknown as Partial<AppSnapshot>)).map((command) => command.name)
    expect(over(null)).toContain('review')
    expect(over(sessionKey('alpha', 's1'))).toContain('review')
    expect(over(sessionKey('beta', 's2'))).not.toContain('review')
    // The app's own commands stay.
    expect(over(sessionKey('beta', 's2'))).toContain('new')
  })

  test('a command the runtime lists as removed is not offered', () => {
    const withRetired = snapshot({
      skills: [
        { name: 'agents', description: 'Agents (removed)', enabled: true },
        { name: 'review', description: 'Review the diff', enabled: true },
      ],
    })
    const names = availableCommands(withRetired).map((command) => command.name)
    expect(names).not.toContain('agents')
    expect(names).toContain('review')
  })

  test('plugin commands appear beside built-ins, attributed to their plugin', () => {
    const withPlugin = snapshot({
      plugins: [
        {
          instanceId: 'deploy#1',
          identity: { id: 'deploy', name: 'Deploy', source: { kind: 'builtin' } },
          state: { type: 'active' },
          revision: 1,
          permissions: {
            workspace: { read: true, write: false },
            shell: false,
            network: { hosts: [] },
            agents: { invoke: false },
            ui: { contribute: false },
            secrets: [],
          },
          injects: [],
          provides: [],
          contributions: [],
          enabled: true,
        },
      ],
      contributions: [
        {
          kind: 'command',
          id: 'c1',
          owner: 'deploy#1',
          revision: 1,
          scope: { kind: 'global' },
          name: 'deploy',
          description: 'Ship it',
        },
      ],
    } as never)

    const deploy = availableCommands(withPlugin).find((command) => command.name === 'deploy')
    expect(deploy).toBeDefined()
    expect(deploy?.source).toBe('Deploy')
    expect(deploy?.kind.type).toBe('action')
  })

  /**
   * A skill is typed into the composer, so it waits like anything else typed
   * there. `turn/send` starts a turn now and cannot wait — a `/skill` sent
   * that way while the agent was working asked it two things at once, which
   * the ACP adapter now refuses rather than answering both into one message.
   */
  test('an agent skill goes through the queue, like the composer’s own text', async () => {
    const withSkill = snapshot({
      skills: [{ name: 'review', description: 'Review the diff', enabled: true }],
    })
    const review = availableCommands(withSkill).find((command) => command.name === 'review')
    expect(review?.kind.type).toBe('action')

    const doors: string[] = []
    const store = {
      queue: async () => {
        doors.push('queue')
        return true
      },
      send: async () => {
        doors.push('send')
      },
    } as unknown as AppStore
    if (review?.kind.type === 'action') await review.kind.run(store, 'the diff')
    expect(doors).toEqual(['queue'])
  })

  /**
   * A skill is a message into the open conversation, and a conversation a wrapped
   * Team keeps takes none — the host refuses it. A palette has no greyed row, so
   * the entry is withdrawn there, and only there.
   */
  test('an agent skill is not offered in a conversation a wrapped Team keeps', () => {
    const open = {
      ...withOptions([]),
      // The skills are this conversation's agent's.
      activeRuntime: 'r' as RuntimeId,
      skills: [{ name: 'review', description: 'Review the diff', enabled: true }],
    } as AppSnapshot
    const wrapped = (sessionId: string) => new Map([['g1', {
      goal: { id: 'g1', state: 'wrapped' }, members: [],
      receipt: { seats: ['seat'], members: [{ seat: 'seat', session: { runtime: 'r', sessionId } }], answers: [] },
    }]]) as unknown as AppSnapshot['goals']
    const offered = (snap: AppSnapshot) => availableCommands(snap).some((command) => command.name === 'review')

    expect(offered(open)).toBe(true)
    expect(offered({ ...open, goals: wrapped('s1') })).toBe(false)
    // A Team that kept some other conversation says nothing about this one.
    expect(offered({ ...open, goals: wrapped('elsewhere') })).toBe(true)
  })
})

/**
 * Where a contributed command is offered.
 *
 * A contribution carries a scope, and the palette was pushed every one of them
 * regardless — so a command narrowed to one conversation was listed in all of
 * them, and `command/run` would then not find it, because the host applies the
 * scope the palette did not.
 */
describe('the scope a contribution declares', () => {
  const command = (name: string, scope: unknown) => ({
    kind: 'command',
    id: name,
    owner: 'p#1',
    revision: 1,
    scope,
    name,
    description: `Run ${name}`,
  })

  const panel = (label: string, scope: unknown) => ({
    kind: 'ui',
    id: label,
    owner: 'p#1',
    revision: 1,
    scope,
    slot: 'sidebar.panel',
    label,
    order: 0,
    component: 'hd.panel',
    mounts: ['right'],
  })

  /** Conversation `s1` of agent `codex`, focused. */
  const inConversation = (contributions: readonly unknown[]): AppSnapshot => {
    const session = {
      id: 's1',
      runtime: 'codex',
      cwd: '/w',
      status: { type: 'idle' },
      createdAt: 0,
      updatedAt: 0,
      turns: [],
      itemsLoaded: true,
    } as unknown as Session
    const key = sessionKey('codex', 's1')
    return snapshot({
      activeSessionKey: key,
      activeSessionId: session.id as never,
      sessions: new Map([[key, session]]),
      contributions,
    } as never)
  }

  test('keeps a command scoped to another conversation out of the palette', () => {
    const names = availableCommands(
      inConversation([
        command('everywhere', { kind: 'global' }),
        command('elsewhere', { kind: 'session', sessionId: 's9' }),
      ]),
    ).map((entry) => entry.name)
    // The control, in the same reading: an unscoped command is still offered,
    // so the absence below is a scope being applied and not an empty list.
    expect(names).toContain('everywhere')
    expect(names).not.toContain('elsewhere')
  })

  test("keeps another conversation's panel out of the palette too", () => {
    const names = availableCommands(
      inConversation([
        panel('Coverage', { kind: 'global' }),
        panel('Elsewhere', { kind: 'session', sessionId: 's9' }),
      ]),
    ).map((entry) => entry.name)
    expect(names).toContain('coverage')
    expect(names).not.toContain('elsewhere')
  })

  test('offers one scoped to the conversation in front of you', () => {
    const names = availableCommands(
      inConversation([command('here', { kind: 'session', sessionId: 's1' })]),
    ).map((entry) => entry.name)
    expect(names).toContain('here')
  })
})

/**
 * Back and forward, as entries in the shared list.
 *
 * The window controls' two arrows were the only callers of `navigateBack` and
 * `navigateForward`, and the header folds them under 520px (#254). A command
 * is the route that no width can take — the palette and the composer read this
 * list, so one entry is both. What makes the entry worth anything is the verb
 * behind it: a command registered against nothing would satisfy "the palette
 * offers Back" and do nothing when chosen, so these run it and watch.
 */
describe('back and forward', () => {
  const wherever = (overrides: Partial<AppSnapshot>): AppSnapshot =>
    snapshot(overrides as Partial<AppSnapshot>)

  const spy = () => {
    const went: string[] = []
    const store = {
      navigateBack: async () => void went.push('back'),
      navigateForward: async () => void went.push('forward'),
    } as unknown as AppStore
    return { store, went }
  }

  const named = (name: string, snap: AppSnapshot) =>
    availableCommands(snap).find((command) => command.name === name)

  test('are offered once there is somewhere to go', () => {
    const names = availableCommands(
      wherever({ navCanBack: true, navCanForward: true } as Partial<AppSnapshot>),
    ).map((command) => command.name)
    expect(names).toContain('back')
    expect(names).toContain('forward')
  })

  test('and step the history rather than merely existing', async () => {
    const snap = wherever({ navCanBack: true, navCanForward: true } as Partial<AppSnapshot>)

    const back = spy()
    const backCommand = named('back', snap)
    expect(backCommand?.kind.type).toBe('action')
    if (backCommand?.kind.type !== 'action') return
    await backCommand.kind.run(back.store, '')
    expect(back.went).toEqual(['back'])

    const forward = spy()
    const forwardCommand = named('forward', snap)
    if (forwardCommand?.kind.type !== 'action') return
    await forwardCommand.kind.run(forward.store, '')
    // Each reaches its own verb: one wired to the other would pass a test that
    // only asked whether *something* was called.
    expect(forward.went).toEqual(['forward'])
  })

  test('and are withdrawn, each on its own, when that way is a dead end', () => {
    const onlyBack = availableCommands(
      wherever({ navCanBack: true, navCanForward: false } as Partial<AppSnapshot>),
    ).map((command) => command.name)
    expect(onlyBack).toContain('back')
    expect(onlyBack).not.toContain('forward')

    const neither = availableCommands(wherever({})).map((command) => command.name)
    expect(neither).not.toContain('back')
    expect(neither).not.toContain('forward')
    // Control: withdrawing those two did not empty the list.
    expect(neither).toContain('new')
  })
})

test('the historical Steps command delegates to Run Timeline without declaring a panel', async () => {
  const command = BUILTIN_COMMANDS.find(one => one.name === 'run-steps')!
  expect(command.description).toBe('Run Timeline')
  expect(command.kind.type).toBe('action')
  const calls: string[] = []
  if (command.kind.type === 'action') await command.kind.run({ showView: (kind: string) => calls.push(kind) } as unknown as AppStore, '')
  expect(calls).toEqual(['run-steps'])
})

describe('typedCommand', () => {
  const ran: string[] = []
  const app: CommandDefinition = { name: 'history', description: 'Show Repository', kind: { type: 'action', run: (_store, argument) => { ran.push(`history:${argument}`) } } }
  const open: CommandDefinition = { name: 'open', description: 'Open a file', kind: { type: 'action', run: (_store, argument) => { ran.push(`open:${argument}`) } } }
  const agent: CommandDefinition = { name: 'review', description: 'Review the branch.', toAgent: true, kind: { type: 'action', run: () => { ran.push('review') } } }
  const commands = [app, open, agent]

  it('runs a bare app command, as the palette leaves it, rather than sending it to the agent (mara-48)', () => {
    const typed = typedCommand('/history ', commands)
    expect(typed).not.toBeNull()
    typed!.run({} as AppStore, typed!.argument)
    expect(ran.at(-1)).toBe('history:')
  })

  it('runs a command with its argument', () => {
    expect(typedCommand('/open src/a.ts', commands)?.argument).toBe('src/a.ts')
  })

  it('leaves an agent’s bare command, and anything not a command, to be sent', () => {
    expect(typedCommand('/review', commands)).toBeNull()
    expect(typedCommand('/nothing here', commands)).toBeNull()
    expect(typedCommand('show the history', commands)).toBeNull()
    expect(typedCommand('/review this branch', commands)?.argument).toBe('this branch')
  })
})

// UX round 12-15: /race hands its dialog the draft that ran it, so a cancel can give it back.
test('/race passes the typed draft on to the dialog it opens', async () => {
  const race = BUILTIN_COMMANDS.find(command => command.name === 'race')!
  const calls: unknown[][] = []
  const store = { raceAgents: async (...args: unknown[]) => { calls.push(args) } } as unknown as AppStore
  if (race.kind.type !== 'action') throw new Error('race is an action')
  await race.kind.run(store, 'Check the release gate', '/race Check the release gate')
  expect(calls).toEqual([['Check the release gate', '/race Check the release gate']])
  // The same draft arrives when the command is typed rather than picked.
  const typed = typedCommand('/race Check the release gate', BUILTIN_COMMANDS)!
  await typed.run(store, typed.argument, '/race Check the release gate')
  expect(calls[1]).toEqual(calls[0])
  // It opens a Team setup that chooses its own agents, not the composer's (UX round 12-15).
  expect(race.description).toBe('Open Side by side: two attempts at one task, with agents you choose there')
})
