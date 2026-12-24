import type { PluginPermissions } from './capability.js'
import { describePluginCalls } from './plugin-calls.js'

const listed = (names: readonly string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

/**
 * What a permission set lets a plugin do, as sentences a person can judge.
 *
 * One function, two surfaces, and for a while two implementations. The consent
 * dialog asks someone to approve a grant; the Plugins page tells them what they
 * approved. Each wrote its own sentences, and the page's copy had drifted in
 * two directions at once (#288). It had no wildcard case, so a plugin that had
 * asked to reach *anything* was described as `Reach *` — which reads as a
 * hostname with a typo rather than as the whole internet. And it knew nothing
 * of the browser, simulator, Android, editor or secret grants, so three
 * built-ins that ship with this app — Browser, Android, iOS Simulator, each
 * declaring exactly one of those and nothing else — rendered as "Nothing
 * beyond reading what the agent sends it" while holding some of the strongest
 * permissions the host issues.
 *
 * It lives in the protocol because that is the only package both callers may
 * import. `script/check-layering.mjs` forbids the renderer from reaching the
 * extension plane at all, so the host's copy was never available to the page
 * that needed it, and a second copy was the only way to render the list there.
 *
 * Phrased as capabilities a person can judge, not as the field names they
 * happen to be stored under. Order is the cost of the grant, roughly
 * descending, and it is the same order on both surfaces because it is the
 * same list.
 */
export const describePermissions = (permissions: PluginPermissions): string[] => {
  const out = grantLines(permissions)
  return out.length > 0 ? out : ['Nothing beyond running in the plugin host']
}

/** The same sentences, and none for a plugin that was granted nothing. */
export const grantLines = (permissions: PluginPermissions): string[] => {
  const out: string[] = []
  // Widened when the browser service grew past click-and-look: a plugin that
  // may drive a page may also read what it logged, what it fetched, and what
  // the DevTools protocol will tell it. Consent has to say so.
  if (permissions.browser) {
    out.push('Open and control a browser on this machine, and read its pages, console and network activity')
  }
  if (permissions.computer) out.push('See and operate apps on this Mac')
  if (permissions.ios) out.push('Control the iOS Simulator on this machine')
  if (permissions.android) out.push('Control Android devices and emulators (adb)')
  // The editor grant is a surface, not a write — and the line says exactly
  // that, because "edit files" beside "Change files in the open project"
  // would read as the same grant twice and teach people to skim both.
  if (permissions.editor) {
    out.push('Open files in the editor and mark them up')
  }
  // Messaging is the half a person would want to know about; the board is
  // state. One line that says both, in the order of what it can cost.
  if (permissions.team) {
    out.push('Message your other conversations, and share their task board')
  }
  // What the grant adds is the desk's part — the seat and the record — not
  // the reach, which is the shell's and gh's; the sentence names the part.
  if (permissions.forge === true || typeof permissions.forge === 'object' && permissions.forge.publish) {
    out.push('Sign pull requests, reviews and comments for the conversation, with its Team name, and put what it published in the transcript')
  }
  if (typeof permissions.forge === 'object' && permissions.forge.write) {
    out.push("Push branches and open, update and merge pull requests through HarnessDesk, as you, recorded in the project's Git record.")
  }
  if (permissions.workspace.read) out.push('Read files in the open project')
  if (permissions.workspace.write) out.push('Change files in the open project')
  if (permissions.storage === true) out.push("Keep its own data on this computer, outside your project's files")
  // A program can start others (`git` runs hooks, `xcrun` runs tools), so the
  // names are where it starts, and the line says as much.
  if (permissions.shell === true) out.push('Run programs on this machine')
  else if (permissions.shell) {
    const { programs, env = [] } = permissions.shell
    out.push(`Run ${listed(programs)} on this machine, and what ${programs.length === 1 ? 'it starts' : 'they start'}${env.length > 0 ? `, setting ${listed(env)}` : ''}`)
  }
  if (permissions.network.hosts.length > 0) {
    out.push(
      permissions.network.hosts.includes('*')
        ? 'Reach any host on the network'
        : `Reach ${permissions.network.hosts.join(', ')}`,
    )
  }
  if (permissions.agents.invoke) out.push('Start and drive agents')
  // Which plugin that is, and what it can do, only the host knows: the install
  // review says both (`describePluginCalls`).
  if (permissions.calls?.length) out.push(...describePluginCalls(permissions.calls))
  if (permissions.ui.contribute) out.push('Add panels to the interface')
  if (permissions.ui.phone === true) out.push(PHONE_CARDS_LINE)
  if (permissions.app === true) out.push(APP_SCREEN_LINE)
  if (permissions.appCommands?.length) out.push(`Ask you, from its own screen, to run ${listed(permissions.appCommands.map((name) => `/${name}`))}`)
  // A secret is used by the host on the plugin's behalf; the value reaching
  // the plugin itself is a grant of its own, so it is a line of its own.
  for (const secret of permissions.secrets) {
    const where = secret.hosts && secret.hosts.length > 0 ? ` to ${secret.hosts.join(', ')}` : ''
    // A key in the address is in the service's own logs too, so where it goes is said.
    const how = secret.header ? `, in the ${secret.header} header` : secret.query ? `, in the web address as "${secret.query}"` : ''
    out.push(`Sign requests${where} with the "${secret.label}" secret you enter for it${how}`)
  }
  for (const secret of permissions.secrets) {
    if (secret.read) out.push(`Read the value of the "${secret.label}" secret itself`)
  }
  return out
}

/** The grant sentence for `app`, named once so the install dialog can find its hint. */
export const APP_SCREEN_LINE = 'Show its own screen'

/** The grant sentence for `ui.phone`, named once so the install dialog can find its hint. */
export const PHONE_CARDS_LINE = 'Show cards on your phone'

/**
 * The second line a grant sentence earns on the install dialog: a
 * consequence the sentence cannot carry. The screen and the phone's cards
 * have one; each adds a place the plugin shows up that the sentence alone
 * would make read as more than it is.
 */
export const permissionHint = (line: string): string | undefined =>
  line === APP_SCREEN_LINE
    ? 'A page of its own in the sidebar, with no network and no view of the desk. It reaches files, hosts and jobs only through the lines on this list.'
    : line === PHONE_CARDS_LINE
      ? 'Panels it marks for the phone appear in the phone app, drawn by the app. You can mute it there.'
      : undefined
