import { Service, type Context } from '@deepseek-ai/cordis'
import {
  GLOBAL_SCOPE,
  type CapabilityScope,
  type ContextChip,
  type ContributionId,
  type HookEvent,
  type JsonSchema,
  type ToolResult,
  type ToolResultPart,
  type UiDock,
  type UiSlot,
  type UiSurface,
  type ScopeQuery,
  PHONE_CARD_NAME,
  phoneCardNameOf,
  phoneCardOf,
} from '@harnessdesk/protocol'

import type { HostRuntime } from './runtime.js'
import { PANEL_BLOCKS, type PanelBlocks } from './blocks.js'
import { CONSENT_MISSING, consentLedger, currentConsentToken, withConsentToken, type ToolConsent } from './consent.js'
import type {
  CommandHandler,
  ContextResolver,
  ContextSuggester,
  HookHandler,
  ToolExecutor,
} from './store.js'

/**
 * The plugin-facing API.
 *
 * Every service uses Cordis's context tracker, so `this.ctx` inside a method is
 * the *calling plugin's* context. That is what lets `this.ctx.effect()` bind a
 * registration's cleanup to the caller's fiber: when the plugin unloads, its
 * contributions withdraw themselves, with no teardown code in the plugin.
 */

const tracker = (name: string) => ({ associate: name, property: 'ctx' })

/** The image types a model reads: the four the Anthropic and OpenAI APIs both take. */
const MODEL_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/**
 * An image part a model can read, or a sentence saying what it was. A plugin
 * that returns a PDF, or any other file, as an image part hands every agent
 * something its model refuses (#51); what it was is still worth saying. The
 * bytes decide: a data URL's own type is what reaches the model, so it's read
 * first, and a declared type that disagrees is corrected to it. A PDF labelled
 * `image/png` went to Codex as an image (review of #187, round 1), and a PNG
 * labelled `application/pdf` is still a picture (round 2). A link has no bytes
 * to read, so its declared type is read; a link that declares none goes as it
 * is.
 */
const modelReadable = (part: ToolResultPart): ToolResultPart => {
  if (part.type !== 'image') return part
  const own = /^data:([^;,]+)/i.exec(part.url)?.[1]?.toLowerCase()
  const declared = part.mimeType?.toLowerCase()
  const type = own ?? declared
  if (type !== undefined && !MODEL_IMAGE_TYPES.has(type)) {
    return { type: 'text', text: `An image part held ${type}, which isn't an image a model can read, so it was left out.` }
  }
  return own !== undefined && declared !== own ? { ...part, mimeType: own } : part
}

/** Narrows a plugin's result to the shapes the transcript can render. */
const normaliseResult = (value: unknown): ToolResult => {
  if (value === undefined || value === null) {
    return { ok: true, content: [{ type: 'text', text: '' }] }
  }
  if (typeof value === 'string') return { ok: true, content: [{ type: 'text', text: value }] }
  if (typeof value === 'object' && 'ok' in (value as object)) {
    const result = value as ToolResult
    return result.ok && Array.isArray(result.content) ? { ...result, content: result.content.map(modelReadable) } : result
  }
  if (Array.isArray(value)) return { ok: true, content: (value as ToolResultPart[]).map(modelReadable) }
  return { ok: true, content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }
}

// ---------------------------------------------------------------------- tools

export interface ToolSpec {
  readonly name: string
  /** A short human label for lists that also show the full description. */
  readonly title?: string
  readonly description: string
  readonly inputSchema: JsonSchema
  /** Defaults to the plugin's id, so two plugins can both offer `search`. */
  readonly namespace?: string
  readonly scope?: CapabilityScope
  /** Ask the user before every call, whatever the plugin's granted permissions. */
  readonly requiresApproval?: boolean
  /**
   * The declared action (manifest `actions`) this tool performs. Every call is
   * decided by the project's mode for it before `execute` runs, and `execute`
   * is told whether to do the step or rehearse it (`consent`).
   */
  readonly action?: string
  execute(args: never, scope: ScopeQuery, consent?: ToolConsent): unknown
}

