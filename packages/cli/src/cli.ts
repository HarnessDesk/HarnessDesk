import type { ConversationLoadouts, ConversationLoadout } from '@harnessdesk/protocol'
import { connect, WireCallError, type Client, type ClientEvent, type ClientTransport } from '@harnessdesk/client'
import { ownStopReason, runStopper, stoppedLine, stepWords, teamOverviewOf, runTimelineOf } from '@harnessdesk/client/views'
import { writeResultFile, readTextFile, repositoryRoot, readConfirmation, canonicalProject, findDesks, localTransport, openDesk, ownVersion, packagedApp, resolveDesk, versionOrder, type DeskPointer } from '@harnessdesk/client/node'
import { ASSISTANT_WAIT_MAX_MS, seatRunsWords, type AssistantHelloAsk, type ClientAgent, type ClientAgentDetail, type ClientPlugin, type ClientPluginDetail, checkoutWait, gitSpecifier, pullRequestWait, terminalText, type BriefMode, type BriefResult, entryHasProblem, shortPath, parseSeat, seatSpec, doingSentence, type FlowExecution, type FlowPreview, type FlowSeat, type SessionUsage, type ClientTier, type ClientMethodName, type ClientTopic, type GoalView, type HostParams, type HostResult, type FindingView, type LibraryEntry, type Library } from '@harnessdesk/protocol'
import { PluginAuthorError, checkPlugin, devPlugin, packPlugin, scaffoldPlugin, type DevReload } from './plugin-author.js'
import { AGENT_ARGUMENT, CARD_ARGUMENT, EXIT_CODES, GLOBAL_OPTIONS, MCP_COMMAND, FLOW_ARGUMENT, FLOW_OPTIONS, LIBRARY_ISSUES_OPTION, LIBRARY_OPTIONS, LIBRARY_TEXT_OPTION, PLUGIN_ARGUMENT, RUN_ARGUMENT, TEAM_ARGUMENT, YES_OPTION, type ArgumentDoc, type OptionDoc } from './reference.js'

