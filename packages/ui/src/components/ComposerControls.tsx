import { createContext, useContext, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, type Ref } from 'react'
import { HOST_APPROVALS_OPTION_ID, runtimeId, sessionKey } from '@harnessdesk/protocol'
import { canSwitchConversation } from '../state/conversation'
import type { ConfigOption, OptionChoice, RuntimeId, RuntimeInfo, SeatAttachmentsRecord, SelectOption } from '@harnessdesk/protocol'

import { Button, Chip, ComposerFact, ComposerFacts, ComposerTrack, Dialog, Field, InlineParts, Input, IssueMark, Row, RowChoice, Text, TextMark } from '../design'
import { Badge } from '../design'
import { runtimeLabel } from '../lib/accounts'
import { describeContext } from '../lib/context-usage'
import { isChatFolder, projectWorkspaces } from '../lib/chats'
import { useInstalledAgents } from '../lib/first-run'
import { CARRY_OPTIONS, type Carry } from '../lib/handoff'
import { folderName } from '../lib/projects'
import { worktreeBranch } from '../lib/worktree-branch'
import { startWords, useWorktreeStart } from '../lib/worktree-start'
import { lanesAwaitingRuns, namedById, usePlaceName, worktreeRowNames } from '../lib/session-branches'
import { isAutomaticWorktreeDraft, keepsWorkspacePlace } from '../lib/draft-isolation'
import { withCarriedLevels } from '../lib/carried-levels'
import { withDraftApprovals } from '../lib/folder-approvals'
import { type Brand, brandForRuntime } from '../lib/brands'
import { brandOf } from '../lib/identity'
import { draftLastModel } from '../lib/last-models'
import { agentDefault, defaultsFolder, effortRows, isDefaultModel, modelMarks, startKey } from '../lib/agent-default'
import { useAskAgentStart } from '../lib/use-agent-start'
import { compactModelLabels, currentLabel, levelWorthNaming, riskTone, selectedChoice, withoutRepeatedNames, withoutSharedProvider } from '../lib/options'
import { describeChecked, describeUpdate, describeVersion } from '../lib/versions'
import { openExternal } from '../lib/desktop'
import { useActiveSession, usePane, useRuntime, useSessionKey, useSnapshot, useStore } from '../state/context'
import { STARTING_PICK } from '../state/first-start'
import { draftIdOf } from '../state/snapshot'
import { useSeatAgent } from '../state/seat-agent'
import { namedPermission, optionsBySlot, slotForCategory, speedInUse, type ComposerOptionSlot, type StaleDefault } from '../lib/composer-slots'
import {
  AlertIcon,
  AgentIcon,
  BrainIcon,
  BranchIcon,
  ChevronIcon,
  DiffIcon,
  HandoffIcon,
  FolderOpenIcon,
  LocalIcon,
  EffortHighIcon,
  EffortLowIcon,
  EffortMaxIcon,
  EffortMediumIcon,
  ModelIcon,
  NewWorktreeIcon,
  PlanIcon,
  PlusIcon,
  PresetIcon,
  RetryIcon,
  RouteIcon,
  ShieldAlertIcon,
  ShieldIcon,
  ShieldOffIcon,
  SlidersIcon,
  SpeedIcon,
  SummaryIcon,
  SwapIcon,
  TranscriptIcon,
  ZapIcon,
} from './Icons'
import { ModelMark, RuntimeMark } from './RuntimeBrandIcons'
import { Menu, MenuGroup, MenuItem, MenuLabel, MenuNote, MenuSearch, MenuSeparator, MenuToggle, RefusedAction, Submenu, useMenuClose } from '../design'
import { useOptionConfirm } from './OptionConfirm'
import { useShell } from '../panels/views'
import { Popover } from '../design'
import sheet from './ComposerControls.module.css'

type OptionMenuIdentity = { readonly label: string; readonly title: string; readonly icon: ReactNode; readonly value: string; readonly valueTitle?: string }
/** What Local means, said on the hover of the chip and of its row in Work in. */
const LOCAL_MEANS = 'works in the project folder itself (no copy)'
const LOCAL_ROW = 'Works in the project folder itself (no copy)'

const OptionMenuContext = createContext<OptionMenuIdentity | null>(null)
/** A member's existing control menus, with one canonical identity/value submenu row. */
export const ComposerOptionMenu = ({ children, ...identity }: OptionMenuIdentity & { readonly children: ReactNode }) =>
  <OptionMenuContext.Provider value={identity}>{children}</OptionMenuContext.Provider>
/** At rest the box says what its controls are set to, and not the controls. */
const RestContext = createContext(false)
const RestFact = ({ tone, stale = false, children }: { readonly tone?: ComponentProps<typeof Text>['tone']; readonly stale?: boolean; readonly children: string }) => stale
  // The mark its control has, and the words in its tone: a saved default that is not in use is a warning.
  ? <InlineParts wrap={false}><DefaultWarning /><Text role="muted" tone="warning" truncate title={children}>{children}</Text></InlineParts>
  : <Text role="muted" truncate title={children} {...(tone ? { tone } : { ink: 'muted' as const })}>{children}</Text>
/**
 * What a message from a resting box will do: planning only, what the agent may do, which model reads it; and a context
 * that is nearly full. The line keeps as many as it has room for, from its start, so what warns comes first, and then
 * what keeps a message here.
 */
export const ComposerRestFacts = ({ held = false }: { readonly held?: boolean }) => {
  const alert = riskTone(optionsBySlot(useComposerOptions()).permissions) === 'alert'
  const mode = useStaleDefaults('mode').length > 0, permission = useStaleDefaults('permissions').length > 0 || alert, model = useStaleDefaults('model').length > 0
  const parts = [{ warns: mode, part: <ModeControl key="mode" /> }, { warns: permission, part: <PermissionControl key="permission" /> }, { warns: model, part: <ModelControl key="model" /> }]
  return <ComposerFacts title="Mode, permissions and model"><RestContext.Provider value>
    <ContextFact />{parts.map(one => one.warns && one.part)}{held && <RestFact>Board-only</RestFact>}{parts.map(one => !one.warns && one.part)}
  </RestContext.Provider></ComposerFacts>
}
const ContextFact = () => {
  const usage = useActiveSession()?.usage, agent = useRuntime()?.presentation.name ?? ''
  const fill = useMemo(() => describeContext(usage, agent)?.fill, [usage, agent])
  return fill?.tone === 'bad' ? <RestFact tone="danger">{`Context ${fill.percent}% full`}</RestFact> : null
}
const OptionTrack = (props: ComponentProps<typeof ComposerTrack>) => useContext(OptionMenuContext) ? <>{props.children}</> : <ComposerTrack {...props} />
const MemberOptionPopover = ({ identity, children }: { identity: OptionMenuIdentity; children: ComponentProps<typeof Popover>['children'] }) => {
  const close = useMenuClose()
  return <Submenu icon={identity.icon} label={<span title={identity.title}>{identity.label}</span>} value={<Text role="muted" truncate title={identity.valueTitle ?? identity.value}>{identity.value}</Text>}>
    {children(close)}
  </Submenu>
}
/**
 * A composer picker whose choice hands the keyboard back to the message.
 *
 * An agent, a model, an effort or a mode is chosen on the way to sending,
 * never instead of it: left on the trigger, the next keys went nowhere and a
 * person who picked a model and started typing found the field still empty
 * (priya-04). Only a choice does this. The menu's close is also how Escape
 * and Tab leave it, so a close asked for while one of those keys is being
 * pressed is leaving, not choosing: the keyboard stays on the trigger (or
 * goes where Tab sent it), and so it does after a click outside. The place
 * picker does the same through its own rows.
 */
const HandingBackPopover = ({ children, onOpenChange, ...props }: ComponentProps<typeof Popover>) => {
  const trigger = useRef<HTMLButtonElement | null>(null)
  const chosen = useRef(false)
  const leaving = useRef(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const key = (event: KeyboardEvent): void => { leaving.current = event.key === 'Escape' || event.key === 'Tab' }
    const press = (): void => { leaving.current = false }
    document.addEventListener('keydown', key, true)
    document.addEventListener('pointerdown', press, true)
    return () => {
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('pointerdown', press, true)
    }
  }, [open])
  const returnFocusTo = useCallback((): HTMLElement | null => {
    if (!chosen.current) return null
    chosen.current = false
    const text = trigger.current?.closest('[data-slot="composer"]')?.querySelector<HTMLElement>('[data-slot="composer-text"]') ?? null
    return text && text.closest('[inert], [hidden], [data-hidden]') === null ? text : null
  }, [])
  return <Popover {...props} triggerRef={trigger} returnFocusTo={returnFocusTo}
    onOpenChange={(next) => { if (next) { chosen.current = false; leaving.current = false } setOpen(next); onOpenChange?.(next) }}>
    {(close) => children(() => { if (!leaving.current) chosen.current = true; close() })}
  </Popover>
}
const OptionPopover = (props: ComponentProps<typeof Popover>) => {
  const identity = useContext(OptionMenuContext)
  return identity ? <MemberOptionPopover identity={identity}>{props.children}</MemberOptionPopover> : <HandingBackPopover {...props} />
}
/**
 * The controls that live in the composer.
 *
 * Placed here rather than in the header because they are decisions about the
 * message you are about to send: which model reads it, how hard it thinks, and
 * what it may do in response. Codex's own clients and DeepSeek Harness both put
 * them here, and being consistent with the tools people already use matters more
 * than any argument for the header.
 *
 * None of them knows what a control *is*. The runtime declares its options
 * with a category, and the category decides which popover draws it: `model`
 * and `thought_level` together, `_permissions` together with presets, `mode`
 * on its own, and everything else under "More". A control the interface has
 * never heard of lands in "More" with a working menu.
 */

const Chevron = ({ size = 11 }: { size?: number }) => <ChevronIcon size={size} style={{ transform: 'rotate(90deg)' }} />

/**
 * The order the toolbar gives up words, one stage at a time. The chips whose
 * words matter least — More and context — fold first and then lose their
 * chevrons too. Then the agent gives up the spare room it keeps for a longer
 * name, the mode its word, and only then the facts a person checks before sending: what the agent may
 * do, who it is, and which model reads the message. Model is always last.
 *
 * The agent's name used to go third, leaving a coloured mark alone in every
 * running conversation at 1280px with the side panel open; the chip was how
 * to change agent, and nobody could tell it was one (blind test round 25, G2
 * scored 3). Its name now outlasts the mode's word, as in a new conversation.
 *
 * The permission chip's kind word sits just above More's: at rest the chip
 * reads "Permissions Auto", since "Auto" alone did not say which setting it
 * was (blind tests rounds 18 and 22). More gives up its word first — its
 * mark keeps its hover and name, and every menu it holds is one click away —
 * then the kind word goes, before any other chip loses its name.
 */
const FOLD_STAGES = [
  ['more', 'folded'], ['permissions', 'fitted'],
  ['context', 'folded'], ['more', 'tight'], ['context', 'tight'],
  ['agent', 'fitted'], ['mode', 'folded'], ['mode', 'tight'],
  ['permissions', 'folded'], ['agent', 'folded'],
  ['permissions', 'tight'], ['agent', 'tight'], ['model', 'folded'], ['model', 'tight'],
] as const
/**
 * A new conversation's order. There the agent is the main choice — the one
 * the conversation is about to be started with — and a coloured mark alone
 * did not say which it was, so its name stays until only the model's is
 * left. In a conversation it is the way to another agent, so there too its
 * name outlasts the mode's word.
 *
 * A new conversation's row also carries the folder, so the permission kind
 * word went third and was never drawn there, even at the full column: a
 * 1280px window with its side panel open showed the shield alone (blind
 * test round 23). Here the kind word waits until the mode's word and the
 * spare room the agent and the model keep for longer names have gone.
 */
const DRAFT_FOLD_STAGES = [
  ['more', 'folded'], ['context', 'folded'],
  ['more', 'tight'], ['context', 'tight'],
  ['mode', 'folded'], ['mode', 'tight'],
  // Spare room for longer names goes before the words that say something.
  // The mode keeps its mark and its value on hover; the permission level
  // has nothing else saying what kind of choice it is (blind test round 23).
  ['model', 'fitted'], ['agent', 'fitted'], ['permissions', 'fitted'],
  ['permissions', 'folded'], ['agent', 'folded'],
  // The model's words outlast the other chevrons: it is the choice a new
  // conversation is most often started to change.
  ['permissions', 'tight'], ['agent', 'tight'], ['model', 'folded'], ['model', 'tight'],
] as const satisfies readonly (readonly [(typeof FOLD_STAGES)[number][0], 'folded' | 'tight' | 'fitted'])[]
type FoldStage = readonly [(typeof FOLD_STAGES)[number][0], 'folded' | 'tight' | 'fitted']
/**
 * The same order with the mode's word kept until the kind word has gone. It
 * is the order a new conversation folds in when giving up the mode's word
 * would not have been enough to draw the kind word: the mode then keeps its
 * word rather than losing it for nothing.
 */
const DRAFT_FOLD_STAGES_KEEPING_MODE: readonly FoldStage[] = (() => {
  const mode = DRAFT_FOLD_STAGES.filter(([track]) => track === 'mode')
  const rest = DRAFT_FOLD_STAGES.filter(([track]) => track !== 'mode')
  const kindWord = rest.findIndex(([track, size]) => track === 'permissions' && size === 'fitted')
  return [...rest.slice(0, kindWord + 1), ...mode, ...rest.slice(kindWord + 1)]
})()
const foldStages = (layout: string | undefined): readonly FoldStage[] => layout === 'live' ? FOLD_STAGES : DRAFT_FOLD_STAGES
type FoldableTrack = (typeof FOLD_STAGES)[number][0]
type ToolbarTrack = FoldableTrack | 'work-in'
/** Which fold order the toolbar follows, and how many of its stages apply. */
type ToolbarStep = { readonly stages: readonly FoldStage[]; readonly step: number; readonly compressModel?: boolean }

