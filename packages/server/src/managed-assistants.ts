import {
  ASSISTANT_NEVER, ASSISTANT_PERMISSIONS, ASSISTANT_PERMISSION_WORDS as WORDS, ASSISTANT_PLACES,
  type Assistant, type AssistantAsk, type AssistantMay, type HostMethodName, type HostParams, type HostResult,
} from '@harnessdesk/protocol'

/**
 * `harnessdesk-host assistants …`: the connect page and Settings › Permissions
 * › Assistants for a computer with no window. It runs beside the host, as the
 * other host commands do, and calls the same methods a window does, so it is
 * no second way to allow anything. A question is only ever put to a person at
 * a terminal: a program that runs this gets the list and no answer.
 */

export const ASSISTANTS_USAGE = `  assistants                Assistants that may use this host, and those waiting for your answer
  assistants remove <id>    Forget an assistant and end its connections`

export interface AssistantsHost {
  call<M extends HostMethodName>(method: M, params: HostParams<M>): Promise<HostResult<M>>
}

export interface AssistantsIo {
  readonly write: (text: string) => void
  /** Whether a person is at the other end. */
  readonly interactive: boolean
  readonly ask: (question: string) => Promise<string>
}

/** Names and paths come from other programs, so nothing that moves a cursor or hides text reaches the terminal. */
const plain = (text: string): string => text.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '\uFFFD')
const mayWords = (may: AssistantMay): string => ASSISTANT_PERMISSIONS.filter(one => may[one]).map(one => WORDS[one].label).join(', ') || 'Not allowed'
const yes = (answer: string): boolean => /^y(es)?$/i.test(answer.trim())
const count = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`

const listed = (assistants: readonly Assistant[]): string => assistants.length === 0 ? 'No assistant has been allowed.\n'
  : 'Assistants:\n' + assistants.map(one => `  ${one.id}\n    "${plain(one.name)}" (${mayWords(one)})${one.where === 'account' ? ' through your account' : ''}\n`).join('')

/** One question for each permission it does not have yet, Read first: without it there is nothing to allow. */
async function answer(host: AssistantsHost, io: AssistantsIo, ask: AssistantAsk): Promise<void> {
  const name = `"${plain(ask.name)}"`
  const place = ASSISTANT_PLACES[ask.where]
  if (ask.where === 'account') io.write(`\nAn assistant that calls itself ${name} wants to connect through your HarnessDesk account. HarnessDesk can’t check that name.\nAllow it only if you are connecting it now. ${place.reads} ${place.never}\n`)
  else io.write(ask.may
    ? `\nThe assistant you allowed as ${name} asks for more. HarnessDesk can’t check that name.\nAllow it only if you just asked for this. ${ASSISTANT_NEVER}\n`
    : `\nA program on this computer calls itself ${name} and wants to use HarnessDesk. HarnessDesk can’t check that name.\nAllow it only if you just asked for this. ${ASSISTANT_NEVER}\n`)
  const daily = await host.call('app/mcpStarts/get', {}).then(view => ` Up to ${view.dailyStarts} a day.`, () => '')
  const may: Record<'look' | 'start' | 'settings', boolean> = { look: false, start: false, settings: false, ...ask.may }
  for (const one of place.permissions) {
    if (may[one]) continue
    const asked = ask.needs.includes(one) && one !== 'look' ? ' (it asks for this)' : ''
    may[one] = yes(await io.ask(`  ${place.words[one].label}${asked}: ${place.words[one].covers}${one === 'start' ? daily : ''}\n  Allow? [y/N] `))
    if (one === 'look' && !may.look) break
  }
  const allow = ask.may ? ASSISTANT_PERMISSIONS.some(one => may[one] && !ask.may?.[one]) : may.look
  await host.call('assistants/answer', allow ? { id: ask.id, allow: true, start: may.start, settings: may.settings } : { id: ask.id, allow: false })
  io.write(allow ? `Allowed ${name}: ${mayWords(may)}. It can go on when it calls again.\n` : ask.may ? `Nothing more allowed for ${name}.\n` : `Not allowed: ${name}.\n`)
}

export async function assistantsCommand({ host, io, args }: {
  readonly host: AssistantsHost; readonly io: AssistantsIo; readonly args: readonly string[]
}): Promise<number> {
  const [verb, id] = args
  const usage = (): never => { throw new Error(`Usage: harnessdesk-host <command>\n\n${ASSISTANTS_USAGE}`) }
  if (verb === 'remove') {
    if (!id || args.length > 2) return usage()
    const { assistants } = await host.call('assistants/state', {})
    const found = assistants.filter(one => one.id.startsWith(id))
    if (found.length !== 1) throw new Error(found.length === 0 ? 'No assistant has that id. List them with "harnessdesk-host assistants".' : 'More than one assistant has an id that begins like that. Give more of it.')
    await host.call('assistants/remove', { id: found[0]!.id })
    io.write(`Removed "${plain(found[0]!.name)}". It has to ask you again.\n`)
    return 0
  }
  if (verb !== undefined) return usage()
  const state = await host.call('assistants/state', {})
  const folder = state.page?.page === 'addProject' ? state.page : null
  const waiting = state.asking.length + (folder ? 1 : 0)
  if (waiting > 0 && !io.interactive) {
    io.write(listed(state.assistants))
    for (const one of state.asking) io.write(`Waiting for your answer: "${plain(one.name)}"\n`)
    if (folder) io.write(`Waiting for your answer: add the folder ${plain(folder.folder.path)} as a project\n`)
    io.write('Run this in a terminal to answer.\n')
    return 0
  }
  for (const ask of state.asking) await answer(host, io, ask)
  if (folder) {
    const add = yes(await io.ask(`\nAn assistant asked for the folder ${plain(folder.folder.path)}.\nOnce you add it as a project, the assistants you allow can read it, and work in it if they may start work.\n  Add it? [y/N] `))
    // The folder that stood there when the assistant asked, or none.
    if (add) await host.call('workspace/open', { path: folder.folder.path, expectedFolder: folder.folder, added: true })
    await host.call('assistants/pageOpened', { id: folder.id })
    io.write(add ? 'Added. The assistant can go on when it calls again.\n' : 'Not added.\n')
  }
  io.write((waiting > 0 ? `\n${count(waiting, 'request', 'requests')} answered. ` : '') + listed((await host.call('assistants/state', {})).assistants))
  return 0
}