interface Arguments {
  command: string
  home?: string
  json?: boolean
  traceWire?: boolean
  project?: string
  folder?: string
  kind?: 'skill' | 'mcp'
  issues?: boolean
  text?: boolean
  team?: string
  run?: string
  all?: boolean
  raw?: boolean
  until?: 'settled'
  target?: string
  title?: string
  briefFile?: string
  brief?: string
  task?: string
  set?: string[]
  /** `run wait` only: ids of a task's requests this caller has been told of. */
  seen?: string[]
  briefSeat?: FlowSeat
  cwd?: string
  mode?: BriefMode
  commit?: string
  continue?: string
  out?: string
  wait?: boolean
  input?: string[]
  seat?: string[]
  unattended?: boolean
  yes?: boolean
  timeout?: string
  reason?: string
  card?: string
  outcome?: string
  tool?: string
  arguments?: string
  state?: string
  contextFile?: string
  watch?: boolean
  runtime?: string
  epochs?: boolean
  seats?: boolean
  turn?: string
  start?: boolean
  settings?: boolean
}
interface Command {
  readonly name: string
  readonly action?: 'done' | 'abandon'
  readonly tier: ClientTier
  readonly methods: readonly ClientMethodName[]
  readonly flags: readonly string[]
  readonly execute: (args: Arguments, io: CommandIo) => Promise<number>
  /**
   * The rest is what `docs/cli.md` says about the command, and the reference
   * generator writes it out verbatim. It is written for a person driving
   * their own work: what the command does, how to type it, what it prints
   * with `--json`, and how it ends. `usage` is the command as typed, `<name>`
   * a value to give and `[…]` optional; a test parses an example built from
   * it, so it cannot describe a command the parser would refuse.
   */
  readonly usage: string
  readonly description: string
  readonly arguments: readonly ArgumentDoc[]
  readonly options: readonly OptionDoc[]
  readonly json: string
  /** The exit codes it has a meaning of its own for. `EXIT_CODES` is every code there is. */
  readonly exits: Readonly<Record<number, string>>
}
/** The executable dispatch table is also the client-surface coverage contract. */
export const COMMANDS = [
  {
    name: 'connect', tier: 'read', methods: ['client/hello', 'client/project/show'], flags: ['folder', 'start', 'settings'], execute: connectDesk,
    usage: 'connect [--folder DIR] [--start] [--settings]',
    description: 'Opens HarnessDesk when it is not running, waits until it is ready, and says which agents it has and what you may do. Only the app this command came with is opened; run from anywhere else, it finds a desk that is already running. From an assistant, this is also where the person is asked to allow it: `harnessdesk mcp` below.',
    arguments: [],
    options: [
      { flag: '--folder', value: 'DIR', description: 'Also bring HarnessDesk to the open project this folder is in. From an assistant, HarnessDesk asks you whether to add a folder that is in none, once.' },
      { flag: '--start', description: 'From an assistant: also ask to start work.' },
      { flag: '--settings', description: 'From an assistant: also ask to change settings.' },
    ],
    json: 'A single object: `opened` (whether this call opened the app), `desk` (`home`, `pid` and `startedAt`), `hostVersion`, `tiers` and `agents` (`id`, `name` and `state` of each). From an assistant also `may` (`look`, `start` and `settings`) and `starts` (`remaining` of `daily`). With `--folder` also `project`, the open project the folder is in (`path` and `name`) or null, and `note` when there is something to say about it.',
    exits: { 0: 'The desk is running.', 3: 'HarnessDesk is not running and could not be opened, or is still opening.' },
  },
  {
    name: 'desks', tier: 'read', methods: ['client/hello'], flags: [], execute: desks,
    usage: 'desks',
    description: 'Lists the desks running for you: the folder each keeps its state in, its version and when it started. The app is one desk; a desk started with another `HARNESSDESK_HOME` is another.',
    arguments: [],
    options: [],
    json: 'A single object, `{ "desks": [...] }`, with one entry for each running desk: `protocolVersion`, `hostVersion`, `desk` (`home`, `pid` and `startedAt`), `tiers`, `methods` and `runtimes`.',
    exits: { 0: 'Done. With no desk running it says so and still exits 0.' },
  },
  {
    name: 'agents', tier: 'read', methods: ['client/agents'], flags: [], execute: agents,
    usage: 'agents',
    description: 'Lists the agents on this desk and whether each is installed and signed in. It also gives an agent\'s plan, how much of it is used, and the model new work starts on. It starts no agent, so one that has not run yet reads idle.',
    arguments: [],
    options: [],
    json: 'A single object, `{ "agents": [...] }`. Each has `id`, `name`, `state` (`ready`, `idle`, `starting` or `unavailable`), `signedIn` (`yes`, `no`, `notNeeded` or `unknown`), `plan`, `usage` (`label`, `usedPercent` and `resetsAt` of each limit) and `model`. One that cannot be used also has `problem`. The account itself is never named.',
    exits: { 0: 'Done.' },
  },
  {
    name: 'agent show', tier: 'read', methods: ['client/agent'], flags: ['target', 'cwd'], execute: showAgent,
    usage: 'agent show <agent> [--cwd DIR]',
    description: 'Shows one agent with the models and options new work on it starts with. It starts the agent when it is not running, because only the agent knows its own options. An agent can have other options in another project, so it says which folder they were read in.',
    arguments: [AGENT_ARGUMENT],
    options: [{ flag: '--cwd', value: 'DIR', description: 'Read the options as they are in this folder, which is in an open project. Left out, they are read in the first open project.' }],
    json: 'The agent as `agents` lists it, with `options`. Each option has `id`, `label`, `type` (`select` or `boolean`), its `value` and, for a select, its `choices`. `refused` on an option or a choice says why an assistant cannot set it. `folder` is where the options were read, or null when that was in no project. `startRefused` is there only when a task in that folder would be refused for what is saved, and says why.',
    exits: { 0: 'Done.', 4: 'There is no such agent on this desk, or the folder is in no open project.' },
  },
  {
    name: 'agent set', tier: 'settings', methods: ['client/agent/set'], flags: ['target', 'set'], execute: setAgent,
    usage: 'agent set <agent> --set OPTION=VALUE',
    description: 'Changes what new work on an agent starts with: its model, how hard it thinks, its speed. For an assistant you allowed to change settings; from a terminal it is always refused, because you change settings in the app. What an agent may do without asking can only be made more careful here. Every change in one call is made, or none is.',
    arguments: [AGENT_ARGUMENT],
    options: [{ flag: '--set', value: 'OPTION=VALUE', description: 'An option’s `id` and the value it should have, as `agent show` lists them. Repeat it for more.' }],
    json: 'What `agent show` prints, after the change.',
    exits: { 0: 'Changed.', 4: 'Refused: from a terminal, no such agent or option, a value it does not offer, or one that is yours to choose.' },
  },
  {
    name: 'agent sign-in', tier: 'settings', methods: ['client/agent/signIn'], flags: ['target'], execute: signInAgent,
    usage: 'agent sign-in <agent>',
    description: 'Opens the sign-in page for an agent in the app. You sign in there. No password, code or key passes through this command. For an assistant you allowed to change settings; from a terminal it is always refused.',
    arguments: [AGENT_ARGUMENT],
    options: [],
    json: '`{ "opened": true }`. It says the page was asked for, not that anybody signed in: read `agents` for that.',
    exits: { 0: 'The app is opening the page.', 4: 'Refused: from a terminal, or no such agent on this desk.' },
  },
  {
    name: 'projects', tier: 'read', methods: ['client/projects'], flags: [], execute: projects,
    usage: 'projects',
    description: 'Lists the projects open on this desk, the most recently used first. Use `open` to add a folder.',
    arguments: [],
    options: [],
    json: 'A single object, `{ "projects": [...] }`. Each has `path`, `name` and `lastOpenedAt`.',
    exits: { 0: 'Done.' },
  },
  {
    name: 'plugins', tier: 'read', methods: ['client/plugins'], flags: [], execute: plugins,
    usage: 'plugins',
    description: 'Lists the plugins on this desk: which are on and running, and how many of its tools each lets an assistant use.',
    arguments: [],
    options: [],
    json: 'A single object, `{ "plugins": [...] }`. Each has `id`, `name`, `description`, `version`, `source` (`builtin` ships with HarnessDesk), `enabled`, `state`, `problem` when it is not running, and `tools`, the number an assistant can use itself. What is stored in a plugin’s settings is never shown.',
    exits: { 0: 'Done.' },
  },
  {
    name: 'plugin tools', tier: 'read', methods: ['client/plugin'], flags: ['target'], execute: pluginTools,
    usage: 'plugin tools <plugin>',
    description: 'Shows one plugin with every tool it offers and what each takes.',
    arguments: [PLUGIN_ARGUMENT],
    options: [],
    json: 'The plugin as `plugins` lists it, with `tools`: each has `name`, `description` and `inputSchema`. `refused` on a tool says why it cannot be used from here.',
    exits: { 0: 'Done.', 4: 'There is no such plugin on this desk.' },
  },
  {
    name: 'plugin use', tier: 'run', methods: ['client/plugin/use'], flags: ['target', 'tool', 'arguments', 'project'], execute: pluginUse,
    usage: 'plugin use <plugin> <tool> [--arguments JSON] [--project PATH]',
    description: 'Uses one tool of a plugin and prints what it answers. For an assistant you allowed to start work; from a terminal it is always refused. It works in an open project: the one named, or the one the window has open. A tool of HarnessDesk’s own that does more than read, any tool that asks you first, and any plugin that uses other plugins’ tools, is refused here too, because only a task can ask you. Give that work to an agent with `run start`.',
    arguments: [PLUGIN_ARGUMENT, { name: 'tool', description: 'The tool’s `name`, as `plugin tools` lists it.' }],
    options: [
      { flag: '--arguments', value: 'JSON', description: 'What the tool takes, as one JSON object that matches its `inputSchema`. Left out, it is given nothing.' },
      { flag: '--project', value: 'PATH', description: 'The project to work in. It has to be open on this desk: see `projects`.' },
    ],
    json: 'A single object: `plugin`, `tool`, `project` (where it ran, or null) and `text`. `images` counts pictures it answered with, which are left out, and `truncated` is true when the text was longer.',
    exits: { 0: 'Done.', 4: 'Refused: from a terminal, or a tool only an agent may use. Or the tool failed: the message says which.' },
  },
  {
    name: 'plugin set', tier: 'settings', methods: ['client/plugin/set'], flags: ['target', 'state'], execute: pluginSet,
    usage: 'plugin set <plugin> <state>',
    description: 'Turns a plugin on or off, for every conversation on this desk. For an assistant you allowed to change settings; from a terminal it is always refused, because you do this in the app. A plugin that checks what agents do before they do it can be turned on here but not off.',
    arguments: [PLUGIN_ARGUMENT, { name: 'state', description: '`on` or `off`.' }],
    options: [],
    json: 'What `plugin tools` prints, after the change.',
    exits: { 0: 'Changed.', 4: 'Refused: from a terminal, no such plugin, or one that is yours to turn off.' },
  },
  {
    name: 'plugin install', tier: 'settings', methods: ['client/plugin/install'], flags: ['target'], execute: pluginInstall,
    usage: 'plugin install <source>',
    description: 'Opens the page that installs a plugin, with the source filled in. You read what the plugin asks for there, and install it or not. Nothing is downloaded or read before you go on. For an assistant you allowed to change settings; from a terminal it is always refused.',
    arguments: [{ name: 'source', description: 'An npm package, a Git address, or a folder on this computer.' }],
    options: [],
    json: '`{ "opened": true }`. It says the page was asked for, not that anything was installed: read `plugins` for that.',
    exits: { 0: 'The app is opening the page.', 4: 'Refused: from a terminal.' },
  },
  {
    name: 'status', tier: 'read', methods: ['client/hello', 'client/subscribe', 'insight/goal', 'goal/list'], flags: ['team'], execute: status,
    usage: 'status [--team TEAM]',
    description: "Shows one desk at a glance: its agents, and each Team with a run in flight. It prints the desk's home and version, how each of its agents is doing and the model ids and efforts it offers, and for every Team with a run in flight the run's state, round and role, the review rounds used, what it has cost, anything that needs you, and what each seat is doing. With `--team`, that Team is shown whether or not it has a run in flight.",
    arguments: [],
    options: [{ flag: '--team', value: 'TEAM', description: 'Show this Team even when it has no run in flight. Its newest run, ended or not, is the one shown.' }],
    json: 'A single object: `hello` (what the desk says about itself), `teams` (the Teams in scope), `runs` (their runs in flight) and `overviews`, one `{ "team", "overview" }` for each Team shown, whose `overview` has `run`, `needsYou` and `seats`. A checkout wait adds `checkoutAttention` with the affected card and recovery text. A pull request wait marks the Team and run as needing you.',
    exits: { 0: 'Done.' },
  },
  {
    name: 'teams', tier: 'read', methods: ['goal/list'], flags: ['project'], execute: teams,
    usage: 'teams [--project PATH]',
    description: "Lists the desk's Teams: each one's id, what it is doing or its state, and its sentence. With `--project`, only the Teams working in that project.",
    arguments: [],
    options: [{ flag: '--project', value: 'PATH', description: 'Only the Teams working in this project: the path of its folder. Symbolic links are followed.' }],
    json: "A single object, `{ \"teams\": [...] }`. Each entry is a Team as the desk holds it: `goal` (the Team's own record: `id`, `sentence`, `state`, `root` and more), `activity`, `members` and `board`.",
    exits: { 0: 'Done.' },
  },
  {
    name: 'runs', tier: 'read', methods: ['flow/executions', 'brief/list', 'goal/list'], flags: ['team', 'project', 'all'], execute: runs,
    usage: 'runs [--team TEAM | --project PATH] [--all]',
    description: "Lists runs, newest first: each run's id, Team, state, flow, round and the reason it is not running. By default only runs in flight (running or stalled); `--all` adds the ones that have ended. Briefs started with `run start` appear as `brief` when there is no Team filter.",
    arguments: [],
    options: [
      { flag: '--team', value: 'TEAM', description: 'Only the runs of this Team.' },
      { flag: '--project', value: 'PATH', description: 'Only the runs of Teams working in this project: the path of its folder. Symbolic links are followed.' },
      { flag: '--all', description: 'Include runs that have ended, settled or stopped, as well as those in flight.' },
    ],
    json: 'A single object, `{ "runs": [...] }`. Each run has `id`, `team`, `flow`, `state`, `round`, `role`, `reason` and `startedAt`. Briefs also have `kind` set to `brief` and a null `team`.',
    exits: { 0: 'Done.' },
  },
  {
    name: 'watch', tier: 'read', methods: ['client/subscribe', 'flow/execution', 'flow/executions', 'finding/run', 'goal/list'], flags: ['team', 'run', 'project', 'until', 'raw'], execute: watch,
    usage: 'watch [--team TEAM | --run RUN | --project PATH] [--until settled] [--raw]',
    description: "Streams what changes on the desk, one line per change, until you interrupt it. That is runs, cards, seats, reviews and Teams changing, anything that starts or stops waiting for a person, and notices. It opens with `hello` and closes with `end`, and nothing polls. A connection that drops is rejoined, marked with `gap`, and the whole current state follows it. With `--run RUN --until settled` it ends, with exit code 0, when that run settles, stops or stalls.",
    arguments: [],
    options: [
      { flag: '--team', value: 'TEAM', description: 'Only changes to this Team.' },
      { flag: '--run', value: 'RUN', description: "Only changes to this run. A run that has already ended is read once, so you still see how it ended." },
      { flag: '--project', value: 'PATH', description: 'Only changes in this project: the path of its folder. Symbolic links are followed.' },
      { flag: '--until', value: 'settled', description: 'End the stream when the run named with `--run` settles, stops or stalls. Needs `--run`.' },
      { flag: '--raw', description: "Print the desk's own notifications unchanged, between `hello` and `end`. Their format is not stable: it changes as the desk grows." },
    ],
    json: [
      "One object per line, each with `v` (the format's version, 1), `type` and `at` (an ISO time). It opens with `hello` and closes with `end`. Ignore any `type` you do not know, and any field you do not need.",
      '',
      '- `hello`: `desk`, `hostVersion`, `protocolVersion`, `tiers`.',
      '- `run.changed`: `run`, `team`, `flow`, `state` (`running`, `settled`, `stopped` or `stalled`), `round`, `reason`.',
      '- `card.changed`: `team`, `card`, `role`, `state`, `outcome`, `title`; sometimes `seat` and `since`.',
      '- `seat.changed`: `team`, `seat`, `role`, `card`, `state` (`working`, `waiting` or `idle`), `doing`; sometimes `since`.',
      "- `review.changed`: `team`, `run` and one review round's publication: `round`, `cards`, `state`, `reason`, `pr`.",
      '- `team.changed`: `team`, `activity`, `sentence`.',
      '- `waiting` and `waiting.cleared`: `id`, `team`, `kind` (`card`, `question`, `approval` or `run`), `card` or `seat`, `summary`. Evidence waits include `run`. The same `id` clears the item it raised.',
      '- `notice`: `team`, `text`.',
      '- `gap`: `reason`. The connection dropped and came back, or the subscription changed; the whole current state follows, so a reader can start over.',
      '- `end`: `reason` (`interrupted`, `until`, `desk-closed` or `error`).',
      '',
      "With `--raw` the desk's own notifications are printed between `hello` and `end` instead.",
    ].join('\n'),
    exits: {
      0: 'The stream ended: `--until` was reached, or the desk closed.',
      130: 'Interrupted with Ctrl-C. The final `end` line is written first.',
      143: 'Terminated. The final `end` line is written first.',
    },
  },
  {
    name: 'open', tier: 'run', methods: ['workspace/open'], flags: ['target'], execute: openProject,
    usage: 'open <path>',
    description: "Opens a folder as a project on the desk, as opening it in the app does, so its flows and Teams can work in it. Prints the project's path and name. From an assistant, a folder outside the open projects is not opened: HarnessDesk asks you to add it, and the assistant calls again once you have.",
    arguments: [{ name: 'path', description: 'The folder to open. Symbolic links are followed.' }],
    options: [],
    json: 'The project as the desk records it: `path`, `name`, `lastOpenedAt` and, for a Git folder, its repository facts.',
    exits: { 0: 'Opened.', 4: 'From an assistant: HarnessDesk is asking you to add the folder, or it cannot be a project.' },
  },
  {
    name: 'flows', tier: 'read', methods: ['flow/catalog'], flags: ['project'], execute: flows,
    usage: 'flows [--project PATH]',
    description: "Lists each flow’s id, summary (or name), origin, inputs, roles and any problem the desk found.",
    arguments: [],
    options: [{ flag: '--project', value: 'PATH', description: 'The project to list: the path of its folder. Defaults to the Git repository containing the current folder.' }],
    json: 'A single object, `{ "flows": [...] }`. Each flow has `id`, `origin` (`project`, `user` or `builtin`), `path`, `name`, `summary`, `description`, `problem`, `inputs` and `roles`.',
    exits: { 0: 'Done.', 2: 'Not inside a Git repository, and no `--project`.', 4: 'The project is not open. Use `harnessdesk open PATH`.' },
  },
  {
    name: 'flow preview', tier: 'read', methods: ['flow/source', 'flow/preview'], flags: ['target', 'project', 'title', 'briefFile', 'input', 'seat', 'unattended'], execute: previewFlow,
    usage: 'flow preview <flow> [--project PATH] [--title TEXT] [--brief-file PATH] [--input NAME=VALUE] [--seat ROLE=RUNTIME] [--unattended]',
    description: "Says what a flow would do, without doing it or spending anything. It lists the seats the flow would open (with any override beside the file's own), which declared skills and servers would load and why any would not, the check commands it would run, and everything wrong with it. A seat that would be refused stops Start. A preview opens no session, spends nothing and starts nothing, so it is free to repeat. Identical warnings are grouped in text output. A flow that needs a pull request warns when the project has no GitHub remote.",
    arguments: [FLOW_ARGUMENT],
    options: FLOW_OPTIONS,
    json: "The preview exactly as the desk returns it: `token` (what a start redeems; `null` when the flow has an error a start could not get past), `attended`, `overrides`, `compiled`, `seats`, `commands`, `guards`, `messaging` and `problems`.",
    exits: {
      0: 'The flow can be started.',
      2: 'The flow has no such input. The inputs it declares are listed.',
      4: 'The desk refused the project or the preview has errors. For an unopened project, use `harnessdesk open PATH`.',
    },
  },
  {
    name: 'flow start', tier: 'run', methods: ['flow/source', 'flow/preview', 'flow/start-goal'], flags: ['target', 'project', 'title', 'briefFile', 'input', 'seat', 'unattended', 'yes'], execute: startFlow,
    usage: 'flow start <flow> [--project PATH] [--title TEXT] [--brief-file PATH] [--input NAME=VALUE] [--seat ROLE=RUNTIME] [--unattended] [--yes]',
    description: "Starts a Team running a flow, after showing a preview. It previews first, then on a terminal asks `Start this Flow? [y/N]`; `--yes` answers for you, and is needed when there is no terminal. Prints the new run and its Team. Starting spends: the flow's seats run commands, within their ceilings. For a play test, declare a text input named `plantedFaults` in the flow. Pass `--input plantedFaults=@faults.txt` with one description per line. The trust table uses the first 20 nonempty lines. Leave this input out of tester prompts.",
    arguments: [FLOW_ARGUMENT],
    options: [...FLOW_OPTIONS, YES_OPTION],
    json: '`{ "run": "<run id>", "team": "<Team id>" }` on stdout. The preview and the confirmation prompt go to stderr, so a pipe sees only this.',
    exits: {
      0: 'Started.',
      2: 'There is no terminal and no `--yes`, or the flow has no such input.',
      4: 'The desk refused the project, the preview has errors, or you answered no. For an unopened project, use `harnessdesk open PATH`.',
    },
  },
  {
    name: 'session show', tier: 'read', methods: ['session/loadout', 'evidence/seat', 'flow/executions', 'flow/execution'], flags: ['target', 'runtime', 'epochs', 'all'], execute: showSession,
    usage: 'session show <session> [--runtime NAME] [--epochs] [--all]',
    description: "Shows the skills, servers, memory files and agents this conversation's agent reported. Sizes appear only where the agent supplied them. Reads the desk's recorded observation without starting an agent. A missing report is distinct from an agent reporting an empty list.",
    arguments: [{ name: 'session', description: 'The conversation id whose recorded loadout to read.' }],
    options: [
      { flag: '--runtime', value: 'NAME', description: 'The runtime id from the desk roster; required when more than one runtime holds this conversation id.' },
      { flag: '--epochs', description: 'List every retained epoch, its observation time and which parts changed since the previous retained epoch.' },
      { flag: '--all', description: 'Print every retained item in each part instead of the first twenty. Items beyond the recording cap remain counted as more.' },
    ],
    json: 'A single object, `{ "session", "runtime", "seat", "epochs": [...] }`. Each version-1 epoch includes its build, observation time, source, approximation flag and skills, mcp, memory and agents parts. All retained epochs and items are returned regardless of --epochs or --all.',
    exits: { 0: 'Done; a known conversation without a loadout says not recorded.', 1: 'No conversation with that id is recorded (`notFound`).', 2: 'More than one runtime holds that id; choose --runtime (`ambiguous`).' },
  },
  {
    name: 'run start', tier: 'run', methods: ['brief/start', 'brief/read'], execute: startBrief,
    flags: ['brief', 'task', 'seat', 'cwd', 'mode', 'commit', 'title', 'out', 'wait', 'timeout', 'yes', 'continue'],
    usage: 'run start (--brief FILE | --task TEXT) [--continue RUN] [--seat RUNTIME[=MODEL][/EFFORT][+thinking]] [--cwd DIR] [--mode read|write|full] [--commit REF] [--title TEXT] [--out FILE] [--wait] [--timeout SECONDS] [--yes]',
    description: 'Starts one agent on a brief in an ordinary conversation. The desk can run it with the window closed. On a terminal you confirm before work starts. Save the run id for `run show`, `run wait` or another turn.',
    arguments: [],
    options: [
      { flag: '--brief', value: 'FILE', description: 'Read the message from this local text file.' },
      { flag: '--task', value: 'TEXT', description: 'Give the message itself, for one short enough to type. Use this or `--brief`.' },
      { flag: '--continue', value: 'RUN', description: 'Send another turn to an idle conversation started here. It keeps its seat, folder, permission mode and commit. Each turn gets its own run id.' },
      { flag: '--seat', value: 'RUNTIME[=MODEL][/EFFORT][+thinking]', description: 'One seat in the same format as a seat in `flow start`, without the role. Defaults to your selected agent and model.' },
      { flag: '--cwd', value: 'DIR', description: 'Open this folder on the desk. Defaults to the current directory.' },
      { flag: '--mode', value: 'read|write|full', description: 'Use read for a read-only agent with desk writes refused, write for workspace edits with normal approvals (the default), or full for full access without approvals. The desk refuses an unsupported mode.' },
      { flag: '--commit', value: 'REF', description: 'With `--mode read`, use Test this commit in a separate checkout at a hash, branch or tag.' },
      { flag: '--title', value: 'TEXT', description: 'Name the conversation. A new one defaults to the first line of the brief.' },
      { flag: '--out', value: 'FILE', description: 'Write the same JSON that `--json` prints to this local file, replacing its contents.' },
      { flag: '--wait', description: 'Wait for the turn to end or need your attention. Answer requests in the app.' },
      { flag: '--timeout', value: 'SECONDS', description: 'Limit the wait as in `run wait`. The turn keeps running if the wait expires. Requires `--wait`.' },
      YES_OPTION,
    ],
    json: 'Without `--wait`, the start receipt contains `run`, `runtime`, `sessionId`, `mode` and the full `commit` hash when pinned. Waiting adds `outcome`, `lastMessage` (cleaned text or null), `filesChanged` (the paths the agent reported; `run changes` has what changed), `servers` (still running), `findings` (play reports from this turn), and conversation `usage` and `error` when available. A pending question or elicitation gives `asked`, and an approval gives `blocked`; `requests` then lists what is asked, each with an `id`, its `kind` and, where the desk can say it safely, `text`: the program name of a single command and no argument (a chained one, or one that only starts another, is not named), the paths of the files and how many are not shown, a tool server and its tool, or a question the agent asks and its choices. Tell the person: they read the details and answer in HarnessDesk. Message wording never determines the outcome.',
    exits: { 0: 'Started, or finished with `--wait`.', 2: 'Invalid flags or no terminal and no `--yes`.', 4: 'You declined or the desk refused the start.', 5: '`asked` or `blocked`.', 7: '`stopped` or `failed`.', 8: '`timedOut`.' },
  },
  {
    name: 'run show', tier: 'read', methods: ['brief/read', 'flow/execution', 'client/subscribe', 'evidence/board', 'finding/list', 'finding/run', 'goal/read', 'session/loadout', 'attachment/seat'], flags: ['target', 'seats'], execute: showRun,
    usage: 'run show <run> [--seats]',
    description: 'Shows the result of a brief or the timeline of a flow. The timeline includes the header, brief, rounds, cards, check results, findings, ending, attendance and seat overrides. Round lines show answered counts; review rows show recorded publication state. The current wait appears immediately after the timeline. Each Seat gets one line with its role, agent and recorded model. JSON includes the tester trust table for play runs.',
    arguments: [RUN_ARGUMENT],
    options: [{ flag: '--seats', description: 'Include Seat ids, the latest reported loadout and allowlist attachment readback in text output.' }],
    json: "For a brief, the `run start --wait` result with `outcome` null while running. For a flow, the execution includes `id`, `goal` (the Team's id), `state`, `attended`, `rounds`, `reason`, `overrides` and the flow's own `document`. A play run adds `play.findings`, `play.faults` and `play.trust`.",
    exits: { 0: 'Done.' },
  },
  {
    name: 'run changes', tier: 'read', methods: ['brief/changes'], flags: ['target'], execute: runChanges,
    usage: 'run changes <run>',
    description: 'Shows what changed in a brief\'s folder since its conversation began, as a diff. Committed and uncommitted changes are both in it. What already lay changed in the folder before that is left out. A file that had changes before, and is different now, is named without its text, since what of it is the brief\'s cannot be told. A long one is cut, and a file that may hold a secret is named without its text.',
    arguments: [{ name: 'run', description: 'The id from `run start`. A flow’s changes are in its Team.' }],
    options: [],
    json: 'A single object: `run`, `files` (`path`, `added`, `removed` and `diff` of each), `earlier` (the paths that had changes before the brief began, or were there without being in Git, and are different now) when there are any, and `truncated` when some of it is left out.',
    exits: { 0: 'Done.', 4: 'There is no such brief, or its folder is not in Git.' },
  },
  {
    name: 'run stop', tier: 'run', methods: ['flow/execution/stop', 'brief/stop'], flags: ['target', 'reason', 'yes'], execute: stopRun,
    usage: 'run stop <run> --reason TEXT [--yes]',
    description: "Stops a flow or interrupts a brief started from the command line. A flow stop interrupts its seats without opening the next card. It ends the run's current round and fires no rule, so no reviewer or fixer card opens afterwards. The run then reads stopped, by you, with your reason; one an assistant or the Lead stopped says so instead. Stopping a run that has already ended answers with that run unchanged. On a terminal it asks `Stop this run? [y/N]`; `--yes` answers for you, and is needed when there is no terminal.",
    arguments: [{ name: 'run', description: 'The flow or brief run id from `harnessdesk runs`.' }],
    options: [{ flag: '--reason', value: 'TEXT', description: 'Why the run is stopped. Required, and recorded with a flow run.' }, YES_OPTION],
    json: 'The stopped run: the object `run show` prints. For a brief, `nothingStopped` is true when it had nothing left to stop.',
    exits: {
      0: 'Stopped, or it had already ended.',
      2: 'There is no terminal and no `--yes`.',
      4: 'You answered no, or the desk refused.',
    },
  },
  {
    name: 'run wait', tier: 'read', methods: ['brief/read', 'client/subscribe', 'flow/execution'], flags: ['target', 'timeout', 'seen'], execute: waitRun,
    usage: 'run wait <run> [--timeout SECONDS] [--seen ID]',
    description: 'Waits for a run to end and says how it ended in its exit code. A brief returns the same result and exit code as `run start --wait`. After telling the person what a brief asks, call `run wait` again right away with `--seen` and each id you have been given in `requests`: it then waits until something new happens, which is a request you have not been told of, the end of the turn or the time limit. A run that has already ended answers at once. A person card, question, tool approval or evidence that needs your attention ends the wait with exit 5. For a pull request wait, the command asks the desk to look once before deciding. A script can push the named branch, open its pull request and call `run wait` again. If the desk sees the required pull request state at the reviewed revision, the command keeps waiting until the next stop. If the run still needs you after the look, it exits 5. The desk also checks pull request waits on its own about once a minute. CI waits for a result and keeps the command waiting.',
    arguments: [RUN_ARGUMENT],
    options: [{ flag: '--timeout', value: 'SECONDS', description: 'Give up after this many seconds, counted from when the command starts, and exit 8. Accepts finite numbers from 0 through 2147483.647; leave it out to wait without a deadline.' },
      { flag: '--seen', value: 'ID', description: 'A brief only. The id of a request in `requests` that you have been told of, so that it does not end this wait again. Repeat it for each one, those from earlier waits too. It answers nothing and changes nothing for anyone else.' }],
    json: 'For a brief, the `run start --wait` result, or just `run` and `outcome` set to `timedOut` if the deadline passed first with nothing asked. If a request still stands at the deadline, the result has `outcome` `timedOut` and `requests`. For a flow, `{ "run": "<run id>", "state": "<state>", "reason": "<reason>" }`. `state` is `null` when the timeout or a signal came before the desk had answered, and `reason` is `null` when the run has none. A run that was stopped also has `end`, which says who stopped it, as `run show` prints it.',
    exits: {
      0: 'The run settled.',
      5: 'The run needs a person to act on a card, question, tool approval or evidence.',
      7: 'The run stopped, failed or stalled.',
      8: 'The timeout passed first.',
      130: 'Interrupted with Ctrl-C.',
      143: 'Terminated.',
    },
  },
  {
    name: 'library list', tier: 'read', methods: ['library/read'], flags: ['project', 'kind', 'issues'], execute: libraryList,
    usage: 'library list [--project PATH] [--kind skill|mcp] [--issues]',
    description: 'Lists every skill and MCP server the desk can see, and how many agents load each one.',
    arguments: [],
    options: [...LIBRARY_OPTIONS, LIBRARY_ISSUES_OPTION],
    json: 'A single object, `{ "home": "…", "runtimes": [...], "entries": [...] }`, from `library/read`; filters apply to `entries` only.',
    exits: { 0: 'Done.' },
  },
  {
    name: 'library show', tier: 'read', methods: ['library/read', 'library/definition', 'library/usage'], flags: ['target', 'project', 'kind', 'text'], execute: libraryShow,
    usage: 'library show <name> [--project PATH] [--kind skill|mcp] [--text]',
    description: 'Shows one skill or MCP server, its copies, and which agents load it. Usage says "last unknown" when activations were counted without a recorded time. Its first read of `library/usage` walks every stored conversation and can take a while.',
    arguments: [{ name: 'name', description: 'A skill or MCP server name as `harnessdesk library list` prints it.' }],
    options: [...LIBRARY_OPTIONS, LIBRARY_TEXT_OPTION],
    json: 'A single object, `{ "home": "…", "runtimes": [...], "entry": {...}, "usage": {...}, "definition": {...} }`; `definition` is null when no copy can be read.',
    exits: {
      0: 'Shown.',
      1: 'No skill or server has that name here, or `--text` has no readable, complete definition.',
      2: 'A skill and an MCP server share the name; give `--kind`. Or `--text` was combined with `--json`.',
    },
  },
  {
    name: 'card show', tier: 'read', methods: ['goal/list', 'goal/read', 'team/card-result', 'flow/person-card'], flags: ['team', 'card'], execute: showCard,
    usage: 'card show <team> <card>',
    description: "One card on a Team's board: its role, state, outcome, note, handoff and recorded result. A person card shows its choices and any pull request and revision the desk observed when it opened the card. An open card also shows how to answer and whether the desk grants command-line answers.",
    arguments: [TEAM_ARGUMENT, CARD_ARGUMENT],
    options: [],
    json: 'The card as the board holds it: `id`, `title`, `state`, `role`, `outcome`, `note`, `handoff`, `result` and more. A person card includes `decision`, with its `outcomes`, `pullRequests` and, when applicable, `detail` (what the step asks), `answerCommand` and `answerTierGranted`. The result is the worker’s final answer when available, or the note the worker saved when completing the card.',
    exits: { 0: 'Done.', 4: 'The Team has no such card.' },
  },
  {
    name: 'card handoff', tier: 'read', methods: ['goal/list', 'goal/read', 'team/card-result'], flags: ['team', 'card'], execute: handoffCard,
    usage: 'card handoff <team> <card>',
    description: "Prints a card's handoff, or the worker's recorded result when no handoff was left. Line breaks are kept; control characters are removed.",
    arguments: [TEAM_ARGUMENT, CARD_ARGUMENT],
    options: [],
    json: '`{ "handoff": "<text>" }`. When the printed text is the worker’s result, `result` also carries that text.',
    exits: { 0: 'Printed.', 1: 'The card has no handoff or recorded result. One line on stderr says so.', 4: 'The Team has no such card.' },
  },
  {
    name: 'card answer', tier: 'answer', action: 'done', methods: ['team/intent', 'goal/list'], flags: ['team', 'card', 'outcome', 'contextFile'], execute: answerCard,
    usage: 'card answer <team> <card> <outcome> [--context-file PATH|-]',
    description: "Answers a card a flow addressed to a person, with one of its role's outcomes. You give an outcome the card's role declares, and optionally the context to go with it. The run moves on from there, and the Team's channel shows the answer as given from the command line. The first answer wins: a card that has been answered cannot be answered again. The desk grants this only when Settings › Permissions › Let command-line clients answer for me is on; a scripted desk can set `HARNESSDESK_CLIENTS_MAY_ANSWER=1` in its environment instead.",
    arguments: [TEAM_ARGUMENT, CARD_ARGUMENT, { name: 'outcome', description: "One of the outcomes the card's role declares in the flow." }],
    options: [{ flag: '--context-file', value: 'PATH|-', description: 'Context to send with the answer, read from this file or from standard input with `-`. There is no argument for it on the command line itself.' }],
    json: '`{ "team": "<Team id>", "card": <number>, "outcome": "<outcome>" }`.',
    exits: {
      0: 'Answered.',
      4: "Refused: the card is missing (`cardMissing`), is not addressed to a person, the outcome is undeclared or its evidence requirement is unmet, the card was already answered (`alreadyAnswered`), or the desk does not grant answers (`tierNotGranted`). The desk's code is printed on stderr.",
    },
  },
  {
    name: 'card abandon', tier: 'run', action: 'abandon', methods: ['goal/list', 'goal/read', 'flow/executions', 'flow/execution', 'team/intent'], flags: ['team', 'card', 'reason', 'yes'], execute: abandonCard,
    usage: 'card abandon <team> <card> --reason TEXT [--yes]',
    description: "Abandons a card. Once every card in the round has finished, the run follows the first matching rule. If no rule matches, the run ends without opening another role. Before it asks, the command lists possible next roles and points to `run stop` as the way to end the work instead. On a terminal it asks `Abandon this card? [y/N]`; `--yes` answers for you, and is needed when there is no terminal.",
    arguments: [TEAM_ARGUMENT, CARD_ARGUMENT],
    options: [{ flag: '--reason', value: 'TEXT', description: 'Why the card is abandoned. Required, and recorded with the card.' }, YES_OPTION],
    json: '`{ "role": "<the abandoned card\'s role>", "nextRole": "<the role that opened next>" }`; either is `null` when there is none.',
    exits: {
      0: 'Abandoned.',
      2: 'There is no terminal and no `--yes`.',
      4: 'You answered no, or the desk refused.',
    },
  },
  {
    name: 'waiting', tier: 'read', methods: ['client/subscribe', 'flow/person-card'], flags: ['watch'], execute: waiting,
    usage: 'waiting [--watch]',
    description: 'Everything waiting for a person: person cards, questions from seats, tool approvals and evidence that needs attention. Person cards show the same choices and answer instructions as `card show`. Answer approvals and questions in the app. What a brief asks is not listed here: `run wait` says it. Each item has an id that stays the same, and clears under the same id.',
    arguments: [],
    options: [{ flag: '--watch', description: 'Keep going: print `waiting` and `waiting.cleared` events, between `hello` and `end`, until interrupted.' }],
    json: 'A single object, `{ "waiting": [...] }`, each item with `id`, `team`, `kind` (`card`, `question`, `approval` or `run`), `card` or `seat`, and `summary`. Evidence waits include `run` and person cards include `decision`. With `--watch`, one event per line.',
    exits: {
      0: 'Done.',
      130: 'Interrupted with Ctrl-C (with `--watch`).',
      143: 'Terminated (with `--watch`).',
    },
  },
  {
    name: 'record', tier: 'read', methods: ['runRecord/read'], flags: ['project', 'turn', 'all'], execute: runRecord,
    usage: 'record [--project PATH] [--turn TURN] [--all]',
    description: "Reads a project's run record, newest first. It holds the plugin jobs that ended there, with the commit each ran at and what it made; every answer to a step a plugin waited on, and who gave it; what the desk published from the project, and where; and for each turn, the files its agent delivered and the files it changed. Every checkout of one repository shares one record. Without `--all`, the newest 50 entries.",
    arguments: [],
    options: [
      { flag: '--project', value: 'PATH', description: 'The project, or any checkout of it, that is open on the desk. Symbolic links are followed. The repository of the current folder when left out.' },
      { flag: '--turn', value: 'TURN', description: 'Only what one turn delivered and changed: its turn id.' },
      { flag: '--all', description: 'Every entry the record holds, not only the newest 50.' },
    ],
    json: 'A single object, `{ "project": "…", "entries": [...], "more": false }`, from `runRecord/read`. Each entry has `kind` (`job`, `consent`, `publication`, `delivered` or `turn`) and `at` (epoch milliseconds); `more` is true when older entries were left out.',
    exits: { 0: 'Done.', 2: 'Not inside a Git repository, and no `--project`.', 4: 'The project is not open. Use `harnessdesk open PATH`.' },
  },
  {
    name: 'plugin inspect', tier: 'read', methods: ['plugin/api', 'plugin/describe'], flags: ['target'], execute: pluginInspect,
    usage: 'plugin inspect [<id>]',
    description: 'Shows what the desk offers plugins, or one plugin. Without an id: the plugin API version a manifest is held to, the services every plugin\'s `ctx` has, and each proposed API with whether a plugin that names it runs here. With an id: that plugin\'s state and the reason for it, what it may do, its tools, job kinds, the steps it asks the person about, and the shape of its settings. Names and schemas only: never what is stored in a plugin\'s settings, and secrets by name, never by value.',
    arguments: [{ name: 'id', description: 'A plugin id, as its manifest names it. Left out, the desk itself is shown.' }],
    options: [],
    json: 'Without an id, a single object: `apiVersion`, `services` and `proposals` (`name`, `description`, `allowed`). With one, a single object: `id`, `name`, `version`, `description`, `source`, `enabled`, `state`, `permissions`, `grants` (the permissions as the install dialog words them), `tools`, `jobs`, `actions` and `settingsSchema`, each schema whole.',
    exits: { 0: 'Shown.', 1: 'The desk has no plugin with that id.' },
  },
  {
    name: 'plugin new', tier: 'read', methods: [], flags: ['target'], execute: pluginNew,
    usage: 'plugin new <id>',
    description: 'Starts a plugin in a new folder named for its id. The folder holds a manifest, an `index.js` with one example tool, a `package.json`, a README and a test that loads the plugin the way the host does. What it writes passes `plugin check`. It never reaches a desk, and it refuses an id a plugin cannot have and a folder that already exists.',
    arguments: [{ name: 'id', description: 'The plugin id: lowercase letters, digits and hyphens, starting with a letter or digit.' }],
    options: [],
    json: 'A single object: `id`, `directory` and `files` (the names written).',
    exits: { 0: 'Written.', 1: 'The id is not a plugin id, or the folder already exists.' },
  },
  {
    name: 'plugin check', tier: 'read', methods: [], flags: ['target'], execute: pluginCheck,
    usage: 'plugin check [<dir>]',
    description: "Says what to change in a plugin folder before it installs. It reads the folder the way an install does: the manifest as the host parses it (so a field the host learns is checked from the day it lands), whether `main` is a file that parses, whether a link leads outside the folder, and whether the package is one the installer accepts. Nothing in the plugin runs. One line for each problem.",
    arguments: [{ name: 'dir', description: 'The plugin folder, the one that holds `harnessdesk.plugin.json`. The current folder when left out.' }],
    options: [],
    json: 'A single object: `directory`, `id` (null when the manifest cannot be read), `ok` and `problems`, one string for each line the text form prints.',
    exits: { 0: 'Nothing to change.', 1: 'At least one problem, or the folder cannot be read.' },
  },
  {
    name: 'plugin pack', tier: 'read', methods: [], flags: ['target', 'out'], execute: pluginPack,
    usage: 'plugin pack [<dir>] [--out FILE]',
    description: 'Packs a plugin that passes `plugin check` into a tarball, and proves it. The tarball is unpacked as the installer unpacks one from npm, checked again, and its manifest read with the installer\'s `inspect`. Its `.git` folder and earlier tarballs are left out; `node_modules` is packed as it is, since the bundled dependencies are what the plugin runs on. The tarball is `<id>-<version>.tgz` in the current folder unless `--out` says where.',
    arguments: [{ name: 'dir', description: 'The plugin folder. The current folder when left out.' }],
    options: [{ flag: '--out', value: 'FILE', description: 'Where to write the tarball.' }],
    json: 'A single object: `id`, `version`, `file`, `bytes` and `manifestDigest`, the sha256 of the manifest an install will show.',
    exits: { 0: 'Packed and proved.', 1: 'The folder has problems (they are listed), or the tarball did not pass.' },
  },
  {
    name: 'plugin dev', tier: 'run', methods: ['plugin/reload'], flags: ['target'], execute: pluginDev,
    usage: 'plugin dev [<dir>]',
    description: 'Checks a plugin folder on every save and has the desk reload it. It runs until you interrupt it: the folder is checked at the start and after each save, and a save that checks clean is loaded into the running desk. A mistake shows when you make it, not when you install. The desk reloads only a plugin you installed by path from this same folder, and only while its manifest is the one you agreed to: when the manifest changes, nothing is loaded and the desk shows you what it now asks for, as for any update. It never installs a plugin and never turns one on. A released build reloads only while **Reload from the command line** is on in Customize › Plugins; a build run from source always does. With no desk running it only checks.',
    arguments: [{ name: 'dir', description: 'The plugin folder. The current folder when left out.' }],
    options: [],
    json: 'One object per line, each with `type`, `at` and `line`. `type` is `clean` or `problems` for a check; `reloaded`, `waiting` (the desk is asking you about a changed manifest), `refused` or `not-installed` for what the desk did with a clean save; `failed` when a check could not run, the desk could not be asked or the new code did not start; `note` otherwise. It never ends by itself.',
    exits: { 0: 'Never, until interrupted: then 130 or 143.', 130: 'Interrupted with Ctrl-C.', 143: 'Terminated.' },
  },
] as const satisfies readonly Command[]