const WIDE_TRACKS_WITH_OWN_MEASURE = new Set(['permissions', 'mode', 'context'])
const trackToken = (track: string, size: 'wide' | 'folded' | 'tight'): string =>
  `--hd-composer-track-${track}${size === 'wide' ? (WIDE_TRACKS_WITH_OWN_MEASURE.has(track) ? '-wide' : '') : `-${size}`}`

const px = (value: string, style?: CSSStyleDeclaration): number => {
  const resolved = value.replace(/var\((--[\w-]+)(?:,\s*([^)]+))?\)/g, (_match, name: string, fallback: string | undefined) =>
    style?.getPropertyValue(name).trim() || fallback || '')
  return Number.parseFloat(resolved) || 0
}

/** The fold thresholds describe the toolbar's content box, not its padding. */
const contentBoxWidth = (toolbar: HTMLElement): number => {
  const style = getComputedStyle(toolbar)
  const box = toolbar.getBoundingClientRect().width
  return box
    - px(style.paddingLeft)
    - px(style.paddingRight)
    - px(style.borderLeftWidth)
    - px(style.borderRightWidth)
}

const wideTrackMeasurements = new WeakMap<HTMLElement, Map<string, number>>()

/** Read the active foundation and current selected values before choosing fold steps. */
const toolbarStepper = (toolbar: HTMLElement): ((width: number) => ToolbarStep) => {
  const style = getComputedStyle(toolbar)
  const layout = toolbar.dataset.composerLayout
  const tracks = ['add', ...(layout === 'live' ? [] : ['work-in']), 'agent', 'permissions', 'mode', 'extension', 'more', 'context', 'model', 'send']
    .filter((track) => !['permissions', 'mode'].includes(track) || toolbar.querySelector(`[data-composer-track="${track}"]`))
  const measuredWidths = wideTrackMeasurements.get(toolbar) ?? new Map<string, number>()
  for (const trackName of tracks) {
    const track = toolbar.querySelector<HTMLElement>(`[data-composer-track="${trackName}"]`)
    if (!track || track.hasAttribute('data-folded') || track.hasAttribute('data-tight')) continue
    const previousShrink = track.style.flexShrink
    if (trackName === 'work-in') track.style.flexShrink = '0'
    let width = track.getBoundingClientRect().width
    if (trackName === 'send' && track.hasAttribute('data-count-turn-actions')) {
      // Keep the same folds as actions appear and disappear. CSS resolves
      // the registered length for this toolbar's container width.
      width = Math.max(width, px(getComputedStyle(track).getPropertyValue('--composer-turn-actions-width')))
    }
    if (trackName === 'work-in') {
      // The folder's name is the one word in the row that may shorten: it is
      // a name, its whole path is on hover, and the track already lets it
      // shrink. Counted at its full length, a long folder made the agent and
      // the model give up their words in a new conversation, and they came
      // back once it started, so the model moved under the pointer between
      // the two. Counted at the floor it will truncate to, the folder yields
      // first and the controls after it keep the places they have live.
      const floor = px(style.getPropertyValue('--hd-composer-track-work-in-folded'), style)
      const whole = width
      // The worktree word beside it also shortens, but only as a last resort:
      // it is counted whole, so the chips fold before it is cut.
      const folder = track.querySelector('[data-composer-folder-name]')
      for (const word of folder ? [folder] : track.querySelectorAll('[data-composer-yields]'))
        width -= Math.max(0, word.getBoundingClientRect().width - floor)
      measuredWidths.set('work-in-yields', whole - width)
    }
    track.style.flexShrink = previousShrink
    if (trackName === 'permissions') {
      // What the chip takes with its value alone, without the kind word and
      // the gap before the value. A fitted track measures only that; its
      // whole width is that and the kind word as last read, so a value that
      // changes meanwhile is not counted at its old length.
      if (track.hasAttribute('data-fitted')) {
        const kindWord = Math.max(0, (measuredWidths.get('permissions') ?? 0) - (measuredWidths.get('permissions-fitted') ?? 0))
        measuredWidths.set('permissions-fitted', width)
        measuredWidths.set('permissions', width + kindWord)
        continue
      }
      const kind = track.querySelector<HTMLElement>('[data-composer-kind]')
      if (kind) {
        const value = kind.nextElementSibling?.getBoundingClientRect()
        const start = kind.getBoundingClientRect().left
        measuredWidths.set('permissions-fitted', Math.max(0, width - ((value ? value.left : kind.getBoundingClientRect().right) - start)))
      } else {
        measuredWidths.set('permissions-fitted', width)
      }
    }
    if (trackName === 'agent') {
      // What the agent's mark, name and chevron take, beside the whole place a
      // fold gives back. A fitted track measures only the first; its whole
      // place stays as last read.
      if (track.hasAttribute('data-fitted')) {
        measuredWidths.set('agent-fitted', width)
        continue
      }
      const trigger = track.querySelector<HTMLElement>('button')
      if (trigger && trigger.firstElementChild) {
        const inset = getComputedStyle(trigger)
        const words = document.createRange()
        words.setStartBefore(trigger.firstElementChild)
        words.setEndAfter(trigger.lastElementChild!)
        measuredWidths.set('agent-fitted', Math.min(width, words.getBoundingClientRect().width + px(inset.paddingLeft) + px(inset.paddingRight)))
      }
    }
    if (trackName === 'model') {
      // What the model's words take, without the place kept for longer names.
      // A fitted track measures only that; its full place is the kept one, or
      // the words' when they are longer. Left as last read, a name that grew
      // while fitted ("Low", then "Low · Fast") was counted at its old length
      // and the folder's name paid for the difference.
      // Its controls' own boxes: a range over the track's contents measured
      // nothing past the wrapper with no box of its own, so the fitted model
      // was counted some 50px short and the folder's name paid for it.
      const controls = [...track.querySelectorAll<HTMLElement>('button')].map((control) => control.getBoundingClientRect())
      const words = controls.length > 0
        ? Math.max(...controls.map((box) => box.right)) - Math.min(...controls.map((box) => box.left))
        : width
      const label = track.querySelector<HTMLElement>('[data-role="row"]')
      const clipped = label ? Math.max(0, label.scrollWidth - label.clientWidth) : 0
      measuredWidths.set('model-label', label?.scrollWidth ?? 0)
      measuredWidths.set('model-fitted', Math.min(width, words) + clipped)
      if (track.hasAttribute('data-fitted')) {
        measuredWidths.set('model', Math.max(px(style.getPropertyValue(trackToken('model', 'wide')), style), measuredWidths.get('model-fitted')!))
        continue
      }
    }
    measuredWidths.set(trackName, width)
  }
  wideTrackMeasurements.set(toolbar, measuredWidths)
  const extension = toolbar.querySelector<HTMLElement>('[data-composer-track="extension"]')
  const wideWidths = new Map(tracks.map((trackName) => {
    const tokenWidth = px(style.getPropertyValue(trackToken(trackName, 'wide')), style)
    const measured = measuredWidths.get(trackName) ?? 0
    // Content-sized tracks use the actual selected words. A token is the
    // fallback before the first layout, not a minimum reservation that hides
    // a draft pick while the toolbar still has room.
    const contentSized = ['model', 'permissions', 'mode', 'work-in'].includes(trackName)
    const width = trackName === 'extension' && extension?.childElementCount === 0
      ? px(style.getPropertyValue('--hd-composer-track-extension-empty'), style)
      : contentSized && measured > 0 ? measured : Math.max(tokenWidth, measured)
    return [trackName, width]
  }))
  const gap = px(style.columnGap) || px(style.gap)
  // ComposerGap is itself a flex child between the tracks, so there is one
  // more flex gap than there are spaces between the named tracks.
  const gaps = tracks.length * gap
  const total = (widths: ReadonlyMap<string, number>): number =>
    [...widths.values()].reduce((sum, trackWidth) => sum + trackWidth, gaps)
  const sized = (track: string, size: 'folded' | 'tight'): number | undefined => {
    const value = style.getPropertyValue(trackToken(track, size))
    return value.trim() ? px(value, style) : undefined
  }
  const modelPlace = px(style.getPropertyValue(trackToken('model', 'wide')), style)
  const modelFittedFloor = (sized('model', 'folded') ?? 0) + px(style.getPropertyValue('--hd-space-4'), style)
  const modelWordPlace = modelPlace - px(style.getPropertyValue('--hd-space-12'), style)
  const compressModel = layout === 'draft' && (measuredWidths.get('model-label') ?? 0) > modelWordPlace
  const fittedWidth = (track: string, previous: number): number => {
    const fitted = Math.min(previous, measuredWidths.get(`${track}-fitted`) || previous)
    // Count what the fitted track may shrink to when a long draft model
    // would otherwise take the runtime and permission labels off the row.
    return track === 'model' && compressModel ? Math.min(fitted, modelFittedFloor) : fitted
  }
  // The permission kind word is a label, and a label never costs the folder
  // its name: while the word is drawn the folder counts whole ("No folder"
  // read "N…" beside "Permissions Workspace write", blind test round 23).
  const kindWordAt = (stages: readonly FoldStage[]): number =>
    stages.findIndex(([track, size]) => track === 'permissions' && size === 'fitted')
  const yields = measuredWidths.get('work-in-yields') ?? 0
  const stepIn = (stages: readonly FoldStage[], width: number): number => {
    const kindWord = kindWordAt(stages)
    const widths = new Map(wideWidths)
    let step = 0
    for (const [index, [track, size]] of stages.entries()) {
      if (width >= total(widths) + (index <= kindWord ? yields : 0)) break
      if (widths.has(track)) widths.set(track, size === 'fitted'
        ? fittedWidth(track, widths.get(track)!)
        : sized(track, size) ?? sized(track, 'folded') ?? widths.get(track)!)
      step += 1
    }
    return step
  }
  return (width) => {
    const stages = foldStages(layout)
    const step = stepIn(stages, width)
    // The mode gave up its word for the kind word, and the kind word went
    // anyway: fold in the order that keeps the mode's word instead.
    if (stages === DRAFT_FOLD_STAGES && step > kindWordAt(stages)) {
      return { stages: DRAFT_FOLD_STAGES_KEEPING_MODE, step: stepIn(DRAFT_FOLD_STAGES_KEEPING_MODE, width), compressModel }
    }
    return { stages, step, compressModel }
  }
}

/**
 * How narrow the toolbar this control sits in is. The control renders a
 * layout-less wrapper so it can find its toolbar without the toolbar having
 * to know about it. A callback ref, because a control often mounts as
 * nothing — its options arrive after the runtime does — and starts watching
 * only once it has drawn something.
 */
export const useNarrowToolbar = (name: ToolbarTrack): {
  ref: (node: HTMLSpanElement | null) => void
  folded: boolean
  tight: boolean
  fitted: boolean
  compressModel: boolean
} => {
  const menu = useContext(OptionMenuContext)
  const layout = useActiveSession() ? 'live' : 'draft'
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null)
  const ref = useCallback((node: HTMLSpanElement | null) => {
    setToolbar(menu ? null : node?.closest<HTMLElement>('[data-slot="composer-tools"]') ?? node?.parentElement ?? null)
  }, [menu])
  // A step, not a width: set on every frame of a resize, a width would draw
  // the control again on every frame; a step only when one is crossed.
  const [step, setStep] = useState<ToolbarStep>({ stages: foldStages(layout), step: 0 })
  useEffect(() => {
    if (!toolbar) return
    const update = () => {
      const next = toolbarStepper(toolbar)(contentBoxWidth(toolbar))
      const compressModel = name === 'model' && next.compressModel
      setStep((current) => current.stages === next.stages && current.step === next.step && current.compressModel === compressModel
        ? current : { ...next, compressModel })
    }
    update()
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(([entry]) => {
      if (entry) update()
    })
    resizeObserver?.observe(toolbar)
    // A corner without a declared turn width can change the fold threshold
    // even when the toolbar itself stays the same size.
    const corner = toolbar.querySelector('[data-composer-track="send"]')
    if (corner) resizeObserver?.observe(corner)
    // Layout, foundation and viewport changes can alter the threshold without
    // changing this element's width. Re-read and render only across a step.
    const mutationObserver = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
      update()
    })
    const onViewportResize = () => update()
    window.addEventListener('resize', onViewportResize)
    mutationObserver?.observe(toolbar, { attributes: true })
    mutationObserver?.observe(toolbar, { childList: true, subtree: true })
    if (document.documentElement) mutationObserver?.observe(document.documentElement, { attributes: true })
    if (document.body) mutationObserver?.observe(document.body, { attributes: true })
    return () => {
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
      window.removeEventListener('resize', onViewportResize)
    }
  }, [toolbar, layout, name])
  // A step read before the conversation started (or ended) counts in this
  // layout's own order until the next read.
  const stages = (layout === 'live') === (step.stages === FOLD_STAGES) ? step.stages : foldStages(layout)
  const applied = menu ? [] : stages.slice(0, step.step).filter(([track]) => track === name)
  return { ref, folded: applied.some(([, size]) => size !== 'fitted'), tight: applied.some(([, size]) => size === 'tight'),
    fitted: applied.some(([, size]) => size === 'fitted'), compressModel: step.compressModel === true }
}

