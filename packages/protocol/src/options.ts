/**
 * Configuration options — the capability surface.
 *
 * A runtime describes its controls as data and the interface renders them
 * generically. This is ACP's `SessionConfigOption` shape, adopted because ~40
 * agents already implement it and because Codex's own lists — `model/list`,
 * `collaborationMode/list`, `permissionProfile/list`,
 * `experimentalFeature/list` — normalise onto it cleanly.
 *
 * What it replaces is a closed settings struct: every runtime-specific control
 * used to cost a protocol change and a renderer change, and the renderer ended
 * up knowing Codex's vocabulary by heart. Here the interface knows two option
 * types and a handful of categories, and a control it has never heard of still
 * gets a working control.
 *
 * Constraints between options — "these two cannot be combined" — are not
 * modelled as rules. The runtime re-declares the whole list after every
 * change, so the list *after* a change is the truth about what is now
 * possible, and an option it will refuse right now says so in `disabled`.
 */

/**
 * Where the interface places an option. The four unprefixed values are ACP's;
 * names beginning with `_` are HarnessDesk's own, following ACP's convention
 * for custom categories. Unknown categories are treated as `other`.
 */
export type OptionCategory =
  | 'mode'
  | 'model'
  | 'thought_level'
  | 'other'
  /** What the agent may do without asking — permissions, approvals. */
  | '_permissions'
  /**
   * How fast the chosen model is served — a faster lane, usually billed
   * higher. It belongs to the model, so it is shown beside the model rather
   * than among the conversation's other settings.
   */
  | '_speed'
  | `_${string}`

/**
 * What to put to the person before a control is turned on, when turning it on
 * is a decision rather than a preference — one that spends money, or widens
 * what the agent may do.
 *
 * The runtime supplies the words because only it knows what the setting
 * actually costs; the interface only guarantees that the setting cannot be
 * reached without them being read. A control with no `confirm` is switched
 * the moment it is clicked, which is what almost every control should do.
 */
export interface OptionConfirm {
  /** A few words naming the thing being turned on. */
  readonly title: string
  /** What it does and what it costs, in the runtime's own words. */
  readonly body: string
  /** The button that goes through with it — "Enable metering", not "OK". */
  readonly action: string
  /** Where the full terms are, when the runtime publishes them. */
  readonly learnMore?: string
}

export interface OptionChoice {
  readonly value: string
  readonly label: string
  readonly description?: string
  /**
   * Set when choosing this value widens what the agent may do. `high` is the
   * setting nobody should drift into unnoticed — "full access", a mode that
   * skips every prompt — and `elevated` a lesser widening, such as leaving the
   * approving to an automatic approver. The interface colours the control by it
   * (alert, warn), and the host acts on it: an account switch resets a marked
   * choice to the agent's ordinary one (`switch-permissions.ts`), and a
   * conversation the Lead starts drops any marked choice it would inherit from
   * a saved default (`phone-work.ts`). So a mark is more than a colour: leave
   * it off a value that does not widen, and put it on one that does.
   */
  readonly risk?: 'elevated' | 'high'
  /** Heading this choice is listed under, when the runtime groups its choices. */
  readonly group?: string
  /**
   * When set, this specific choice cannot be selected — a managed policy
   * forbids it, say — and the string is the reason. Shown greyed with the
   * reason rather than removed. The whole-option `disabled` on `OptionBase`
   * blocks every choice; this blocks one.
   */
  readonly disabled?: string
  /**
   * The value of another choice in the same list that this one stands for: an
   * agent's "default" row, which runs the model its maker recommends and
   * follows that when it changes. The interface lists the pair as one row and
   * chips it "Recommended"; "Default" is what the agent starts with. Only an agent's own marker sets it; two rows that
   * merely read the same are two models and both stay pickable.
   */
  readonly aliasOf?: string
}