export class ToolsService extends Service {
  static [Service.tracker] = tracker('tools')

  constructor(
    ctx: Context,
    private readonly runtime: HostRuntime,
  ) {
    super(ctx, 'tools')
  }

  /** Registers a tool every agent can call. Disposed with the calling plugin. */
  register(spec: ToolSpec): () => void {
    const owner = this.runtime.owner(this.ctx)
    const gated = spec.requiresApproval === true || typeof spec.action === 'string'
    let id: ContributionId | undefined
    const executor: ToolExecutor = async (args, scope) => {
      // A gated step reaches the plugin only with the token the host issued
      // for this very call, spent here, once (`consent.ts`).
      let consent: ToolConsent | undefined
      if (gated) {
        const grant = id === undefined ? null : consentLedger.redeem(currentConsentToken(), String(owner.instanceId), { target: String(id), scope })
        if (!grant) return { ok: false, error: CONSENT_MISSING }
        consent = Object.freeze({ mode: grant.answer === 'observe' ? 'observe' : 'act', action: grant.action, sentence: grant.sentence, details: grant.details })
      }
      return normaliseResult(await withConsentToken(undefined, () =>
        (spec.execute as (a: unknown, s: ScopeQuery, c?: ToolConsent) => unknown)(args, scope, consent)))
    }

    const added = this.runtime.store.add(
      {
        kind: 'tool',
        owner: owner.instanceId,
        scope: spec.scope ?? GLOBAL_SCOPE,
        namespace: spec.namespace ?? String(owner.instanceId),
        ...(owner.toolsDescription ? { namespaceDescription: owner.toolsDescription } : {}),
        name: spec.name,
        ...(spec.title ? { title: spec.title } : {}),
        description: spec.description,
        inputSchema: spec.inputSchema,
        ...(spec.requiresApproval ? { requiresApproval: true } : {}),
        ...(typeof spec.action === 'string' ? { action: spec.action } : {}),
      },
      { executor },
    )
    id = added.id
    return this.ctx.effect(() => () => added.dispose(), `tool:${spec.name}`) as unknown as () => void
  }
}

// ---------------------------------------------------------------------- hooks

export const MAX_HOOK_TIMEOUT_MS = 30_000

export interface HookSpec {
  readonly event: HookEvent
  readonly match?: readonly string[]
  readonly priority?: number
  readonly timeoutMs?: number
  readonly scope?: CapabilityScope
  handle: HookHandler
}

export class HooksService extends Service {
  static [Service.tracker] = tracker('hooks')

  constructor(
    ctx: Context,
    private readonly runtime: HostRuntime,
  ) {
    super(ctx, 'hooks')
  }

  /**
   * Observes or vetoes a point in the agent loop.
   *
   * `timeoutMs` is capped rather than optional: a hook that hangs would hang the
   * turn, so an overrunning hook is skipped instead of waited on.
   */
  register(spec: HookSpec): () => void {
    const owner = this.runtime.owner(this.ctx)
    const added = this.runtime.store.add(
      {
        kind: 'hook',
        owner: owner.instanceId,
        scope: spec.scope ?? GLOBAL_SCOPE,
        event: spec.event,
        ...(spec.match ? { match: spec.match } : {}),
        priority: spec.priority ?? 100,
        timeoutMs: Math.min(spec.timeoutMs ?? 5_000, MAX_HOOK_TIMEOUT_MS),
      },
      { hook: spec.handle },
    )
    return this.ctx.effect(() => () => added.dispose(), `hook:${spec.event}`) as unknown as () => void
  }
}

// -------------------------------------------------------------------- context