/** A control's wrapper: no box of its own, just a way to reach the toolbar. */
const InToolbar = ({ refer, children }: { refer: (node: HTMLSpanElement | null) => void; children: ReactNode }) => (
  <span ref={refer} style={{ display: 'contents' }}>
    {children}
  </span>
)

/** Whether this pane's first message is on its way: what it starts with was settled when it was sent. */
const useDraftStarting = (): boolean => {
  const snapshot = useSnapshot(), pane = usePane()
  return snapshot.draftsStarting?.has(draftIdOf(snapshot, pane?.paneId.split(':')[0])) === true
}

/**
 * The option list the composer's controls act on: the live session's, or —
 * before any session exists — the runtime's draft list for the next one.
 * `store.setOption` routes to the matching side, so the controls themselves
 * cannot tell the difference, which is the point.
 */
const useComposerOptions = (): readonly ConfigOption[] | undefined => {
  const session = useActiveSession()
  const { draftOptions, draftApprovals, draftCarried } = useSnapshot()
  const starting = useDraftStarting()
  // Approvals before a session exists is the project's remembered choice, and
  // a permission level may be carried from the project's last conversation.
  const draft = useMemo(() => {
    const options = draftOptions ? withCarriedLevels(withDraftApprovals(draftOptions, draftApprovals), draftCarried) : undefined
    return starting ? options?.map((option) => ({ ...option, disabled: STARTING_PICK })) : options
  }, [draftOptions, draftApprovals, draftCarried, starting])
  return session ? session.options : draft
}

/** One saved-default warning, shared by every option slot. */
const useStaleDefaults = (slot: ComposerOptionSlot): readonly StaleDefault[] => {
  const snapshot = useSnapshot()
  const runtime = useRuntime()?.id
  return (runtime ? snapshot.staleDraftDefaults[runtime] ?? [] : []).filter((one) => slotForCategory(one.category) === slot)
}

/** Why a control is greyed before the runtime has said which controls it has. */
const NOT_REPORTED = 'The runtime has not reported its settings yet'

const DefaultWarning = () => <IssueMark message="Stale saved default" />

const StaleDefaultRows = ({ stale }: { stale: readonly StaleDefault[] }) => {
  const store = useStore()
  const runtime = useRuntime()?.id
  return <>{stale.map((one) => <MenuItem key={one.id} icon={<RetryIcon size={14} />}
    label="Use the runtime’s current value" value={<IssueMark message={`Saved ${one.label}: ${one.valueLabel}. ${one.reason}`} />}
    onSelect={() => { if (runtime) void Promise.resolve(store.clearNewSessionDefault(runtime, one.id)).catch(error => store.resultNotice('warning', error instanceof Error ? error.message : String(error))) }} />)}
    {stale.length > 0 && <MenuSeparator />}
  </>
}

/**
 * A draft whose controls never arrived, for a menu that can ask for them: `ask` reads them unless that is under
 * way. Asking is the person's, so it may start an idle agent.
 */
const useDraftControls = () => {
  const store = useStore()
  const { draftOptions, draftsBeingRead } = useSnapshot()
  const runtime = useRuntime()?.id
  const session = useActiveSession()
  const missing = !session && !draftOptions
  const reading = runtime !== undefined && draftsBeingRead.has(runtime)
  return { missing, reading, ask: () => { if (missing && !reading) void store.loadDraftOptions({ fresh: true }) } }
}

/** A removed setting keeps its warning reachable in the existing track. */
const MissingOptionControl = ({ stale, label, reason, narrow, tight, children }: {
  stale: readonly StaleDefault[]; label: string; reason: string; narrow: boolean; tight: boolean; children: ReactNode
}) => {
  const { missing, reading, ask } = useDraftControls()
  return stale.length > 0 ? (
    <Popover fullWidth tightTrigger={tight} title={`${label} — stale saved default`} drop="up"
      label={<>{!tight && children}<DefaultWarning />{!narrow && <Text role="row">{label}</Text>}{!tight && <Chevron />}</>}>
      {/* A row rather than a read on opening: the answer replaces this control, and would close the menu unasked. */}
      {(close) => <Menu close={close}><StaleDefaultRows stale={stale} /><MenuNote>{reason}</MenuNote>
        {missing && !reading && <MenuItem label="Read its settings" onSelect={ask} />}
      </Menu>}
    </Popover>
  ) : <RefusedComposerControl label={label} reason={reason} narrow={narrow} tight={tight}>{children}</RefusedComposerControl>
}

const UnavailableChoice = ({ option }: { option: ConfigOption }) => option.type === 'select' && !selectedChoice(option)
  ? <MenuItem icon={<ModelIcon size={14} />} label={currentLabel(option)} value={<IssueMark message="This current value is no longer offered." />} disabled onSelect={() => undefined} /> : null

const RefusedComposerControl = ({
  label,
  reason,
  narrow = false,
  tight = false,
  children,
}: { label: string; reason: string; narrow?: boolean; tight?: boolean; children?: ReactNode }) => (
  <RefusedAction reason={reason}>
    <Button
      type="button"
      variant="ghost"
      size={tight ? 'icon-xs' : 'sm'}
      title={narrow ? `${label} — ${reason}` : reason}
      aria-label={label}
      className={tight
        ? 'w-full [&_svg]:shrink-0'
        : 'w-full min-w-0 justify-start overflow-hidden'}
    >
      {children}
      {!narrow && <Text role="row" className="truncate">{label}</Text>}
    </Button>
  </RefusedAction>
)

/**
 * The glyph for a choice, read off what the protocol says about it. A
 * permission's risk picks its shield; a mode is either a plan or a go. A
 * choice the interface cannot place gets none, and the trailing check still
 * says which one is on.
 */
const plans = (choice: OptionChoice | undefined): boolean => choice !== undefined && (/plan/i.test(choice.value) || /plan/i.test(choice.label))
const choiceIcon = (option: ConfigOption, choice: OptionChoice, agent: Brand | null = null): ReactNode => {
  if (option.category === '_permissions') {
    return choice.risk === 'high' ? (
      <ShieldOffIcon size={14} />
    ) : choice.risk === 'elevated' ? (
      <ShieldAlertIcon size={14} />
    ) : (
      <ShieldIcon size={14} />
    )
  }
  if (option.category === 'mode') {
    return plans(choice) ? <PlanIcon size={14} /> : <ZapIcon size={14} />
  }
  // A model wears its maker's mark — Claude's, say, even when Cursor offers it.
  if (option.category === 'model') return <ModelMark model={`${choice.value} ${choice.label}`} agent={agent} size={14} />
  if (option.category === 'thought_level') {
    const word = `${choice.value} ${choice.label}`.toLowerCase()
    if (/max|ultra|xhigh|extreme/.test(word)) return <EffortMaxIcon size={14} />
    if (/high|deep/.test(word)) return <EffortHighIcon size={14} />
    if (/med|mid|standard|default|balanced/.test(word)) return <EffortMediumIcon size={14} />
    if (/low|min|fast|light|quick/.test(word)) return <EffortLowIcon size={14} />
  }
  return undefined
}

/** A control's trigger glyph: the shield in the colour of the current risk. */
const shieldFor = (tone: ReturnType<typeof riskTone>): ReactNode =>
  tone === 'alert' ? <ShieldOffIcon size={13} /> : tone === 'warn' ? <ShieldAlertIcon size={13} /> : <ShieldIcon size={13} />

/**
 * A choice's label, with the warning mark when picking it widens what the
 * agent may do — unless the row's own glyph already says so.
 */
const choiceLabel = (option: ConfigOption, choice: OptionChoice) => (
  <>
    {choice.label}
    {choice.risk === 'high' && choiceIcon(option, choice) === undefined && (
      <AlertIcon size={11} style={{ marginLeft: 2, verticalAlign: -1 }} />
    )}
  </>
)

/**
 * The word a permission level wears when its adapter marks it as the widest
 * (`risk: 'high'`: full access, never asking, bypassing permissions). The
 * menu shows no row icons, so without it nothing in the list set these apart.
 */
const RISKY = <Chip size="sm" tone="danger">Risky</Chip>

/**
 * One select's choices, as radio rows. A disabled choice still lists so the
 * reason can be read; it just refuses clicks. Choices that declare a
 * `group` are listed under it.
 */
const ChoiceRows = ({
  option,
  choices = option.choices,
  marked,
  refused,
}: {
  option: SelectOption
  choices?: readonly OptionChoice[]
  /** The word beside a row, by value: "Default" or "Recommended" (`lib/agent-default`). */
  marked?: ReadonlyMap<string, string>
  refused?: ReadonlySet<string>
}) => {
  const store = useStore()
  const key = useSessionKey()
  const agent = brandForRuntime(useRuntime())
  const groups = new Map<string | undefined, OptionChoice[]>()
  for (const choice of choices) {
    const list = groups.get(choice.group) ?? []
    list.push(choice)
    groups.set(choice.group, list)
  }
  // A whole option refused says why once, above its choices (rule 9).
  return (
    <MenuGroup refusal={option.disabled}>
      {[...groups.entries()].map(([group, list]) => (
        <div key={group ?? ''}>
          {group && <MenuLabel>{group}</MenuLabel>}
          {list.map((choice) => (
            <MenuItem
              key={choice.value}
              icon={choiceIcon(option, choice, agent)}
              selected={choice.value === option.currentValue}
              label={choiceLabel(option, choice)}
              name={option.category === 'model' ? choice.label : undefined}
              badge={refused?.has(choice.value) ? 'Refused' : marked?.get(choice.value)
                ?? (option.category === '_permissions' && choice.risk === 'high' ? RISKY : undefined)}
              /* What a choice means is the hover's to say, and the row's accessible
                 description: a menu is a list of names (rule 9). With every permission
                 level's sentence under it, the menu ran past the window (2026-12-20), so a
                 level says what it lets through on hover, as the chip does, and the widest
                 wear one word instead of a sentence. */
              {...(choice.description ? { title: choice.description } : {})}
              disabled={choice.disabled}
              onSelect={() => void (key ? store.setOption(option.id, choice.value, key) : store.setOption(option.id, choice.value))}
            />
          ))}
        </div>
      ))}
    </MenuGroup>
  )
}

/** One option, whole: its heading, its reason when refused, and its rows. */
const OptionRows = ({ option }: { option: ConfigOption }) => {
  const store = useStore()
  const key = useSessionKey()
  const notes = useRuntime()?.capabilities.optionNotes ? option.notes : undefined
  const { ask, dialog } = useOptionConfirm()
  return (
    <>
      {/* A select's heading names what the rows below are choices *of*; a
          switch is its own heading, and printing the label twice reads as a
          stutter. The reason a switch is greyed rides on the row itself. */}
      {option.type === 'boolean' ? (
        <MenuToggle
          label={option.label}
          title={option.description}
          checked={option.currentValue}
          disabled={option.disabled}
          onChange={(next) => ask(option, next, () => void (key ? store.setOption(option.id, next, key) : store.setOption(option.id, next)))}
        />
      ) : (
        <>
          <MenuLabel>{option.label}</MenuLabel>
          <UnavailableChoice option={option} />
          <ChoiceRows option={option} />
          {notes?.map((note, index) => <MenuNote key={index}>{note}</MenuNote>)}
        </>
      )}
      {dialog}
    </>
  )
}

const ModelMenu = ({ option, marked, refused, folder, close, children }: {
  option: SelectOption | null
  marked?: ReadonlyMap<string, string>
  refused?: ReadonlySet<string>
  /** The project whose default the rows name: asked for when the menu opens, where it is not known. */
  folder: string | undefined
  close: () => void
  children: ReactNode
}) => {
  const store = useStore()
  const key = useSessionKey()
  const [query, setQuery] = useState('')
  useAskAgentStart(useRuntime()?.id, folder)
  if (!option || option.choices.length < FOLD_FROM) return <Menu close={close}>{children}</Menu>
  const needle = query.trim().toLocaleLowerCase()
  const matches = needle ? option.choices.filter(choice =>
    choice.label.toLocaleLowerCase().includes(needle) || choice.value.toLocaleLowerCase().includes(needle),
  ) : option.choices
  const results = matches.length > 0
    ? <ChoiceRows option={option} choices={matches} marked={marked} refused={refused} />
    : <MenuNote>Nothing matches “{query}”.</MenuNote>
  return <Menu close={close}>
    <MenuSearch label="Search models" autoFocus value={query} onChange={setQuery} onKeyDown={event => {
      if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      if (!needle) {
        close()
        return
      }
      const first = matches.find(choice => !choice.disabled)
      if (!first || option.disabled) return
      void (key ? store.setOption(option.id, first.value, key) : store.setOption(option.id, first.value))
      close()
    }} />
    {needle ? results : children}
  </Menu>
}

/** Said where a new chat starts on a level kept from the project's last conversation. */
const CARRIED_NOTE = 'From your last chat in this project.'