class UsageError extends Error {
  command?: string
}
const HELP_COMMANDS = [...COMMANDS, MCP_COMMAND]
const USAGE_LINE = 'harnessdesk <command> [options]'
const commandUsage = (command: string | undefined) => {
  const entry = HELP_COMMANDS.find(one => one.name === command)
  return entry ? `harnessdesk ${entry.usage} [--help]` : USAGE_LINE
}

/** The command list: every command, or those of one group, such as `plugin`. */
function commandList(group?: string): string {
  const prefix = group ? `${group} ` : ''
  return [`harnessdesk ${prefix}<command> [options]`, '', 'Commands', ...HELP_COMMANDS.filter(one => one.name.startsWith(prefix)).map(one =>
    `  ${one.name.padEnd(15)} ${one.description.split(/(?<=\.) /)[0]}`),
  '', `Use harnessdesk ${prefix}<command> --help for flags and exit codes.`, ''].join('\n')
}

function help(io: CommandIo, name?: string): number {
  const command = HELP_COMMANDS.find(one => one.name === name)
  if (!command) {
    io.out(commandList(name))
    return 0
  }
  const options = command.name === 'mcp' ? command.options : [...command.options, ...GLOBAL_OPTIONS]
  const exits = command.name === 'mcp' ? command.exits : {
    1: EXIT_CODES[1], 2: EXIT_CODES[2], 3: EXIT_CODES[3], 4: EXIT_CODES[4], 6: EXIT_CODES[6], ...command.exits,
  }
  io.out([commandUsage(name), '', command.description, '',
    ...command.arguments.map(arg => `  <${arg.name}>  ${arg.description}`),
    ...options.map(option => `  ${option.flag}${'value' in option ? ' ' + option.value : ''}  ${option.description}`),
    '  --help  Show this help.',
    '', 'Exit codes', ...Object.entries(exits).map(([code, meaning]) => `  ${code}  ${meaning}`), ''].join('\n'))
  return 0
}

/** Suggest a close spelling, counting a neighbouring transposition as one edit. */
function suggestion(value: string, choices: readonly string[]): string {
  if (value.length > 64) return ''
  const distance = (choice: string) => {
    const rows: number[][] = [Array.from({ length: choice.length + 1 }, (_, i) => i)]
    for (let i = 1; i <= value.length; i++) {
      const row = [i]
      for (let j = 1; j <= choice.length; j++) {
        row[j] = Math.min(row[j - 1]! + 1, rows[i - 1]![j]! + 1,
          rows[i - 1]![j - 1]! + Number(value[i - 1] !== choice[j - 1]))
        if (i > 1 && j > 1 && value[i - 1] === choice[j - 2] && value[i - 2] === choice[j - 1]) {
          row[j] = Math.min(row[j]!, rows[i - 2]![j - 2]! + 1)
        }
      }
      rows.push(row)
    }
    return rows[value.length]![choice.length]!
  }
  const best = choices.map(choice => ({ choice, edits: distance(choice) })).sort((a, b) => a.edits - b.edits)[0]
  return best && best.edits <= (value.length < 5 ? 1 : 2) ? `. Did you mean ${best.choice}?` : ''
}
// The reason is one line, whatever it was made of: it can carry a name the person typed, or one a flow file declared.
function usage(reason: string): never { throw new UsageError(`Usage: ${sanitizeHuman(reason)}`) }
/** The flags every command takes, as the keys the parser stores them under. */
/** Commands whose one positional value is optional: the folder, which is the current one when left out. */
const OPTIONAL_TARGET = new Set(['plugin check', 'plugin pack', 'plugin dev', 'plugin inspect'])
export const GLOBAL_FLAG_KEYS: readonly string[] = ['home', 'json', 'traceWire']
/** Flags that may be given more than once. */
const repeated = new Set(['input', 'seat', 'set', 'seen'])
const switches = new Set(['wait', 'json', 'all', 'raw', 'traceWire', 'unattended', 'yes', 'watch', 'issues', 'text', 'epochs', 'seats', 'start', 'settings'])
/** Every flag's spelling, and the key the parser stores it under. */
export const FLAG_KEYS: Readonly<Record<string, keyof Arguments>> = { '--brief': 'brief', '--task': 'task', '--set': 'set', '--cwd': 'cwd', '--mode': 'mode', '--commit': 'commit', '--continue': 'continue', '--out': 'out', '--wait': 'wait', '--runtime': 'runtime', '--epochs': 'epochs', '--seats': 'seats', '--home': 'home', '--json': 'json', '--trace-wire': 'traceWire', '--project': 'project', '--folder': 'folder', '--kind': 'kind', '--issues': 'issues', '--text': 'text', '--team': 'team', '--run': 'run', '--all': 'all', '--raw': 'raw', '--until': 'until', '--title': 'title', '--brief-file': 'briefFile', '--input': 'input', '--seat': 'seat', '--unattended': 'unattended', '--yes': 'yes', '--timeout': 'timeout', '--reason': 'reason', '--context-file': 'contextFile', '--watch': 'watch', '--turn': 'turn', '--start': 'start', '--settings': 'settings', '--arguments': 'arguments', '--seen': 'seen' }

/** `--set model=x --set effort=high` as the settings it names. */
function settingsOf(pairs: readonly string[]): Record<string, string> {
  const set: Record<string, string> = {}
  for (const pair of pairs) {
    const at = pair.indexOf('=')
    if (at < 1 || at === pair.length - 1) usage('--set needs OPTION=VALUE')
    const id = pair.slice(0, at)
    if (Object.hasOwn(set, id)) usage(`--set names ${id} twice`)
    set[id] = pair.slice(at + 1)
  }
  return set
}

/** `--arguments '{"path":"README.md"}'` as the object it is. */
function toolArguments(text: string | undefined): Record<string, unknown> {
  if (text === undefined) return {}
  let value: unknown
  try { value = JSON.parse(text) } catch { usage('--arguments is not JSON') }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) usage('--arguments needs one JSON object, such as \'{"path":"README.md"}\'')
  return value as Record<string, unknown>
}