export interface ContextSpec {
  readonly label: string
  readonly form?: 'instructions' | 'resource'
  readonly mimeType?: string
  readonly scope?: CapabilityScope
  /**
   * Makes the provider a composer chip: resolved only when the user attaches
   * it, never folded into every turn. See docs/extending.md.
   */
  readonly chip?: ContextChip
  resolve: ContextResolver
  suggest?: ContextSuggester
}

export class ContextService extends Service {
  static [Service.tracker] = tracker('context')

  constructor(
    ctx: Context,
    private readonly runtime: HostRuntime,
  ) {
    super(ctx, 'context')
  }

  /** Contributes instructions or reference material to a turn — not a tool call. */
  register(spec: ContextSpec): () => void {
    const owner = this.runtime.owner(this.ctx)
    const { suggests: _declared, ...chip } = spec.chip ?? {}
    const suggest = spec.chip && spec.suggest
    const added = this.runtime.store.add(
      {
        kind: 'context',
        owner: owner.instanceId,
        scope: spec.scope ?? GLOBAL_SCOPE,
        label: spec.label,
        form: spec.form ?? 'instructions',
        ...(spec.mimeType ? { mimeType: spec.mimeType } : {}),
        ...(spec.chip ? { chip: { ...chip, ...(suggest ? { suggests: true } : {}) } } : {}),
      },
      { resolver: spec.resolve, ...(suggest ? { suggest } : {}) },
    )
    return this.ctx.effect(
      () => () => added.dispose(),
      `context:${spec.label}`,
    ) as unknown as () => void
  }
}

// ------------------------------------------------------------------- commands

export interface CommandSpec {
  readonly name: string
  readonly description: string
  readonly argumentHint?: string
  readonly scope?: CapabilityScope
  /**
   * The declared action (manifest `actions`) this command performs. A panel
   * button that names the command asks the person first, with the action's
   * sentence, on the desk or on a phone, and the command runs only after a yes.
   */
  readonly action?: string
  run: CommandHandler
}

export class CommandsService extends Service {
  static [Service.tracker] = tracker('commands')

  constructor(
    ctx: Context,
    private readonly runtime: HostRuntime,
  ) {
    super(ctx, 'commands')
  }

  register(spec: CommandSpec): () => void {
    const owner = this.runtime.owner(this.ctx)
    const added = this.runtime.store.add(
      {
        kind: 'command',
        owner: owner.instanceId,
        scope: spec.scope ?? GLOBAL_SCOPE,
        name: spec.name,
        description: spec.description,
        ...(spec.argumentHint ? { argumentHint: spec.argumentHint } : {}),
        ...(typeof spec.action === 'string' && spec.action ? { action: spec.action } : {}),
      },
      { command: spec.run },
    )
    return this.ctx.effect(() => () => added.dispose(), `command:/${spec.name}`) as unknown as () => void
  }
}

// ------------------------------------------------------------------------- ui

export interface UiSpec {
  readonly slot: UiSlot
  readonly label: string
  /** Resolved by the renderer's component registry, e.g. `hd.panel`. */
  readonly component: string
  readonly icon?: string
  readonly order?: number
  readonly scope?: CapabilityScope
  /** What the component renders — JSON only, `UiPanelData` for `hd.panel`. */
  readonly data?: unknown
  /**
   * The panel areas this may be docked into, making it a *panel* rather than
   * an occupant of a fixed slot: it gets a tab, the person can move it between
   * the areas named here, expand it and close it, and where they put it is
   * remembered per project. The first entry is where it opens.
   *
   * `slot` stays required and stays meaningful — it is where a build that does
   * not know about panels draws the contribution, so an older HarnessDesk
   * shows something rather than nothing.
   */
  readonly mounts?: readonly UiDock[]
  /**
   * Where the panel is drawn. The desk always draws it; `['desk', 'phone']`
   * also makes it a card in the phone app, which draws it from the same data
   * with its own components. Needs `ui.phone` in the manifest and an
   * `hd.panel` whose blocks a phone draws; anything else is refused here,
   * with the reason. Absent is the desk only.
   */
  readonly surfaces?: readonly UiSurface[]
  /**
   * The name the phone card goes by, unique within the plugin: what
   * a phone note names to open it. Lower-case letters, digits and hyphens;
   * the label, written that way, when absent.
   */
  readonly card?: string
}