/** Permissions and approvals, plus saved presets that set several at once. */
export const PermissionControl = () => {
  const store = useStore(), resting = useContext(RestContext)
  const key = useSessionKey()
  const runtime = useRuntime()?.id
  const snapshot = useSnapshot()
  const lastOn = useActiveSession()?.lastOn
  const { ref, folded, tight, fitted } = useNarrowToolbar('permissions')
  const all = useComposerOptions()
  const slots = optionsBySlot(all)
  const options = slots.permissions
  const stale = useStaleDefaults('permissions')

  if (resting && options.length === 0) return lastOn?.permission || stale.length ? <RestFact stale={stale.length > 0}>{lastOn?.permission ?? 'Permissions'}</RestFact> : null
  if (options.length === 0) {
    // Absent is a fact only once the runtime has reported its controls; before
    // that (a draft still probing, a conversation not opened) nothing is known.
    return (
      <OptionTrack name="permissions" folded={folded} tight={tight}>
        <InToolbar refer={ref}>
          <MissingOptionControl stale={stale} label={lastOn?.permission ?? 'Permissions'} reason={all ? 'This runtime has no permission setting' : NOT_REPORTED} narrow={folded} tight={tight}>
            <ShieldIcon size={13} />
          </MissingOptionControl>
        </InToolbar>
      </OptionTrack>
    )
  }

  const tone = riskTone(options)
  const { presets, preset, first, word: current } = namedPermission(all, runtime, snapshot.customPresets)
  if (resting) return current && (stale.length || current !== 'Permissions') ? <RestFact stale={stale.length > 0} {...(tone === 'calm' ? {} : { tone: tone === 'alert' ? 'danger' : 'warning' })}>{current}</RestFact> : null
  // What the chosen mode does, on hover: a chip reading "Auto" said nothing
  // about what Auto lets through until the menu was opened (blind test round
  // 6, G5). The runtime's own words, in `title` rather than a second line.
  const meaning = preset?.description ?? (first?.type === 'select' ? selectedChoice(first)?.description : first?.description)
  // Where the next conversation's value comes from. A pick before the first
  // message becomes the agent's default (`#setDraftOption`). A level picked
  // in a running conversation is kept for the project's next one only when
  // its adapter vouches it is no wider than the agent's own start (blind
  // test round 23, `lib/carried-levels`), and a draft that starts on one says
  // so. Approvals is kept per project.
  const live = key !== null && snapshot.sessions.has(key)
  const carried = !live && options.some((option) => snapshot.draftCarried?.[option.id] !== undefined)
  const origin = first?.id === HOST_APPROVALS_OPTION_ID
    ? 'Kept for this project: its next conversation starts on the same choice.'
    : live
      ? 'A level no wider than the agent’s default is where this project’s next conversation starts too. Settings › New conversations sets a default for every project.'
      : carried
        ? CARRIED_NOTE + ' Settings › New conversations sets a default for every project.'
        : 'New conversations with this agent start on this choice. Settings › New conversations sets it too.'
  // Whom the setting is for, said once at the top of its menu: the chip never
  // said whether it moved this chat or every chat (blind test round 24). One
  // line for the group, not a hint on every row (AGENTS.md rule 9), and a few
  // words: how a level carries to the next chat is `origin`, on the chip's
  // hover and in its accessible description (2026-12-20).
  const scope = first?.id === HOST_APPROVALS_OPTION_ID
    ? 'For this project.'
    : live
      ? 'For this chat.'
      : carried
        ? CARRIED_NOTE
        : 'For this chat and new chats with this agent.'
  // Name and hover both open on "Permissions:", so a chip reading only "Auto"
  // says which setting it is before what it is set to (blind test round 18).
  const what = current && current !== 'Permissions' && meaning ? `Permissions: ${current} — ${meaning}`
    : current && current !== 'Permissions' ? `Permissions: ${current} — what the runtime may do` : 'Permissions: what the runtime may do'

  return (
    <OptionTrack name="permissions" folded={folded} tight={tight} contentSized={!folded && !tight} fitted={fitted}>
      <InToolbar refer={ref}>
        <OptionPopover
          fullWidth
          tightTrigger={tight}
          aria-label={`Permissions: ${current && current !== 'Permissions' ? current : 'what the runtime may do'}`}
          title={`${what}\n${origin}`}
          drop="up"
          align="left"
          tone={tone}
          label={
            <>
              {(!tight || stale.length === 0) && shieldFor(tone)}
              {stale.length > 0 && <DefaultWarning />}
              {/* The setting's kind, quieter than its value, while the row has room
                  for it; the accessible name already opens on it. */}
              {!folded && !fitted && current && current !== 'Permissions' && <Text role="muted" aria-hidden data-composer-kind="">Permissions</Text>}
              {!folded && <Text role="row" className="truncate">{current}</Text>}
              {!tight && <Chevron />}
            </>
          }
         panelWidth="wide" icons="none">
          {(close) => (
            <Menu close={close}>
              <MenuNote>{scope}</MenuNote>
              <StaleDefaultRows stale={stale} />
              {presets.length > 0 && (
                <>
                  <MenuLabel>Preset</MenuLabel>
                  {presets.map((entry) => (
                    <MenuItem
                      key={entry.id}
                      icon={<PresetIcon size={14} />}
                      selected={entry.id === preset?.id}
                      label={entry.name}
                      title={entry.description}
                      onSelect={() => void (key ? store.applyPreset(entry, key) : store.applyPreset(entry))}
                    />
                  ))}
                </>
              )}
              {options.map((option) => (
                <OptionRows key={option.id} option={option} />
              ))}
            </Menu>
          )}
        </OptionPopover>
      </InToolbar>
    </OptionTrack>
  )
}

/**
 * How many models sit on the first level before the rest fold into "More
 * models" — and the fold only happens when it hides at least two, since a
 * submenu holding one row is longer than the row.
 */
const FEATURED_MODELS = 4
const FOLD_FROM = FEATURED_MODELS + 2
const DRAFT_MODEL_SCOPE = 'Sets the model for this and future new conversations with this agent.'

/** Keep the current choice and one explicitly free choice within one click. */
const modelMenuLevels = (choices: readonly OptionChoice[], currentValue?: string): {
  featured: readonly OptionChoice[]
  rest: readonly OptionChoice[]
} => {
  if (choices.length < FOLD_FROM) return { featured: choices, rest: [] }
  const free = choices.find(choice => !choice.disabled && /\bfree\)?$/i.test(choice.label.trim()))
  const kept = choices.filter(choice => choice.value === currentValue || choice === free)
  const featured = new Set([...kept, ...choices.filter(choice => !kept.includes(choice)).slice(0, FEATURED_MODELS - kept.length)])
  return {
    featured: choices.filter(choice => featured.has(choice)),
    rest: choices.filter(choice => !featured.has(choice)),
  }
}

/**
 * Model and reasoning in one control, on more than one level.
 *
 * The first level is the short list — the handful of models most turns
 * use, each with the line its runtime wrote about it — and the current one
 * is always among them, even when it lives in the long tail. Below a line,
 * one row per way the runtime lets the model think harder: a select opens
 * beside the menu with its choices, a switch flips in place. The long tail
 * of models, and the model routes a draft may start on, each open beside
 * the menu too. Three questions, one place, no level more than a hover away.
 *
 * Every row is declared by the runtime: a model list with no effort makes a
 * menu with no effort row, not a greyed one. Nothing here names a vendor.
 */