export function parseArgs(argv: readonly string[]): Arguments {
  const result: Record<string, string | boolean | string[]> = {}
  const names: readonly string[] = COMMANDS.map(command => command.name)
  const unknown = (name: string): never => usage(`Unknown command ${name}${name === 'flow show'
    ? '. Did you mean flow preview?' : suggestion(name, HELP_COMMANDS.map(one => one.name))}`)
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (!arg.startsWith('-')) {
      if (!result['command']) {
        if (!names.some(name => name === arg || name.startsWith(`${arg} `))) unknown(arg)
        result['command'] = arg
      } else if (names.some(name => name.startsWith(`${result['command']} `))) {
        const name = `${result['command']} ${arg}`
        if (!names.includes(name)) unknown(name)
        result['command'] = name
      } else if (['open', 'agent show', 'agent set', 'agent sign-in', 'flow preview', 'flow start', 'session show', 'run show', 'run changes', 'run wait', 'run stop', 'library show', 'plugin new', 'plugin check', 'plugin pack', 'plugin dev', 'plugin inspect', 'plugin tools', 'plugin use', 'plugin set', 'plugin install'].includes(String(result['command'])) && !result['target']) result['target'] = arg
      else if (result['command'] === 'plugin use' && !result['tool']) result['tool'] = arg
      else if (result['command'] === 'plugin set' && !result['state']) result['state'] = arg
      else if (String(result['command']).startsWith('card ') && !result['team']) result['team'] = arg
      else if (String(result['command']).startsWith('card ') && !result['card']) result['card'] = arg
      else if (result['command'] === 'card answer' && !result['outcome']) result['outcome'] = arg
      else usage(`Unexpected argument ${arg}`)
      continue
    }
    const equal = arg.indexOf('=')
    const flag = equal < 0 ? arg : arg.slice(0, equal)
    const key = Object.hasOwn(FLAG_KEYS, flag) ? FLAG_KEYS[flag] : undefined
    if (!key) usage(`Unknown flag ${flag}${suggestion(flag, Object.keys(FLAG_KEYS))}`)
    if (!repeated.has(key) && Object.hasOwn(result, key)) usage(`Repeated flag ${arg}`)
    if (switches.has(key)) {
      if (equal >= 0) usage(`${flag} takes no value`)
      result[key] = true
    } else {
      const value = equal < 0 ? argv[++i] : arg.slice(equal + 1)
      if (!value || (equal < 0 && value.startsWith('--'))) usage(`A value is required for ${flag}`)
      if (repeated.has(key)) ((result[key] ??= []) as string[]).push(value)
      else result[key] = value
    }
  }
  const command = COMMANDS.find(command => command.name === result['command'])
  if (!command) {
    const name = String(result['command'] ?? '')
    usage(name ? `Unknown command ${name}${suggestion(name, HELP_COMMANDS.map(one => one.name))}` : 'Choose a command. Run harnessdesk --help to list them.')
  }
  for (const key of Object.keys(result)) {
    if (key !== 'command' && !GLOBAL_FLAG_KEYS.includes(key) && !(command.flags as readonly string[]).includes(key)) usage(`${Object.keys(FLAG_KEYS).find(flag => FLAG_KEYS[flag] === key) ?? key} is not available on ${command.name}`)
  }
  if (['team', 'run', 'project'].filter(key => result[key] !== undefined).length > 1) usage('Choose only one of --team, --run, --project')
  if ((command.flags as readonly string[]).includes('target') && !result['target'] && !OPTIONAL_TARGET.has(command.name)) usage(`${command.name} requires a target`)
  if (result['kind'] !== undefined && result['kind'] !== 'skill' && result['kind'] !== 'mcp') usage('--kind must be skill or mcp')
  if (result['text'] && result['json']) usage('--text cannot be combined with --json')
  if (command.name.startsWith('card ') && (!result['team'] || !result['card'] || !/^\d+$/.test(String(result['card'])) || !Number.isSafeInteger(Number(result['card'])))) usage(`${command.name} requires a team and numeric card id`)
  if (command.name === 'card answer' && !result['outcome']) usage('card answer requires an outcome')
  if ((command.name === 'run stop' || command.name === 'card abandon') && (typeof result['reason'] !== 'string' || !result['reason'].trim())) usage(`${command.name} requires --reason TEXT`)
  if (result['until'] && result['until'] !== 'settled') usage(`--until must be settled (got ${result['until']})`)
  if (result['until'] && !result['run']) usage('--until settled requires --run')
  if (result['timeout'] !== undefined && (typeof result['timeout'] !== 'string' || !result['timeout'].trim() || !Number.isFinite(Number(result['timeout'])) || Number(result['timeout']) < 0 || Number(result['timeout']) * 1000 > 2_147_483_647)) usage('--timeout needs finite non-negative seconds within the timer range')
  const args = result as unknown as Arguments
  if (command.name === 'agent set') {
    if (!args.set) usage('agent set requires --set OPTION=VALUE')
    settingsOf(args.set)
  }
  if (command.name === 'plugin use') {
    if (!args.tool) usage('plugin use requires a tool')
    toolArguments(args.arguments)
  }
  if (command.name === 'plugin set' && args.state !== 'on' && args.state !== 'off') usage('plugin set requires on or off')
  if (command.name === 'run start') {
    if (!args.brief === !args.task) usage('run start requires one of --brief FILE and --task TEXT')
    if (args.mode && !['read', 'write', 'full'].includes(args.mode)) usage('--mode must be read, write or full')
    if (args.commit && args.mode !== 'read') usage('--commit requires --mode read')
    if (args.continue && (args.cwd || args.seat || args.commit)) usage('--continue keeps the original folder, seat and commit')
    if (args.timeout !== undefined && !args.wait) usage('--timeout requires --wait')
    if (args.seat) {
      if (args.seat.length !== 1 || args.seat[0]!.includes(',')) usage('Give exactly one --seat')
      args.briefSeat = parsedSeat(args.seat[0]!)
    }
  }
  return args
}

export function sanitizeHuman(value: string): string { return terminalText(value) }

/** What marks every line of a message but the first, so that no line of it can pass for one the command line wrote. */
const CONTINUATION = '  | '

/**
 * What is printed for a failure.
 *
 * A usage message is the command line's own: a one-line reason followed by
 * the command's usage. Other errors can carry arbitrary text from an agent,
 * the desk or the system. It is cleaned
 * a line at a time and every line after the first is marked, so it keeps its
 * shape (a validation that lists three problems is three lines) and none of it
 * can pass for a line of ours, such as a usage line or an error code.
 */
export function errorText(error: unknown): string {
  if (error instanceof UsageError) return `${error.message}\n${commandUsage(error.command)}`
  // The desk's code is part of the first line, whatever it was made of.
  const code = error instanceof WireCallError ? `${sanitizeHuman(error.code)}: ` : ''
  const [first = '', ...rest] = (error instanceof Error ? error.message : String(error)).split('\n').map(sanitizeHuman)
  const path = error instanceof WireCallError && error.code === 'refused'
    ? (error.data as { openProject?: unknown } | null)?.openProject : undefined
  if (typeof path === 'string') {
    const quoted = sanitizeHuman(path).replaceAll("'", "'\\''")
    return `${code}Open this project first with harnessdesk open '${quoted}'`
  }
  return [`${code}${first}`, ...rest.map(line => `${CONTINUATION}${line}`)].join('\n')
}

/** `errorText` for who asked: an assistant has no command line to be shown, and a run nobody has is looked up. */
function refusalText(error: unknown, io: CommandIo): string {
  const assistant = io.surface === 'mcp'
  if (error instanceof UsageError && assistant) return error.message
  if (!(error instanceof WireCallError) || error.code !== 'runMissing') return errorText(error)
  return `${errorText(error)} ${assistant ? 'runs with all set to true lists every one.' : 'harnessdesk runs --all lists every one.'}`
}

export function errorExit(error: unknown): number {
  if (error instanceof UsageError) return 2
  if (!(error instanceof WireCallError)) return 1
  if (error.code === 'ambiguous') return 2
  if (error.code === 'noDesk') return 3
  if (['incompatible', 'deskTooOld'].includes(error.code)) return 6
  if (['runMissing', 'teamMissing', 'unsafeDirectory', 'unsafeSocket', 'unsafePointer', 'tierNotGranted', 'notOnClientSurface', 'helloFirst', 'badRequest', 'refused', 'alreadyAnswered', 'cardMissing', 'clientDoorOnly', 'assistantWaiting', 'assistantNotAllowed', 'assistantsBusy', 'assistantOwnAgent', 'assistantNoWindow', 'folderNotOpen', 'mcpDailyCap', 'mcpUnattended', 'mcpUnsavedFlow'].includes(error.code)) return 4
  return 1
}

/**
 * Where a command writes, and what it may ask of the person running it.
 *
 * The command line passes `processIo`: standard output and error, and a
 * terminal when there is one. `harnessdesk mcp` runs several commands at once
 * in one process, so each call gets its own: its output is captured, it never
 * asks, it is cancelled through `signal` rather than a process signal, and it
 * says to the desk that it came from an MCP client.
 */
export interface CommandIo {
  /** Standard output in the command line; captured for the call in MCP. */
  readonly out: (text: string) => void
  /** Standard error in the command line; captured for the call in MCP. */
  readonly err: (text: string) => void
  readonly trace?: (text: string) => void
  /** Whether a person can be asked on a terminal. Never in MCP. */
  readonly interactive: boolean
  /** Cancels the command as Ctrl-C would. The command line uses its own SIGINT and SIGTERM instead. */
  readonly signal?: AbortSignal
  /** Stated to the desk on `client/hello`: the person allows an assistant on the desk before it may do anything. */
  readonly surface?: 'mcp'
  /** What this call may ask the person to allow, and how long it can wait for the answer in all. The desk is asked in turns no longer than it takes at once. */
  readonly ask?: AssistantHelloAsk
  /** Called when the desk has put a page up for the person and the call goes on waiting for their answer. What it returns is called when that wait is over. */
  readonly onAsking?: () => () => void
  /** The MCP client's own name and version, stated, never trusted. */
  readonly peer?: { readonly name: string; readonly version: string }
  /** `run wait` only: called as the run is seen, so a long wait can report progress. */
  readonly onProgress?: (state: string, elapsedMs: number) => void
}

/** The command line's own: the process's streams, and its terminal when it has one. */
export const processIo: CommandIo = {
  out: text => { process.stdout.write(text) },
  err: text => { process.stderr.write(text) },
  get interactive() { return Boolean(process.stdin.isTTY) && !process.stdin.readableEnded },
}

/**
 * Ends a command as Ctrl-C or SIGTERM would: from the process's signals, or from the call's own `signal`. One that only
 * prints until it is stopped has nothing left to do once nobody reads it, so that ends it too.
 */
function onInterrupt(io: CommandIo, interrupt: () => void, terminate: () => void, onlyPrints = false): () => void {
  const signal = io.signal
  if (signal) {
    signal.addEventListener('abort', interrupt, { once: true })
    if (signal.aborted) interrupt()
    return () => signal.removeEventListener('abort', interrupt)
  }
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate)
  if (onlyPrints) process.stdout.on('error', interrupt)
  return () => { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate); process.stdout.off('error', interrupt) }
}