interface OptionBase {
  /** Adapter recommendation for new conversations only; never a live-session override. */
  readonly recommendedValue?: OptionValue
  /** Stable within a runtime. Opaque to the interface beyond display and round-tripping. */
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly category?: OptionCategory
  /** Read-only configuration facts supplied by an agent with `optionNotes`. */
  readonly notes?: readonly string[]
  /** Agent-declared state shown beside the current model, on its label line. */
  readonly modelStatus?: string
  /**
   * Present when the runtime would refuse a change right now, with the reason.
   * Rendered greyed with the reason, never hidden: an absent control is a
   * support ticket, a greyed one is an explanation.
   */
  readonly disabled?: string
  /**
   * Put to the person before this control is changed — for a switch, before
   * it is turned *on*; turning something expensive off should take one click.
   * See {@link OptionConfirm}.
   */
  readonly confirm?: OptionConfirm
}

export interface SelectOption extends OptionBase {
  /**
   * A permission list that also carries planning. The adapter supplies the
   * two existing values for the separate collaboration control; choosing Act
   * returns to actValue. Both controls still write this option's own id.
   */
  readonly collaboration?: { readonly planValue: string; readonly actValue: string }
  /**
   * The values of a permission list the adapter vouches for, from the most
   * careful to the widest. Only these values are ranked; a choice missing
   * here (a configured profile, a policy whose place is unclear) has none.
   * A phone may move a session only toward the start of this list, and never
   * touches a list without one.
   */
  readonly carefulOrder?: readonly string[]

  readonly type: 'select'
  readonly currentValue: string
  readonly choices: readonly OptionChoice[]
}

export interface BooleanOption extends OptionBase {
  readonly type: 'boolean'
  readonly currentValue: boolean
}

export type ConfigOption = SelectOption | BooleanOption

export type OptionValue = string | boolean

/**
 * Why a proposed value would be refused, or null when it is acceptable.
 *
 * Shared by the host, which checks every write before it reaches a runtime,
 * and by the conformance suite. Kept here rather than in each adapter because
 * some runtimes accept anything — Codex takes an unknown model id without
 * complaint — and the interface should never be the only thing standing
 * between a typo and a silently broken session.
 */
export const refuseOptionValue = (option: ConfigOption, value: OptionValue): string | null => {
  /*
   * Setting an option to what it already says is not a change, so there is
   * nothing to refuse. This has to come first, before the disabled check.
   *
   * A greyed control still *has* a value, and the value it has is legitimate:
   * An agent with one context window can declare a disabled wide-window
   * switch that reads `false`. Refusing `false` there is
   * refusing to leave a switch where it already is — and the refusal did not
   * stay local. It rode into the agent's stored picks, and every later
   * `session/create` on that agent sent it again and died on it, which is an
   * agent that cannot open a session because of a setting nobody changed.
   */
  if (value === option.currentValue) return null
  if (option.disabled) return option.disabled
  if (option.type === 'boolean') {
    return typeof value === 'boolean' ? null : `${option.label} is on or off, not ${JSON.stringify(value)}.`
  }
  if (typeof value !== 'string') return `${option.label} takes one of its listed values.`
  const choice = option.choices.find((entry) => entry.value === value)
  if (!choice) return `${JSON.stringify(value)} is not one of the values ${option.label} offers.`
  if (choice.disabled) return choice.disabled
  return null
}

/**
 * Thrown when a session control refuses the value it was asked to move to,
 * for a reason this side already knows before the wire is ever touched — no
 * control by that id exists at all, or one does and does not offer the value
 * (`refuseOptionValue`, above). Every adapter that validates its own picks
 * locally throws this instead of a plain `Error`, so a caller can tell "this
 * option itself was refused" from "the session could not be reached at all"
 * by the id and value carried here, never by matching an adapter's own
 * wording — wording that is not a contract, since an agent may still answer
 * `session/set_config_option` with anything it likes, and that refusal is
 * still a plain `Error`, not this one.
 */
export class OptionRefusedError extends Error {
  /** The option id the caller asked to move — `effort`, `model`, `thinking`. */
  readonly optionId: string
  readonly value: OptionValue
  /** True when no control by this id exists on the session at all; false when one exists and refused the value. */
  readonly unknownOption: boolean

  constructor(message: string, optionId: string, value: OptionValue, unknownOption: boolean) {
    super(message)
    this.name = 'OptionRefusedError'
    this.optionId = optionId
    this.value = value
    this.unknownOption = unknownOption
  }
}