export const ModelControl = ({ openRef }: { readonly openRef?: Ref<() => void> } = {}) => {
  const store = useStore(), resting = useContext(RestContext)
  const key = useSessionKey()
  const snapshot = useSnapshot()
  const { ref, folded, tight, fitted, compressModel } = useNarrowToolbar('model')
  const session = useActiveSession()
  const refused = useMemo(() => {
    const refused = new Set<string>()
    for (const turn of session?.turns ?? []) {
      if (!turn.model) continue
      if (turn.status === 'failed' && turn.error?.code === 'modelUnavailable') refused.add(turn.model)
      if (turn.status === 'completed') refused.delete(turn.model)
    }
    return refused
  }, [session?.turns])
  const agent = brandForRuntime(useRuntime())
  const all = useComposerOptions()
  const { ask, dialog } = useOptionConfirm()
  const runtime = useRuntime()?.id
  const agentName = useRuntime()?.presentation.name
  // The agent refused to open a conversation for want of a model: the picker
  // says so in the runtime's own sentence rather than wait on a list that is
  // not coming. A session already open keeps its own control.
  const modelsUnavailable = useRuntime()?.modelsUnavailable
  const noModels = session ? undefined : modelsUnavailable
  const slots = optionsBySlot(all)
  const stale = useStaleDefaults('model')
  // A model picked from the catalogue while this folder's list is still being read (below). It belongs to the
  // folder and agent it was picked for: another folder starts with nothing picked.
  const [picked, setEarlyPick] = useState<{ readonly where: string; readonly id: string } | null>(null)
  // Whether the waiting menu is open. While it is, it stays the waiting menu
  // even after the folder's list arrives: swapping the rows under an open menu
  // moved them under the pointer, and a click meant for Haiku landed on Opus
  // (blind test round 26). The loaded menu is there the next time it opens.
  const [waitingOpen, setWaitingOpen] = useState(false)
  const where = `${runtime ?? ''}\n${snapshot.workspace?.path ?? ''}`
  const draft = useDraftControls()
  const sending = useDraftStarting() && !session
  const earlyPick = picked?.where === where ? picked.id : null
  const models = slots.model.filter((option) => option.category === 'model')
  const levels = slots.model.filter((option) => option.category === 'thought_level')
  // A faster lane for the model — chosen here, beside what it speeds up, and
  // named on the trigger only while it is in use, since that is when it costs.
  const speeds = slots.model.filter((option) => option.category === '_speed')
  const lanes = speeds.flatMap((option) => { const lane = speedInUse(option); return lane ? [lane] : [] })
  // The picker offers what Settings left in it. The model a session is
  // already on is never hidden from its own control — a row you cannot see
  // is a setting you cannot read back.
  const hidden = runtime ? (snapshot.hiddenModels[runtime] ?? []) : []
  const first = models[0]
  // Judged over everything the runtime offers, not what Settings left in the
  // picker, so hiding a model never changes how the others are named.
  const compact = first?.type === 'select' ? withoutSharedProvider(first) : null
  const provider = compact?.provider
  const full = compact?.option ?? first
  const offered =
    full && full.type === 'select' && hidden.length > 0
      ? {
          ...full,
          choices: full.choices.filter(
            (choice) => !hidden.includes(choice.value) || choice.value === full.currentValue,
          ),
        }
      : full
  // One model, one row and one name: a runtime that offers it under two
  // values names both the same, and the trigger and the menu then agree.
  const model = offered?.type === 'select' ? withoutRepeatedNames(offered) : offered
  // What the agent starts with here when nobody chooses, and what its
  // maker recommends: two facts, each with its own word. The first is
  // not said before the agent has said it.
  const folder = defaultsFolder(snapshot, session)
  const byDefault = runtime ? agentDefault(snapshot.startModels?.[startKey(runtime, folder)], snapshot.models ?? []) : null
  const marks = offered?.type === 'select' && model?.type === 'select' ? modelMarks(byDefault, offered.choices, model.choices) : undefined
  // An effort belongs to its model, so the default one is named only beside the default model.
  const effortDefault = offered?.type === 'select' && isDefaultModel(byDefault, offered.currentValue, offered.choices) ? byDefault : null
  // A new conversation's agent can take seconds to say what it offers — one
  // that has only just been picked is still starting. A greyed control read
  // as broken; this one opens, and says what it is waiting for. It names a
  // model only when it is the person's own remembered pick, or what this agent
  // last answered for this project (`lib/last-models`): the catalogue's
  // default was read in another folder, and the agent's default for this one
  // can differ, so the chip read "Sonnet 5.5" and then, on its own, "Opus
  // 5.5" (blind test round 17). The same tree as the loaded control below,
  // so a menu opened while waiting stays open when the list arrives.
  if (waitingOpen || (!model && !session && (noModels || (!all && stale.length === 0 && snapshot.health?.state !== 'unavailable')))) {
    const saved = Object.values(snapshot.draftValues ?? {})
    const catalogue = snapshot.models ?? []
    const earlyLabels = compactModelLabels(catalogue.map(one => one.displayName))
    const earlyChoices = catalogue.map((one, index) => ({ value: one.id, label: earlyLabels.labels[index]! }))
    const listed = earlyChoices.find(one => one.value === earlyPick) ?? earlyChoices.find(one => saved.includes(one.value))
    const last = listed || earlyPick !== null ? null : draftLastModel(snapshot)
    const known = listed ? { id: listed.value, name: listed.label } : last ? { id: last.id, name: last.label } : null
    // Reading this folder's list opens a conversation on the agent, which can
    // take seconds (blind test round 18). The catalogue the desk already holds
    // is offered meanwhile, so a pick need not wait for it: it goes through the
    // same draft pick as the loaded menu and applies when the list arrives.
    // Nothing is marked as the default — that is this folder's answer to give.
    // One row per name, as the loaded menu lists them: a catalogue can carry
    // the agent's default alias beside the model it stands for, and both read
    // the same ("Opus 5.5" twice, round 26). Folded the way the loaded menu
    // folds, so the short list is the shape it will have.
    const named = new Set<string>()
    const early = earlyPick === null ? earlyChoices.filter((one) => {
      if (hidden.includes(one.value) || named.has(one.label)) return false
      named.add(one.label)
      return true
    }) : []
    const earlyLevels = modelMenuLevels(early)
    const earlyRow = (one: OptionChoice) => (
      <MenuItem
        key={one.value}
        icon={<ModelMark model={`${one.value} ${one.label}`} agent={agent} size={14} />}
        label={one.label}
        name={one.label}
        title="Applied when the model list for this folder is ready."
        disabled={sending ? STARTING_PICK : false}
        onSelect={() => {
          const pick = { where, id: one.value }
          setEarlyPick(pick)
          // Once the agent has answered, the draft's own picks name it, or it was refused and is not named at all.
          void Promise.resolve(store.setOption('model', one.value)).finally(() => setEarlyPick(current => current === pick ? null : current))
        }}
      />
    )
    const starting = !snapshot.health || snapshot.health.state === 'starting'
    const waitingFor = noModels ? noModels : starting
      ? `${agentName ?? 'The runtime'} is starting. Its models appear here when it is ready.`
      : draft.reading ? `Reading the models ${agentName ?? 'the runtime'} offers…`
        : `${agentName ?? 'The runtime'} has not listed its models.`
    return (
      <OptionTrack name="model" folded={folded} tight={tight} contentSized={!folded && !tight} fitted={fitted}>
        <InToolbar refer={ref}>
          {dialog}
          <OptionPopover
            fullWidth={folded || tight}
            tightTrigger={tight}
            aria-label={known?.name ?? 'Model and reasoning'}
            title={`${known ? `${known.name} · ` : ''}Model and reasoning — ${waitingFor}`}
            drop="up"
            label={
              <>
                {!folded && (known ? <ModelMark model={`${known.id} ${known.name}`} agent={agent} size={13} /> : <ModelIcon size={13} />)}
                <Text role="row" truncate data-composer-compressed-model={compressModel || undefined}><bdi>{known?.name ?? (noModels ? 'No models' : 'Model')}</bdi></Text>
                <Chevron />
              </>
            }
            panelWidth="wide" icons="none"
            onOpenChange={(open) => {
              setWaitingOpen(open)
              if (open) draft.ask()
            }}>
            {(close) => (
              <Menu close={close}>
                {early.length > 0 && <MenuNote>{DRAFT_MODEL_SCOPE}</MenuNote>}
                {early.length > 0 && earlyLabels.provider && <MenuLabel>{earlyLabels.provider}</MenuLabel>}
                {earlyLevels.featured.map(earlyRow)}
                {earlyLevels.rest.length > 0 && (
                  <Submenu icon={<ModelIcon size={14} />} label="More models" value={`${earlyLevels.rest.length}`} wide icons="none">
                    {earlyLabels.provider && <MenuLabel>{earlyLabels.provider}</MenuLabel>}
                    {earlyLevels.rest.map(earlyRow)}
                  </Submenu>
                )}
                <MenuNote>{waitingFor}</MenuNote>
                {draft.missing && !draft.reading && !starting && !noModels && <MenuItem label="Try again" keepOpen onSelect={draft.ask} />}
                {runtime && (
                  <MenuItem
                    icon={<SlidersIcon size={14} />}
                    label="Manage models…"
                    title="Choose which of this runtime's models the picker offers."
                    onSelect={() => store.askSettings('models')}
                  />
                )}
              </Menu>
            )}
          </OptionPopover>
        </InToolbar>
      </OptionTrack>
    )
  }
  const lastModel = session?.lastOn?.model ? [session.lastOn.model, session.lastOn.effort].filter(Boolean).join(' ') : session?.settings?.model
  if (resting && !model) return lastModel || stale.length ? <RestFact stale={stale.length > 0}>{lastModel || 'Model'}</RestFact> : null
  if (!model) {
    return (
      <OptionTrack name="model" folded={folded} tight={tight}>
        <InToolbar refer={ref}>
          <MissingOptionControl stale={stale} label={lastModel || 'Model'} reason={all ? 'This runtime has no model setting' : NOT_REPORTED} narrow={false} tight={false}>
            {!folded && <ModelIcon size={13} />}
          </MissingOptionControl>
        </InToolbar>
      </OptionTrack>
    )
  }
  const levelSelects = levels.filter((option): option is SelectOption => option.type === 'select')
  const levelToggles = levels.filter((option) => option.type === 'boolean')
  const firstLevel = levelSelects[0]
  const firstEfforts = effortRows(firstLevel?.choices ?? [], effortDefault)

  // Routes are a start-time decision: they appear before a session exists and
  // ride `session/create`; a live session keeps whatever it started on.
  const routes = !session ? snapshot.routes : []
  const activeRoute = snapshot.routes.find((route) => route.id === snapshot.draftRouteId)
  // What the trigger says: the model — or the route a draft will start on —
  // and how hard it thinks.
  const unavailable = model.type === 'select' && !selectedChoice(model)
  const name = !session && activeRoute ? activeRoute.name : model.type === 'select' ? selectedChoice(model)?.label ?? model.currentValue : model.label
  const effort = firstLevel && !activeRoute ? currentLabel(firstLevel) : null
  if (resting) return <RestFact stale={stale.length > 0} {...(unavailable ? { tone: 'warning' } : {})}>{[name, effort].filter(Boolean).join(' ')}</RestFact>
  const statuses = [...new Set((all ?? []).flatMap((option) => option.modelStatus ? [option.modelStatus] : []))]

  // The short list: the first few the runtime offers, plus the current one.
  const { featured, rest } = model.type === 'select' ? modelMenuLevels(model.choices, model.currentValue) : { featured: [], rest: [] }

  return (
    <OptionTrack name="model" folded={folded} tight={tight} contentSized={!folded && !tight} fitted={fitted}>
      <InToolbar refer={ref}>
        {dialog}
        {/* With its words showing, the picker is only as wide as they are and
            sits at the end of the model's place, beside Send, so the words
            stay where they were when that place widens or narrows: when a
            new conversation starts, or the agent names its model. */}
        <OptionPopover
          openRef={openRef}
          fullWidth={folded || tight}
          tightTrigger={tight}
          aria-label={[name, unavailable && 'Unavailable', levelWorthNaming(effort) && effort, ...lanes, ...statuses].filter(Boolean).join(' ')}
          title={[name, unavailable && 'Unavailable', levelWorthNaming(effort) && effort, ...lanes, ...statuses, 'Model and reasoning'].filter(Boolean).join(' · ')}
          drop="up"
          label={
            <>
              {!folded && (!session && activeRoute ? (
                <RouteIcon size={13} />
              ) : model.type === 'select' && selectedChoice(model) ? (
                <ModelMark
                  model={`${selectedChoice(model)?.value ?? ''} ${currentLabel(model)}`}
                  agent={agent}
                  size={13}
                />
              ) : (
                <ModelIcon size={13} />
              ))}
              {stale.length > 0 && <DefaultWarning />}
              {/* The model reads as the subject, its effort as the qualifier. */}
              <Text role="row" truncate data-composer-compressed-model={compressModel || undefined}><bdi>{name}</bdi></Text>
              {unavailable && !folded && <Chip tone="warning" size="sm" variant="quiet">Unavailable</Chip>}
              {(levelWorthNaming(effort) || lanes.length > 0) && !folded && !unavailable && (
                <Text ink="muted">{[levelWorthNaming(effort) && effort, ...lanes].filter(Boolean).join(' · ')}</Text>
              )}
              <Chevron />
            </>
          }
         panelWidth="wide" icons="none">
          {(close) => (
            <ModelMenu close={close} option={model.type === 'select' ? model : null} marked={marks} refused={refused} folder={folder}>
              <StaleDefaultRows stale={stale} />
              {statuses.length > 0 && <MenuLabel>{name} {statuses.map((status) =>
                <Chip key={status} tone="neutral">{status}</Chip>)}</MenuLabel>}
              {model.type === 'select' ? (
                <>
                  {!session && !model.disabled && <MenuNote>{DRAFT_MODEL_SCOPE}</MenuNote>}
                  <UnavailableChoice option={model} />
                  <MenuGroup refusal={model.disabled}>
                    {provider && <MenuLabel>{provider}</MenuLabel>}
                    <ChoiceRows option={model} choices={featured} marked={marks} refused={refused} />
                  </MenuGroup>
                </>
              ) : (
                <OptionRows option={model} />
              )}
              {/* Other model selects a runtime might declare — rare, but declared is declared. */}
              {models.slice(1).map((option) => (
                <OptionRows key={option.id} option={option} />
              ))}

              {(levels.length > 0 || speeds.length > 0 || rest.length > 0 || routes.length > 0) && <MenuSeparator />}

              {levelSelects.map((option, index) => (
                <Submenu
                  key={option.id}
                  icon={<BrainIcon size={14} />}
                  label={option.label}
                  title={option.description}
                  value={currentLabel(option)}
                  disabled={option.disabled}

                 wide icons="none">
                  <UnavailableChoice option={option} />
                  {index === 0 ? <ChoiceRows option={option} choices={firstEfforts.choices} marked={firstEfforts.marks} /> : <ChoiceRows option={option} />}
                  {/* Switches about thinking ride with the first effort select. */}
                  {index === 0 && levelToggles.length > 0 && <MenuSeparator />}
                  {index === 0 &&
                    levelToggles.map((toggle) =>
                      toggle.type === 'boolean' ? (
                        <MenuToggle
                          key={toggle.id}
                          label={toggle.label}
                          title={toggle.description}
                          checked={toggle.currentValue}
                          disabled={toggle.disabled}
                          onChange={(next) =>
                            ask(toggle, next, () => void (key ? store.setOption(toggle.id, next, key) : store.setOption(toggle.id, next)))
                          }
                        />
                      ) : null,
                    )}
                </Submenu>
              ))}
              {levelSelects.length === 0 &&
                levelToggles.map((toggle) =>
                  toggle.type === 'boolean' ? (
                    <MenuToggle
                      key={toggle.id}
                      label={toggle.label}
                      title={toggle.description}
                      checked={toggle.currentValue}
                      disabled={toggle.disabled}
                      onChange={(next) => ask(toggle, next, () => void (key ? store.setOption(toggle.id, next, key) : store.setOption(toggle.id, next)))}
                    />
                  ) : null,
                )}

              {speeds.map((option) =>
                option.type === 'select' ? (
                  <Submenu
                    key={option.id}
                    icon={<SpeedIcon size={14} />}
                    label={option.label}
                    title={option.description}
                    value={currentLabel(option)}
                    disabled={option.disabled}
                    wide icons="none">
                    <UnavailableChoice option={option} />
                    <ChoiceRows option={option} />
                  </Submenu>
                ) : (
                  <MenuToggle
                    key={option.id}
                    label={option.label}
                    title={option.description}
                    checked={option.currentValue}
                    disabled={option.disabled}
                    onChange={(next) => ask(option, next, () => void (key ? store.setOption(option.id, next, key) : store.setOption(option.id, next)))}
                  />
                ),
              )}

              {rest.length > 0 && model.type === 'select' && (
                <Submenu icon={<ModelIcon size={14} />} label="More models" value={`${rest.length}`}  wide icons="none">
                  <MenuGroup refusal={model.disabled}>
                    {provider && <MenuLabel>{provider}</MenuLabel>}
                    <ChoiceRows option={model} choices={rest} marked={marks} refused={refused} />
                  </MenuGroup>
                </Submenu>
              )}

              {routes.length > 0 && (
                <Submenu
                  icon={<RouteIcon size={14} />}
                  label="Model route"
                  value={activeRoute ? activeRoute.name : 'Direct'}
                  title="On another provider the runtime loses web search, subagent fan-out and reasoning display, and its system prompt is tuned for its own models. Expect rougher results."

                 wide icons="none">
                  <MenuItem
                    selected={snapshot.draftRouteId === null}
                    label="Direct"
                    title="The backend's own provider and account."
                    onSelect={() => store.setDraftRoute(null)}
                  />
                  {routes.map((route) => (
                    <MenuItem
                      key={route.id}
                      selected={snapshot.draftRouteId === route.id}
                      label={route.name}
                      title={route.usable === false ? undefined : route.endpoint}
                      value={route.usable === false && route.reason ? <IssueMark message={route.reason} /> : undefined}
                      disabled={route.usable === false}
                      onSelect={() => store.setDraftRoute(route.id)}
                    />
                  ))}
                </Submenu>
              )}

              <MenuSeparator />
              {/* The only honest answer when the model you want is not on the
                  list — the list is a setting, not the catalogue. */}
              {runtime && (
                <MenuItem
                  icon={<SlidersIcon size={14} />}
                  label="Manage models…"
                  title="Choose which of this runtime's models the picker offers."
                  onSelect={() => store.askSettings('models')}
                />
              )}
              <RuntimeBuildNote />
            </ModelMenu>
          )}
        </OptionPopover>
      </InToolbar>
    </OptionTrack>
  )
}

/**
 * Which build this list came from, at the foot of the menu. When a newer one
 * is available, its install action is one row and the command stays in the
 * title. The list is whatever the running agent declared; a model that is
 * "missing" is nearly always an agent that is behind.
 */
const RuntimeBuildNote = () => {
  const store = useStore()
  const refreshing = useSnapshot().catalogRefreshing
  const runtime = useRuntime()
  const version = describeVersion(runtime)
  const checked = describeChecked(runtime)
  const update = describeUpdate(runtime)
  if (!version && !update) return null
  const build = version ? `${version}${checked ? ` · ${checked}` : ''}` : null
  return (
    <>
      <MenuItem
        icon={<RetryIcon size={14} />}
        label={refreshing ? 'Refreshing models…' : 'Refresh models'}
        title={['Ask the runtime again what it offers; picks up models added since.', build].filter(Boolean).join('\n')}
        busy={refreshing}
        onSelect={() => void store.refreshCatalog(undefined, { pressed: true })}
      />
      {update && <MenuItem
        label={`Update ${runtime.presentation.name} to ${runtime.update?.version ?? ''}`}
        title={update.command ?? update.url ?? undefined}
        onSelect={() => {
          if (update.command) void navigator.clipboard?.writeText(update.command)
          else if (update.url) void openExternal(update.url)
        }}
      />}
    </>
  )
}