const line = (io: CommandIo, parts: readonly unknown[]) => io.out(parts.filter(part => part !== undefined && part !== null).map(part => sanitizeHuman(typeof part === 'string' ? part : JSON.stringify(part))).join('  ') + '\n')
// JSON.stringify escapes C0; explicitly escape DEL/C1 while preserving parsed data.
const encodeJson = (value: unknown) => JSON.stringify(value).replace(/[\x7f-\x9f]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
const jsonLine = (io: CommandIo, value: unknown) => io.out(encodeJson(value) + '\n')
const output = (io: CommandIo, args: Arguments, value: object, human: () => void) => { if (args.json) jsonLine(io, value); else human() }
const shortTeamId = (id: string, teams: readonly Pick<GoalView['goal'], 'id'>[]) => {
  if (!id.startsWith('goal-')) return id
  const suffix = id.slice(5)
  for (let length = 8; length < suffix.length; length++) {
    const prefix = suffix.slice(0, length)
    if (!teams.some(team => team.id !== id && (team.id.startsWith(prefix) || team.id.startsWith(`goal-${prefix}`)))) return prefix
  }
  return id
}
const teamLine = (io: CommandIo, team: GoalView, teams: readonly GoalView[]) =>
  line(io, [shortTeamId(team.goal.id, teams.map(one => one.goal)), team.activity ?? team.goal.state, team.goal.sentence])

async function teamIdOf(client: Client, value: string): Promise<string> {
  const teams = (await client.call('goal/list', {})).map(view => view.goal)
  if (teams.some(team => team.id === value)) return value
  const prefix = value.toLowerCase()
  const ids = teams.filter(team => team.id.toLowerCase().startsWith(prefix)
    || team.id.toLowerCase().replace(/^goal-/, '').startsWith(prefix))
  const matches = ids.length ? ids : teams.filter(team => team.sentence.toLowerCase().startsWith(prefix))
  if (matches.length > 1) throw new WireCallError('ambiguous', `More than one Team matches ${value}. Give a longer prefix or a full Team id.`)
  if (!matches.length) throw new WireCallError('teamMissing', `No Team matches ${value}.`)
  return matches[0]!.id
}

/**
 * A refusal that only means the open desk and this command are from different builds, said as that: both versions and
 * the one step that ends it. An older desk refuses a field it does not know, or lacks a method. Anything else, and
 * two builds whose order cannot be told, keeps the desk's own words.
 */
async function apart(error: unknown, desk: string, io: CommandIo): Promise<unknown> {
  if (!(error instanceof WireCallError)) return error
  const unknownField = error.code === 'badRequest' && error.message.endsWith(': unexpected field')
  if (!unknownField && error.code !== 'deskTooOld' && error.code !== 'incompatible') return error
  const own = await ownVersion()
  const order = own === null ? null : versionOrder(desk, own)
  const both = `HarnessDesk ${desk} is open, and this command is from ${own}.`
  const assistant = io.surface === 'mcp'
  if (order === -1) {
    // Closed, the desk is opened by connect, which opens the app this command is in.
    const step = packagedApp() === null
      ? assistant ? `Ask the person to quit HarnessDesk and open ${own} or later, then call connect again.` : `Quit HarnessDesk and open ${own} or later, then run this again.`
      : assistant ? `Ask the person to quit HarnessDesk, then call connect: it opens ${own}.` : `Quit HarnessDesk, then run harnessdesk connect: it opens ${own}.`
    // A desk that refused the handshake itself keeps its code; the other two refusals only mean that it is older.
    return new WireCallError(error.code === 'incompatible' ? error.code : 'deskTooOld', `${both} ${step}`)
  }
  if (order === 1 && error.code === 'incompatible') {
    return new WireCallError('incompatible', `${both} ${assistant ? 'Ask the person to start a new session with you, which starts the newer command.' : 'Install the command again from HarnessDesk’s menu.'}`)
  }
  return error
}

/** How soon a call says that a page waits for the person: one answered faster was seen by them already. */
const ASKING_SAID_MS = 1_500

/**
 * Connects, and waits for as long as the call can while the person is asked whether to allow this assistant. The desk
 * answers one greeting within `ASSISTANT_WAIT_MAX_MS` and keeps its page up for longer than that, so a call that can
 * wait longer greets again and joins the page. A no ends it at once, and so does anything else the desk says.
 */
async function open(args: Arguments, io: CommandIo, desk?: DeskPointer, subscribe?: HostParams<'client/subscribe'>, onTransport?: (transport: ClientTransport) => void,
  policy: { outliveRestart?: boolean; signal?: AbortSignal } = {}): Promise<Client> {
  if (!io.ask) return await openOnce(args, io, desk, subscribe, onTransport, policy)
  const until = Date.now() + io.ask.waitMs
  let answered: (() => void) | undefined, waitMs = Math.min(io.ask.waitMs, io.onAsking ? ASKING_SAID_MS : ASSISTANT_WAIT_MAX_MS)
  try {
    for (;;) {
      try { return await openOnce(args, { ...io, ask: { ...io.ask, waitMs } }, desk, subscribe, onTransport, policy) } catch (error) {
        const left = until - Date.now()
        if (!(error instanceof WireCallError) || error.code !== 'assistantWaiting' || left <= 0) throw error
        answered ??= io.onAsking?.()
        waitMs = Math.min(left, ASSISTANT_WAIT_MAX_MS)
      }
    }
  } finally { answered?.() }
}

async function openOnce(args: Arguments, io: CommandIo, desk: DeskPointer | undefined, subscribe: HostParams<'client/subscribe'> | undefined, onTransport: ((transport: ClientTransport) => void) | undefined,
  policy: { outliveRestart?: boolean; signal?: AbortSignal }): Promise<Client> {
  // The command line keeps the desk it found for the whole invocation. An MCP
  // call finds it again on every reconnect: a desk restarted under a waiting
  // call has a new socket, and the old pointer would only ever say noDesk.
  const pointer = desk ?? await resolveDesk({ home: args.home })
  const refind = io.surface === 'mcp' && !desk
  // A call an assistant gave up on ends here, before it asks the desk for anything and while the desk works on it.
  let client: Client | undefined, connecting: ClientTransport | undefined
  io.signal?.addEventListener('abort', () => { client?.close(); connecting?.close() }, { once: true })
  const cancelled = () => { if (io.signal?.aborted) throw new WireCallError('interrupted', 'The call was cancelled.') }
  cancelled()
  const connected = await connect({
    rawNotifications: true,
    checkoutWaitSurface: 'cli',
    client: io.peer ?? { name: 'harnessdesk', version: '0.1.0' },
    ...(io.surface ? { surface: io.surface } : {}),
    ...(io.surface && io.ask ? { ask: io.ask } : {}),
    // A wait an MCP client holds outlives a graceful desk restart: it keeps
    // reconnecting, to the desk found again, until its own deadline.
    ...(refind && policy.outliveRestart ? { reconnectOnShutdown: true } : {}),
    subscribe,
    transport: async () => {
      const transport = await localTransport(refind ? await resolveDesk({ home: args.home }) : pointer, { signal: policy.signal })
      onTransport?.(transport)
      connecting = transport
      if (io.signal?.aborted) transport.close()
      if (!args.traceWire) return transport
      const trace = (direction: string, message: unknown) => (io.trace ?? io.err)(encodeJson({ direction, message }) + '\n')
      return {
        ...transport,
        send: message => { trace('send', message); transport.send(message) },
        onMessage: listener => transport.onMessage(message => { trace('receive', message); listener(message) }),
      } satisfies ClientTransport
    },
  }).catch(async (error: unknown) => { throw await apart(error, pointer.hostVersion, io) })
  client = connected
  try { cancelled() } catch (error) { client.close(); throw error }
  return Object.assign(Object.create(connected) as Client, {
    call: ((...request) => connected.call(...request).catch(async (error: unknown) => { throw await apart(error, connected.hello.hostVersion, io) })) as Client['call'],
  })
}

/** How long the app has to be ready within one call: the rest of the call's time is the person's, to answer. */
const OPENING_MS = 30_000

/** Brings the desk to the folder's project. A desk from before this is connected to all the same, and is not sent what it does not know. */
async function showFolder(client: Client, folder: string, io: CommandIo): Promise<HostResult<'client/project/show'>> {
  const { methods, hostVersion } = client.hello
  if (!methods.includes('client/project/show')) return { project: null, note: `HarnessDesk ${hostVersion} is open, and cannot go to a folder by itself.` }
  return await client.call('client/project/show', { folder: io.surface === 'mcp' ? folder : await canonicalProject(folder) })
}

async function connectDesk(args: Arguments, io: CommandIo): Promise<number> {
  // An assistant's server runs in a folder nobody chose, so a relative one would name something else.
  if (args.folder !== undefined && io.surface === 'mcp' && !args.folder.startsWith('/')) usage('A folder is given as a full path')
  const until = Date.now() + (io.ask?.waitMs ?? ASSISTANT_WAIT_MAX_MS)
  const { opened } = await openDesk({ home: args.home, withinMs: OPENING_MS, assistant: io.surface === 'mcp', ...(io.signal ? { signal: io.signal } : {}) })
  const needs = [...(args.start ? ['start'] as const : []), ...(args.settings ? ['settings'] as const : [])]
  const client = await open(args, { ...io, ask: { needs, waitMs: Math.max(0, until - Date.now()) } })
  try {
    const { desk, hostVersion, tiers, runtimes, assistant } = client.hello
    const agents = runtimes.map(runtime => ({ id: runtime.id, name: runtime.name, state: runtime.health.state }))
    const shown = args.folder === undefined ? null : await showFolder(client, args.folder, io)
    output(io, args, { opened, desk, hostVersion, tiers, ...assistant, ...shown, agents }, () => {
      line(io, [opened ? 'Opened' : 'Running', desk.home, hostVersion])
      if (shown?.project) line(io, ['Project', shown.project.name, shown.project.path])
      if (shown?.note) line(io, [shown.note])
      for (const agent of agents) line(io, [agent.name, agent.id, agent.state])
    })
    return 0
  } finally { client.close() }
}

const SIGNED_IN: Readonly<Record<ClientAgent['signedIn'], string>> = { yes: 'signed in', no: 'signed out', notNeeded: 'no sign-in needed', unknown: 'sign-in unknown' }
const agentLine = (io: CommandIo, agent: ClientAgent) => {
  line(io, [agent.name, agent.id, agent.state, SIGNED_IN[agent.signedIn], agent.plan, agent.model, ...agent.usage.map(one => `${one.label} ${Math.round(one.usedPercent)}%`)])
  if (agent.problem) line(io, ['', agent.problem])
}

async function agents(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try {
    const found = await client.call('client/agents', {})
    output(io, args, { agents: found }, () => {
      if (!found.length) line(io, ['No agents.'])
      for (const agent of found) agentLine(io, agent)
    })
    return 0
  } finally { client.close() }
}

function printAgent(args: Arguments, io: CommandIo, agent: ClientAgentDetail): void {
  output(io, args, agent, () => {
    agentLine(io, agent)
    if (agent.folder) line(io, ['', 'read in', agent.folder])
    if (agent.startRefused) line(io, ['', 'a task would not start', agent.startRefused])
    for (const option of agent.options) {
      line(io, [option.id, option.label, String(option.value)])
      for (const choice of option.choices ?? []) line(io, ['', choice.value, choice.label])
    }
  })
}

const agentId = (args: Arguments) => args.target as HostParams<'client/agent'>['runtime']

async function showAgent(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try {
    const cwd = args.cwd === undefined ? undefined : await canonicalProject(args.cwd)
    printAgent(args, io, await client.call('client/agent', { runtime: agentId(args), ...(cwd === undefined ? {} : { cwd }) }))
    return 0
  }
  finally { client.close() }
}

async function setAgent(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try { printAgent(args, io, await client.call('client/agent/set', { runtime: agentId(args), set: settingsOf(args.set!) })); return 0 }
  finally { client.close() }
}

async function signInAgent(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try {
    const result = await client.call('client/agent/signIn', { runtime: agentId(args) })
    output(io, args, result, () => line(io, ['HarnessDesk is opening its sign-in page. Sign in there.']))
    return 0
  } finally { client.close() }
}

async function projects(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try {
    const found = await client.call('client/projects', {})
    output(io, args, { projects: found }, () => {
      if (!found.length) line(io, ['No projects are open.'])
      for (const project of found) line(io, [project.name, project.path])
    })
    return 0
  } finally { client.close() }
}

const pluginLine = (io: CommandIo, plugin: ClientPlugin | ClientPluginDetail) => {
  line(io, [plugin.name, plugin.id, !plugin.enabled ? 'off' : plugin.state === 'active' ? 'on' : plugin.state, plugin.version, typeof plugin.tools === 'number' ? `${plugin.tools} ${plugin.tools === 1 ? 'tool' : 'tools'} to use here` : undefined])
  if (plugin.problem) line(io, ['', plugin.problem])
}

async function plugins(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try {
    const found = await client.call('client/plugins', {})
    output(io, args, { plugins: found }, () => {
      if (!found.length) line(io, ['No plugins.'])
      for (const plugin of found) pluginLine(io, plugin)
    })
    return 0
  } finally { client.close() }
}

function printPlugin(args: Arguments, io: CommandIo, plugin: ClientPluginDetail): void {
  output(io, args, plugin, () => {
    pluginLine(io, plugin)
    for (const tool of plugin.tools) {
      line(io, [tool.name, tool.description])
      line(io, ['', tool.refused ?? `takes ${schemaFields(tool.inputSchema as Readonly<Record<string, unknown>>)}`])
    }
  })
}

async function pluginTools(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try { printPlugin(args, io, await client.call('client/plugin', { plugin: args.target! })); return 0 }
  finally { client.close() }
}

async function pluginUse(args: Arguments, io: CommandIo): Promise<number> {
  const project = args.project ? await canonicalProject(args.project) : undefined
  const client = await open(args, io)
  try {
    const answer = await client.call('client/plugin/use', { plugin: args.target!, tool: args.tool!, arguments: toolArguments(args.arguments), ...(project ? { project } : {}) })
    output(io, args, answer, () => {
      for (const text of answer.text.split('\n')) line(io, [text])
      if (answer.images) line(io, [`${answer.images} ${answer.images === 1 ? 'picture' : 'pictures'} left out`])
      if (answer.truncated) line(io, ['The answer was longer, and is cut here.'])
    })
    return 0
  } finally { client.close() }
}

async function pluginSet(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try { printPlugin(args, io, await client.call('client/plugin/set', { plugin: args.target!, enabled: args.state === 'on' })); return 0 }
  finally { client.close() }
}

async function pluginInstall(args: Arguments, io: CommandIo): Promise<number> {
  const relative = /^\.{1,2}(\/|$)/.test(args.target!)
  // An assistant's server runs in a folder nobody chose, so a relative one would name something else.
  if (relative && io.surface === 'mcp') usage('A folder is given as a full path')
  const client = await open(args, io)
  try {
    const result = await client.call('client/plugin/install', { source: relative ? await canonicalProject(args.target!) : args.target! })
    output(io, args, result, () => line(io, ['HarnessDesk is opening its install page. Read what the plugin asks for there.']))
    return 0
  } finally { client.close() }
}

async function desks(args: Arguments, io: CommandIo): Promise<number> {
  const found: HostResult<'client/hello'>[] = []
  for (const pointer of await findDesks()) {
    const client = await open(args, io, pointer)
    try { found.push(client.hello) } finally { client.close() }
  }
  output(io, args, { desks: found }, () => {
    if (!found.length) line(io, ['No running desks.'])
    for (const hello of found) line(io, [hello.desk.home, hello.hostVersion, new Date(hello.desk.startedAt).toISOString()])
  })
  return 0
}

function relativeSince(since: number | null): string {
  if (since === null) return 'unknown'
  const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000))
  if (seconds < 1) return 'now'
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

async function status(args: Arguments, io: CommandIo): Promise<number> {
  const topics = ['runs', 'cards', 'teams', 'seats', 'waiting'] as const
  const client = await open(args, io, undefined, args.team ? undefined : { topics })
  try {
    const teamId = args.team ? await teamIdOf(client, args.team) : undefined
    if (teamId) await client.call('client/subscribe', { topics, scope: { team: teamId } })
    await client.synced()
    const snapshot = client.snapshot()
    const teams = snapshot.teams
    const runs = snapshot.runs.filter(run => run.state === 'running' || run.state === 'stalled').map(run => ({
      id: run.id, team: run.goal, flow: run.document.flow.name, state: run.state,
      round: run.rounds.at(-1)?.n ?? null, role: run.rounds.at(-1)?.role ?? null, reason: run.reason,
      startedAt: run.startedAt ?? teams.find(team => team.goal.id === run.goal)?.goal.createdAt ?? 0,
    })).sort((a, b) => b.startedAt - a.startedAt)
    const shown = teams.filter(team => teamId ? team.goal.id === teamId : runs.some(run => run.team === team.goal.id))
    const overviews = await Promise.all(shown.map(async team => ({
      team: team.goal.id,
      overview: teamOverviewOf(snapshot, team.goal.id, { report: await client.call('insight/goal', { goal: team.goal.id }), runtimes: client.hello.runtimes, checkoutWaitSurface: 'cli' }),
    })))
    output(io, args, { hello: client.hello, teams, runs, overviews }, () => {
      line(io, [client.hello.desk.home, client.hello.hostVersion])
      for (const runtime of client.hello.runtimes) {
        const health = runtime.health
        line(io, [runtime.name, runtime.id, health.state, ...(health.state === 'unavailable' ? [health.reason, health.message, health.remediation] : [])])
        for (const model of runtime.models ?? []) line(io, ['  ' + model.id, model.reasoningLevels.map(level => level.id).join(', ') || null])
      }
      for (const { team, overview } of overviews) {
        teamLine(io, teams.find(one => one.goal.id === team)!, teams)
        const run = overview.run
        if (run) line(io, [run.run, run.state === 'running' && run.needsYou ? 'needs-you' : run.state, `round ${run.round ?? 'unknown'}`, `role ${run.role ?? 'unknown'}`,
          run.reviewRounds ? `reviews ${run.reviewRounds.used} of ${run.reviewRounds.of}` : 'reviews unknown',
          `cost ${[run.total.money === null ? null : `$${run.total.money.toFixed(2)}`, run.total.turns === null ? null : `${run.total.turns} turns`].filter(value => value !== null).join(', ') || 'unknown'}`,
        ])
        for (const need of overview.needsYou) line(io, ['needs-you', need.kind, need.seat, need.card === null ? null : `#${need.card}`, need.summary])
        for (const need of snapshot.waiting ?? []) if (need.kind === 'run' && need.team === team) {
          line(io, ['needs-you', need.run, need.summary])
        }
        for (const seat of overview.seats) line(io, [seat.name, seat.role, seat.card ? `#${seat.card.id} ${seat.card.title}` : null, seat.state, seat.doing, `since ${relativeSince(seat.since)}`])
      }
    })
    return 0
  } finally { client.close() }
}

async function teams(args: Arguments, io: CommandIo): Promise<number> {
  const project = args.project ? await canonicalProject(args.project) : undefined
  const client = await open(args, io)
  try {
    // goal/list's root filter is lexical; apply the host's canonical path identity here.
    const found = await client.call('goal/list', {})
    const selected: GoalView[] = []
    for (const team of found) if (!project || await canonicalProject(team.goal.root) === project) selected.push(team)
    output(io, args, { teams: selected }, () => {
      if (!selected.length) line(io, ['No Teams.'])
      for (const team of selected) teamLine(io, team, found)
    })
    return 0
  } finally { client.close() }
}

async function runs(args: Arguments, io: CommandIo): Promise<number> {
  const project = args.project ? await canonicalProject(args.project) : undefined
  const client = await open(args, io)
  try {
    const team = args.team ? await teamIdOf(client, args.team) : undefined
    const [flows, briefs, roster] = await Promise.all([
      client.call('flow/executions', { team, project, active: !args.all }),
      !team ? client.call('brief/list', { project, active: !args.all }) : [],
      args.json ? [] : client.call('goal/list', {}),
    ])
    const found = [...flows, ...briefs].sort((a, b) => b.startedAt - a.startedAt)
    output(io, args, { runs: found }, () => {
      if (!found.length) line(io, [args.all ? 'No runs.' : 'No runs in flight. --all shows finished ones.'])
      for (const run of found) line(io, [run.id, run.team ? shortTeamId(run.team, roster.map(view => view.goal)) : null, run.state, run.flow, run.round, run.reason])
    })
    return 0
  } finally { client.close() }
}

function eventLine(io: CommandIo, event: ClientEvent): void {
  switch (event.type) {
    case 'hello': line(io, ['hello', event.desk.home, event.hostVersion]); break
    case 'run.changed': line(io, [event.type, event.run, event.state, event.round, event.reason]); break
    case 'card.changed': line(io, [event.type, event.team, event.card, event.state, event.title, event.outcome]); break
    case 'seat.changed': line(io, [event.type, event.team, event.seat, event.role, event.card, event.state, event.doing ? doingSentence(event.doing) : undefined]); break
    case 'review.changed': line(io, [event.type, event.team, event.run, event.round, event.cards, event.state, event.reason, event.pr]); break
    case 'team.changed': line(io, [event.type, event.team, event.activity, event.sentence]); break
    case 'waiting': case 'waiting.cleared': line(io, [event.type, event.id, event.summary]); break
    case 'notice': line(io, [event.type, event.team, event.text]); break
    case 'gap': case 'end': line(io, [event.type, event.reason]); break
  }
}

async function watch(args: Arguments, io: CommandIo): Promise<number> {
  const topics: ClientTopic[] = ['runs', 'cards', 'teams', 'waiting', 'notices', 'seats', 'reviews']
  let client: Client | undefined, signalCode = 0, reachedUntil = false
  let pendingTransport: ClientTransport | undefined
  const cancel = () => { if (client) client.close(); else pendingTransport?.close() }
  const interrupt = () => { signalCode ||= 130; cancel() }
  const terminate = () => { signalCode ||= 143; cancel() }
  const release = onInterrupt(io, interrupt, terminate, true)
  let ending: Extract<ClientEvent, { type: 'end' }> | undefined, failure: unknown, rawFailure: unknown
  let raw: Promise<void> | undefined
  const write = (event: ClientEvent) => { if (args.json || args.raw) jsonLine(io, event); else eventLine(io, event) }
  try {
    const project = args.project ? await canonicalProject(args.project) : undefined
    const scope = args.team ? { team: args.team } : args.run ? { run: args.run } : project ? { project } : undefined
    client = await open(args, io, undefined, args.team ? undefined : { topics, scope }, transport => {
      pendingTransport = transport
      if (signalCode) transport.close()
    })
    if (signalCode) client.close()
    if (args.team && !signalCode) {
      const team = await teamIdOf(client, args.team)
      await client.call('client/subscribe', { topics, scope: { team } })
      await client.synced()
    }
    try {
      for await (const event of client.events()) {
        if (event.type === 'end') { ending = event; continue }
        if (!args.raw || event.type === 'hello') write(event)
        if (event.type === 'hello') {
          const current = client
          raw = (async () => { for await (const notification of current.notifications()) if (args.raw) jsonLine(io, notification) })().catch(error => { rawFailure = error })
        }
        if (args.until && event.type === 'run.changed' && event.run === args.run && ['settled', 'stopped', 'stalled'].includes(event.state)) {
          reachedUntil = true
          client.close()
        }
      }
    } catch (error) { failure = error }
    // Consume both independent queues in every mode; raw output drains before end.
    await raw
    if (ending) write(reachedUntil && !signalCode ? { ...ending, reason: 'until' } : ending)
    if (failure || rawFailure) throw failure ?? rawFailure
    return signalCode
  } catch (error) {
    if (!signalCode) throw error
    // Before a completed handshake there is no hello to claim, only an interruption.
    if (!ending) write({ v: 1, type: 'end', at: new Date().toISOString(), reason: 'interrupted' })
    return signalCode
  } finally {
    client?.close()
    release()
  }
}

/** Runs one command line, writing through `io`, and says how it ended. A failure is printed on `io.err`. */
export async function runCommand(argv: readonly string[], io: CommandIo): Promise<number> {
  const entry = HELP_COMMANDS.find(one => one.name.split(' ').every((word, i) => argv[i] === word)
    && (argv.length === one.name.split(' ').length || argv[one.name.split(' ').length]?.startsWith('-')))
  let command = entry?.name
  try {
    if (argv.length === 1 && argv[0] === '--help') return help(io)
    if (entry && argv.length === entry.name.split(' ').length + 1 && argv.at(-1) === '--help') return help(io, entry.name)
    const group = !entry && HELP_COMMANDS.some(one => one.name.startsWith(`${argv[0]} `)) ? argv[0] : undefined
    if (group && argv.length === 2 && argv[1] === '--help') return help(io, group)
    if (group && argv.length === 1) {
      // Nothing was asked for, so this is a usage error, with the choices in place of the general usage line.
      io.err(`Usage: Choose one of the ${group} commands${suggestion(group, HELP_COMMANDS.map(one => one.name))}\n${commandList(group)}`)
      return 2
    }
    const args = parseArgs(argv)
    command = args.command
    // An MCP server's standard input is its client's channel, not a file.
    if (io.surface === 'mcp' && (args.brief !== undefined || args.briefFile !== undefined || args.contextFile !== undefined)) usage('An assistant gives the text itself, not a file.')
    return await COMMANDS.find(command => command.name === args.command)!.execute(args, io)
  } catch (error) {
    if (error instanceof UsageError) error.command = command
    io.err(refusalText(error, io) + '\n')
    return errorExit(error)
  }
}