/** Why `surfaces` cannot be read, or null when it can. */
const surfacesProblem = (surfaces: unknown): string | null => {
  if (!Array.isArray(surfaces) || surfaces.some((one) => one !== 'desk' && one !== 'phone')) {
    return "surfaces lists where a panel is drawn: 'desk', and 'phone' beside it"
  }
  return surfaces.includes('desk') ? null : "surfaces must list 'desk': a phone card is a desk panel too, and the desk is where it opens in full"
}

/**
 * The card's name when a panel lists the phone and a phone can draw it; null
 * for a desk panel. Throws the reason otherwise. A function rather than a
 * method: a service is reached through the kernel's proxy, which a private
 * member does not survive.
 */
const phoneCardFor = (spec: UiSpec, gate: { assertUiPhone(): void }): string | null => {
  if (spec.surfaces === undefined) return null
  const problem = surfacesProblem(spec.surfaces)
  if (problem) throw new Error(`${spec.label}: ${problem}.`)
  if (!spec.surfaces.includes('phone')) return null
  gate.assertUiPhone()
  if (spec.component !== 'hd.panel') throw new Error(`${spec.label} cannot be a phone card: only an hd.panel can, and this is ${spec.component}.`)
  const card = spec.card ?? phoneCardNameOf(spec.label)
  if (typeof card !== 'string' || !PHONE_CARD_NAME.test(card)) {
    throw new Error(`${spec.label}: card ${JSON.stringify(card)} is not a card name; use lower-case letters, digits and hyphens.`)
  }
  const check = phoneCardOf(spec.data)
  if (!check.ok) throw new Error(`${spec.label} cannot be a phone card: ${check.reason}.`)
  return card
}

export class UiService extends Service {
  static [Service.tracker] = tracker('ui')

  constructor(
    ctx: Context,
    private readonly runtime: HostRuntime,
  ) {
    super(ctx, 'ui')
  }

  /** One call for each block a panel is made of (`blocks.ts`). */
  readonly blocks: PanelBlocks = PANEL_BLOCKS

  register(spec: UiSpec): () => void {
    const owner = this.runtime.owner(this.ctx)
    owner.gate.assertUiContribute()
    const phone = phoneCardFor(spec, owner.gate)
    const added = this.runtime.store.add({
      kind: 'ui',
      owner: owner.instanceId,
      scope: spec.scope ?? GLOBAL_SCOPE,
      slot: spec.slot,
      label: spec.label,
      component: spec.component,
      ...(spec.icon ? { icon: spec.icon } : {}),
      ...(spec.data !== undefined ? { data: spec.data } : {}),
      ...(spec.mounts && spec.mounts.length > 0 ? { mounts: spec.mounts } : {}),
      ...(phone ? { surfaces: ['desk', 'phone'] as const, card: phone } : {}),
      order: spec.order ?? 100,
    })
    return this.ctx.effect(() => () => added.dispose(), `ui:${spec.slot}`) as unknown as () => void
  }
}

// ---------------------------------------------------------------- diagnostics

/** Exposes the id a plugin was registered under, mostly for its own logging. */
export class PluginInfoService extends Service {
  static [Service.tracker] = tracker('plugin')

  constructor(
    ctx: Context,
    private readonly runtime: HostRuntime,
  ) {
    super(ctx, 'harness')
  }

  get instanceId(): string {
    return String(this.runtime.owner(this.ctx).instanceId)
  }

  get workspaceRoot(): string | null {
    return this.runtime.workspace.root
  }

  log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void {
    this.runtime.store.emit({
      type: 'extension/log',
      owner: this.runtime.owner(this.ctx).instanceId,
      level,
      message,
    })
  }
}

export type { ContributionId }