/** The option with this id, if the runtime declared one. */
export const findOption = (
  options: readonly ConfigOption[] | undefined,
  id: string,
): ConfigOption | undefined => options?.find((option) => option.id === id)

/** Options placed in a category, with unknown categories falling into `other`. */
export const optionsIn = (
  options: readonly ConfigOption[] | undefined,
  category: OptionCategory,
): ConfigOption[] =>
  (options ?? []).filter((option) => normaliseCategory(option.category) === category)

const KNOWN: ReadonlySet<string> = new Set(['mode', 'model', 'thought_level', 'other', '_permissions', '_speed'])

export const normaliseCategory = (category: OptionCategory | undefined): OptionCategory =>
  category && KNOWN.has(category) ? category : 'other'


/** Valid adapter recommendations; disabled or obsolete suggestions never ride a start. */
export const recommendedOptionValues = (options: readonly ConfigOption[]): Record<string, OptionValue> =>
  Object.fromEntries(options.flatMap(option => option.recommendedValue !== undefined
    && refuseOptionValue(option, option.recommendedValue) === null
    ? [[option.id, option.recommendedValue]] : []))

/**
 * HarnessDesk's own answer to an agent that asks before it acts but declares
 * no permission control of its own.
 *
 * Any ACP agent may ask over `session/request_permission`, and some — those
 * that expose no mode, no approval policy, nothing under `_permissions` — ask
 * for every command, every edit and every tool call, with no way to say
 * otherwise up front. The host is the one answering those requests, so the
 * host can hold the person's standing answer: the adapter declares this
 * option in the Permissions slot, and with `allow` it answers each request
 * itself with the agent's allow-once choice. Nothing is remembered agent-side,
 * a question still goes to the person, and a conversation under a seat's
 * ceiling, at any level, is never answered for: there `allow` is greyed with
 * `allowRefused` as its reason. It is an ordinary option, so it persists,
 * warns and switches exactly as an agent's own permission control does;
 * `allow` is marked high risk for the same reason "Never ask" is.
 */
export const HOST_APPROVALS_OPTION_ID = 'harnessdesk.approvals'

/** `ask` puts each request to the person; `allow` answers it with the agent's allow-once choice. */
export type HostApprovals = 'ask' | 'allow'

export const hostApprovalsOption = (currentValue: HostApprovals, allowRefused?: string): SelectOption => ({
  type: 'select',
  id: HOST_APPROVALS_OPTION_ID,
  category: '_permissions',
  label: 'Approvals',
  description: 'What HarnessDesk does when the agent asks before acting.',
  recommendedValue: 'ask',
  carefulOrder: ['ask', 'allow'],
  currentValue,
  choices: [
    { value: 'ask', label: 'Ask me' },
    {
      value: 'allow',
      label: 'Allow without asking',
      description: 'Allows each request once. Questions still come to you.',
      risk: 'high',
      ...(allowRefused ? { disabled: allowRefused } : {}),
    },
  ],
})

/** Why a seat's conversation cannot be set to allow without asking. */
export const HOST_APPROVALS_CEILING_REFUSAL = 'A seat under a ceiling asks you before each action.'

/** Why a conversation held to limits a person stored cannot be set to allow without asking. */
export const HOST_APPROVALS_LIMITS_REFUSAL = 'This conversation\'s limits put every request to you.'

/**
 * The app preference that remembers Approvals per project folder: the saved
 * projects (each a `WorkspaceEntry.path`) whose new conversations start on
 * Allow without asking. A project not listed starts on Ask me. Removing a
 * project from the list of projects removes it here too.
 */
export const HOST_APPROVALS_FOLDERS_PREFERENCE = 'approvalsAllowFolders'

/**
 * The same list as an `ApprovalsFoldersSnapshot` (epoch and revision), in the
 * preferences a window reads when it connects, so a window that reconnects to
 * a restarted host takes the host's list rather than one it saw before.
 * Maintained by the host; a window never writes it.
 */
export const HOST_APPROVALS_FOLDERS_SNAPSHOT_PREFERENCE = 'approvalsAllowFoldersSnapshot'