export async function main(argv: readonly string[]): Promise<number> {
  return runCommand(argv, processIo)
}

async function projectOf(args: Arguments): Promise<string> {
  if (args.project) return canonicalProject(args.project)
  try {
    return await repositoryRoot()
  } catch { return usage('Outside a repository, give --project PATH') }
}

const pluginFolder = (args: Arguments): string => args.target ?? '.'

/** What a plugin-author command could not do, as a failure the command line prints and exits 1 on. */
const pluginFailure = (error: unknown): never => {
  if (error instanceof PluginAuthorError) throw new Error(error.message)
  throw error
}

async function pluginNew(args: Arguments, io: CommandIo): Promise<number> {
  const made = await scaffoldPlugin(args.target!, '.').catch(pluginFailure)
  output(io, args, made, () => {
    line(io, [`Wrote ${made.directory}`])
    for (const file of made.files) line(io, [`  ${file}`])
    line(io, [`Next: cd ${made.id} && harnessdesk plugin check`])
  })
  return 0
}

async function pluginCheck(args: Arguments, io: CommandIo): Promise<number> {
  const result = await checkPlugin(pluginFolder(args)).catch(pluginFailure)
  const ok = result.problems.length === 0
  output(io, args, { directory: result.directory, id: result.id, ok, problems: result.problems }, () => {
    if (ok) line(io, [`${result.id}: nothing to change`])
    else for (const problem of result.problems) line(io, [problem])
  })
  return ok ? 0 : 1
}

async function pluginPack(args: Arguments, io: CommandIo): Promise<number> {
  const packed = await packPlugin(pluginFolder(args), args.out).catch(pluginFailure)
  output(io, args, packed, () => line(io, [packed.file, `${packed.bytes} bytes`, `manifest ${packed.manifestDigest.slice(0, 12)}`]))
  return 0
}

async function pluginInspect(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try {
    if (args.target === undefined) {
      const offer = await client.call('plugin/api', {})
      output(io, args, offer, () => {
        line(io, ['Plugin API', offer.apiVersion])
        line(io, ['Services', offer.services.join(', ')])
        if (offer.proposals.length === 0) line(io, ['Proposals', 'none'])
        else {
          line(io, ['Proposals'])
          for (const proposal of offer.proposals) line(io, [`  ${proposal.name}`, proposal.allowed ? 'runs here' : 'off here', proposal.description])
          if (offer.proposals.some(proposal => !proposal.allowed)) line(io, ['A plugin that names one runs once Allow proposed APIs is on in Customize › Plugins, under Developer.'])
        }
      })
      return 0
    }
    const plugin = await client.call('plugin/describe', { pluginId: args.target })
    if (!plugin) {
      io.err(sanitizeHuman(`No plugin called ${args.target} on this desk.`) + '\n')
      return 1
    }
    output(io, args, plugin, () => {
      line(io, [plugin.name, plugin.id, plugin.version ?? undefined])
      if (plugin.description) line(io, ['Description', plugin.description])
      line(io, ['Source', pluginSourceText(plugin.source)])
      line(io, ['State', pluginStateText(plugin.enabled, plugin.state)])
      line(io, ['May'])
      for (const grant of plugin.grants) line(io, [`  ${grant}`])
      sectionLines(io, 'Tools', plugin.tools, tool => [
        [`  ${tool.namespace}.${tool.name}`, tool.requiresApproval ? 'asks first' : undefined, tool.description],
        ['    input', schemaFields(tool.inputSchema)],
      ])
      sectionLines(io, 'Job kinds', plugin.jobs, job => [
        [`  ${job.name}`, job.title, job.description ?? undefined],
        ['    input', schemaFields(job.inputSchema)],
      ])
      sectionLines(io, 'Steps it asks about', plugin.actions, action => [
        [`  ${action.id}`, action.sentence, action.undoable ? 'can be undone' : 'final', action.audience],
      ])
      line(io, ['Settings', plugin.settingsSchema ? schemaFields(plugin.settingsSchema) : 'none'])
      line(io, ['Whole schemas: --json'])
    })
    return 0
  } finally { client.close() }
}

/** A titled list, or the title and "none". */
function sectionLines<T>(io: CommandIo, title: string, items: readonly T[], lines: (item: T) => readonly (readonly unknown[])[]) {
  line(io, [title, items.length ? undefined : 'none'])
  for (const item of items) for (const parts of lines(item)) line(io, parts)
}

function pluginSourceText(source: NonNullable<HostResult<'plugin/describe'>>['source']): string {
  if (source.kind === 'builtin') return 'built in'
  if (source.kind === 'local') return source.path
  // The address it can be installed from again, and the commit that runs.
  if (source.kind === 'git') return `${gitSpecifier({ url: source.url, ref: source.ref, ...(source.directory ? { directory: source.directory } : {}) })} at ${source.commit.slice(0, 12)}`
  return source.version ? `${source.specifier} ${source.version}` : source.specifier
}

function pluginStateText(enabled: boolean, state: NonNullable<HostResult<'plugin/describe'>>['state']): string {
  if (!enabled) return 'off'
  switch (state.type) {
    case 'unavailable': return `unavailable: ${state.reason}`
    case 'active': return 'running'
    case 'loading': return 'starting'
    case 'pending': return `waiting for ${state.waitingFor.join(', ')}`
    case 'failed': return `failed: ${state.message}`
    case 'unloading': return 'stopping'
    case 'disposed': return 'stopped'
  }
}

/** A schema's top-level fields as `name: type`, with `?` on one that may be left out. */
function schemaFields(schema: Readonly<Record<string, unknown>>): string {
  const properties = schema['properties']
  if (!properties || typeof properties !== 'object') return typeof schema['type'] === 'string' ? schema['type'] : 'any'
  const required = new Set(Array.isArray(schema['required']) ? schema['required'].filter((name): name is string => typeof name === 'string') : [])
  const fields = Object.entries(properties as Record<string, unknown>).map(([name, field]) => {
    const type = field && typeof field === 'object' && 'type' in field ? (field as { type: unknown }).type : undefined
    const kind = typeof type === 'string' ? type : Array.isArray(type) ? type.join('|') : 'any'
    return `${name}${required.has(name) ? '' : '?'}: ${kind}`
  })
  return fields.length ? fields.join(', ') : 'nothing'
}

async function pluginDev(args: Arguments, io: CommandIo): Promise<number> {
  const controller = new AbortController()
  let code = 0
  const release = onInterrupt(io, () => { code ||= 130; controller.abort() }, () => { code ||= 143; controller.abort() })
  try {
    await devPlugin(pluginFolder(args), {
      signal: controller.signal,
      report: (text, type) => {
        if (args.json) jsonLine(io, { v: 1, type, at: new Date().toISOString(), line: text })
        else line(io, [type === 'clean' || type === 'reloaded' ? `✓ ${text}` : text])
      },
      link: { reload: (folder, fingerprint) => reloadOnDesk(args, io, folder, fingerprint) },
    }).catch(pluginFailure)
    return code
  } finally { release() }
}

const RELOAD_STATES = {
  reloaded: 'reloaded', review: 'waiting', refused: 'refused', notInstalled: 'not-installed', failed: 'failed', moved: 'moved',
} as const satisfies Record<HostResult<'plugin/reload'>['outcome'], DevReload['state']>

/**
 * One save, handed to the desk. A desk is found again for each, so one
 * started or restarted while `plugin dev` runs is reached on the next save.
 */
async function reloadOnDesk(args: Arguments, io: CommandIo, folder: string, fingerprint: string): Promise<DevReload> {
  let client: Client
  try {
    client = await open(args, io)
  } catch (error) {
    if (error instanceof WireCallError && error.code === 'noDesk') return { state: 'no-desk', line: 'No desk is running, so it is only checked.' }
    throw error
  }
  try {
    const result = await client.call('plugin/reload', { folder, fingerprint })
    return { state: RELOAD_STATES[result.outcome], line: result.message }
  } catch (error) {
    if (error instanceof WireCallError && ['tierNotGranted', 'notOnClientSurface', 'refused'].includes(error.code)) {
      return { state: 'refused', line: `The desk refused: ${error.message}` }
    }
    throw error
  } finally { client.close() }
}

async function openProject(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try {
    const project = await client.call('workspace/open', { path: await canonicalProject(args.target!) })
    output(io, args, project, () => line(io, [project.path, project.name]))
    return 0
  } finally { client.close() }
}

async function flows(args: Arguments, io: CommandIo): Promise<number> {
  const root = await projectOf(args)
  const client = await open(args, io)
  try {
    const entries = await client.call('flow/catalog', { root })
    const flows = entries.map(entry => ({ ...entry,
      inputs: entry.inputs ?? entry.policy?.inputs ?? [], roles: entry.roles ?? entry.policy?.roles ?? [],
    }))
    output(io, args, { flows }, () => {
      for (const flow of flows) {
        line(io, [flow.id, flow.origin, flow.summary ?? flow.name, flow.problem])
        line(io, ['  Inputs', flow.inputs.map(input => input.id).join(', ') || '(none)'])
        line(io, ['  Roles', flow.roles.map(role => `${role.id} (${role.kind})`).join(', ') || '(none)'])
      }
    })
    return 0
  } finally { client.close() }
}

async function libraryProjectOf(args: Arguments): Promise<string | undefined> {
  if (args.project !== undefined) return canonicalProject(args.project)
  try { return await repositoryRoot() }
  catch { return undefined }
}

function libraryReachSummary(entry: LibraryEntry, runtimes: Library['runtimes']): string {
  const reached = entry.reach.filter(one => one.state === 'reaches').length
  const summary = reached === 0 ? 'in none' : `in ${reached} of ${runtimes.length}`
  const digests = new Set(entry.copies.filter(copy => copy.digest !== null).map(copy => copy.digest))
  const differs = Math.max(0, digests.size - 1)
  return differs ? `${summary} · ${differs} differs` : summary
}

async function libraryList(args: Arguments, io: CommandIo): Promise<number> {
  const cwd = await libraryProjectOf(args)
  const client = await open(args, io)
  try {
    const library = await client.call('library/read', cwd === undefined ? {} : { cwd })
    const entries = library.entries.filter(entry =>
      (args.kind === undefined || entry.kind === args.kind) &&
      (!args.issues || entryHasProblem(entry)),
    )
    output(io, args, { home: library.home, runtimes: library.runtimes, entries }, () => {
      if (cwd === undefined) line(io, ['User scope only', 'this folder is outside a Git repository'])
      for (const entry of entries) {
        line(io, [entry.kind, entry.name, libraryReachSummary(entry, library.runtimes), entryHasProblem(entry) ? 'issue' : undefined])
      }
    })
    return 0
  } finally { client.close() }
}

async function firstLibraryDefinition(client: Client, entry: LibraryEntry, cwd: string | undefined) {
  for (const copy of entry.copies) {
    const definition = await client.call('library/definition', {
      kind: entry.kind,
      name: entry.name,
      path: copy.path,
      ...(cwd === undefined ? {} : { cwd }),
    })
    if (definition) return definition
  }
  return null
}

async function libraryShow(args: Arguments, io: CommandIo): Promise<number> {
  const cwd = await libraryProjectOf(args)
  const client = await open(args, io)
  try {
    const library = await client.call('library/read', cwd === undefined ? {} : { cwd })
    const matches = library.entries.filter(entry => entry.name === args.target && (args.kind === undefined || entry.kind === args.kind))
    if (matches.length === 0) {
      io.err(sanitizeHuman(`No skill or server called ${args.target} here.`) + '\n')
      return 1
    }
    if (matches.length > 1) usage(`${args.target} is both a skill and an MCP server; pass --kind skill or --kind mcp`)
    const entry = matches[0]!
    const definition = await firstLibraryDefinition(client, entry, cwd)
    if (args.text) {
      if (!definition) {
        io.err(sanitizeHuman(`No readable definition for ${args.target} here.`) + '\n')
        return 1
      }
      if (definition.truncated) {
        io.err(sanitizeHuman(`Definition for ${args.target} is truncated; --text requires a complete definition.`) + '\n')
        return 1
      }
      io.out(definition.text.split('\n').map(sanitizeHuman).join('\n'))
      return 0
    }

    const libraryUsage = entry.kind === 'skill' ? await client.call('library/usage', {}) : null
    const skillUsage = libraryUsage?.skills[entry.name] ?? null
    const runtimeNames = new Map(client.hello.runtimes.map(runtime => [runtime.id, runtime.name]))
    const agentName = (id: string) => runtimeNames.get(id as typeof client.hello.runtimes[number]['id']) ?? 'Unknown agent'
    output(io, args, { home: library.home, runtimes: library.runtimes, entry, usage: skillUsage, definition }, () => {
      if (cwd === undefined) line(io, ['User scope only', 'this folder is outside a Git repository'])
      line(io, [entry.kind, entry.name])
      line(io, ['Description', entry.description || 'none'])
      line(io, ['Copies'])
      for (const copy of entry.copies) {
        const readers = copy.readBy.map(agentName)
        line(io, [
          shortPath(copy.path, library.home), copy.scope, copy.digest ?? 'no digest',
          'read by', readers.length ? readers.join(', ') : 'none',
          copy.hollow ? 'hollow' : undefined,
          copy.readOnly ? 'read-only' : undefined,
        ])
      }
      line(io, ['Agents'])
      for (const reach of entry.reach) {
        line(io, [agentName(reach.runtime), reach.state, reach.basis === 'reported' ? 'asked' : 'on disk', reach.note])
      }
      if (entry.kind === 'skill') {
        const last = skillUsage?.lastAt ? new Date(skillUsage.lastAt).toISOString() : skillUsage?.activations ? 'unknown' : 'never'
        line(io, ['Usage', `${skillUsage?.sessions ?? 0} stored conversations`, `${skillUsage?.activations ?? 0} activations`, `last ${last}`])
        line(io, ['counted in conversations this desk stored'])
      } else {
        line(io, ['Usage', 'not tracked for MCP servers'])
      }
      if (definition) {
        line(io, ['Files', shortPath(definition.path, library.home)])
        for (const file of definition.files) line(io, [file.path, `${file.bytes} bytes`])
        if (definition.moreFiles) line(io, [`${definition.moreFiles} more files`])
        if (definition.truncated) line(io, ['Definition text is truncated'])
      } else {
        line(io, ['Definition', 'no readable copy'])
      }
    })
    return 0
  } finally { client.close() }
}

async function stdinText(): Promise<string> {
  process.stdin.setEncoding('utf8')
  let text = ''
  for await (const chunk of process.stdin) text += chunk.toString()
  return text
}

async function flowRequest(args: Arguments, client: Client, io: CommandIo) {
  const root = await projectOf(args), target = args.target!
  // Paths belong to the caller. The desk only receives text, or a catalogue
  // id it resolves under its own catalogue rules; it never opens this path.
  // An assistant's call runs with the person's own reach and is held to their
  // open projects by the desk, so it names no file here at all.
  const mine = io.surface !== 'mcp'
  const path = target.includes('/') || /\.ya?ml$/i.test(target)
  if (path && !mine) usage('Give the id of a saved flow, as flows lists it. An assistant cannot start one from a file.')
  const source = path ? await readTextFile(target) : await client.call('flow/source', { root, id: target })
  const vars: Record<string, string> = Object.create(null)
  for (const entry of args.input ?? []) {
    const split = entry.indexOf('=')
    if (split <= 0) usage('--input needs name=value or name=@path')
    const name = entry.slice(0, split), value = entry.slice(split + 1)
    if (Object.hasOwn(vars, name)) usage(`Repeated input ${name}`)
    vars[name] = mine && value.startsWith('@') ? await readTextFile(value.slice(1)) : value
  }
  if (args.briefFile !== undefined) {
    if (Object.hasOwn(vars, 'brief')) usage('Choose --brief-file or --input brief, once')
    vars['brief'] = args.briefFile === '-' ? await stdinText() : await readTextFile(args.briefFile)
  }
  if (args.title !== undefined) {
    if (Object.hasOwn(vars, 'title')) usage('Choose --title or --input title, once')
    vars['title'] = args.title
  }
  const seats: Record<string, readonly FlowSeat[]> = Object.create(null)
  for (const entry of args.seat ?? []) {
    const split = entry.indexOf('=')
    if (split <= 0) usage('--seat needs role=runtime[=model][/effort][+thinking]')
    const role = entry.slice(0, split)
    if (Object.hasOwn(seats, role)) usage(`Repeated seat role ${role}; give its seats as a comma-separated list`)
    seats[role] = entry.slice(split + 1).split(',').map(parsedSeat)
  }
  const options = { ...(args.seat ? { seats } : {}), attended: !args.unattended }
  let preview = await client.call('flow/preview', { root, source, vars, ...options })
  const declared = preview.compiled.document.flow.inputs.map(input => input.id)
  const undeclared = Object.keys(vars).filter(name => !declared.includes(name) && !(name === 'title' && args.title !== undefined))
  if (undeclared.length) usage(`The flow has no input ${undeclared.join(', ')}; it declares: ${declared.join(', ') || '(none)'}`)
  // Only the host parses the Flow. When title names the Team alone, redeem a
  // preview taken of exactly those declared inputs, without a second parser.
  if (args.title !== undefined && !declared.includes('title')) {
    delete vars['title']
    preview = await client.call('flow/preview', { root, source, vars, ...options })
  }
  return { root, source, vars, ...options, preview }
}