/** The runtime's collaboration modes — plan first, act directly, whatever it offers. */
export const ModeControl = () => {
  const menu = useContext(OptionMenuContext), resting = useContext(RestContext)
  const { ref, folded, tight } = useNarrowToolbar('mode')
  const live = Boolean(useActiveSession())
  const all = useComposerOptions()
  const modes = optionsBySlot(all).mode
  const stale = useStaleDefaults('mode')
  const mode = modes[0]
  // Only the mode that keeps a message from doing anything: the rest is what a message is expected to do.
  if (resting) return stale.length ? <RestFact stale>{mode?.type === 'select' ? currentLabel(mode) : 'Mode'}</RestFact>
    : mode?.type === 'select' && plans(selectedChoice(mode)) ? <RestFact>{currentLabel(mode)}</RestFact> : null
  if (!mode) {
    if (stale.length === 0) return null
    return (
      <OptionTrack name="mode" folded={folded} tight={tight}>
        <InToolbar refer={ref}>
          <MissingOptionControl stale={stale} label="Mode" reason="This runtime has no mode setting" narrow={folded} tight={tight}>
            <ZapIcon size={13} />
          </MissingOptionControl>
        </InToolbar>
      </OptionTrack>
    )
  }
  const current = mode.type === 'select' ? selectedChoice(mode) : undefined
  const label = mode.type === 'select' ? currentLabel(mode) : mode.label
  // Name and hover open on the setting's own name, the way Permissions does,
  // so two adjacent chips reading "Auto" and "Act" say which is which
  // (blind test round 20, G5); what the choice means follows on hover.
  const named = `Collaboration mode: ${label}`
  const what = current?.description ? `${named} — ${current.description}` : named
  const singleValue = !menu && mode.type === 'select' && mode.choices.length === 1 && current !== undefined && stale.length === 0
  // A single value has no menu, so it has no chevron to give up: in a new
  // conversation it folds to its mark and leaves at the tightest width, but in
  // a conversation — where it is a fact about the turns already sent — it keeps
  // its whole word while folded and its mark once tight, never nothing at all.
  const showFoldedMark = singleValue && (live ? tight : folded && !tight)

  return (
    <OptionTrack name="mode" folded={folded} tight={tight} contentSized={singleValue && !tight && (!folded || live)}>
      <InToolbar refer={ref}>
        {singleValue ? (
          /* The same mark and word as a mode with a menu, without the chevron that would promise one. */
          !showFoldedMark && tight ? null : <ComposerFact icon={choiceIcon(mode, current)} title={what} folded={showFoldedMark}>{label}</ComposerFact>
        ) : <OptionPopover
          fullWidth
          tightTrigger={tight}
          aria-label={named}
          title={what}
          drop="up"
          align="left"
          label={
            <>
              {(!tight || stale.length === 0) && (current ? choiceIcon(mode, current) : <ZapIcon size={13} />)}
              {stale.length > 0 && <DefaultWarning />}
              {!folded && <Text role="row" className="truncate">{label}</Text>}
              {!tight && <Chevron />}
            </>
          }
         panelWidth="wide" icons="none">
          {(close) => (
            <Menu close={close}>
              <StaleDefaultRows stale={stale} />
              {modes.map((option) => (
                <OptionRows key={option.id} option={option} />
              ))}
            </Menu>
          )}
        </OptionPopover>}
      </InToolbar>
    </OptionTrack>
  )
}

/** Everything the runtime declared that has no dedicated place. */
export const MoreControl = () => {
  const { ref, folded, tight } = useNarrowToolbar('more')
  const all = useComposerOptions()
  const others = optionsBySlot(all).more
  const stale = useStaleDefaults('more')

  return (
    <OptionTrack name="more" folded={folded} tight={tight}>
      <InToolbar refer={ref}>
        {(others.length > 0 || stale.length > 0) && (
          <OptionPopover
            fullWidth
            tightTrigger={tight}
            title="More options"
            drop="up"
            label={
              <>
                {(!tight || stale.length === 0) && <SlidersIcon size={13} />}
                {stale.length > 0 && <DefaultWarning />}
                {!folded && <Text role="row" className="truncate">More</Text>}
                {!tight && <Chevron />}
              </>
            }
           panelWidth="wide" icons="none">
            {(close) => (
              <Menu close={close}>
                <StaleDefaultRows stale={stale} />
                {others.map((option) => (
                  <OptionRows key={option.id} option={option} />
                ))}
              </Menu>
            )}
          </OptionPopover>
        )}
      </InToolbar>
    </OptionTrack>
  )
}

/**
 * A consequence the seat label alone cannot carry: something this Agent
 * declared did not load. Silent when everything loaded (nothing to earn a
 * line over) and silent when nothing was ever declared — the plain path
 * stays plain.
 */
const attachmentsHint = (record: SeatAttachmentsRecord | null): string | undefined => {
  if (!record) return undefined
  const notLoaded = record.declarations.length - record.results.filter((one) => one.status === 'loaded').length
  if (notLoaded <= 0) return undefined
  return notLoaded === 1 ? '1 attachment did not load' : `${notLoaded} attachments did not load`
}

/**
 * What this seat's frozen attachments say, read by its own immutable Seat
 * ID — never guessed from the session's current settings, which can outlive
 * the seat that actually opened it. `null` throughout for a plain
 * conversation, so it asks the store for nothing.
 */
const useSeatAttachmentsHint = (session: ReturnType<typeof useActiveSession>, seated: boolean): string | undefined => {
  const store = useStore()
  const runtime = session?.runtime ?? null
  const id = session?.id ?? null
  const [read, setRead] = useState<{ readonly key: string; readonly hint: string | undefined } | null>(null)
  const key = runtime && id ? `${runtime}:${id}` : null
  useEffect(() => {
    if (!runtime || !id || !seated || !key) return
    let live = true
    store.seatRecord(runtime, id).then(
      (record) => record && store.readSeatAttachments(record.id),
      () => null,
    ).then(
      (attachments) => { if (live) setRead({ key, hint: attachmentsHint(attachments) }) },
      () => { if (live) setRead({ key, hint: undefined }) },
    )
    return () => { live = false }
  }, [store, runtime, id, seated, key])
  return key && read?.key === key ? read.hint : undefined
}

/**
 * The agents installed on this Mac that the desk has not added yet, each one
 * Add away (the welcome's and Settings › Runtimes' own detection and add),
 * offered under a draft's Start with. The one added also starts the draft,
 * since that is why it was pressed. The menu stays open while it is added, so
 * the row the person pressed turns into the runtime they wanted in place.
 * A conversation offers the same agents inside its own new-chat choices
 * instead (`ConversationAgentRows`).
 */
const InstalledOfferRows = () => {
  const store = useStore()
  const snapshot = useSnapshot()
  const installed = useInstalledAgents(store, snapshot.runtimes)
  if (installed.offers.length === 0) return null
  return (
    <>
      <MenuSeparator />
      <MenuLabel>Installed on this Mac, not added yet</MenuLabel>
      {/* What Add changes is the same for every row, so it is said once over
          them: a person could not tell whether Add installs something or what it changes. */}
      <MenuNote>Add puts it among your agents here, using its own sign-in, and starts this chat with it. Nothing is installed.</MenuNote>
      {installed.offers.map((offer) => (
        <MenuItem
          key={offer.key}
          icon={<RuntimeMark runtime={{ id: runtimeId(offer.key), presentation: offer }} />}
          label={offer.name}
          value={<Text role="meta">{installed.busy === offer.key ? 'Adding…' : 'Add'}</Text>}
          title={`Adds ${offer.name} to your agents here, using its own sign-in, and starts this conversation with it. Nothing is installed.`}
          busy={installed.busy !== null && installed.busy !== offer.key}
          keepOpen
          onSelect={() => {
            if (installed.busy !== null) return
            void installed.add(offer.key).then((added) => {
              if (!added || store.getSnapshot().activeRuntime === added) return
              // For this chat alone, as choosing it under Switch agent (#2421).
              void store.selectRuntime(added, { thisChat: true })
            }).catch(() => {
              // The add says why it failed where adding an agent always does;
              // the row goes back to Add and the draft keeps its agent.
            })
          }}
        />
      ))}
    </>
  )
}

/**
 * A conversation's ways onto another agent. A conversation keeps its agent —
 * every vendor owns its own threads — so moving on is a new chat, empty or
 * carrying this one's history. An agent installed on this Mac but not added
 * yet is a choice in those same lists rather than an Add elsewhere that the
 * person must then turn into a new chat themselves: choosing it adds it (a
 * local registration — nothing is installed or changed) and goes straight on
 * with what was chosen, so a hand-off still asks what to carry.
 */