export function printPreview(preview: FlowPreview, stream: { write(text: string): unknown } = process.stdout): void {
  const write = (parts: readonly unknown[]) => stream.write(parts.filter(part => part !== undefined && part !== null).map(part => sanitizeHuman(String(part))).join('  ') + '\n')
  write([preview.compiled.document.flow.name, preview.attended === false ? 'unattended' : 'attended', 'preview spends nothing'])
  const roleName = (role: string, index = 0) => preview.compiled.bindings.find(binding => binding.role === role && binding.index === index)?.agent.name ?? role
  for (const [role, seats] of Object.entries(preview.overrides ?? {})) {
    write([roleName(role), 'override', seats.run.map(seatSpec).join(', '), ...(seats.file.length ? ['file:', seats.file.map(seatSpec).join(', ')] : [])])
  }
  for (const seat of preview.seats) {
    const candidate = seat.plan.winner === null ? null : seat.plan.candidates[seat.plan.winner]
    write([`${roleName(seat.role, seat.index)}[${seat.index + 1}]`, candidate?.label ?? seat.agent ?? 'unavailable', seat.plan.ceiling?.hold ?? 'unavailable', seat.plan.blocked])
    const attachments = seat.attachments
    if (attachments && attachments.declarations.length > 0) {
      const summary = (kind: 'skill' | 'mcp', mode: 'runtime-defaults' | 'allowlist'): string => {
        if (mode === 'runtime-defaults') return 'runtime defaults'
        const declarations = attachments.declarations.filter(one => one.kind === kind)
        const loads = declarations.filter(one => one.problem === null).length
        const review = declarations.filter(one => sanitizeHuman(one.problem ?? '').startsWith('Review ')).length
        const other = declarations.length - loads - review
        return [`${loads} load`, ...(review ? [`${review} needs review`] : []), ...(other ? [`${other} will not load`] : [])].join(' · ')
      }
      write([`${roleName(seat.role, seat.index)}[${seat.index + 1}]`, `skills ${summary('skill', attachments.skillsMode)}`, `servers ${summary('mcp', attachments.mcpMode)}`])
      for (const declaration of attachments.declarations) {
        if (declaration.problem !== null) write(['', declaration.kind === 'mcp' ? 'server' : 'skill', declaration.name, declaration.problem])
      }
    }
  }
  for (const check of preview.commands) write(['check', check.role, check.run, `cwd ${check.cwd}`, `timeout ${check.timeout}s`])
  // An identical problem or warning on every card of a role is said once, with how many cards it covers.
  const counts = new Map<string, number>()
  const spoken = (text: string) => text.replace(/\s*\r?\n\s*/g, ' ')
  const key = (problem: { level: string; text: string }) => `${problem.level === 'warning' ? 'warning' : 'problem'}\n${spoken(problem.text)}`
  for (const problem of preview.problems) counts.set(key(problem), (counts.get(key(problem)) ?? 0) + 1)
  for (const problem of preview.problems) {
    const count = counts.get(key(problem))
    if (count === undefined) continue
    const text = spoken(problem.text)
    const level = problem.level === 'warning' ? 'warning' : 'problem'
    write([level, count === 1 ? problem.at : problem.at.replace(/(\.seat)?\[\d+\]$/, ''), count === 1 ? text : `${text} (${count} occurrences)`])
    counts.delete(key(problem))
  }
}

async function previewFlow(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try {
    const { preview } = await flowRequest(args, client, io)
    output(io, args, preview, () => printPreview(preview, { write: io.out }))
    return preview.problems.some(problem => problem.level === 'error') || !preview.token ? 4 : 0
  } finally { client.close() }
}

async function startFlow(args: Arguments, io: CommandIo): Promise<number> {
  requireConfirmation(args, io)
  const signal = io.signal
  if (signal?.aborted) return 130
  let pendingTransport: ClientTransport | undefined
  let client: Client | undefined
  const cancel = () => { client?.close(); pendingTransport?.close() }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    client = await open(args, io, undefined, undefined, transport => {
      pendingTransport = transport
      if (signal?.aborted) transport.close()
    })
    if (signal?.aborted) return 130
    const { preview, ...request } = await flowRequest(args, client, io)
    // --yes acknowledges this preview; a pipe never implies approval to
    // spend. JSON keeps stdout to the start result, even during confirmation.
    printPreview(preview, { write: args.json ? io.err : io.out })
    if (preview.problems.some(problem => problem.level === 'error') || !preview.token) return 4
    if (!await confirmAction(args, io, 'Start this Flow? [y/N] ')) return 4
    if (signal?.aborted) return 130
    const run = await client.call('flow/start-goal', { ...request, token: preview.token, sentence: args.title ?? preview.compiled.document.flow.name })
    output(io, args, { run: run.id, team: run.goal }, () => line(io, [run.id, run.goal]))
    return 0
  } catch (error) {
    if (signal?.aborted) return 130
    throw error
  } finally {
    signal?.removeEventListener('abort', cancel)
    cancel()
  }
}

const LOADOUT_PARTS = ['skills', 'mcp', 'memory', 'agents'] as const

function loadoutSummary(latest: ConversationLoadout, name: typeof LOADOUT_PARTS[number]): string {
  const part = latest[name]
  if (!part.reported) return `not reported — ${part.reason}`
  const sizes = part.items.flatMap(item => item.tokens === null ? [] : [item.tokens])
  const size = sizes.length ? `${latest.approximate ? '~' : ''}${loadoutTokens(sizes.reduce((sum, one) => sum + one, 0))} tokens${sizes.length < part.items.length || part.more > 0 ? ' reported' : ''}` : null
  return `${part.items.length + part.more} reported${size ? ` · ${size}` : ''}`
}
const loadoutTokens = (value: number): string => value >= 1000 ? `${(value / 1000).toFixed(1).replace(/\.0$/, '')}K` : String(value)

export function printLoadout(records: ConversationLoadouts, name: string, args: { all?: boolean; epochs?: boolean }, seat: { role: string | null; run: string | null } | null = null, stream: { write(text: string): unknown } = process.stdout): void {
  const write = (parts: readonly (string | null | undefined)[]) => stream.write(parts.filter(part => part !== undefined && part !== null).map(part => sanitizeHuman(part!)).join('  ') + '\n')
  const latest = records.epochs.at(-1)
  write([name, records.session, records.seat ? `Seat ${records.seat}` : null, seat?.role ? `role ${seat.role}` : null, seat?.run ? `run ${seat.run}` : null])
  if (!latest) { write(['not recorded']); return }
  write([`epoch ${latest.epoch}`, new Date(latest.observedAt).toISOString()])
  for (const name of LOADOUT_PARTS) {
    const part = latest[name]
    write([name, loadoutSummary(latest, name)])
    if (!part.reported) continue
    const shown = args.all ? part.items : part.items.slice(0, 20)
    for (const item of shown) write([`  ${item.name}`, item.origin, item.digest?.slice(0, 8) ?? 'no digest',
      item.tokens === null ? null : `${latest.approximate ? '~' : ''}${loadoutTokens(item.tokens)} tokens`, item.pathLabel,
      item.count === null ? null : `${item.count} tools`])
    const more = part.items.length - shown.length + part.more
    if (more) write([`  and ${more} more`])
  }
  if (args.epochs) {
    let previous: ConversationLoadout | undefined
    for (const epoch of records.epochs) {
      const changed = previous ? LOADOUT_PARTS.filter(part => JSON.stringify(previous![part]) !== JSON.stringify(epoch[part])).join(', ') || 'unchanged' : 'initial'
      write([`epoch ${epoch.epoch}`, new Date(epoch.observedAt).toISOString(), changed])
      previous = epoch
    }
  }
}

async function showSession(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try {
    const records = await client.call('session/loadout', { session: args.target!, ...(args.runtime ? { runtime: args.runtime as HostParams<'session/loadout'>['runtime'] } : {}) })
    if (args.json) { jsonLine(io, records); return 0 }
    let seat: { role: string | null; run: string | null } | null = null
    if (records.seat) {
      const recorded = await client.call('evidence/seat', { runtime: records.runtime, sessionId: records.session })
      if (recorded?.id === records.seat) {
        seat = { role: recorded.role, run: null }
        if (recorded.board) {
          for (const summary of await client.call('flow/executions', { team: recorded.board, active: false })) {
            const run = await client.call('flow/execution', { run: summary.id })
            if (run.operations.some(operation => operation.kind === 'seat' && operation.seat === records.seat)) { seat.run = run.id; break }
          }
        }
      }
    }
    printLoadout(records, client.hello.runtimes.find(runtime => runtime.id === records.runtime)?.name ?? 'Unknown agent', args, seat, { write: io.out })
    return 0
  } finally { client.close() }
}

function parsedSeat(spec: string): FlowSeat {
  const seat = parseSeat(spec)
  if (typeof seat === 'string') usage(seat)
  return seat
}

/** How long past a wait's own time limit the desk has to say how it stands. */
const DESK_ANSWER_MS = 2_000
const briefExit = { finished: 0, asked: 5, blocked: 5, stopped: 7, failed: 7, timedOut: 8 } as const

function briefUsage(usage: SessionUsage): string {
  const count = (tokens: number) => tokens < 1000 ? String(tokens) : `${Math.round(tokens / 1000)}k`
  const { total, contextUsed, contextWindow } = usage
  return [`${count(total.totalTokens)} tokens`, `${total.outputExact === false ? '≥' : ''}${count(total.outputTokens)} out`,
    ...(contextUsed != null && contextWindow != null ? [`context ${count(contextUsed)} of ${count(contextWindow)}`] : [])].join(' · ')
}

async function printBrief(args: Arguments, io: CommandIo, result: HostResult<'brief/start'> | BriefResult | { run: string; outcome: 'timedOut' }) {
  output(io, args, result, () => {
    line(io, [result.run, 'outcome' in result ? result.outcome ?? 'running' : undefined, 'commit' in result ? result.commit : undefined])
    if ('requests' in result) for (const request of result.requests ?? []) line(io, ['Asks', request.id, request.kind, request.text?.replaceAll('\n', ' · ')])
    if ('lastMessage' in result) {
      if (result.lastMessage) io.out(terminalText(result.lastMessage, true) + '\n')
      if (result.error) line(io, ['Error', result.error])
      for (const report of result.findings ?? []) line(io, [report.confidence, report.title, report.where, report.commit])
      for (const file of result.filesChanged) line(io, ['Changed', file])
      for (const server of result.servers) line(io, [server.name, server.url])
      if (result.usage) line(io, ['Usage', briefUsage(result.usage)])
    }
  })
  if (args.out) await writeResultFile(args.out, encodeJson(result) + '\n')
}

async function readBrief(args: Arguments, io: CommandIo, run: string, wait: boolean, started?: Client): Promise<number> {
  let client = started, pending: ClientTransport | undefined
  const connection = new AbortController()
  let ended: number | undefined
  let finish!: (code: number) => void
  const boundary = new Promise<number>(resolve => { finish = resolve })
  const cancel = (code: number) => {
    ended ??= code
    finish(ended)
    connection.abort()
    if (!started) { client?.close(); pending?.close() }
  }
  const release = onInterrupt(io, () => cancel(130), () => cancel(143))
  const timeoutMs = wait && args.timeout !== undefined ? Number(args.timeout) * 1000 : undefined
  const deadline = timeoutMs === undefined ? undefined : Date.now() + timeoutMs
  let timeout = timeoutMs === undefined ? undefined : setTimeout(() => cancel(8), timeoutMs)
  const read = async () => {
    client ??= await open(args, io, undefined, undefined, transport => {
      pending = transport
      if (ended !== undefined) transport.close()
    }, { signal: connection.signal })
    if (ended !== undefined) { if (!started) client.close(); return ended }
    // The desk ends the wait itself, so that its answer says what still stands; this timer is then for a desk that does not answer.
    const left = deadline === undefined ? undefined : Math.max(0, deadline - Date.now())
    if (left !== undefined) { clearTimeout(timeout); timeout = setTimeout(() => cancel(8), Math.min(left + DESK_ANSWER_MS, 2_147_483_647)) }
    return await client.call('brief/read', { run, wait, ...(left === undefined ? {} : { timeoutMs: left }), ...(args.seen ? { seen: args.seen } : {}) }, { deadlineMs: 2_147_483_647 })
  }
  try {
    const result = await Promise.race([boundary, read()])
    if (typeof result === 'number') {
      if (result === 8) await printBrief(args, io, { run, outcome: 'timedOut' })
      return result
    }
    // A wait that ran out with nothing asked says no more than that it did.
    await printBrief(args, io, result.outcome === 'timedOut' && !result.requests ? { run, outcome: 'timedOut' } : result)
    return wait && result.outcome ? briefExit[result.outcome] : 0
  } finally {
    clearTimeout(timeout)
    release()
    if (!started) { client?.close(); pending?.close() }
  }
}

async function startBrief(args: Arguments, io: CommandIo): Promise<number> {
  // An assistant's server runs wherever its app started it, which is nowhere the person chose.
  if (io.surface === 'mcp' && !args.continue && !args.cwd) usage('Give cwd: the folder to work in. The projects tool lists the ones open here')
  const mode = args.mode ?? (args.continue ? 'existing' : 'write')
  if (!await confirmAction(args, io, `Start this turn with ${mode === 'full' ? 'full access without approvals' : mode + ' permissions'}? [y/N] `)) return 4
  const brief = args.task ?? await readTextFile(args.brief!)
  if (!brief.trim()) usage('The brief is empty')
  const cwd = args.continue ? undefined : await canonicalProject(args.cwd ?? '.')
  const client = await open(args, io)
  try {
    const result = await client.call('brief/start', { brief, cwd, mode: args.mode, seat: args.briefSeat,
      title: args.title, commit: args.commit, continue: args.continue })
    if (args.wait) return await readBrief(args, io, result.run, true, client)
    await printBrief(args, io, result)
    return 0
  } finally { client.close() }
}

async function runChanges(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try {
    const changes = await client.call('brief/changes', { run: args.target! })
    output(io, args, changes, () => {
      if (!changes.files.length) line(io, [changes.earlier ? 'No changes that are the task’s for certain.' : 'No changes.'])
      for (const file of changes.files) {
        line(io, [file.path, `+${file.added}`, `-${file.removed}`])
        if (file.diff) io.out(terminalText(file.diff, true) + '\n')
      }
      if (changes.earlier) {
        line(io, ['Changed before the task began as well, so what the task did to them is not known:'])
        for (const path of changes.earlier) line(io, [path])
      }
      if (changes.truncated) line(io, ['Some of it is left out.'])
    })
    return 0
  } finally { client.close() }
}

async function showRun(args: Arguments, io: CommandIo): Promise<number> {
  if (args.target!.startsWith('brief-')) return readBrief(args, io, args.target!, false)
  const client = await open(args, io, undefined, args.json ? undefined : { topics: ['cards', 'teams'], scope: { run: args.target! } })
  try {
    if (args.json) {
      const execution = await client.call('flow/execution', { run: args.target! })
      const play = execution.document.format === 'agents'
        ? (await client.call('finding/run', { goal: execution.goal, run: execution.id })).play : undefined
      output(io, args, play ? { ...execution, play } : execution, () => {})
      return 0
    }
    await client.synced()
    const snapshot = client.snapshot()
    const run = snapshot.runs.find(one => one.id === args.target)
    if (!run) throw new WireCallError('notFound', 'The Run is not in the subscription baseline.')
    const evidence = await client.call('evidence/board', { room: run.goal })
    const findings: FindingView[] = []
    let cursor: string | undefined
    do {
      const page = await client.call('finding/list', { goal: run.goal, filter: 'all', ...(cursor ? { cursor } : {}) })
      findings.push(...page.rows)
      cursor = page.next ?? undefined
    } while (cursor)
    const findingRun = await client.call('finding/run', { goal: run.goal, run: run.id })
    const timeline = runTimelineOf(snapshot, run, { evidence, findings, findingRun })
    const header = timeline.header
    line(io, [header.run, header.flow, header.state, run.attended === false ? 'unattended' : 'attended',
      header.revision ? `revision ${header.revision}` : null, header.continues ? `continues ${header.continues}` : null,
      header.publication?.label, header.needsYou ? 'Needs you' : null])
    for (const report of findingRun.play?.findings ?? []) line(io, [report.verdict ?? 'open', report.title, report.where, report.commit])
    for (const row of timeline.rows) line(io, [row.title, row.kind === 'end' ? runStopper(run.end)?.name : null, row.status, row.publication?.label,
      row.kind === 'end' && runStopper(run.end) ? ownStopReason(row.detail) : row.detail, row.durationMs === null ? null : `${row.durationMs}ms`])
    if (run.state === 'running' && ['waiting-evidence', 'opening'].includes(run.rounds.at(-1)?.state ?? '') && run.reason) {
      line(io, ['Waiting', checkoutWait(run, 'cli')?.summary ?? run.reason])
    }
    for (const [role, seats] of Object.entries(run.overrides ?? {})) line(io, [role, 'override', seats.map(seatSpec).join(', ')])
    const seats = [...new Set(run.operations.flatMap(operation => operation.kind === 'seat' && operation.seat !== null ? [operation.seat] : []))]
    if (seats.length) {
      const goal = await client.call('goal/read', { goal: run.goal })
      for (const id of seats) {
        const seat = goal.members.find(one => one.id === id) ?? goal.pastMembers?.find(one => one.id === id)
        // What the Seat's record says it ran on, as the desk's windows and a phone say it.
        const runtime = client.hello.runtimes.find(one => one.id === seat?.session.runtime)?.name
        const label = (seat?.seatLabel ? seatRunsWords(seat, runtime) : null) || runtime
        line(io, [seat?.role, args.seats || !seat ? `Seat ${id}` : null, seat?.agent?.name,
          label ?? (seat && !seat.agent ? 'Unknown agent' : null), !seat && !args.seats ? 'not recorded' : null])
        if (!args.seats) continue
        if (!seat) line(io, ['not recorded'])
        else {
          try {
            const records = await client.call('session/loadout', { runtime: seat.session.runtime as HostParams<'session/loadout'>['runtime'], session: seat.session.sessionId })
            const latest = records.epochs.at(-1)
            if (!latest) line(io, ['not recorded'])
            else for (const part of LOADOUT_PARTS) line(io, [part, loadoutSummary(latest, part)])
          } catch (error) {
            if (!(error instanceof WireCallError) || error.code !== 'notFound') throw error
            line(io, ['not recorded'])
          }
        }
        const attachments = await client.call('attachment/seat', { seat: id as HostParams<'attachment/seat'>['seat'] })
        if (attachments && (attachments.skillsMode === 'allowlist' || attachments.mcpMode === 'allowlist')) {
          const missing = attachments.results.filter(one => one.status === 'not-loaded')
          line(io, [`${attachments.results.filter(one => one.status === 'loaded').length} loaded · ${missing.length} not loaded`])
          for (const one of missing) line(io, [`  ${one.identity.name}`, one.reason])
        }
      }
    }
    return 0
  } finally { client.close() }
}