const ConversationAgentRows = ({
  others,
  label,
  warm,
  onEmpty,
  onHandoff,
  onAdded,
  switchTo,
}: {
  readonly others: readonly RuntimeInfo[]
  readonly label: (entry: RuntimeInfo) => string
  readonly warm: (runtime: RuntimeId) => void
  readonly onEmpty: (runtime: RuntimeId) => void
  readonly onHandoff: (runtime: RuntimeId) => void
  readonly onAdded: (runtime: RuntimeId, then: 'empty' | 'handoff') => void
  readonly switchTo: ReactNode
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const installed = useInstalledAgents(store, snapshot.runtimes)
  const offers = installed.offers
  const addThen = (key: string, then: 'empty' | 'handoff'): void => {
    void installed.add(key).then((added) => { if (added) onAdded(added, then) }).catch(() => {
      // The add says why it failed where adding an agent always does; this chat is untouched.
    })
  }
  const offerRows = (then: 'empty' | 'handoff', verb: string) => offers.length > 0 && (
    <>
      <MenuLabel>Installed on this Mac, not added yet</MenuLabel>
      {offers.map((offer) => (
        <MenuItem
          key={offer.key}
          icon={<RuntimeMark runtime={{ id: runtimeId(offer.key), presentation: offer }} />}
          label={offer.name}
          title={`Adds ${offer.name} to your agents here, using its own sign-in, then ${verb}. Nothing is installed.`}
          busy={installed.busy !== null}
          onSelect={() => addThen(offer.key, then)}
        />
      ))}
    </>
  )
  const any = others.length > 0 || offers.length > 0
  return (
    <>
      {/* One titled group, in the words a person looks for (blind test
          round 25 hunted for "switch agent"), and three choices whose
          labels are opposites rather than near-synonyms: fresh, the same
          chat, or this chat's work carried over. The plain new conversation
          comes first; handing this one off is the narrower thing, and sits
          below it. */}
      {any && <MenuLabel>Switch agent</MenuLabel>}
      {any && <Submenu
        label="Start fresh with"
        icon={<PlusIcon size={16} />}
        title="Starts an empty conversation in this project. Nothing from this chat goes with it, and this chat stays as it is."
        wide
        icons="all"
      >
        {others.map((entry) => (
          <MenuItem
            key={entry.id}
            icon={<RuntimeMark runtime={entry} />}
            label={label(entry)}
            onHighlight={() => warm(entry.id)}
            onSelect={() => onEmpty(entry.id)}
          />
        ))}
        {offerRows('empty', 'starts an empty chat with it')}
      </Submenu>}
      {switchTo}
      {/* What a hand-off does is said once, over the group, rather
          than repeated under every agent in it: the sentence is the
          same for all of them, so N copies of it are N times the
          height and none of the information. */}
      {any && <Submenu
        label="Bring this chat’s work to"
        icon={<HandoffIcon size={16} />}
        title="Starts a new conversation with the agent you choose and brings this chat's history into it: a summary, the transcript or the changes, as you choose next. This chat stays as it is."
        wide
        icons="all"
      >
        {others.map((entry) => (
          <MenuItem
            key={entry.id}
            icon={<RuntimeMark runtime={entry} />}
            label={label(entry)}
            onHighlight={() => warm(entry.id)}
            onSelect={() => onHandoff(entry.id)}
          />
        ))}
        {offerRows('handoff', 'asks what to bring from this chat')}
      </Submenu>}
    </>
  )
}

/** How long an agent added from a conversation's menu may take to arrive before the pick is dropped. */
export const PENDING_ADD_MS = 10_000

interface PendingAdd {
  readonly runtime: RuntimeId
  readonly then: 'empty' | 'handoff'
  readonly key: ReturnType<typeof useSessionKey>
}

/**
 * Who reads this message. For a conversation, that is the agent it belongs
 * to — every vendor owns its own threads — and the menu offers to hand the
 * conversation to another agent instead. For a draft, it is the agent the
 * draft will start with, and the menu simply switches it.
 */
export const AgentControl = () => {
  const store = useStore()
  const shell = useShell()
  const snapshot = useSnapshot()
  const { ref, folded, tight, fitted } = useNarrowToolbar('agent')
  const session = useActiveSession()
  const seated = useSeatAgent(session)
  const attachmentsHintText = useSeatAttachmentsHint(session, seated !== null)
  const key = useSessionKey()
  const [handoff, setHandoff] = useState<RuntimeId | null>(null)
  // An agent added on the way to a new chat: the chat starts, or the hand-off
  // sheet opens, once its row has arrived (`runtime/added`), not before —
  // there is nothing to start yet. The intent belongs to the conversation it
  // was picked in: leaving that conversation, or a row that never arrives,
  // drops it rather than acting on whichever chat is in front by then.
  const [pending, setPending] = useState<PendingAdd | null>(null)
  const liveKey = useRef(key)
  liveKey.current = key
  useEffect(() => {
    setPending((current) => current && current.key !== key ? null : current)
    setHandoff(null)
  }, [key])
  useEffect(() => {
    if (!pending) return
    const timer = setTimeout(() => setPending(null), PENDING_ADD_MS)
    return () => clearTimeout(timer)
  }, [pending])
  const arrived = pending !== null && snapshot.runtimes.some((entry) => entry.id === pending.runtime)
  useEffect(() => {
    if (!pending || !arrived || pending.key !== key) return
    setPending(null)
    void store.transport.request('runtime/warm', { runtime: pending.runtime }).catch(() => {})
    if (pending.then === 'handoff') setHandoff(pending.runtime)
    else void store.newChatWith(pending.runtime)
  }, [store, pending, arrived, key])
  const armAdded = (runtime: RuntimeId, then: 'empty' | 'handoff', pickedIn: typeof key): void => {
    if (liveKey.current !== pickedIn) return
    setPending({ runtime, then, key: pickedIn })
  }
  const ownerId = session ? session.runtime : snapshot.activeRuntime
  const owner = snapshot.runtimes.find((entry) => entry.id === ownerId)
  /* A conversation seated as an Agent says who it is and the seat it took even
     on a desk with one runtime, where there is otherwise nothing to choose. */
  if (!owner) {
    return (
      <ComposerTrack name="agent" folded={folded} tight={tight}>
        <InToolbar refer={ref}>
          <RefusedComposerControl label="Runtime" reason="No runtime is available" narrow={folded} tight={tight}>
            <AgentIcon size={13} />
          </RefusedComposerControl>
        </InToolbar>
      </ComposerTrack>
    )
  }
  const seat = session?.settings?.seatLabel ?? owner.presentation.name
  const warm = (runtime: RuntimeId): void => {
    void store.transport.request('runtime/warm', { runtime }).catch(() => {})
  }
  const others = snapshot.runtimes.filter((entry) => entry.id !== owner.id)
  const target = handoff ? snapshot.runtimes.find((entry) => entry.id === handoff) ?? null : null
  // Two accounts of one agent are two entries here, and the agent's name
  // names neither on its own — so the account rides along when there is one.
  const label = (entry: RuntimeInfo): string =>
    runtimeLabel(entry, snapshot.runtimes, snapshot.accountsByRuntime, snapshot.accountPrefs, snapshot.hideAccountAddresses)

  return (
    <ComposerTrack name="agent" folded={folded} tight={tight} contentSized={!folded && !tight} fitted={fitted && !folded}>
      <InToolbar refer={ref}>
        <HandingBackPopover
          fullWidth
          tightTrigger={tight}
          title={folded
            ? `${seated?.name ?? brandOf(owner.presentation.name)} — ${session ? `This conversation is with ${owner.presentation.name}` : 'Which runtime starts this conversation'}`
            : seated
              ? `Seated as ${seated.name ?? 'an Agent'} on ${seat}`
              : session
                ? `This conversation is with ${owner.presentation.name}`
                // The chip's word is a name and may be cut; the hover gives it whole.
                : `${brandOf(owner.presentation.name)} — Which runtime starts this conversation`}
          drop="up"
          align="left"
          label={
          <>
            <RuntimeMark runtime={owner} size={13} />
            {!folded && <Text role="row">{seated?.name ?? brandOf(owner.presentation.name)}</Text>}
            {!tight && <Chevron />}
          </>
        }
         panelWidth="wide" icons="all">
          {(close) => (
            <Menu close={close}>
              {session ? (
                <>
                  <MenuItem
                    icon={<RuntimeMark runtime={owner} />}
                    selected
                    label={seated ? `As ${seated.name ?? 'an Agent'}, on ${seat}` : `This chat: ${owner.presentation.name}`}
                    title={[
                      seated
                        ? 'The seat it took, as read back when it opened. Replies continue it.'
                        : 'This conversation is with this agent, and it receives your next message.',
                      attachmentsHintText,
                    ].filter(Boolean).join('\n')}
                    onSelect={() => undefined}
                  />
                  <ConversationAgentRows
                    others={others}
                    label={label}
                    warm={warm}
                    onEmpty={(id) => { warm(id); void store.newChatWith(id) }}
                    onAdded={(id, then) => armAdded(id, then, key)}
                    onHandoff={(id) => { warm(id); setHandoff(id) }}
                    switchTo={others.length > 0 && canSwitchConversation(snapshot, session) ? <Submenu
                      label="Switch this chat to"
                      icon={<SwapIcon size={16} />}
                      title="This conversation goes on with the agent you choose, in the same sidebar entry. Your next message shares recent conversation context with it."
                      wide
                      icons="all"
                    >
                      {others.map(entry => (
                        <MenuItem key={entry.id} icon={<RuntimeMark runtime={entry} />} label={label(entry)}
                          disabled={snapshot.healthByRuntime[entry.id]?.state === 'unavailable'}
                          onSelect={() => void store.switchConversationAgent(sessionKey(session.runtime, session.id), entry.id)} />
                      ))}
                    </Submenu> : null}
                  />
              </>
            ) : (
              <>
                {/* The same group title a conversation's menu uses, so the
                    words a person hunts for are the same in both places
                    (blind test round 26). A draft has nothing to carry, so
                    each row starts this chat with its agent. */}
                <MenuLabel>Switch agent</MenuLabel>
                {snapshot.runtimes.map((entry) => {
                  // A dead agent stays selectable — selecting it is how you
                  // reach the screen that says what to fix — but it must not
                  // sit here looking normal.
                  const down = snapshot.healthByRuntime[entry.id]?.state === 'unavailable'
                  return (
                    <MenuItem
                      key={entry.id}
                      icon={<RuntimeMark runtime={entry} />}
                      selected={entry.id === owner.id}
                      label={label(entry)}
                      value={down ? <IssueMark message="This runtime cannot start right now. Select it to see what to fix." /> : undefined}
                      title={down ? undefined : [`Start this chat with ${entry.presentation.name}.`, entry.presentation.tagline].filter(Boolean).join(' ')}
                      // Hover is only intent to inspect this row. Starting a
                      // failed runtime here toggles its health through
                      // starting/unavailable and makes the menu change height.
                      onHighlight={down ? undefined : () => warm(entry.id)}
                      onSelect={() => {
                        warm(entry.id)
                        // For this chat alone: the default for new sessions stays (#2421).
                        // Picking the one already shown asks it too, if nothing has arrived from it.
                        if (entry.id !== owner.id || !down) void store.selectRuntime(entry.id, { thisChat: true })
                      }}
                    />
                  )
                })}
              </>
            )}
            {/* Switching is one menu: an agent installed on this Mac but not
                yet added is one Add away here, on the same path Settings ›
                Runtimes takes, and Settings stays a row below for the rest. */}
            {!session && <InstalledOfferRows />}
            <MenuSeparator />
            <MenuItem icon={<PlusIcon size={16} />} label="Add a runtime…" title="Opens Settings › Runtimes" onSelect={shell.openRuntimes} />
          </Menu>
        )}
        </HandingBackPopover>
      </InToolbar>
      {target && session && (
        <HandoffSheet
          from={owner.presentation.name}
          to={target.presentation.name}
          onCancel={() => setHandoff(null)}
          onConfirm={(carry) => {
            setHandoff(null)
            void store.handOff(target.id, carry)
          }}
        />
      )}
    </ComposerTrack>
  )
}

/** What to carry across — the one decision a hand-off needs from the user. */
export const HandoffSheet = ({
  from,
  to,
  onCancel,
  onConfirm,
}: {
  from: string
  to: string
  onCancel: () => void
  onConfirm: (carry: Carry) => void
}) => {
  const [carry, setCarry] = useState<Carry>('summary')

  return (
    <Dialog
      title={`Hand off to ${to}`}
      icon={<HandoffIcon size={16} />}
      onClose={onCancel}
      footer={
        <>
          <Button variant="default" onClick={() => onConfirm(carry)}>
            Hand off to {to}
          </Button>
          <Button variant="secondary" onClick={onCancel}>Stay here</Button>
        </>
      }
    >
      <p>
        {to} cannot read {from}'s thread, so HarnessDesk writes what happened into a new
        conversation there. Choose how much travels.
      </p>
      <div className={sheet.choices} role="radiogroup" aria-label="What to carry">
        {CARRY_OPTIONS.map((option) => (
          <RowChoice
            key={option.id}
            selected={carry === option.id}
            onClick={() => setCarry(option.id)}
            title={
              <span className={sheet.choiceLabel}>
                {option.id === 'summary' ? (
                  <SummaryIcon size={13} />
                ) : option.id === 'transcript' ? (
                  <TranscriptIcon size={13} />
                ) : (
                  <DiffIcon size={13} />
                )}
                {option.label}
              </span>
            }
            desc={option.hint}
          />
        ))}
      </div>
    </Dialog>
  )
}

export type ProjectFolderChoice = (options?: { readonly preserveDraft?: boolean }) => void | Promise<boolean | void>

export const chooseProjectForDraft = (store: ReturnType<typeof useStore>, chooseProject: ProjectFolderChoice): void => {
  /* A folder chosen here is the person's say over where this draft starts, and
     a hand-off only says where the work was. Opening a folder switches the
     workspace and clears the draft's place, which would hand the choice back
     to the hand-off's folder, so a folder that was chosen is recorded as the
     place. Only while a hand-off folder is still outranking the workspace:
     without one, the folder's own default (a new worktree, say) stays. */
  const carried = store.getSnapshot().draftHandoff
  // A saved project page must not replace the draft that opened this picker.
  const choice = chooseProject({ preserveDraft: true })
  void Promise.resolve(choice).then((chosen) => {
    const now = store.getSnapshot()
    if (chosen === true && carried?.cwd && now.draftHandoff === carried && now.draftPlace === null) store.startDraftIn(null, { remember: false })
  })
}

/**
 * Where the conversation being written will run: the open folder, a
 * worktree of it, or — from a worktree — the main checkout.
 *
 * Codex and Claude both put this beside the composer, and here it was made
 * invisibly. The header's git control already says where a *session* runs —
 * the branch, the changes, the worktree tag — and says it better than a chip
 * could. What it cannot do is let a draft choose, because until the first
 * message there is no session to be anywhere; the only door to a worktree
 * was a bare glyph in the sidebar that made one the moment it was pressed.
 * So this control exists exactly as long as the choice does: on a draft,
 * never on a conversation.
 *
 * "Local" is the word both apps use and the one a person asks the question
 * in. A folder that is itself a linked worktree is never called that — it
 * wears its branch and a worktree tag, because "Local" on a worktree is the
 * exact confusion this control is here to end. A worktree armed here is
 * drawn in the primary ink: it is something that will happen on send, not a
 * description of a folder, and nothing exists on disk until that message
 * goes.
 *
 * Each place has a glyph of its own — a laptop, a branch, a branch with a
 * plus — because a narrow toolbar keeps the glyph and drops the word, and
 * an armed worktree used to differ from an existing one by colour alone.
 *
 * The main checkout is a place too, and from a worktree it is the one a
 * person is most likely to want next — so it is a row of its own there,
 * under the laptop the header already gives it. It is not listed with the
 * worktrees below: those are checkouts HarnessDesk cut, and this one was
 * here first.
 */
export const PlaceControl = ({ onChooseProject: chooseProject }: { onChooseProject?: ProjectFolderChoice } = {}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const session = useActiveSession()
  const { ref } = useNarrowToolbar('work-in')
  const placeName = usePlaceName()
  /* A place picked here is a step on the way to sending, not a destination:
     the menu hands the keyboard back to the text, as Choose folder… and New
     worktree… do through their own dialogs, so Enter sends rather than
     reopening this menu from its trigger. Escape and a click outside still
     leave focus on the trigger. */
  const [testRef, setTestRef] = useState<string | null>(null)
  const placeTrigger = useRef<HTMLButtonElement | null>(null)
  const placePicked = useRef(false)
  const pickPlace = (next: Parameters<typeof store.startDraftIn>[0]): void => {
    placePicked.current = true
    store.startDraftIn(next)
  }
  const composerText = (): HTMLElement | null => {
    if (!placePicked.current) return null
    placePicked.current = false
    return placeTrigger.current?.closest('[data-slot="composer"]')?.querySelector<HTMLElement>('[data-slot="composer-text"]') ?? null
  }
  const workspace = snapshot.workspace
  const carried = snapshot.draftPlace === null ? snapshot.draftHandoff?.cwd : undefined
  const onChooseProject = chooseProject && (() => chooseProjectForDraft(store, chooseProject))
  useEffect(() => { if (!session && workspace) void store.refreshWorkspaceGit(workspace.path) }, [store, workspace?.path, !!session])
  // Where a worktree still to be cut starts, said on hover as Details says it.
  const start = useWorktreeStart(!session)
  if (session) return null
  // A worktree still to be cut comes off the project's own checkout, which Details names: the folder chip said the
  // open worktree instead, the parent the new one does not start from (UX round 12-15).
  const source = !carried && start ? start.source : null
  const projects = new Map(projectWorkspaces([...snapshot.workspaces, ...(workspace ? [workspace] : [])], snapshot.chatsFolderRoots)
    .filter(project => !project.requiresOpen)
    .map(project => [project.path, project] as const))
  // In one of the desk's worktrees the project in use is the checkout it was cut from: the worktree itself is no row.
  const projectInUse = carried ?? (workspace?.deskWorktree ? workspace.repo?.root : workspace?.path)
  const pickedFolder = carried ?? source
  const folderPath = pickedFolder ?? workspace?.path
  // A worktree named by an id is no folder a person knows: the chip says the project it is of, and the place chip beside it says whose it is.
  const project = (path: string): string => {
    if (!namedById(path)) return pickedFolder ? folderName(path) : workspace?.name ?? folderName(path)
    const root = path === workspace?.path ? workspace.repo?.root : snapshot.history.find((row) => row.cwd === path)?.repo?.root
    return folderName(root ?? snapshot.worktrees.find((entry) => entry.isMain)?.path ?? path)
  }
  const folderLabel = folderPath ? project(folderPath) : 'No folder'
  const folderPicker = <Popover title={folderPath ?? `Starts in ${snapshot.chatsFolder}`} aria-label={folderLabel} drop="up" align="left"
    label={<><FolderOpenIcon size={13} /><Text role="row" truncate data-composer-folder-name data-composer-yields className={sheet.word}>{folderLabel}</Text></>}>
    {close => <Menu close={close}>
      <MenuItem label="No folder" selected={!workspace && !carried} title={`Starts in ${snapshot.chatsFolder}`} onSelect={() => store.clearDraftFolder()} />
      {projects.size > 0 && <MenuSeparator />}
      {[...projects.values()].map(project => <MenuItem key={project.path} label={project.name} title={project.path}
        selected={project.path === projectInUse || project.realPath === projectInUse}
        onSelect={() => chooseProjectForDraft(store, options => store.openWorkspace(project.path, { ...options, chosen: true }))} />)}
      {onChooseProject && <MenuItem label="Choose folder…" icon={<FolderOpenIcon size={14} />} onSelect={onChooseProject} />}
    </Menu>}
  </Popover>
  if (!workspace) {
    return (
      <ComposerTrack name="work-in" contentSized shrinkable>
        <InToolbar refer={ref}>{folderPicker}</InToolbar>
      </ComposerTrack>
    )
  }

  const place = snapshot.draftPlace
  const checking = place === null && !carried && workspace.repo !== null && workspace.git == null && !keepsWorkspacePlace(workspace)
  const automatic = isAutomaticWorktreeDraft(snapshot)
  const folder = folderName(workspace.path)
  const branch = workspace.git?.branch ?? null
  const linked = workspace.repo?.worktree === true
  const testing = place?.kind === 'test' ? place : null
  const chooseTest = () => {
    store.startDraftIn({ kind: 'test', root: workspace.path, commit: testRef?.trim() || 'HEAD' })
    setTestRef(null)
  }
  const armed = place?.kind === 'worktree' ? place : null
  const chosen = place?.kind === 'existing' ? place : null
  const armedBranch = armed ? worktreeBranch(armed.name) : null
  const startsFrom = start?.from ? ` from ${startWords(start.from)}` : ''
  // HarnessDesk's own worktrees of this project, the ones a conversation is
  // started in from here and from the sidebar alike. The folder already open
  // is the first row, not one of these.
  const others = snapshot.worktrees.filter((entry) => entry.managed && entry.path !== workspace.path)
  // Each is named for its Team's attempt or for the chat it was made for, and two that read the same say what tells them apart.
  const names = worktreeRowNames(snapshot, others)
  // A finished race's run is not read until something shows it, and it holds which lane was which attempt.
  const readLaneRuns = (): void => {
    const now = store.getSnapshot()
    const unread = lanesAwaitingRuns(now.worktrees.filter((entry) => entry.managed), now.goals, now.flowExecutions)
    if (unread.length > 0) void store.loadTeamRunsBatch(unread)
  }
  /**
   * The main checkout, offered only from a worktree of it.
   *
   * It is never `managed` — that word means a checkout HarnessDesk cut, and
   * the main one was here first — so the filter above has always missed it,
   * and from a linked worktree this control could name every place except
   * the one the work came from (#255). Moving between a worktree and the
   * main checkout is the whole of #143, and this was the half the control
   * could not express: the header sends a *branch* back, but a person who
   * simply wants the next conversation in the main checkout had to open it
   * as the project first.
   *
   * `isMain` is git's own answer rather than a path comparison — the host
   * takes it from the first entry of `worktree list --porcelain`, which is
   * the main worktree however the repository is laid out.
   */
  const main = linked ? (snapshot.worktrees.find((entry) => entry.isMain && entry.path !== workspace.path) ?? null) : null
  /**
   * Why a place cannot be started in, where the app has proof of it.
   *
   * `newSession` refuses a folder in `foldersGone` outright (#297), so a row
   * pointing at one is a row that cannot work. Greyed with the agent's own
   * words rather than withdrawn: a place that was in this menu yesterday and
   * is missing today is a worse answer than one that says what happened.
   *
   * Asked of every row that names a folder, so the main checkout and the
   * worktrees under it answer to one question rather than to two copies of
   * it. The open folder is not among them: a window whose own project is
   * gone is a state the pane already draws.
   */
  const gone = (path: string): string | false => snapshot.foldersGone.get(path) ?? false
  /* Pointed at the main checkout, which is a place and not a worktree: the
     chip must wear neither the branch glyph nor the worktree badge for it. */
  const chosenMain = chosen !== null && main !== null && chosen.path === main.path
  const chosenHere = chosen?.path === workspace.path

  const title = testing ? `Starts in a read-only checkout of ${testing.commit}, resolved when you send` : carried
    ? `Starts in ${carried}`
    : checking
    ? 'Starts in a new worktree if Git confirms a committed repository; checking Git'
    : automatic
    ? `Starts in a fresh worktree on its own branch${startsFrom}, made when you send; each session gets its own. To work in the folder itself, choose Local.`
    : armed
    ? `Starts in a new worktree on ${armedBranch}${startsFrom}, made when you send`
    : chosenHere && !linked
      ? `Starts in ${folder}${branch ? `, on ${branch}` : ''}`
    : chosenMain
      ? `Starts in the main checkout${chosen?.branch ? `, on ${chosen.branch}` : ''}`
      : chosen
        ? `Starts in the worktree on ${chosen.branch ?? 'a detached HEAD'}`
        : linked
          ? `Starts in this worktree${branch ? `, on ${branch}` : ''}`
          : `Starts in ${folder}${branch ? `, on ${branch}` : ''}`
  // A chat's worktree by its chat; any other branch by its last segment: the prefix is a namespace a person's
  // worktrees share (`claude/…`, `harnessdesk/…`) and the end is what tells
  // them apart. Written whole, a long one squeezed the agent and the model
  // off the row, and the ellipsis cut the very end that differs. The whole
  // name is on hover and in the menu.
  //
  // The fallback is what a place is called when it has no branch to be called
  // by. A worktree on a detached HEAD is still a worktree; the main checkout
  // is never one, and already answers to `Local` under this same laptop when
  // it is the folder that is open — so it answers to it here too. Named at
  // each call rather than defaulted: this read `chosen` where the badge one
  // line below reads `chosenMain`, and with a branch present the two could
  // never be caught disagreeing (#301).
  const leaf = (name: string | null, fallback: string): string =>
    name?.split('/').filter(Boolean).at(-1) ?? fallback
  const word = testing ? `Test ${testing.commit}` : carried
    ? placeName({ path: carried }) ?? folderName(carried)
    : checking
    ? 'Checking Git…'
    : armed || automatic
    ? 'New worktree'
    : chosenHere && !linked
      // Beside the folder chip the folder's name was said twice, once under
      // a laptop, and the laptop's meaning was never put in words (blind
      // test round 20, G1/G3). With the folder named beside it, this chip
      // says the place the menu calls it.
      ? onChooseProject ? 'Local' : folder
    : chosen
      ? (chosenMain ? null : placeName(chosen)) ?? leaf(chosen.branch, chosenMain ? 'Local' : 'Worktree')
      : linked
        ? placeName({ path: workspace.path, branch }) ?? leaf(branch, 'Worktree')
        : folder
  // "Local" alone did not say it means the folder itself rather than a copy
  // of it (blind test round 21, G2). Said on hover, chip and row alike, so
  // the composer gains no line (AGENTS.md rule 9).
  const hover = word === 'Local' ? `${title} — ${LOCAL_MEANS}` : title
  const tagged = !testing && !automatic && !armed && !chosenMain && (!carried || carried === workspace.path) && (chosenHere ? linked : chosen !== null || linked)

  return (
    <ComposerTrack name="work-in" contentSized shrinkable>
      <InToolbar refer={ref}>
        {onChooseProject && folderPicker}
        {/* Outside managed chats, missing repository facts are unread; explicit null with no Git facts hides this control. */}
        {!isChatFolder(workspace.path, snapshot.chatsFolderRoots) && (workspace.repo !== null || workspace.git) && <Popover
          fullWidth={!onChooseProject}
          triggerVariant={onChooseProject && !testing && !carried && !checking && !automatic && !armed && !chosen ? { variant: 'ghost', size: 'xs' } : undefined}
          title={hover}
          drop="up"
          align="left"
          onOpenChange={(open) => { if (open) { placePicked.current = false; void store.loadWorktrees().then(readLaneRuns); void store.refreshWorkspaceGit(workspace.path) } }}
          triggerRef={placeTrigger}
          returnFocusTo={composerText}
          label={
            <>
            {testing || armed || automatic ? (
              <TextMark role="row" tone="brand"><NewWorktreeIcon size={12} /></TextMark>
            ) : tagged ? (
              <BranchIcon size={13} />
            ) : (
              <LocalIcon size={13} />
            )}
            {onChooseProject && !testing && !carried && !checking && !automatic && !armed && !chosen ? null : testing || armed || automatic
              ? <Text role="row" tone="brand" truncate data-composer-yields={onChooseProject ? true : undefined} className={sheet.word}>{word}</Text>
              : <Text role="row" truncate data-composer-yields title={word === 'Local' ? hover : workspace.path} className={sheet.word}>{word}</Text>}
            {tagged && <Badge variant="secondary">worktree</Badge>}
            {(!onChooseProject || testing || carried || checking || automatic || armed || chosen) && <Chevron size={12} />}
          </>
        }
         panelWidth="wide" icons="none">
          {(close) => (
            <Menu close={close}>
              <MenuLabel>Work in</MenuLabel>
              {onChooseProject && <MenuItem icon={<FolderOpenIcon size={14} />} label="Choose folder…" onSelect={onChooseProject} />}
              <MenuItem
                icon={linked ? <BranchIcon size={14} /> : <LocalIcon size={14} />}
                label={linked ? 'This worktree' : 'Local'}
                value={(linked ? placeName({ path: workspace.path, branch }) : null) ?? branch ?? undefined}
                title={`${linked ? '' : `${LOCAL_ROW} — `}${branch ? `${branch} — ${workspace.path}` : workspace.path}`}
                selected={!checking && !automatic && place === null && (!carried || carried === workspace.path) || chosen?.path === workspace.path}
                onSelect={() => pickPlace(null)}
              />
              {main && (
                <MenuItem
                  icon={<LocalIcon size={14} />}
                  label="Main checkout"
                  value={main.branch ?? undefined}
                  title={`Works in the project's main folder itself (no copy) — ${main.branch ?? '(detached)'} — ${main.path}`}
                  selected={chosenMain}
                  disabled={gone(main.path)}
                  onSelect={() => pickPlace({ kind: 'existing', path: main.path, branch: main.branch })}
                />
              )}
            {branch && workspace.git?.sha === null ? (
              <Row title="Make a first commit to work in a worktree" control={
                <Button variant="quiet" size="sm" onClick={() => { close(); store.askCommit(workspace.realPath ?? workspace.path) }}>Commit</Button>
              } />
            ) : <MenuItem
              icon={<NewWorktreeIcon size={14} />}
              label={armed ? 'New worktree' : 'New worktree…'}
              value={armedBranch ?? undefined}
              title={armed ? `${armedBranch ?? 'New worktree'} — made when you send, from ${armed.fromDefault ? 'the default branch' : armed.base ?? 'HEAD'}.` : 'A checkout of its own, on a branch of its own.'}
              selected={automatic || armed !== null}
              disabled={branch ? false : workspace.repo === undefined && workspace.git === undefined
                ? 'Repository information is unavailable.'
                : 'Worktrees need a git repository. This folder is not one.'}
              onSelect={() => {
                close()
                store.askNewWorktree(workspace.realPath ?? workspace.path)
              }}
            />}
            {workspace.git?.sha && <MenuItem icon={<BranchIcon size={14} />} label="Test this commit…"
              title="Run the app in a separate read-only checkout" selected={!!testing}
              onSelect={() => { close(); setTestRef(testing?.commit ?? '') }} />}
            {others.length > 0 && (
              <>
                <MenuLabel>Continue earlier work</MenuLabel>
                {others.map((entry) => {
                  const label = names.label(entry)
                  return <MenuItem
                    key={entry.path}
                    icon={<BranchIcon size={14} />}
                    label={label}
                    {...(names.lane(entry) ? { name: label, truncateNameFrom: 'end' } : {})}
                    {...(names.apart.get(entry.path) ? { badge: names.apart.get(entry.path) } : {})}
                    title={`${entry.branch ?? '(detached)'} — ${entry.path}`}
                    selected={chosen?.path === entry.path}
                    disabled={gone(entry.path)}
                    onSelect={() =>
                      pickPlace({ kind: 'existing', path: entry.path, branch: entry.branch ?? null })
                    }
                  />
                })}
              </>
            )}
          </Menu>
        )}
        </Popover>}
        {testRef !== null && <Dialog title="Test this commit" onClose={() => setTestRef(null)}
          description="When you send, the agent gets a separate read-only checkout. It can run the app and tests."
          footer={<>
            <Button onClick={chooseTest}>Test</Button>
            <Button variant="secondary" onClick={() => setTestRef(null)}>Cancel</Button>
          </>}>
          <Field label="Commit, branch or tag">{control => <Input {...control} autoFocus placeholder="HEAD" value={testRef}
            maxLength={512} onChange={event => setTestRef(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); chooseTest() } }} />}</Field>
        </Dialog>}
      </InToolbar>
    </ComposerTrack>
  )
}