async function waitRun(args: Arguments, io: CommandIo): Promise<number> {
  if (args.target!.startsWith('brief-')) return readBrief(args, io, args.target!, true)
  let client: Client | undefined, pendingTransport: ClientTransport | undefined
  let code: number | undefined, reason: string | null = null
  let raw: Promise<void> | undefined, rawFailure: unknown
  const cancel = () => { client?.close(); pendingTransport?.close() }
  const interrupt = () => { code ??= 130; reason ??= 'interrupted'; cancel() }
  const terminate = () => { code ??= 143; reason ??= 'interrupted'; cancel() }
  const timeout = args.timeout === undefined ? undefined : setTimeout(() => { code ??= 8; reason ??= 'timeout'; cancel() }, Number(args.timeout) * 1000)
  const release = onInterrupt(io, interrupt, terminate)
  const begun = Date.now()
  let lookedForPullRequest = false
  let refreshed: { round: number; card: number; run: FlowExecution } | undefined
  let state: FlowExecution['state'] | null = null
  let stopped = null as FlowExecution | null
  const decide = async () => {
    if (code !== undefined || !client) return
    let snapshot = client.snapshot()
    let run = snapshot.runs.find(run => run.id === args.target)
    if (!run) return
    const prWait = pullRequestWait(run), round = run.rounds.at(-1)
    // The door replies before sending the changes made during the look.
    // Keep using the reply until the subscription leaves the old wait.
    if (refreshed && prWait?.card === refreshed.card && round?.n === refreshed.round) run = refreshed.run
    else refreshed = undefined
    if (!lookedForPullRequest && prWait && round) {
      lookedForPullRequest = true
      try {
        run = await client.call('flow/execution', { run: run.id, lookForPullRequest: true })
      } catch (error) {
        if (!(error instanceof WireCallError) || error.code !== 'disconnected' || code !== undefined) throw error
        // The subscription may outlive the connection that carried the look.
        lookedForPullRequest = false
        await client.synced()
        return
      }
      if (code !== undefined) return
      refreshed = { round: round.n, card: prWait.card, run }
      snapshot = client.snapshot()
    }
    state = run.state
    io.onProgress?.(run.state, Date.now() - begun)
    if (run.state !== 'running') {
      code = run.state === 'settled' ? 0 : 7
      reason = run.reason
      if (run.end?.kind === 'stopped') stopped = run
      return
    }
    const person = snapshot.boards.some(board => board.id === run.goal && board.intents.some(card =>
      card.state !== 'done' && card.state !== 'abandoned' &&
      run.document.flow.roles.some(role => role.id === card.role && role.kind === 'person') &&
      run.rounds.some(round => round.role === card.role && round.state !== 'closed' && round.cards.includes(card.id))))
    // A run subscription carries its whole Team's questions. Match the
    // session to a Seat this Run recorded before treating it as a person wait.
    const members = snapshot.teams.find(team => team.goal.id === run.goal)?.members ?? []
    const request = snapshot.approvals.find(one =>
      members.some(member => member.session.runtime === one.runtime && member.session.sessionId === one.sessionId &&
        run.rounds.some(round => round.state !== 'closed' && round.seats.includes(member.id))))
    const personWait = pullRequestWait(run) ?? snapshot.waiting?.find(item =>
      item.kind === 'run' && item.run === run.id && item.id !== `run:${run.id}:pull-request`)
    if (personWait || person || request) {
      code = 5
      reason = personWait?.summary ?? (person ? 'waiting for a person card'
        : request?.approval.type === 'userInput' || request?.approval.type === 'elicitation' ? 'waiting for an answer' : 'waiting for tool approval')
    }
  }
  try {
    client = await open(args, io, undefined, { topics: ['runs', 'cards', 'teams', 'waiting'], scope: { run: args.target! } }, transport => {
      pendingTransport = transport
      if (code !== undefined) transport.close()
    }, { outliveRestart: true })
    // Both queues are independent; discarded raw messages must still drain.
    raw = (async () => { for await (const _ of client!.notifications()) {} })().catch(error => { rawFailure = error })
    if (code !== undefined) client.close()
    await client.synced()
    await decide()
    if (code === undefined) for await (const event of client.events()) {
      if (event.type === 'gap') await client.synced()
      if (event.type === 'end' && code === undefined) throw new WireCallError('disconnected', 'The desk closed before the run reached an outcome.')
      await decide()
      if (code !== undefined) break
    }
    if (code === undefined) throw new WireCallError('disconnected', 'The run wait ended without an outcome.')
  } catch (error) { if (code === undefined) throw error }
  finally {
    client?.close(); pendingTransport?.close()
    if (timeout !== undefined) clearTimeout(timeout)
    release()
    await raw
  }
  if (rawFailure && code === undefined) throw rawFailure
  state ??= client?.snapshot().runs.find(run => run.id === args.target)?.state ?? null
  output(io, args, { run: args.target, state, reason, ...(stopped ? { end: stopped.end } : {}) },
    () => line(io, [args.target, state, stopped && stoppedWords(stopped), stopped ? ownStopReason(reason) : reason]))
  return code!
}


function requireConfirmation(args: Arguments, io: CommandIo): void {
  if (!args.yes && !io.interactive) usage(`Without terminal input, ${args.command} requires --yes`)
}

async function confirmAction(args: Arguments, io: CommandIo, prompt: string): Promise<boolean> {
  requireConfirmation(args, io)
  return args.yes === true || /^y(?:es)?$/i.test((await readConfirmation(prompt)).trim())
}

/** Who stopped a Run, with the name an assistant gave: nothing for one that ended any other way. */
const stoppedWords = (run: FlowExecution): string | null => {
  const stopper = runStopper(run.end)
  return stopper && stoppedLine(stopper)
}

async function stopRun(args: Arguments, io: CommandIo): Promise<number> {
  if (!await confirmAction(args, io, 'Stop this run? [y/N] ')) return 4
  const client = await open(args, io)
  try {
    if (args.target!.startsWith('brief-')) {
      const result = await client.call('brief/stop', { run: args.target! })
      await printBrief(args, io, result)
      if (result.nothingStopped && !args.json) line(io, ['Nothing was running, so nothing was stopped.'])
      return 0
    }
    const run = await client.call('flow/execution/stop', { run: args.target!, reason: args.reason! })
    output(io, args, run, () => line(io, [run.id, run.state, stoppedWords(run), ownStopReason(run.reason)]))
    return 0
  } finally { client.close() }
}


async function readCard(args: Arguments, client: Client) {
  const team = await teamIdOf(client, args.team!)
  const view = await client.call('goal/read', { goal: team })
  const card = view.board.intents.find(card => card.id === Number(args.card))
  if (!card) throw new WireCallError('refused', 'There is no such card on this Team.')
  return { team, card }
}

function handoffText(text: string): string { return text.split('\n').map(sanitizeHuman).join('\n') }
function printHandoff(io: CommandIo, text: string): void { io.out(handoffText(text) + (text.endsWith('\n') ? '' : '\n')) }

async function personDecision(client: Client, team: string, card: number) {
  if (!client.hello.methods.includes('flow/person-card')) return null
  const decision = await client.call('flow/person-card', { room: team, card })
  if (!decision) return null
  const { detail: words, ...rest } = decision, detail = stepWords(words)
  return {
    ...(detail ? { detail } : {}),
    ...rest,
    ...(decision.open && !decision.reviewInApp ? {
      answerCommand: `harnessdesk card answer ${team} ${card} <outcome>`,
      answerTierGranted: client.hello.tiers.includes('answer'),
    } : {}),
  }
}

function printPersonDecision(io: CommandIo, decision: NonNullable<Awaited<ReturnType<typeof personDecision>>>): void {
  if (decision.detail) line(io, ['step', decision.detail])
  line(io, ['outcomes', decision.outcomes.join(' | ')])
  for (const attempt of decision.attempts ?? []) {
    line(io, [`attempt #${attempt.card}${attempt.recommended ? ' (picked)' : ''}`, attempt.outcomes.join(' | ')])
  }
  for (const pr of decision.pullRequests) {
    line(io, ['pull request', `#${pr.number}`, pr.url])
    line(io, ['reviewed revision', pr.revision])
  }
  if (decision.answerCommand) {
    line(io, ['answer', decision.answerCommand])
    if (!decision.answerTierGranted) line(io, ['Enable Let command-line clients answer for me in Settings › Permissions.'])
    if (decision.attempts?.some(attempt => !attempt.recommended)) line(io, ['Choose a different attempt in the app.'])
  } else if (decision.open && decision.reviewInApp) {
    line(io, ['Choose a revision and answer this review in the app, or with harnessdesk-host steps on a computer with no window.'])
  }
}

async function showCard(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try {
    const { team, card } = await readCard(args, client)
    const [result, decision] = await Promise.all([
      client.call('team/card-result', { room: team, id: card.id }),
      card.role ? personDecision(client, team, card.id) : null,
    ])
    output(io, args, { ...card, result, ...(decision ? { decision } : {}) }, () => {
      line(io, [card.id, card.role, card.state, card.title])
      if (decision) printPersonDecision(io, decision)
      line(io, ['outcome', card.outcome ?? '(none)']); line(io, ['note', card.note ?? '(none)'])
      line(io, ['handoff']); if (card.handoff) printHandoff(io, card.handoff); else line(io, ['(none)'])
      if (result) { line(io, ['result']); printHandoff(io, result) }
    })
    return 0
  } finally { client.close() }
}

async function handoffCard(args: Arguments, io: CommandIo): Promise<number> {
  const client = await open(args, io)
  try {
    const { team, card } = await readCard(args, client)
    const result = card.handoff ? null : await client.call('team/card-result', { room: team, id: card.id })
    const text = card.handoff || result
    if (!text) { io.err('This card has no handoff or recorded result.\n'); return 1 }
    if (args.json) jsonLine(io, { handoff: text, ...(result ? { result } : {}) }); else printHandoff(io, text)
    return 0
  } finally { client.close() }
}

async function answerCard(args: Arguments, io: CommandIo): Promise<number> {
  const context = args.contextFile === undefined ? undefined : args.contextFile === '-' ? await stdinText() : await readTextFile(args.contextFile)
  const client = await open(args, io)
  try {
    const team = await teamIdOf(client, args.team!)
    await client.call('team/intent', { room: team, id: Number(args.card), action: 'done', outcome: args.outcome!, ...(context === undefined ? {} : { context }) })
    output(io, args, { team, card: Number(args.card), outcome: args.outcome }, () => line(io, [args.team, args.card, 'answered', args.outcome]))
    return 0
  } finally { client.close() }
}

async function abandonCard(args: Arguments, io: CommandIo): Promise<number> {
  requireConfirmation(args, io)
  const client = await open(args, io)
  try {
    const { team, card } = await readCard(args, client)
    if (card.state === 'done' || card.state === 'abandoned') {
      throw new WireCallError('alreadyAnswered', 'This card has already ended.')
    }
    const runs = await client.call('flow/executions', { team, active: true })
    const executions = await Promise.all(runs.map(run => client.call('flow/execution', { run: run.id })))
    const execution = executions.find(run => run.rounds.some(round => round.cards.includes(card.id)))
    const rules = execution?.document.flow.rules.filter(rule => rule.on === card.role) ?? []
    const targets = rules.map(rule => `${rule.then.role}${rule.when ? ' (if its conditions match)' : ''}`)
    const message = `Abandoning ${card.role ?? 'this role'} finishes this card. Once every card in the round has finished, the run follows the first matching rule after the role. If no rule matches, the run ends without opening another role. ${targets.length ? `Possible next roles: ${targets.join(', ')}.` : 'No next role is declared.'} To end the work, use run stop${execution ? ` ${execution.id}` : ' <run>'} --reason TEXT.`
    io.err(sanitizeHuman(message) + '\n')
    if (!await confirmAction(args, io, 'Abandon this card? [y/N] ')) return 4
    const result = await client.call('team/intent', { room: team, id: Number(args.card), action: 'abandon', reason: args.reason! })
    output(io, args, result ?? { role: card.role ?? null, nextRole: null }, () => line(io, [args.card, 'abandoned', 'role', result?.role ?? card.role, 'next role', result?.nextRole ?? '(none)']))
    return 0
  } finally { client.close() }
}

/** The newest entries `record` prints without `--all`. */
const RECORD_PAGE = 50

const recordTime = (at: number): string => new Date(at).toISOString().replace('T', ' ').replace(/\.\d+Z$/, 'Z')
const shortSha = (sha: string | null | undefined): string => sha ? sha.slice(0, 9) : 'no commit'
const recordFiles = (files: readonly string[]): string => files.length > 3 ? `${files.slice(0, 3).join(', ')} and ${files.length - 3} more` : files.join(', ')

/** One run record entry as a line. */
function recordLine(io: CommandIo, entry: HostResult<'runRecord/read'>['entries'][number]): void {
  const at = recordTime(entry.at)
  switch (entry.kind) {
    case 'job':
      line(io, [at, 'job', `${entry.plugin}/${entry.jobKind}`, entry.state, shortSha(entry.commit), `${entry.artifacts.length} made`, entry.title]); break
    case 'consent':
      line(io, [at, 'answer', entry.plugin, entry.action ?? 'any call', `${entry.answer} (${entry.by})`, entry.sentence]); break
    case 'publication':
      line(io, [at, 'published', entry.op, entry.number !== undefined ? `${entry.repository}#${entry.number}` : entry.branch ? `${entry.repository}:${entry.branch}` : entry.repository, entry.outcome, `by ${entry.by}`]); break
    case 'delivered':
      line(io, [at, 'delivered', `turn ${entry.turn.turnId}`, recordFiles(entry.files.map(file => file.path))]); break
    case 'turn':
      line(io, [at, 'changed', `turn ${entry.turn.turnId}`, `${entry.changed.length + (entry.more ?? 0)} files`,
        recordFiles(entry.changed.map(file => file.from ? `${file.from} → ${file.path}` : `${file.path} (${file.change})`)),
        entry.outside ? `${entry.outside} outside the project` : undefined]); break
  }
}

async function runRecord(args: Arguments, io: CommandIo): Promise<number> {
  const root = await projectOf(args)
  const client = await open(args, io)
  try {
    const turn = args.turn ? { turnId: args.turn } : {}
    let view = await client.call('runRecord/read', { root, limit: args.all ? 500 : RECORD_PAGE, ...turn })
    const entries = [...view.entries]
    while (args.all && view.more && entries.length) {
      view = await client.call('runRecord/read', { root, limit: 500, before: entries[entries.length - 1]!.at, ...turn })
      entries.push(...view.entries)
    }
    const all = { project: view.project, entries, more: view.more }
    output(io, args, all, () => {
      if (!entries.length) line(io, [args.turn ? `Nothing recorded for turn ${args.turn}.` : 'Nothing recorded yet.'])
      for (const entry of entries) recordLine(io, entry)
      if (all.more) line(io, ['Older entries left out; add --all to read them.'])
    })
    return 0
  } finally { client.close() }
}

async function waiting(args: Arguments, io: CommandIo): Promise<number> {
  let client: Client | undefined, pending: ClientTransport | undefined, signalCode = 0
  const cancel = () => { client?.close(); pending?.close() }
  const interrupt = () => { signalCode ||= 130; cancel() }
  const terminate = () => { signalCode ||= 143; cancel() }
  const release = onInterrupt(io, interrupt, terminate, args.watch)
  let drain: Promise<void> | undefined
  try {
    client = await open(args, io, undefined, { topics: ['waiting'] }, transport => { pending = transport; if (signalCode) transport.close() })
    if (signalCode) client.close()
    drain = (async () => { for await (const ignored of client!.notifications()) { void ignored } })()
    await client.synced()
    const withDecision = async <T extends { kind: string; team: string | null; card?: number }>(item: T) => {
      const decision = item.kind === 'card' && item.team && item.card !== undefined
        ? await personDecision(client!, item.team, item.card) : null
      return { ...item, ...(decision ? { decision } : {}) }
    }
    if (!args.watch) {
      const { waiting: items = [], boards } = client.snapshot()
      const rows = await Promise.all(items.map(withDecision))
      output(io, args, { waiting: rows }, () => {
        if (!items.length) line(io, ['Nothing is waiting for you.'])
        for (const item of rows) {
          line(io, [item.id, item.kind, item.team ? shortTeamId(item.team, boards) : null, item.card, item.summary])
          if (item.decision) printPersonDecision(io, item.decision)
        }
      })
    } else {
      for await (const event of client.events()) {
        if (event.type === 'waiting') {
          const row = await withDecision(event)
          if (args.json) jsonLine(io, row)
          else {
            eventLine(io, row)
            if (row.decision) printPersonDecision(io, row.decision)
          }
        } else if (['hello', 'waiting.cleared', 'gap', 'notice', 'end'].includes(event.type)) {
          if (args.json) jsonLine(io, event); else eventLine(io, event)
        }
      }
    }
    return signalCode
  } catch (error) { if (signalCode) return signalCode; throw error }
  finally { client?.close(); await drain; release() }
}
