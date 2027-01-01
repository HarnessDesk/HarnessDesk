import { useCallback, useEffect, useRef, useState, type JSX } from 'react'

import { approvalId, runtimeId, sessionKey, sessionId, turnId, type AgentItem, type FileChange, type SessionId, type SessionQueue, type Turn } from '@harnessdesk/protocol'

import { AgentIcon, AlertIcon, BranchIcon, CaretIcon, CheckIcon, CrossIcon, FilterIcon, FolderGoneIcon, FolderIcon, MoreIcon, NotSoIcon, PinIcon, PlusIcon, PluginIcon, SearchIcon, SettingsIcon, TeamIcon, TerminalIcon, TodoDoneIcon, TodoPendingIcon, UnknownIcon, UsageIcon, UserIcon, SendIcon } from '../../components/Icons'
import { libraryNoticeResults } from '../../preview/notice-fixture'
import { MessageQueue } from '../../components/MessageQueue'
import { RuntimeMark } from '../../components/RuntimeBrandIcons'
import { DiffView, DiffFilesView } from '../../editor'
import { TurnFiles } from '../../components/TurnFiles'
import { Notices } from '../../components/Notices'
import { Toaster } from '../ui/toast'
import { ItemView } from '../../components/Items'
import { Markdown } from '../../components/Markdown'
import { useTranscriptFind } from '../../components/ConversationFind'
import { FIND_EVENT, FindQueryContext } from '../../lib/transcript-find'
import { PublicationCard } from '../../components/Publication'
import { QuestionWaitSection } from '../../components/SettingsQuestionWait'
import { Mount, PREVIEW_ROOM, previewStore, store } from '../../preview/harness'
import { AccountFooter, Sidebar as ProductSidebar } from '../../components/Sidebar'
import { PREVIEW_ROOT, previewHistory, previewSession } from '../../preview/sidebar-fixture'
import { PREVIEW_GOAL } from '../../preview/goal-fixture'
import { sidebarGeometryFixture } from '../../preview/sidebar-geometry-fixture'
import { SidebarStructureExample } from '../../preview/sidebar-structure-fixture'
import { BOARD_TOOL_FRAMES, boardToolFrame } from '../../preview/approval-fixture'
import { StoreProvider } from '../../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../../state/store'
import {
  AccountMark,
  AppIcon,
  PersonFace,
  CustomizeTabs,
  type CustomizeSection,
  ComposerNotice,
  Checklist,
  ChecklistItem,
  QrCode,
  ComposerNoticeStack,
  ComposerTail,
  DecisionNotice,
  InboxPanel,
  InboxList,
  NoticeCard,
  NoticeStrip,
  showProgress,
  showToast,
  type InboxMessage,
  type NoticeMessage,
  Alert,
  AlertContent,
  AlertDescription,
  AlertTitle,
  Notice,
  NoticeHost,
  NoticeStatus,
  NoticeList,
  NoticeRow,
  Banner,
  BannerAction,
  Bar,
  ActionError,
  FaultBoundary,
  Bubble,
  BubbleContent,
  Button,
  Card,
  ChangeDiff,
  ChangeStats,
  AgentCard,
  MemberName,
  ApprovalCode,
  ApprovalDialog,
  ApprovalMeta,
  ApprovalReason,
  ChannelDayDivider,
  ChannelMessage,
  ChannelNotice,
  ChannelSignal,
  Chip,
  ChoiceList,
  ComposerChip,
  ComposerDropHint,
  ComposerFacts,
  ComposerGap,
  ComposerSend,
  ComposerShell,
  ComposerText,
  ComposerTools,
  CodeBlock,
  CodeText,
  CopyButton,
  ConfirmDialog,
  Face,
  FRAME,
  Field,
  Fieldset,
  FileState,
  ImageAttachmentDropHint,
  ComposerNoteChip,
  ImageAttachmentPreview,
  ImageAttachmentTiles,
  Input,
  Keycap,
  Dialog,
  Dot,
  OutcomeMark,
  NativeSelect,
  PatchHeader,
  Row,
  RowButton,
  Checkbox,
  RowChoice,
  Rows,
  Lightbox,
  Message,
  MessageContent,
  MessageFooter,
  MetaList,
  Monogram,
  NavigationGroupHeader,
  Note,
  NoteList,
  PaneColumn,
  PopoverSurface,
  MenuPresentation,
  MenuLabel,
  MenuListboxOption,
  RefusedAction,
  SectionHead,
  Segmented,
  StatePill,
  Spinner,
  Text,
  TurnWorkLive,
  TextMark,
  Switch,
  SwitchShape,
  Textarea,
  ToggleGroup,
  ToggleGroupItem,
  stateTone,
  Toolbar,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuState,
  SettingsRowMenu,
  GroupLabel,
  Separator,
} from '..'
import { Specimen } from './specimen'
import { SelectionActionExample } from '../catalog/selection-action-example'
import { CjkSpecimen } from '../../preview/cjk-specimen'
import styles from './explorer.module.css'

/**
 * What the system is, rendered by the system.
 *
 * Every board below imports the real component from `../index` — the same
 * module the ten settings screens and the notification stack import. There is
 * no second copy of a button on this page to fall out of date: if a board
 * looks wrong, the app looks wrong, which is the only arrangement that stays
 * honest.
 *
 * That was not true of the first version of this file. It rendered a parallel
 * set of primitives written for the explorer, which looked tidy here and
 * described an app nobody was running.
 */

export type Board = {
  id: string
  title: string
  /** What this piece is for, and the rule for reaching for it. */
  about: string
  render: () => JSX.Element
}

/** Placeholder runtimes, just enough shape for `RuntimeMark` to draw a brand. */
const CLAUDE_CODE_RUNTIME = { id: 'claude-code', presentation: { name: 'Claude Code', brand: 'claudecode' as const } }
const CURSOR_RUNTIME = { id: 'cursor', presentation: { name: 'Cursor', brand: 'cursor' as const } }

/** A labelled cell in a state matrix. */
const Case = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className={styles.case}>
    <div className={styles.caseLabel}>{label}</div>
    <div className={styles.caseBody}>{children}</div>
  </div>
)

const CUSTOMIZETABS_CATALOG_VARIANTS = ['chips'] as const
const CUSTOMIZETABS_CATALOG_SIZES = ['sm'] as const
const CUSTOMIZETABS_CATALOG_STATES = ['selected', 'unselected'] as const
const BUTTON_CATALOG_VARIANTS = ['default', 'outline', 'secondary', 'ghost', 'floating', 'danger', 'destructive', 'link', 'row', 'navigation', 'choice', 'quiet', 'muted', 'warning', 'reveal', 'subtle', 'primary', 'action'] as const
const BUTTON_CATALOG_SIZES = ['default', 'wrap', 'xs', 'sm', 'sidebar-nav', 'icon-label', 'icon', 'icon-xs', 'icon-sm', 'content', 'content-min', 'inline-link', 'inline-meta', 'fold', 'log-row', 'pattern', 'chip', 'inline', 'panel', 'row', 'navigation', 'navigation-edge', 'fill', 'icon-circle'] as const
const BUTTON_CATALOG_STATES = ['default', 'hover', 'focus-visible', 'disabled'] as const
const INPUT_CATALOG_VARIANTS = ['default', 'quiet', 'bare', 'filled', 'chrome', 'code'] as const
const INPUT_CATALOG_MEASURE = ['auto', 'name', 'path'] as const
const INPUT_CATALOG_SIZES = ['default', 'compact', 'bare', 'row'] as const
const INPUT_CATALOG_STATES = ['default', 'focus-visible', 'disabled', 'error'] as const
const NATIVE_SELECT_CATALOG_VARIANTS = ['default', 'filled'] as const
const NATIVE_SELECT_CATALOG_SIZES = ['default', 'compact'] as const
const NATIVE_SELECT_CATALOG_STATES = ['closed', 'open', 'focus-visible', 'disabled'] as const
const ALERT_CATALOG_VARIANTS = ['default', 'soft'] as const
const ALERT_CATALOG_SIZES = ['default'] as const
const ALERT_CATALOG_STATES = ['default', 'success', 'warning', 'error'] as const
const ALERT_CATALOG_TONE = ['neutral', 'info', 'success', 'warning', 'danger'] as const
const SWITCH_CATALOG_VARIANTS = ['default'] as const
const SWITCH_CATALOG_SIZES = ['default', 'sm'] as const
const SWITCH_CATALOG_STATES = ['unchecked', 'checked', 'focus-visible', 'disabled'] as const
const SWITCH_CATALOG_ON = ['true', 'false'] as const
const TOGGLE_GROUP_CATALOG_VARIANTS = ['default', 'outline', 'chips'] as const
const TOGGLE_GROUP_CATALOG_SIZES = ['default', 'sm', 'lg'] as const
const TOGGLE_GROUP_CATALOG_STATES = ['unselected', 'selected', 'focus-visible', 'disabled'] as const
const BUBBLE_CATALOG_VARIANTS = ['secondary', 'ghost'] as const
const BUBBLE_CATALOG_COMPACT = ['true', 'false'] as const
const BUBBLE_CATALOG_SIZES = ['default'] as const
const BUBBLE_CATALOG_STATES = ['default', 'expanded', 'collapsed'] as const
const MESSAGE_CATALOG_ALIGN = ['start', 'end'] as const
/* Same values as `MESSAGE_CATALOG_ALIGN` — the manifest's own axis name for
   `Message` ("variants") and the CVA contract's ("align") are different
   words for the row's one choice, so the coverage check wants both spelled. */
const MESSAGE_CATALOG_VARIANTS = ['start', 'end'] as const
const MESSAGE_CATALOG_SIZES = ['default'] as const
const MESSAGE_CATALOG_STATES = ['default'] as const
/** The transcript's own vertical rhythm — the one named `rhythm` value. */
const MESSAGE_CATALOG_RHYTHM = ['transcript'] as const
/** `PaneColumn`'s own shapes: the reading column both the transcript's scroll
 *  box and the room's stream share, the bars strip above the transcript's
 *  composer, and the sidebar's rail. */
const PANECOLUMN_CATALOG_INSET = ['reading', 'bars', 'rail'] as const
/** `PaneColumn` has no variant, size or state of its own — `inset` carries
 *  the whole contract — so these three match the manifest's own `['default']`. */
const PANECOLUMN_CATALOG_VARIANTS = ['default'] as const
const PANECOLUMN_CATALOG_SIZES = ['default'] as const
const PANECOLUMN_CATALOG_STATES = ['default'] as const
const SIDEBAR_CATALOG_VARIANTS = ['default'] as const
const SIDEBAR_CATALOG_SIZES = ['sm', 'default', 'lg'] as const
const SIDEBAR_CATALOG_STATES = [
  'default', 'hover', 'active', 'populated', 'working', 'needs-you', 'pinned',
  'worktree', 'folder-gone', 'trailing-glyph-rest', 'trailing-glyph-action',
  'long-title', 'room-folded', 'room-expanded',
  'more-sessions', 'other-projects', 'filtered', 'menu-open', 'folded-state', 'nested-rail',
] as const
const fullSidebarStore = previewStore(sidebarGeometryFixture(store.getSnapshot()))
const SidebarBoard = () => (
  <div className="grid gap-(--hd-space-4)" data-catalog-example="sidebar" data-catalog-variants={SIDEBAR_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={SIDEBAR_CATALOG_SIZES.join(' ')} data-catalog-states={SIDEBAR_CATALOG_STATES.join(' ')}>
    <div className="grid gap-(--hd-space-2)" aria-label="Sidebar trailing slot anatomy">
      <SidebarMenu className="list-none">
        <SidebarMenuItem data-catalog-label-case="empty">
          <SidebarMenuButton trailingOverlay label="Long conversation titles can use the full row width at rest" />
          <SidebarMenuAction showOnHover aria-label="Empty slot actions"><MoreIcon size={14} /></SidebarMenuAction>
        </SidebarMenuItem>
        <SidebarMenuItem trailingMarks={2} data-catalog-title-case="conversation with worktree and folder-gone marks">
          <SidebarMenuButton trailingOverlay label="Pin the flaky inventory test after reconciling every retry branch" />
          <SidebarMenuBadge role="img" className="end-[calc(var(--hd-sidebar-end-rail)+var(--hd-sidebar-end-action-step))]" aria-label="Folder is gone — inventory-retry"><FolderGoneIcon size={11} /></SidebarMenuBadge>
          <SidebarMenuBadge role="img" aria-label="Worktree feat/inventory-retry"><BranchIcon size={11} /></SidebarMenuBadge>
          <SidebarMenuAction showOnHover aria-haspopup="menu" aria-expanded="false" aria-label="Actions for inventory retry"><MoreIcon size={14} /></SidebarMenuAction>
        </SidebarMenuItem>
        <SidebarMenuItem trailingMarks={4} data-catalog-label-case="badge" data-catalog-title-case="conversation with folder-gone worktree activity and needs-you marks" data-catalog-state="folded-state">
          <SidebarMenuButton trailingOverlay label={<span className="flex min-w-0 items-center gap-(--hd-space-1)"><span className="min-w-0 truncate">Pin the flaky inventory test after reconciling every retry branch</span><SidebarMenuState label="Needs you" tone="warning" state="limit" /></span>} />
          <SidebarMenuBadge role="img" className="end-[calc(var(--hd-sidebar-end-rail)+var(--hd-sidebar-end-double-action-step))]" aria-label="Folder is gone — inventory-retry"><FolderGoneIcon size={11} /></SidebarMenuBadge>
          <SidebarMenuBadge role="img" className="end-[calc(var(--hd-sidebar-end-rail)+var(--hd-sidebar-end-action-step))]" aria-label="Worktree feat/inventory-retry"><BranchIcon size={11} /></SidebarMenuBadge>
          <SidebarMenuBadge aria-label="Running"><Spinner size="sm" tone="neutral" aria-hidden /></SidebarMenuBadge>
          <SidebarMenuAction showOnHover aria-label="Badge row actions"><MoreIcon size={14} /></SidebarMenuAction>
        </SidebarMenuItem>
        <SidebarMenuItem trailingMarks={1} trailingActions={2} data-catalog-title-case="pinned project head with two actions">
          <SidebarMenuButton trailingActions={2} label="harnessdesk-project-name-kept-long-to-exercise-the-pinned-project-heading" />
          <SidebarMenuBadge aria-label="Pinned"><PinIcon size={11} /></SidebarMenuBadge>
          <SidebarMenuAction showOnHover className="end-[calc(var(--hd-sidebar-end-rail)+var(--hd-sidebar-end-action-step))]" aria-label="New session in harnessdesk-project-name-kept-long"><PlusIcon size={12} /></SidebarMenuAction>
          <SidebarMenuAction showOnHover aria-label="Actions for harnessdesk-project-name-kept-long"><MoreIcon size={12} /></SidebarMenuAction>
        </SidebarMenuItem>
        <SidebarMenuItem trailingMarks={2} data-catalog-title-case="room row with goal and held-message marks">
          <SidebarMenuButton label={<span className="flex min-w-0 items-center gap-(--hd-space-1)"><span className="min-w-0 truncate">Refund integration room with a deliberately long descriptive name</span><SidebarMenuState label="Needs you" tone="warning" state="limit" /></span>} />
          <SidebarMenuBadge kind="count" aria-label="Held messages">3</SidebarMenuBadge>
          <SidebarMenuAction showOnHover aria-label="Show agents in refund integration room"><MoreIcon size={12} /></SidebarMenuAction>
        </SidebarMenuItem>
        <SidebarMenuItem trailingMarks={1} data-catalog-title-case="nested room member">
          <SidebarMenuButton size="sm" label="Member session title that continues beyond the visible sidebar row" />
          <SidebarMenuBadge role="img" aria-label="Worktree member mark"><BranchIcon size={11} /></SidebarMenuBadge>
          <SidebarMenuAction showOnHover aria-label="Member session actions"><MoreIcon size={12} /></SidebarMenuAction>
        </SidebarMenuItem>
        <SidebarMenuItem trailingMarks={1} data-catalog-title-case="more sessions row">
          <SidebarMenuButton size="sm" label="4 more sessions with long titles after the visible project window" />
          <SidebarMenuBadge aria-label="More session count">4</SidebarMenuBadge>
        </SidebarMenuItem>
      </SidebarMenu>
      <SidebarMenu aria-label="Nested row end rail">
        <SidebarMenuItem trailingMarks={1} data-catalog-title-case="nested room head">
          <div className="relative min-w-0">
            <SidebarMenuButton label="Release room for coordinating the long-running storefront migration" />
            <SidebarMenuBadge aria-label="Room member count">2</SidebarMenuBadge>
            <SidebarMenuAction showOnHover aria-label="Release room actions"><MoreIcon size={14} /></SidebarMenuAction>
          </div>
          <SidebarMenu nested>
            <SidebarMenuItem trailingMarks={1} data-catalog-title-case="nested member row" data-catalog-state="nested-rail">
              <SidebarMenuButton size="sm" label="Untitled member session with a deliberately long title" />
              <SidebarMenuBadge role="img" aria-label="Nested member worktree"><BranchIcon size={11} /></SidebarMenuBadge>
              <SidebarMenuAction showOnHover aria-label="Untitled session actions"><MoreIcon size={14} /></SidebarMenuAction>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarMenuItem>
      </SidebarMenu>
    </div>
    <section data-catalog-case="project-team-seat-hierarchy"><SidebarStructureExample /></section>
    <div className="relative h-[48rem] w-[12.5rem] max-w-full overflow-hidden rounded-(--hd-radius) border border-sidebar-border">
      <Mount with={fullSidebarStore}><ProductSidebar
        onOpenSettings={() => {}}
        onOpenTeams={() => {}} onOpenAgents={() => {}}
        onOpenUsage={() => {}}
        onBrowseFolders={() => {}}
        onSignIn={() => {}}
        onSearch={() => {}}
      /></Mount>
      <span aria-hidden="true" data-sidebar-end-rail-guide className="pointer-events-none absolute inset-y-0 right-[calc(var(--hd-sidebar-end-column)-var(--hd-icon-target)/2)] z-50 w-(--hd-space-px) bg-(--hd-foreground) opacity-40" />
    </div>
    <div className="grid grid-cols-3 gap-(--hd-space-2)" aria-label="Sidebar menu row sizes">
      {SIDEBAR_CATALOG_SIZES.map((size) => <SidebarMenuButton key={size} size={size} data-catalog-size={size} label={`Conversation · ${size}`} />)}
    </div>
    <div className="grid gap-(--hd-space-2)">
      <Text role="navigation">The seat menu at a narrow column width</Text>
      <div
        data-catalog-case="seat-menu-width"
        style={{ width: FRAME.sidebar.min }}
      >
        <Mount>
          <AccountFooter onOpenSettings={() => {}} onOpenUsage={() => {}} onSignIn={() => {}} />
        </Mount>
      </div>
    </div>
    <div className="grid gap-(--hd-space-2)">
      <Text role="navigation">Real sidebar menus at a narrow column width</Text>
      <div
        data-catalog-case="sidebar-menu-widths"
        style={{ width: FRAME.sidebar.min }}
        className="h-[calc(var(--sidebar-width)*2)] overflow-hidden rounded-(--hd-radius) border border-sidebar-border bg-sidebar text-sidebar-foreground"
      >
        <Mount>
          <ProductSidebar
            onOpenSettings={() => {}}
            onOpenTeams={() => {}} onOpenAgents={() => {}}
            onOpenUsage={() => {}}
            onBrowseFolders={() => {}}
            onSignIn={() => {}}
            onSearch={() => {}}
          />
        </Mount>
      </div>
    </div>
  </div>
)

const ButtonBoard = () => (
  <>
    <div className={styles.matrix} data-catalog-states={BUTTON_CATALOG_STATES.join(' ')}>
      {BUTTON_CATALOG_VARIANTS.map((variant) => (
        <Case key={variant} label={variant}>
          <Button variant={variant} data-catalog-variant={variant}>Continue</Button>
          <Button variant={variant} disabled>
            Continue
          </Button>
          <Button variant={variant} size="sm">
            Small
          </Button>
        </Case>
      ))}
      <Case label="icon only">
        <Button variant="ghost" size="icon-sm" aria-label="Terminal">
          <TerminalIcon />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Folder">
          <FolderIcon />
        </Button>
      </Case>
      <Case label="all supported sizes">
        <div className="flex w-full flex-wrap items-start gap-2">
          {BUTTON_CATALOG_SIZES.map((size) => (
            <Button key={size} variant={size === 'navigation-edge' ? 'row' : 'outline'} size={size} data-catalog-size={size} aria-label={`Button size ${size}`}>
              {size.startsWith('icon') ? <TerminalIcon size={14} /> : size}
            </Button>
          ))}
        </div>
      </Case>
    </div>
    <p className={styles.rule}>
      At most one <code>primary</code> per surface — it is the thing the surface exists for. Anything
      that throws work away is <code>danger</code>, which reads as red text on the ordinary ground
      until the pointer commits it, so nobody deletes by reflex.
    </p>
    <p className={styles.rule}>
      The shape is not written in this component. It comes from{' '}
      <code>--hd-btn-radius</code>, <code>--hd-btn-h</code> and the rest of the button block in{' '}
      <code>tokens.css</code>, which is why the <strong>Pill buttons</strong> foundation above
      restyles every button in the app without touching a line of TSX.
    </p>
  </>
)

const StateBoard = () => (
  <>
    <div className={styles.matrix}>
      <Case label="dot">
        <Dot state="ready" />
        <Dot state="available" />
        <Dot state="signin" />
        <Dot state="limit" />
        <Dot state="new" aria-label="New" />
        <Dot state="broken" />
        <Dot state="unknown" />
        <Dot state="starting" />
        <Dot state="signin" pulse />
      </Case>
      <Case label="outcome mark">
        <OutcomeMark tone="success" aria-label="Done"><TodoDoneIcon size={16} /></OutcomeMark>
        <OutcomeMark tone="danger" aria-label="Failed"><NotSoIcon size={16} /></OutcomeMark>
        <OutcomeMark tone="warning" aria-label="Not shown"><UnknownIcon size={16} /></OutcomeMark>
        <OutcomeMark aria-label="Not needed"><TodoDoneIcon size={16} /></OutcomeMark>
      </Case>
      <Case label="chip">
        <Chip state="ready" />
        <Chip state="available" />
        <Chip state="signin" />
        <Chip state="unknown" />
        <Chip state="starting" />
      </Case>
      <Case label="chip, said better">
        <Chip state="limit" label="Out of weekly credit until Thursday" />
        <Chip state="broken" label="No executable at that path" />
      </Case>
      <Case label="chip tones">
        <Chip tone="neutral">Neutral</Chip>
        <Chip tone="brand">Brand</Chip>
        <Chip tone="success">Success</Chip>
        <Chip tone="warning">Warning</Chip>
        <Chip tone="danger">Danger</Chip>
        <Chip tone="info">Info</Chip>
      </Case>
      <Case label="quiet chip tones">
        <Chip tone="neutral" variant="quiet">Neutral</Chip>
        <Chip tone="brand" variant="quiet">Brand</Chip>
        <Chip tone="success" variant="quiet">Success</Chip>
        <Chip tone="warning" variant="quiet">Warning</Chip>
        <Chip tone="danger" variant="quiet">Danger</Chip>
        <Chip tone="info" variant="quiet">Info</Chip>
      </Case>
      <Case label="chip with its own dot tone">
        {/* The conversation header's status pill: neutral while running, and
            the one moving mark — the dot alone — brand and pulsing, so the
            pill does not shout through most of a turn. */}
        <Chip tone="neutral" dotTone="brand" dotPulse>Running</Chip>
        <Chip tone="warning" dotTone="warning">Waiting on you</Chip>
        <Chip tone="danger" dotTone="danger">Failed</Chip>
      </Case>
      <Case label="outline tag">
        <Chip tone="neutral" size="sm" variant="outline" emphasis>Loaded first</Chip>
      </Case>
      <Case label="chip identity tints">
        <Chip tint="blue">Branch</Chip>
        <Chip tint="amber">Tag</Chip>
        <Chip tint="violet">Session</Chip>
      </Case>
      <Case label="long identity chip">
        <Chip tint="blue" title="feat/promo-stacking-for-the-seasonal-storefront">
          <BranchIcon size={10} />
          <span>feat/promo-stacking-for-the-seasonal-storefront</span>
        </Chip>
      </Case>
      <Case label="emphatic current chip">
        <Chip tone="brand" emphasis>HEAD</Chip>
      </Case>
      <Case label="stale and unknown">
        <Chip tone="success" stale>Passed yesterday</Chip>
        <Chip tone="danger" unknown />
        <Chip tone="warning" unknown>Last checked</Chip>
      </Case>
      <Case label="one line, in a narrow card">
        <div className="flex w-44 flex-wrap gap-1 rounded-(--hd-radius-md) border border-(--hd-border) p-2">
          <Chip tone="success">verify ✓ @a1b2c3d</Chip>
          <Chip tone="neutral" stale>verify ✓ @a1b2c3d — 2 commits since</Chip>
          <Chip tone="neutral" stale>+120 −30 in 6 files — 2 commits since</Chip>
        </div>
      </Case>
      <Case label="counts, zero draws nothing">
        <Chip tone="neutral" count={5}>never fired</Chip>
        <Chip tone="warning" count={2}>copies differ</Chip>
        <Chip tone="warning" count={0}>reach none</Chip>
      </Case>
      <Case label="pull request states">
        {(['open', 'draft', 'merged', 'closed'] as const).map((state) => (
          <StatePill key={state} state={state} />
        ))}
      </Case>
      <Case label="check outcomes">
        {(['passed', 'failed', 'running', 'skipped', 'timed out'] as const).map((state) => {
          const { label, tone } = stateTone(state)
          return <Chip key={state} tone={tone}>{label}</Chip>
        })}
      </Case>
      <Case label="running operation">
        <Spinner size="sm" tone="brand" aria-label="Loading" />
      </Case>
      <Case label="text marks">
        <span className="flex items-baseline gap-2"><TextMark role="row"><TodoPendingIcon size={12} /></TextMark><Text role="row">Planned</Text></span>
        <span className="flex items-baseline gap-2"><TextMark role="row" tone="success"><CheckIcon size={12} /></TextMark><Text role="row">Done</Text></span>
        <span className="flex items-baseline gap-2"><TextMark role="row" tone="warning"><CrossIcon size={12} /></TextMark><Text role="row">Failed</Text></span>
      </Case>
      <Case label="library row facts">
        <Monogram>CR</Monogram>
        <MetaList><span>3 copies</span><span>Last Tuesday</span></MetaList>
        <CodeText as="code" size="inherit">~/skills/code-review</CodeText>
      </Case>
      <Case label="supporting note with icon">
        <Note ink="muted" icon={<FolderIcon size={13} />}>Manifest required</Note>
      </Case>
      <Case label="note with recovery action · wraps when narrow">
        <Note tone="warn" action={<Button variant="outline" size="sm">Try again</Button>}>Run counts are unavailable for some Teams.</Note>
      </Case>
    </div>
    <p className={styles.rule}>
      Readiness keeps its eight states and dot. A toned chip judges any other compact fact; a tinted
      chip identifies one. The emphatic brand form marks the current item. Stale crosses out what is
      no longer current, while unknown says the fact cannot be determined. Pull requests and checks
      take their label and tone from one <code>stateTone</code> map.
    </p>
  </>
)

const ControlBoard = () => {
  const [on, setOn] = useState(true)
  const [effort, setEffort] = useState<'low' | 'medium' | 'high'>('medium')
  const [customize, setCustomize] = useState<CustomizeSection>('skill')
  return (
    <>
      <div className={styles.matrix}>
        <Case label="input variants and sizes">
          <div className="grid w-full gap-2" data-catalog-states={INPUT_CATALOG_STATES.join(' ')}>
            {INPUT_CATALOG_VARIANTS.map((variant) => (
              <Input key={variant} variant={variant} data-catalog-variant={variant} placeholder={variant} aria-label={`${variant} input`} />
            ))}
            {INPUT_CATALOG_SIZES.map((controlSize) => (
              <Input key={controlSize} controlSize={controlSize} data-catalog-size={controlSize} placeholder={controlSize} aria-label={`${controlSize} input size`} />
            ))}
            {INPUT_CATALOG_MEASURE.map(measure => (
              <Input key={measure} measure={measure} data-catalog-measure={measure} placeholder={measure} aria-label={`${measure} input measure`} />
            ))}
            <Input disabled value="disabled" aria-label="Disabled input" readOnly />
            <Input aria-invalid value="invalid" aria-label="Invalid input" readOnly />
          </div>
        </Case>
        <Case label="toggle">
          <div data-catalog-variants={SWITCH_CATALOG_VARIANTS.join(' ')} data-catalog-states={SWITCH_CATALOG_STATES.join(' ')}>
            <Switch checked={on} onCheckedChange={setOn} aria-label="Start sessions in a worktree" />
            {SWITCH_CATALOG_SIZES.map((size) => (
              <Switch key={size} size={size} data-catalog-size={size} checked={false} onCheckedChange={() => {}} aria-label={`${size} switch`} />
            ))}
            {SWITCH_CATALOG_ON.map((value) => (
              <SwitchShape key={value} checked={value === 'true'} data-catalog-on={value} />
            ))}
            <Switch checked aria-label="Managed by the runtime" disabled />
          </div>
        </Case>
        <Case label="native select variants and sizes">
          <div className="grid w-full gap-2" data-catalog-states={NATIVE_SELECT_CATALOG_STATES.join(' ')}>
            {NATIVE_SELECT_CATALOG_VARIANTS.map((variant) => (
              <NativeSelect key={variant} variant={variant} data-catalog-variant={variant} aria-label={`${variant} model`} defaultValue="default">
                <option value="default">The runtime&apos;s default</option>
                <option value="fast">Fast</option>
              </NativeSelect>
            ))}
            {NATIVE_SELECT_CATALOG_SIZES.map((controlSize) => (
              <NativeSelect key={controlSize} controlSize={controlSize} data-catalog-size={controlSize} aria-label={`${controlSize} select`} defaultValue="default">
                <option value="default">{controlSize}</option>
              </NativeSelect>
            ))}
            <NativeSelect disabled aria-label="Disabled select"><option>Disabled</option></NativeSelect>
          </div>
        </Case>
        <Case label="segmented">
          <div
            data-catalog-variants={TOGGLE_GROUP_CATALOG_VARIANTS.join(' ')}
            data-catalog-sizes={TOGGLE_GROUP_CATALOG_SIZES.join(' ')}
            data-catalog-states={TOGGLE_GROUP_CATALOG_STATES.join(' ')}
          >
          <Segmented
            label="Reasoning effort"
            value={effort}
            onChange={setEffort}
            options={[
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
            ]}
          />
          <div className="mt-2 flex flex-wrap gap-2">
            {/* Chips render on their own row below, so this row skips them. */}
            {TOGGLE_GROUP_CATALOG_VARIANTS.map((variant) => variant === 'chips' ? null : (
              <ToggleGroup key={variant} type="single" variant={variant} defaultValue="one" data-catalog-variant={variant}>
                <ToggleGroupItem value="one">One</ToggleGroupItem>
                <ToggleGroupItem value="two">Two</ToggleGroupItem>
              </ToggleGroup>
            ))}
            {TOGGLE_GROUP_CATALOG_SIZES.map((size) => (
              <ToggleGroup key={size} type="single" size={size} defaultValue="one" data-catalog-size={size}>
                <ToggleGroupItem value="one">{size}</ToggleGroupItem>
                <ToggleGroupItem value="two">Two</ToggleGroupItem>
              </ToggleGroup>
            ))}
          </div>
          {/* Chips get their own row so they cannot rewrap the existing size specimens. */}
          <div className="mt-2">
            <ToggleGroup type="single" variant="chips" defaultValue="one" data-catalog-variant="chips">
              <ToggleGroupItem value="one">One</ToggleGroupItem>
              <ToggleGroupItem value="two">Two</ToggleGroupItem>
            </ToggleGroup>
          </div>
          </div>
        </Case>
        <Case label="Customize navigation"><div data-catalog-variants={CUSTOMIZETABS_CATALOG_VARIANTS.join(' ')} data-catalog-sizes={CUSTOMIZETABS_CATALOG_SIZES.join(' ')} data-catalog-states={CUSTOMIZETABS_CATALOG_STATES.join(' ')}><CustomizeTabs value={customize} onChange={setCustomize} /></div></Case>
        <Case label="selection action"><SelectionActionExample /></Case>
      </div>
      <p className={styles.rule}>
        A toggle is a <code>&lt;button role=&quot;switch&quot;&gt;</code> rather than a checkbox
        because every one of these takes effect the moment it is pressed — there is no form to
        submit. Passing no <code>onChange</code> is how a control says the runtime owns this setting;
        it disables itself rather than lying about being editable.
      </p>
    </>
  )
}

const RowBoard = () => {
  const [choice, setChoice] = useState('ask')
  const [folded, setFolded] = useState(true)
  const [picked, setPicked] = useState(false)
  return (
    <>
      <Specimen measure="page" caption="A settings page, assembled from Row, RowButton and RowChoice">
      <div className={styles.stack}>
        <Text role="wordmark" data-catalog-size="wordmark">HarnessDesk</Text>
        <SectionHead level="label" name={<span data-slot="page-title-case" data-catalog-size="page">General</span>}
          description="Settings for this desk." />
        <SectionHead level="label" name="Plugins" action={<Button variant="outline" size="sm">Add</Button>} />
        <SectionHead
          sticky
          name="What is left"
          description="Gemini is out of quota."
          action={<Button variant="outline" size="sm">Range</Button>}
        />
        <Rows>
          <Row
            mark={<PluginIcon size={15} />}
            title="Browser"
            desc="Drive a page and read it back."
            control={<Switch checked onCheckedChange={() => {}} aria-label="Browser" />}
          />
          <Row
            mark={<PluginIcon size={15} />}
            title="Filesystem"
            desc="~/.harnessdesk/plugins/fs"
            control={<Switch checked={false} onCheckedChange={() => {}} aria-label="Filesystem" />}
          />
          <RowButton
            mark={<BranchIcon size={15} />}
            title="Worktrees"
            desc="Two checkouts on this machine"
            onClick={() => {}}
          />
        </Rows>

        <SectionHead level="label" name="A row that opens and folds" />
        <Rows data-catalog-case="row-fold">
          <RowButton
            kind="record"
            mark={<TerminalIcon size={16} />}
            title="Codex"
            chevron={false}
            onClick={() => {}}
            fold={{ open: !folded, onToggle: () => setFolded((was) => !was), label: `${folded ? 'Show' : 'Hide'} the accounts under Codex` }}
          />
          {!folded && <RowButton kind="record" face={<AccountMark size="row" data-tint="blue">JD</AccountMark>} title="dev" desc="dev@example.com" truncateDesc onClick={() => {}} />}
        </Rows>
        <SectionHead level="label" name="A row with its one action" />
        <Rows data-catalog-case="row-action">
          <RowButton
            kind="record"
            mark={<TerminalIcon size={16} />}
            title="Codex"
            desc="dev@example.com"
            onClick={() => {}}
          />
          <RowButton
            kind="record"
            mark={<TerminalIcon size={16} />}
            title="Qwen Code"
            onClick={() => {}}
            action={<Button size="sm" variant="outline">Sign in</Button>}
          />
        </Rows>
        <SectionHead level="label" name="A settings record’s actions" />
        <Rows data-catalog-case="settings-row-menu">
          <Row
            kind="record"
            mark={<BranchIcon size={15} />}
            title="Preview worktree"
            desc="/workspace"
            control={<SettingsRowMenu name="Preview worktree" location="/workspace" onRemove={() => {}} />}
          />
        </Rows>
        <Checkbox
          data-catalog-case="checkbox-label"
          checked={picked}
          onCheckedChange={(next) => setPicked(next === true)}
          label={<Text role="navigation">Install for Codex</Text>}
        />
        <Checkbox
          data-catalog-case="checkbox-hint"
          checked={picked}
          onCheckedChange={(next) => setPicked(next === true)}
          label="Start work"
          hint="Tasks and saved Flows. This can use your agents’ plans."
        />

        <SectionHead level="label"
          name="Account marks"
          description="An account's own colour, at every size, and the seat with no one in it."
        />
        {/* sm, the unnamed default and lg, each tinted and untinted, with the
            glyph each is drawn with in the app (13 in the seat menu's sm, 14
            in a default mark, 20 in lg), beside the dot a nested account row
            wears instead of its own mark. */}
        <div className="flex flex-wrap items-center gap-3" data-catalog-case="account-mark-sizes">
          <AccountMark size="sm" data-tint="blue"><RuntimeMark runtime={CURSOR_RUNTIME} size={13} /></AccountMark>
          <AccountMark size="sm"><RuntimeMark runtime={CURSOR_RUNTIME} size={13} /></AccountMark>
          <AccountMark data-tint="green"><RuntimeMark runtime={CLAUDE_CODE_RUNTIME} size={14} /></AccountMark>
          <AccountMark><RuntimeMark runtime={CLAUDE_CODE_RUNTIME} size={14} /></AccountMark>
          <AccountMark size="lg" data-tint="violet"><RuntimeMark runtime={CLAUDE_CODE_RUNTIME} size={20} /></AccountMark>
          <AccountMark size="lg"><RuntimeMark runtime={CLAUDE_CODE_RUNTIME} size={20} /></AccountMark>
          <AccountMark size="dot" aria-hidden="true" data-tint="rose">{null}</AccountMark>
          <AccountMark size="dot" aria-hidden="true">{null}</AccountMark>
        </div>
        {/* The empty seat: an agent that has answered no one is signed in,
            beside a tinted mark and a plain one at the same size. */}
        <div className="flex items-center gap-3" data-catalog-case="account-mark-off">
          <AccountMark size="sm" data-tint="blue"><RuntimeMark runtime={CURSOR_RUNTIME} size={13} /></AccountMark>
          <AccountMark size="sm"><RuntimeMark runtime={CURSOR_RUNTIME} size={13} /></AccountMark>
          <AccountMark size="sm" data-off=""><RuntimeMark runtime={CURSOR_RUNTIME} size={13} /></AccountMark>
        </div>

        <SectionHead level="label" name="When a runtime asks to run something" />
        <Rows>
          {[
            { id: 'ask', title: 'Ask every time', desc: 'Nothing runs until you say so.' },
            { id: 'session', title: 'Ask once a session', desc: 'The first yes covers the rest.' },
            { id: 'never', title: 'Never ask', desc: 'Everything runs. Worktrees only.' },
          ].map((option) => (
            <RowChoice
              key={option.id}
              title={option.title}
              desc={option.desc}
              selected={choice === option.id}
              onClick={() => setChoice(option.id)}
            />
          ))}
        </Rows>

        {/* A machine setting as Settings › Permissions ships it: one question,
            its answers as RowChoice rows, and what they share said once. */}
        <div data-catalog-case="question-wait">
          <Mount>
            <QuestionWaitSection />
          </Mount>
        </div>
      </div>
      </Specimen>
      <p className={styles.rule}>
        A row has no opinion about what its control is — that is what lets twelve settings pages
        share one anatomy. Only a row that <em>does</em> something is a{' '}
        <code>&lt;button&gt;</code>. Faces and controls centre on the whole text block;
        a reading stays beside the opening chevron, and a separate action takes its place.
      </p>
    </>
  )
}

const HeadBoard = () => (
  <>
    <Specimen measure="page" caption="A Runtimes page, and one row drilled into">
    <div className={styles.stack}>
      <Text role="wordmark" data-catalog-size="wordmark">HarnessDesk</Text>
      <SectionHead level="label" name={<span data-slot="page-title-case" data-catalog-size="page">Runtimes</span>}
        description="Which runtimes this app can start a session with."
        action={<Button variant="outline" size="sm">Add a runtime</Button>} />
      <SectionHead level="label" name="Browser" description="Drive a page and read it back. Available to runtimes that accept plugin tools." action={<Button variant="outline" size="sm">Remove</Button>} />
    </div>
    </Specimen>
    <p className={styles.rule}>
      20px and 600 weight name the app and a page; subjects use the reading step at medium. That is
      the whole heading scale — a screen that wants a third size is asking for a size the system
      does not have.
    </p>
    <Specimen caption="CJK — reading text, Button, Chip and Input; the document language orders the shared font stack">
      <CjkSpecimen />
    </Specimen>
  </>
)

const FaceBoard = () => (
  <>
    <Specimen caption="Face at its sizes, and one drawn into a subject summary">
    <div className={styles.stack}>
      <div>
        <PersonFace size={24} /> <AppIcon avatar="astronaut" size={24} /> <AppIcon avatar="pirate" size={24} />{' '}
        <PersonFace size={44} /> <AppIcon avatar="wizard" size={44} />
      </div>
      <SectionHead level="label" name="Jane Doe" description="A person's face, drawn through the canonical avatar primitive." />
    </div>
    </Specimen>
    <p className={styles.rule}>
      A person is a face; an account is a ring. A face is round unless the person chose square (the Faces dial
      above), and its corner follows that choice at every size. The tile is the shared avatar primitive — one
      plate, one hairline. PersonFace uses a neutral person glyph when no raster is available; AppIcon keeps a thing’s tile. Legacy Face uses the house mark for artwork this build
      does not ship: the third tile is an id no build has.
    </p>
  </>
)

/* The notice surfaces, each with the message it is for. The words are the
   desk's own situations, so the board reads as the app would. */
const NOTICE_NOW = 30 * 60_000
const NOTICE_CARD: NoticeMessage[] = [
  { id: 'update', tone: 'info', title: 'Relaunch to update', body: 'HarnessDesk 0.2.5 and one runtime update are ready.', action: { label: 'Relaunch', onSelect: () => {}, shortcut: '⌘R' } },
  { id: 'offer', title: 'Skills and servers to share', body: 'Your other runtimes have some this machine could use. Nothing is copied until you confirm.', action: { label: 'Review in Customize', onSelect: () => {} } },
]
const NOTICE_STRIP: NoticeMessage[] = [
  { id: 'pace', tone: 'warning', title: 'Alpha can continue.', body: 'Continue when ready.', action: { label: 'Continue with Alpha', onSelect: () => {} } },
  { id: 'signin', tone: 'danger', title: 'Cursor is not signed in.', action: { label: 'Sign in', onSelect: () => {} } },
]
const NOTICE_STRIP_MANY: NoticeMessage[] = [
  { id: 'strip-limit', tone: 'warning', title: 'Runtime B has reached its weekly limit.' },
  { id: 'strip-signin', tone: 'danger', title: 'Runtime C is not signed in.' },
]
/* Longer than any row it is shown in: the strip wraps it rather than cutting
   off the instruction at its end. */
const NOTICE_STRIP_LONG: NoticeMessage = {
  id: 'strip-version',
  tone: 'danger',
  title: 'Alpha was found at /usr/bin/false but would not report its version: it exited with code 1.',
  body: 'Run alpha --version in a terminal to see why, then choose Alpha again.',
  action: { label: 'Choose Alpha', onSelect: () => {} },
}
const NOTICE_INBOX: InboxMessage[] = [
  { id: 'i0', tone: 'info', from: 'Reviewer', title: 'Keep the old retry count, or raise it to five?', body: 'Five covers the documented flaps; three matches the other clients.', action: { label: 'Start as a task', onSelect: () => {} }, at: NOTICE_NOW - 60_000 },
  { id: 'i1', tone: 'warning', title: 'On course to run out', body: 'Claude Code will run out in 51m, before the window resets.', action: { label: 'Switch runtime', onSelect: () => {} }, at: NOTICE_NOW - 4 * 60_000 },
  { id: 'i2', tone: 'info', title: 'Relaunch to update', body: 'HarnessDesk 0.2.5 is ready.', at: NOTICE_NOW - 2 * 3_600_000 },
  { id: 'i3', from: 'Checkout hardening', title: 'Goal finished', body: 'Checkout hardening closed its last card.', at: NOTICE_NOW - 26 * 3_600_000, read: true },
]

/* The plan list the Tasks panel and the transcript both draw: every state a
   step can be in, a long step that wraps under its first line, and a
   priority chip on the step's own line. */
const ChecklistBoard = () => (
  <div className={styles.stack}>
    <Case label="every state, and a long step wrapping under its first line">
      <div style={{ width: 'calc(var(--hd-space-16) * 4)' }}>
        <Checklist label="Tasks">
          <ChecklistItem state="done">Inspect fetchJson and list the inputs it accepts</ChecklistItem>
          <ChecklistItem state="active">Define validation rules: a URL string, non-empty, and http or https only</ChecklistItem>
          <ChecklistItem state="pending" after={<Chip size="sm" tone="neutral">high</Chip>}>
            Implement validation in fetchHelper.js with clear error messages
          </ChecklistItem>
          <ChecklistItem state="pending">Add tests for invalid inputs and the happy path</ChecklistItem>
        </Checklist>
      </div>
    </Case>
    <Case label="all done">
      <div style={{ width: 'calc(var(--hd-space-16) * 4)' }}>
        <Checklist>
          <ChecklistItem state="done">Explore the repo</ChecklistItem>
          <ChecklistItem state="done">Ship it</ChecklistItem>
        </Checklist>
      </div>
    </Case>
  </div>
)

const QrCodeBoard = () => (
  <div className={styles.stack}>
    <Case label="a pairing link, dark on light whatever the theme">
      <QrCode text="harnessdesk://pair?c=preview" label="Pairing code" />
    </Case>
  </div>
)

const NOTICE_ASK: NoticeMessage = {
  id: 'ask',
  tone: 'info',
  title: 'Alpha needs your decision.',
  body: 'Choose how Alpha retries after the failed check.',
  action: { label: 'Continue with Alpha', onSelect: () => {} },
}

const NOTICE_LONG_PATH: NoticeMessage = {
  id: 'long-path',
  tone: 'warning',
  title: 'Alpha can continue.',
  body: `https://example.com/${'unbreakablepathsegment'.repeat(8)}`,
  action: { label: 'Continue with Alpha', onSelect: () => {} },
}

const NOTICE_COMPOSER: NoticeMessage = {
  id: 'composer-limit',
  tone: 'warning',
  title: 'This conversation cannot start until its runtime reconnects.',
  body: 'The current conversation stays here while the connection is restored.',
}

/* Every surface in every state the app can put it in, drawn by the shipped
   components with the props the app passes: one message and several, with and
   without an action, dismissable and not, the second dismissal's "Stop showing
   this", the inbox empty, all read and full, and each kind of toast. */
const LegacyNoticeHosts = () => {
  const [inbox, setInbox] = useState(NOTICE_INBOX)
  const read = (id: string) => setInbox((all) => all.map((message) => (message.id === id ? { ...message, read: true } : message)))
  return (
    <div className={styles.stack}>
      <Case label="card: one message">
        <div style={{ width: 'calc(var(--hd-space-16) * 3.5)' }}>
          <NoticeCard messages={NOTICE_CARD.slice(1)} onDismiss={() => {}} />
        </div>
      </Case>
      <Case label="card: several, paged one at a time">
        <div style={{ width: 'calc(var(--hd-space-16) * 3.5)' }}>
          <NoticeCard messages={NOTICE_CARD} onDismiss={() => {}} />
        </div>
      </Case>
      <Case label="card: long path wraps beside its controls">
        <div style={{ width: 'calc(var(--hd-space-16) * 3.5)' }}>
          <NoticeCard messages={[NOTICE_LONG_PATH]} onDismiss={() => {}} />
        </div>
      </Case>
      <Case label="card: dismissed twice before — the × offers Stop showing this">
        <div style={{ width: 'calc(var(--hd-space-16) * 3.5)' }}>
          <NoticeCard messages={NOTICE_CARD.slice(1)} onDismiss={() => {}} onMute={() => () => {}} />
        </div>
      </Case>
      <Case label="composer: one line with an action and dismiss">
        <div style={{ width: 'min(var(--hd-column), 100%)' }}>
          <ComposerNotice message={NOTICE_STRIP[0]!} onDismiss={() => {}} />
        </div>
      </Case>
      <Case label="composer: two lines with an action and dismiss">
        <div style={{ width: 'min(var(--hd-column), 100%)' }}>
          <ComposerNotice message={NOTICE_ASK} onDismiss={() => {}} />
        </div>
      </Case>
      <Case label="composer: long path wraps before its action and dismiss">
        <div style={{ width: 'calc(var(--hd-space-16) * 5)' }}>
          <ComposerNotice message={NOTICE_LONG_PATH} onDismiss={() => {}} />
        </div>
      </Case>
      <Case label="composer: a standing condition, in the outlet for its visible conversation">
        <div style={{ width: 'min(var(--hd-column), 100%)' }}>
          <ComposerNoticeStack>
            <ComposerNotice message={NOTICE_COMPOSER} onDismiss={() => {}} />
          </ComposerNoticeStack>
        </div>
      </Case>
      <Case label="composer: each tone, with and without an action or a dismiss">
        <div style={{ width: 'min(var(--hd-column), 100%)' }}>
          <ComposerNoticeStack>
            <ComposerNotice message={NOTICE_STRIP[0]!} onDismiss={() => {}} />
            <ComposerNotice message={{ ...NOTICE_STRIP[1]!, id: 'signin-2' }} />
            <ComposerNotice message={{ id: 'plain', title: 'Reconnecting to the host…' }} />
          </ComposerNoticeStack>
        </div>
      </Case>
      <Case label="decision: three answers, the recommended one first, and the box that makes it the rule">
        <div style={{ width: 'min(var(--hd-column), 100%)' }}>
          <ComposerNoticeStack>
            <DecisionNotice
              message="Alpha · work reached its usage limit."
              detail="Resets at 4:30 PM"
              choices={[{ id: 'switch', label: 'Switch to Alpha · personal', primary: true }, { id: 'wait', label: 'Wait until reset' }, { id: 'stop', label: 'Stop' }]}
              always={{ label: 'Always do this' }}
              alternatives={{ label: 'Choose another…', items: [{ id: 'gateway', name: 'Alpha · gateway', chip: 'API key', group: 'Accounts' }, { id: 'beta', name: 'Beta', chip: 'Nearly out', group: 'Agents' }], onPick: () => {} }}
              onChoose={() => {}}
            />
          </ComposerNoticeStack>
        </div>
      </Case>
      <Case label="decision: an answer that cannot be taken says why on hover; the fact is the detail">
        <div style={{ width: 'calc(var(--hd-space-16) * 5)' }}>
          <DecisionNotice
            message="Alpha reached its usage limit."
            detail="No reset time known"
            choices={[{ id: 'switch', label: 'Switch now', disabled: true, title: 'No other account or agent has room' }, { id: 'stop', label: 'Stop' }]}
            always={{ label: 'Always do this for Alpha' }}
            onChoose={() => {}}
          />
        </div>
      </Case>
      <Case label="composer tail: the live line and a state notice are one strip">
        <div style={{ width: 'min(var(--hd-column), 100%)' }}>
          <ComposerTail>
            <TurnWorkLive settled>Alpha is waiting for your approval</TurnWorkLive>
            <TurnWorkLive settled>Beta is not open; sending opens it too.</TurnWorkLive>
          </ComposerTail>
        </div>
      </Case>
      <Case label="composer tail: plain queue status without a tinted strip">
        <ComposerTail variant="plain"><Text role="meta">2 agents working · Sends after their turns</Text></ComposerTail>
      </Case>
      <Case label="composer: an Agent asks, and the strip sharing the stack">
        <div style={{ width: 'min(var(--hd-column), 100%)' }}>
          <ComposerNoticeStack>
            <NoticeStrip messages={[{ id: 'link', tone: 'warning', title: 'Reconnecting to the host…' }]} onDismiss={() => {}} />
            <ComposerNotice message={NOTICE_ASK} onDismiss={() => {}} onMute={() => {}} />
          </ComposerNoticeStack>
        </div>
      </Case>
      <Case label="strip: one static component example">
        <NoticeStrip messages={[NOTICE_STRIP[0]!]} onDismiss={() => {}} />
      </Case>
      <Case label="strip: several, paged">
        <NoticeStrip messages={NOTICE_STRIP_MANY} onDismiss={() => {}} />
      </Case>
      <Case label="strip: a long message wraps whole; the tile and link centre on it, the pager and dismiss keep the top">
        <div style={{ width: 'min(var(--hd-column), 100%)' }} data-notice-case="strip-wrapped">
          <NoticeStrip messages={[NOTICE_STRIP_LONG, NOTICE_STRIP_MANY[0]!]} onDismiss={() => {}} />
        </div>
      </Case>
      <Case label="composer: a long strip message wraps in the stack">
        <div style={{ width: 'min(var(--hd-column), 100%)' }} data-notice-case="strip-wrapped-composer">
          <ComposerNoticeStack>
            <NoticeStrip messages={[NOTICE_STRIP_LONG]} onDismiss={() => {}} />
          </ComposerNoticeStack>
        </div>
      </Case>
      <Case label="composer: the same long message as a composer notice follows the strip's rule">
        <div style={{ width: 'min(var(--hd-column), 100%)' }} data-notice-case="composer-wrapped">
          <ComposerNoticeStack>
            <ComposerNotice message={NOTICE_STRIP_LONG} onDismiss={() => {}} />
          </ComposerNoticeStack>
        </div>
      </Case>
      <Case label="strip: in a narrow pane the link moves under the message; the pager and dismiss stay">
        <div style={{ width: 'calc(var(--hd-space-16) * 5)' }} data-notice-case="strip-narrow">
          <NoticeStrip messages={NOTICE_STRIP} onDismiss={() => {}} />
        </div>
      </Case>
      <Case label="inbox: the bell and its panel; unread tints the bell">
        <div className="flex items-start gap-(--hd-space-4)">
          <InboxPanel messages={inbox} now={NOTICE_NOW} onOpen={read} />
          <div className="rounded-(--hd-radius-xl) border border-(--hd-border) bg-(--hd-popover) p-(--hd-space-1) shadow-(--hd-shadow-lg)">
            <InboxList
              messages={inbox}
              now={NOTICE_NOW}
              onOpen={read}
              onMarkAllRead={() => setInbox((all) => all.map((message) => ({ ...message, read: true })))}
              onClear={() => setInbox([])}
            />
          </div>
        </div>
      </Case>
      <Case label="inbox: all read, and empty">
        <div className="flex flex-wrap items-start gap-(--hd-space-4)">
          <InboxPanel messages={NOTICE_INBOX.map((message) => ({ ...message, read: true }))} now={NOTICE_NOW} />
          <div className="rounded-(--hd-radius-xl) border border-(--hd-border) bg-(--hd-popover) p-(--hd-space-1) shadow-(--hd-shadow-lg)">
            <InboxList messages={NOTICE_INBOX.map((message) => ({ ...message, read: true }))} now={NOTICE_NOW} />
          </div>
          <div className="rounded-(--hd-radius-xl) border border-(--hd-border) bg-(--hd-popover) p-(--hd-space-1) shadow-(--hd-shadow-lg)">
            <InboxList messages={[]} now={NOTICE_NOW} />
          </div>
        </div>
      </Case>
      <Case label="toast: a result, a failure that closes and leaves after a minute, and work under way">
        <div className="flex flex-wrap gap-(--hd-space-2)">
          <Button variant="secondary" type="button" onClick={() => showToast({ title: 'Backup saved to your Desktop.', action: { label: 'Show', onSelect: () => {} } })}>
            Result
          </Button>
          <Button variant="secondary" type="button" onClick={() => showToast({ tone: 'danger', title: 'Could not save the backup.', body: 'The disk is full.' }, { persist: true })}>
            Failure
          </Button>
          <Button
            variant="secondary"
            type="button"
            onClick={() => showProgress(new Promise((resolve) => setTimeout(resolve, 1500)), { working: 'Exporting…', done: 'Exported.', failed: 'Export failed.' })}
          >
            Under way
          </Button>
        </div>
        <Toaster />
      </Case>
    </div>
  )
}

/** A part that fails each time it is drawn, for the notice `FaultBoundary` puts in its place. */
const Undrawable = (): never => { throw new Error('A specimen that cannot be drawn') }

const AlertAndBannerExamples = () => (
  <>
    <Specimen measure="page" caption="Alert tones and variants, ActionError, FaultBoundary, a patch card, and every Banner">
    <div
      className={styles.stack}
      data-legacy-banner-examples=""
      data-catalog-variants={ALERT_CATALOG_VARIANTS.join(' ')}
      data-catalog-sizes={ALERT_CATALOG_SIZES.join(' ')}
      data-catalog-states={ALERT_CATALOG_STATES.join(' ')}
    >
      {ALERT_CATALOG_TONE.map((tone) => (
        <Alert key={tone} tone={tone} data-catalog-tone={tone}>
          <AlertContent>
            <AlertTitle>{tone}</AlertTitle>
            <AlertDescription>The canonical alert tone, rendered from the CVA contract.</AlertDescription>
          </AlertContent>
        </Alert>
      ))}
      {ALERT_CATALOG_VARIANTS.map((variant) => (
        <Alert key={variant} tone="neutral" variant={variant} data-catalog-variant={variant}>
          <AlertContent>
            <AlertTitle>{variant} neutral</AlertTitle>
            <AlertDescription>An ambient hand-off that belongs with the page.</AlertDescription>
          </AlertContent>
        </Alert>
      ))}
      <ActionError>Could not switch branches. The working tree has uncommitted changes.</ActionError>
      <ActionError action={{ label: 'Try again', onSelect: () => {} }}>Could not reach the agent’s server.</ActionError>
      <FaultBoundary part="specimen"><Undrawable /></FaultBoundary>
      <Card variant="flush">
        <PatchHeader>packages/ui/src/components/GitPane.tsx</PatchHeader>
        <section className="flex items-center gap-2 px-3 py-2">
          <FileState state="modified" />
          <span>One implementation for repository presentation</span>
          <ChangeStats added={12} removed={3} className="ml-auto" />
        </section>
      </Card>
      <ChangeDiff files={[{
        path: 'src/summary.ts', added: 1, removed: 1,
        hunks: [{ header: '@@ -8,3 +8,3 @@', lines: [
          { kind: 'context', number: 8, text: 'export const summary = (count: number) => {' },
          { kind: 'remove', number: 9, text: '  return count + " files"' },
          { kind: 'add', number: 9, text: '  return count === 1 ? "1 file" : count + " files"' },
          { kind: 'context', number: 10, text: '}' },
        ] }],
      }]} />
      <Banner tone="warning" title="Alpha can continue." actions={<BannerAction onClick={() => {}}>Continue with Alpha</BannerAction>} onDismiss={() => {}} />
      <div style={{ width: 'calc(var(--hd-space-16) * 5)' }}>
        <Banner
          tone="warning"
          title="Alpha can continue."
          actions={<BannerAction onClick={() => {}}>Continue with Alpha</BannerAction>}
          onDismiss={() => {}}
        >
          https://example.com/{'unbreakablepathsegment'.repeat(8)}
        </Banner>
      </div>
      <Banner
        tone="warning"
        title="Alpha needs your decision."
        actions={<BannerAction onClick={() => {}}>Continue with Alpha</BannerAction>}
        onDismiss={() => {}}
      >
        Choose how Alpha retries after the failed check.
      </Banner>
      <Banner tone="neutral" title="A newer version of the runtime is available." onDismiss={() => {}}>
        1.4.2 is installed; 1.5.0 adds the thing you asked about.
      </Banner>
      <Banner
        tone="info"
        title="Signed in."
        actions={<BannerAction onClick={() => {}}>Open settings</BannerAction>}
        onDismiss={() => {}}
      >
        Sessions you start now run as this account.
      </Banner>
      <Banner tone="warning" title="The turn did not finish." onDismiss={() => {}}>
        Three queued messages are still waiting. They will be sent when it does.
      </Banner>
      <Banner
        tone="danger"
        title="The runtime stopped responding."
        actions={
          <>
            <BannerAction onClick={() => {}}>Restart</BannerAction>
            <BannerAction variant="secondary" onClick={() => {}}>
              Show log
            </BannerAction>
          </>
        }
        onDismiss={() => {}}
      >
        It exited while the turn was open. Nothing was lost.
      </Banner>
      <Banner tone="info" compact role="status" onDismiss={() => {}}>
        Copied the transcript.
      </Banner>
    </div>
    </Specimen>

  </>
)

// Every tone, host size, line shape and mark combination comes from real code.
const NOTICE_TONES = ['neutral', 'info', 'success', 'warning', 'danger'] as const
const NoticeBoard = () => (
  <div className={`${styles.stack} w-full`}>
    <Specimen measure="page" caption="One notice: all tones, host sizes, copy shapes and marks">
      <div className={`${styles.stack} w-full`}>
        {(['standard', 'compact', 'floating'] as const).flatMap(host => NOTICE_TONES.flatMap(tone =>
          (['one-line', 'wrapped', 'stacked'] as const).flatMap(shape => [false, true].map(mark => (
            <Case key={`${host}-${tone}-${shape}-${mark}`} label={`${host} ${tone} ${shape}${mark ? ' with mark' : ''}`}>
              <div className="w-full" data-notice-case={`${host}-${tone}-${shape}-${mark ? 'mark' : 'glyph'}`}>
                <NoticeHost size={host === 'standard' ? 'standard' : 'compact'} floating={host === 'floating'}>
                  <Notice tone={tone} title={shape === 'one-line' ? 'Changes saved.' : 'Alpha needs your decision.'}
                    mark={mark ? <RuntimeMark runtime={CLAUDE_CODE_RUNTIME} size={14} /> : undefined}
                    actions={shape === 'stacked' ? ['Apply', 'Compare', 'Keep', 'Later'].map((label, index) => ({ label, onSelect: () => {}, kind: index === 0 ? 'primary' as const : 'secondary' as const })) : [{ label: 'View changes', onSelect: () => {}, kind: 'primary' }]}
                    onDismiss={() => {}}>
                    {shape === 'one-line' ? undefined : 'Choose how to continue after the failed check. The recorded work stays here while you compare the available changes.'}
                  </Notice>
                </NoticeHost>
              </div>
            </Case>
          )))
        ))}
      </div>
    </Specimen>
    <Case label="Library write result">
      <div className={`${styles.stack} w-full`}>
        {libraryNoticeResults.map((message, index) => <Notice key={index} {...message} />)}
      </div>
    </Case>
    <Case label="sidebar narrow and Inbox rows">
      <div style={{ width: 'calc(var(--hd-space-16) * 5)' }} data-notice-case="sidebar-narrow">
        <NoticeHost size="compact"><Notice tone="warning" title="Alpha needs your decision." actions={[{ label: 'Continue', onSelect: () => {} }]} onDismiss={() => {}}>
          Choose how Alpha retries after the failed check.
        </Notice></NoticeHost>
        <NoticeList title="Inbox"><NoticeRow tone="success" title="Changes saved." /><NoticeRow tone="info" title="A message from Alpha." mark={<RuntimeMark runtime={CLAUDE_CODE_RUNTIME} size={14} />} /></NoticeList>
        <NoticeHost size="compact"><NoticeStatus title="Waiting for Alpha." /></NoticeHost>
      </div>
    </Case>
    <Case label="two actions and the three-action fold">
      <div className={`${styles.stack} w-full`}>
        <Notice tone="success" title="Changes saved." actions={[{ label: 'View changes', onSelect: () => {}, kind: 'primary' }, { label: 'Close', onSelect: () => {} }]} />
        <Notice tone="danger" title="Could not save." actions={[{ label: 'Retry', onSelect: () => {}, kind: 'primary' }, { label: 'Choose folder', onSelect: () => {} }]} onDismiss={() => {}}>Choose a writable folder before saving these changes.</Notice>
        <div data-notice-case="three-actions"><Notice tone="success" title="Changes saved." actions={['Apply', 'Compare', 'Later'].map(label => ({ label, onSelect: () => {} }))} /></div>
      </div>
    </Case>
    <Case label="a labelled action keeps its text width">
      <div className="w-full" data-notice-case="labelled-action">
        <Notice tone="info" title="The activity log is ready." actions={[
          { label: 'View the complete activity log', onSelect: () => {}, kind: 'icon' },
        ]} />
      </div>
    </Case>
    <LegacyNoticeHosts />
    <AlertAndBannerExamples />
  </div>
)

const QUEUE_BOARD_KEY = sessionKey(runtimeId('codex'), sessionId('catalogue-queue'))
const QUEUE_BOARD_QUEUE: SessionQueue = {
  status: 'waiting',
  reason: null,
  messages: [
    { id: 'queue-board-1', state: 'queued', queuedAt: 0, input: [{ type: 'text', text: 'Run the focused tests again' }] },
    { id: 'queue-board-2', state: 'queued', queuedAt: 1, input: [{ type: 'text', text: 'Then write the release note' }] },
    { id: 'queue-board-3', state: 'queued', queuedAt: 2, input: [{ type: 'text', text: 'Open a pull request' }] },
  ],
} as unknown as SessionQueue
/** Send later: a fixed morning far ahead, so the row reads the same on every day the board is drawn. */
const QUEUE_BOARD_TIMED: SessionQueue = {
  status: 'waiting',
  reason: null,
  messages: [
    { id: 'queue-board-timed', state: 'queued', queuedAt: 0, sendAt: new Date(2099, 0, 1, 9).getTime(), input: [{ type: 'text', text: 'Summarise what changed today' }] },
  ],
} as unknown as SessionQueue
type QueueBoardStore = Pick<AppStore,
  'subscribe' | 'getSnapshot' | 'moveQueued' | 'updateQueued' | 'unqueue' | 'clearQueue' |
  'flushQueue' | 'sendQueuedNow' | 'addRecoverableDraft' | 'queueEdits'
>

/** An isolated MessageQueue store for one explorer board mount. */
export const createQueueBoardStore = (initial: SessionQueue = QUEUE_BOARD_QUEUE): QueueBoardStore => {
  let snapshot: AppSnapshot = {
    ...emptySnapshot(),
    activeSessionKey: QUEUE_BOARD_KEY,
    queues: new Map([[QUEUE_BOARD_KEY, initial]]),
  }
  const listeners = new Set<() => void>()
  const publish = (queue: SessionQueue) => {
    snapshot = { ...snapshot, queues: new Map([[QUEUE_BOARD_KEY, queue]]) }
    listeners.forEach((listener) => listener())
  }
  const matchingQueue = (key?: typeof QUEUE_BOARD_KEY | null) => key === QUEUE_BOARD_KEY
    ? snapshot.queues.get(QUEUE_BOARD_KEY)
    : undefined

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    queueEdits: new Map(),
    moveQueued: async (id, to, key) => {
      const queue = matchingQueue(key)
      if (!queue) return
      const from = queue.messages.findIndex((message) => message.id === id)
      if (from < 0 || to < 0 || to >= queue.messages.length || from === to) return
      const messages = [...queue.messages]
      const [message] = messages.splice(from, 1)
      if (!message) return
      messages.splice(to, 0, message)
      publish({ ...queue, messages })
    },
    updateQueued: async (id, input, key) => {
      const queue = matchingQueue(key)
      if (!queue) return
      const index = queue.messages.findIndex((message) => message.id === id)
      if (index < 0) return
      const messages = [...queue.messages]
      messages[index] = { ...messages[index]!, input }
      publish({ ...queue, messages })
    },
    unqueue: async (id, key) => {
      const queue = matchingQueue(key)
      if (!queue) return
      const messages = queue.messages.filter((message) => message.id !== id)
      if (messages.length === queue.messages.length) return
      publish({ ...queue, messages })
    },
    clearQueue: async (key) => {
      const queue = matchingQueue(key)
      if (!queue || queue.messages.length === 0) return
      publish({ ...queue, messages: [] })
    },
    // These actions have no catalogue-side effect; the real app records the
    // recovery draft and asks the host to flush the queue.
    flushQueue: async () => {},
    // Sending one now takes it off the board, as the host's answer would.
    sendQueuedNow: async (id, key) => {
      const queue = matchingQueue(key)
      if (!queue) return
      publish({ ...queue, messages: queue.messages.filter((message) => message.id !== id) })
    },
    addRecoverableDraft: () => {},
  }
}

const QUEUE_RECOVERY_NOTICES = [
  {
    id: 'message-not-sent',
    tone: 'warning' as const,
    title: 'Message not sent.',
    body: 'Restore the refused message to the composer; your current draft stays available.',
    action: { label: 'Restore', onSelect: () => {} },
  },
  {
    id: 'edit-not-saved',
    tone: 'warning' as const,
    title: 'Edit not saved.',
    body: 'Your edit wasn’t saved because its message is no longer waiting. Restore it to the composer.',
    action: { label: 'Restore', onSelect: () => {} },
  },
  {
    id: 'memory-only',
    tone: 'warning' as const,
    title: 'Message not sent.',
    body: 'Restore the refused message to the composer; your current draft stays available. Not saved for a reload — it stays only while this window is open.',
    action: { label: 'Restore', onSelect: () => {} },
  },
  {
    id: 'image-not-kept',
    tone: 'warning' as const,
    title: 'Image goes with your next message.',
    body: 'Not kept if the app restarts before you send.',
  },
]

const QueueBoardQueue = ({ queue }: { readonly queue?: SessionQueue }) => {
  const [queueBoardStore] = useState(() => createQueueBoardStore(queue))
  // Mount currently accepts AppStore rather than the exact store surface
  // consumed by MessageQueue; the stub itself stays typed to that surface.
  return (
    <Mount with={queueBoardStore as AppStore}><MessageQueue /></Mount>
  )
}

const QUEUE_BOARD_IMAGE = {
  id: 'layout',
  name: 'layout.png',
  path: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRVkAAAAASUVORK5CYII=',
}

const QueueBoardImage = () => {
  const [images, setImages] = useState([QUEUE_BOARD_IMAGE])
  const [index, setIndex] = useState<number | null>(null)
  return (
    <Case label="image attachments">
      <ImageAttachmentDropHint inline acceptsImages agentName="Agent A" />
      <ImageAttachmentTiles images={images} acceptsImages agentName="Agent A" onPreview={setIndex}
        onRemove={id => setImages(current => current.filter(image => image.id !== id))} />
      <ImageAttachmentPreview images={images} index={index} onClose={() => setIndex(null)} />
    </Case>
  )
}

const QueueBoard = () => (
  <>
    <Specimen caption="The shipped queue, its row editor, and recovery notices">
    <div className={styles.stack}>
      <Case label="inline edit · select Edit to open; clear text to disable Save: Remove this message instead of saving it empty">
        <div className="w-full" data-catalog-case="sortable-list">
          <QueueBoardQueue />
        </div>
      </Case>
      <Case label="timed message · waits in the queue for its time">
        <div className="w-full"><QueueBoardQueue queue={QUEUE_BOARD_TIMED} /></div>
      </Case>
      <Case label="recovery · restore a message or edit">
        <div style={{ width: 'min(var(--hd-column), 100%)' }}>
          <ComposerNoticeStack>
            {QUEUE_RECOVERY_NOTICES.map((message) => <ComposerNotice key={message.id} message={message} />)}
          </ComposerNoticeStack>
        </div>
      </Case>
      <QueueBoardImage />
      <Case label="text attachment">
        <ComposerNoteChip label="Page comment: Check the checkout heading"
          preview="Check the checkout heading" text="Check the checkout heading after adding a retry card." onRemove={() => {}} />
      </Case>
      <MenuPresentation icons="none" wide>
        <PopoverSurface limit="trigger" role="listbox" aria-label="Command suggestions">
          <MenuLabel>Commands</MenuLabel>
          <MenuListboxOption data={{ label: '/review' }} aria-selected={false} />
        </PopoverSurface>
      </MenuPresentation>
      <Text role="muted" as="div">
        Press <Keycap>esc</Keycap> to close; “Set<Text as="b" role="meta" ink="primary" weight="semibold">tings</Text>” shows the matched text at full ink and weight.
      </Text>
      <NoteList><li>A short supporting fact keeps its list anatomy.</li></NoteList>
      <ComposerShell className="relative min-h-20">
        <ComposerChip tone="brand" removeLabel="Remove report.pdf" onRemove={() => {}}>report.pdf</ComposerChip>
        <ComposerDropHint>Drop images to attach</ComposerDropHint>
      </ComposerShell>
      <ComposerShell resting facts={<ComposerFacts title="Mode, permissions and model"><Text role="muted" ink="muted">Plan</Text><Text role="muted" ink="muted">When it asks</Text></ComposerFacts>}>
        <ComposerText aria-label="A message box at rest" placeholder="Type a reply" />
        <ComposerTools><ComposerGap /><ComposerSend aria-label="Send from the resting box" disabled><SendIcon size={15} /></ComposerSend></ComposerTools>
      </ComposerShell>
    </div>
    </Specimen>
    <p className={styles.rule}>
      The rows and their inline editor are the shipped queue component. Empty edits disable Save
      with the reason on the button; recovery notices use the same shipped composer notice that
      keeps a message or edit available after delivery or a reload.
    </p>
  </>
)

/* The prose renderer reads the app's theme through the store, and this page
   has none; it gets the empty desk's snapshot, kept in one place so the store
   hands back the same object each time it is asked. */
const catalogueSnapshot = emptySnapshot()
const catalogueStore = { subscribe: () => () => {}, getSnapshot: () => catalogueSnapshot } as unknown as AppStore
const catalogueTurnFilesKey = sessionKey(runtimeId('codex'), sessionId('catalogue'))
const catalogueTurnFilesSnapshot = { ...catalogueSnapshot, activeSessionKey: catalogueTurnFilesKey }
const catalogueTurnFilesStore = {
  subscribe: () => () => {},
  getSnapshot: () => catalogueTurnFilesSnapshot,
  revertTurn: async () => ({ done: true, unrecoverable: false, partial: false }),
  redoTurn: async () => ({ done: true, unrecoverable: false, partial: false }),
  closeTurnFiles: () => {},
  setDetailsTab: () => {},
  openFile: () => {},
  dismissNotice: () => {},
} as unknown as AppStore
const catalogueRefusedMessage = 'Cannot put back /workspace/src/empty.ts: the runtime recorded no content for it. Nothing was changed.'
const catalogueRefusedSnapshot = {
  ...catalogueTurnFilesSnapshot,
  notices: [{ id: 'catalogue-undo-refused', class: 'result', level: 'error', message: catalogueRefusedMessage, at: 0 }],
}
const catalogueRefusedTurnFilesStore = {
  ...catalogueTurnFilesStore,
  getSnapshot: () => catalogueRefusedSnapshot,
  keep: () => {},
  revertTurn: async () => ({ done: false, unrecoverable: true, partial: false }),
} as unknown as AppStore
const CATALOGUE_TURN: Turn = { id: turnId('catalogue-turn'), items: [], status: 'completed', diff: null }
const CATALOGUE_TURN_ONE: readonly FileChange[] = [
  { path: '/workspace/src/checkout.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new\n' },
]
const CATALOGUE_TURN_SEVERAL: readonly FileChange[] = [
  ...CATALOGUE_TURN_ONE,
  { path: '/workspace/src/receipt.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new\n' },
  { path: '/workspace/src/tax.ts', kind: { type: 'add' }, diff: '+export const tax = 0\n' },
]
const CATALOGUE_UNRECOVERABLE_CHANGES: readonly FileChange[] = [
  { path: '/workspace/src/checkout.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new\n' },
  { path: '/workspace/src/empty.ts', kind: { type: 'delete' }, diff: '' },
  { path: '/workspace/src/receipt.ts', kind: { type: 'add' }, diff: '+export const receipt = true\n' },
]
const CATALOGUE_UNRECOVERABLE_TURN = {
  id: turnId('catalogue-unrecoverable'),
  items: [{ id: 'catalogue-file-changes', type: 'fileChange', changes: CATALOGUE_UNRECOVERABLE_CHANGES }],
  status: 'completed',
  diff: null,
} as unknown as Turn
const CATALOGUE_PARTIAL_CHANGES: readonly FileChange[] = [
  { path: '/workspace/src/profile.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-before\n+after\n' },
  { path: '/workspace/src/settings.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-before\n+after\n' },
  { path: '/workspace/src/summary.ts', kind: { type: 'add' }, diff: 'export const summary = true\n' },
]
const CATALOGUE_PARTIAL_TURN = {
  id: turnId('catalogue-partial'),
  items: [{ id: 'catalogue-partial-file-changes', type: 'fileChange', changes: CATALOGUE_PARTIAL_CHANGES }],
  status: 'completed',
  diff: null,
} as unknown as Turn
const cataloguePartialTurnFilesStore = {
  ...catalogueTurnFilesStore,
  // A host can report this result when it cannot take its failed pass back
  // after reverting at least one recorded file. This staged answer belongs to
  // the multi-file turn above, whose complete content makes each step undoable.
  revertTurn: async (id: Turn['id']) => id === CATALOGUE_PARTIAL_TURN.id
    ? { done: false, unrecoverable: false, partial: true }
    : { done: false, unrecoverable: false, partial: false },
} as unknown as AppStore
const CatalogueRevertedTurnFiles = () => {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // This board's host stub resolves Undo successfully to show the real
    // component's protected Redo state, without contacting a host service.
    host.current?.querySelector<HTMLButtonElement>('button[title^="Put these files back"]')?.click()
  }, [])
  return <div ref={host}><TurnFiles turn={CATALOGUE_TURN} changes={CATALOGUE_TURN_SEVERAL} root="/workspace" /></div>
}
const CatalogueUndoTurnFiles = ({ turn, changes }: { turn: Turn; changes: readonly FileChange[] }) => {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // Resolve the real card's Undo action through the staged store answer.
    host.current?.querySelector<HTMLButtonElement>('button[title^="Put these files back"]')?.click()
  }, [])
  return <div ref={host}><TurnFiles turn={turn} changes={changes} root="/workspace" /></div>
}

/** The same refused action in the catalogue and isolated screenshot preview. */
export const CatalogueRefusedUndo = ({ theme = 'light' }: { theme?: 'light' | 'dark' }) => (
  <StoreProvider store={catalogueRefusedTurnFilesStore}>
    <Notices />
    <Toaster theme={theme} />
    <CatalogueUndoTurnFiles turn={CATALOGUE_UNRECOVERABLE_TURN} changes={CATALOGUE_UNRECOVERABLE_CHANGES} />
  </StoreProvider>
)
const CATALOGUE_DIFF = [
  'diff --git a/src/new.ts b/src/new.ts',
  'new file mode 100644',
  'index 0000000..734dfc9',
  '--- /dev/null',
  '+++ b/src/new.ts',
  '@@ -0,0 +1,2 @@',
  '+export const opened = true',
  '+export const count = 2',
  'diff --git a/src/existing.ts b/src/existing.ts',
  'index 1111111..2222222 100644',
  '--- a/src/existing.ts',
  '+++ b/src/existing.ts',
  '@@ -8,2 +8,2 @@',
  '-const label = "Before"',
  '+const label = "After"',
  ' render(label)',
].join('\n')

const CATALOGUE_INLINE_EDIT = {
  id: 'catalogue-inline-edit',
  type: 'toolCall',
  tool: 'Edit src/existing.ts',
  source: { kind: 'builtin' },
  status: 'completed',
  args: {
    file_path: '/workspace/src/existing.ts',
    old_string: 'const label = "Before"',
    new_string: 'const label = "After"',
  },
} as AgentItem

/** A step whose body is an argument panel and an unwrapped text result, not a
 * plate — the shape that showed the two-edges defect against the command
 * step right below it. */
const CATALOGUE_AGENT_STEP = {
  id: 'catalogue-agent-step',
  type: 'toolCall',
  tool: 'Task',
  source: { kind: 'builtin' },
  status: 'completed',
  args: { description: 'Summarize the failing tests', subagent_type: 'general-purpose' },
  result: [{ type: 'json', value: [{ type: 'text', text: 'Three specs fail on the retry path.' }] }],
} as unknown as AgentItem

const CATALOGUE_COMMAND_STEP = {
  id: 'catalogue-command-step',
  type: 'command',
  command: 'pnpm test',
  cwd: '/workspace',
  origin: 'agent',
  actions: [{ type: 'unknown', command: 'pnpm test' }],
  status: 'completed',
  output: 'Tests 3 failed',
} as unknown as AgentItem

/** A runtime that answers a shell call with its own record, not a plain
 * result — read as the same command plate a `command` step draws. */
/* An agent that sends a result both as text for the reader and as a raw
   record repeating it: the record adds nothing, so the step draws once. */
const CATALOGUE_RESTATED_RESULT = {
  id: 'catalogue-restated-result',
  type: 'toolCall',
  tool: 'Grep',
  source: { kind: 'builtin' },
  status: 'completed',
  args: { pattern: '50[0-9]', path: 'src/checkout' },
  result: [
    { type: 'text', text: '3 matches in 2 files' },
    { type: 'json', value: { text: '3 matches in 2 files' } },
  ],
} as unknown as AgentItem

const CATALOGUE_RUNTIME_COMMAND_RESULT = {
  id: 'catalogue-runtime-command-result',
  type: 'toolCall',
  tool: 'run_command',
  source: { kind: 'builtin' },
  status: 'completed',
  args: {},
  result: [{
    type: 'json',
    value: {
      commandLine: 'pnpm build',
      workingDir: '/workspace',
      exitCode: 0,
      exit_code: 0,
      combinedOutput: 'Build succeeded in 4.2s',
      formatted_output: 'Build succeeded in 4.2s',
    },
  }],
} as unknown as AgentItem

/** A runtime that answers every call with a bare `{output, isError}` pair. */
const CATALOGUE_RUNTIME_ERROR_RESULT = {
  id: 'catalogue-runtime-error-result',
  type: 'toolCall',
  tool: 'run_query',
  source: { kind: 'builtin' },
  status: 'completed',
  args: {},
  result: [{ type: 'json', value: { output: 'connection refused', isError: true } }],
} as unknown as AgentItem

/** A runtime that answers every call with an empty `{output, isError}` pair. */
const emptyResult = [{ type: 'json', value: { output: '', isError: false } }]
const CATALOGUE_EMPTY_RESULTS = [
  { id: 'catalogue-empty-plan', type: 'toolCall', tool: 'todo_write', source: { kind: 'builtin' }, status: 'completed', args: { todos: [{ content: 'List the folder', status: 'completed' }, { content: 'Read the README', status: 'completed' }] }, result: emptyResult },
  { id: 'catalogue-empty-shell', type: 'toolCall', tool: 'ls -a', source: { kind: 'builtin' }, status: 'completed', args: { command: 'ls -a', description: 'List the folder' }, result: emptyResult },
  { id: 'catalogue-empty-read', type: 'toolCall', tool: 'read', source: { kind: 'builtin' }, status: 'completed', args: { file_path: '/workspace/README.md' }, result: emptyResult },
] as unknown as AgentItem[]

/** A short sent message — the bubble sized to its own words. */
const CATALOGUE_USER_SHORT = {
  id: 'catalogue-user-short',
  type: 'userMessage',
  content: [{ type: 'text', text: 'Does the gate need the renderer in CI too?' }],
  startedAt: Date.now() - 60_000,
} as unknown as AgentItem

/** Past the fold: the twelve-line clamp and its "Show all" toggle, measured
 * rather than guessed, so the catalogue proves the same behaviour a screen
 * gets rather than a drawing of it. */
const CATALOGUE_USER_LONG = {
  id: 'catalogue-user-long',
  type: 'userMessage',
  content: [{
    type: 'text',
    text: Array.from({ length: 18 }, (_, index) => `Line ${index + 1} of a message long enough to fold.`).join('\n'),
  }],
  startedAt: Date.now() - 30_000,
} as unknown as AgentItem

/** An attachment beside the words — the lightbox opens from the same tile a screen gets. */
const CATALOGUE_USER_IMAGE = {
  id: 'catalogue-user-image',
  type: 'userMessage',
  content: [
    { type: 'text', text: 'Here is the state after the fix.' },
    {
      type: 'image',
      name: 'Before-and-after.svg',
      url: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzMjAiIGhlaWdodD0iMTgwIj48cmVjdCB3aWR0aD0iMzIwIiBoZWlnaHQ9IjE4MCIgZmlsbD0iIzViOGRlZiIvPjxjaXJjbGUgY3g9IjE2MCIgY3k9IjkwIiByPSI0NiIgZmlsbD0iI2ZmZmZmZiIgZmlsbC1vcGFjaXR5PSIwLjg1Ii8+PC9zdmc+',
    },
  ],
  startedAt: Date.now() - 15_000,
} as unknown as AgentItem

/** The far side: full width, unframed, a Markdown answer. */
const CATALOGUE_ASSISTANT_ANSWER = {
  id: 'catalogue-assistant-answer',
  type: 'assistantMessage',
  phase: 'final',
  text: 'Ready to look at the change — the gate now runs the same build CI does, so a broken bundle fails locally instead of only in review.',
} as unknown as AgentItem

/** DeepSeek over its own ACP server: its three everyday tools, with real output. */
const CATALOGUE_DSH_TURN = [
  { id: 'catalogue-dsh-plan', type: 'toolCall', tool: 'todo_write', source: { kind: 'builtin' }, status: 'completed', args: { todos: [{ content: 'List the folder', status: 'completed' }, { content: 'Read the README', status: 'completed' }] }, result: [{ type: 'text', text: 'Updated todo list: 0 pending, 0 in progress, 2 completed.' }] },
  { id: 'catalogue-dsh-bash', type: 'toolCall', tool: 'bash', source: { kind: 'builtin' }, status: 'completed', args: { command: 'ls -a', description: 'List the folder' }, result: [{ type: 'text', text: '.\n..\nREADME.md\npackages' }] },
  { id: 'catalogue-dsh-read', type: 'toolCall', tool: 'read', source: { kind: 'builtin' }, status: 'completed', args: { file_path: '/workspace/README.md' }, result: [{ type: 'text', text: '# Workspace\n\nA small example project.' }] },
] as unknown as AgentItem[]

function CatalogueDiagramReading() {
  const [streaming, setStreaming] = useState(true)
  const source = '```mermaid\nflowchart LR\nA -->\n```'
  return (
    <StoreProvider store={catalogueStore}>
      <div data-testid="diagram-reading">
        <Button onClick={() => setStreaming(false)}>Finish reply</Button>
        <div className="h-64 overflow-auto" data-transcript>
          <Markdown streaming={streaming} text={source} />
          <p data-testid="diagram-reading-position">Continue reading</p>
          <div className="h-64" />
        </div>
      </div>
    </StoreProvider>
  )
}

function CatalogueDiagramSource() {
  const [text, setText] = useState('')
  const [streaming, setStreaming] = useState(true)
  const transcript = useRef<HTMLDivElement>(null)
  const find = useTranscriptFind({
    content: transcript,
    scroll: transcript,
    sessionKey: null,
    active: useCallback(() => true, []),
    release: useCallback(() => {}, []),
  })
  return (
    <StoreProvider store={catalogueStore}>
      <div data-testid="diagram-source">
        <Textarea aria-label="Reply Markdown" value={text} onChange={event => setText(event.currentTarget.value)} />
        <Button onClick={() => setStreaming(false)}>Finish reply</Button>
        <Button onClick={() => window.dispatchEvent(new Event(FIND_EVENT))}>Find in reply</Button>
        {find.bar}
        <div ref={transcript} className="h-64 overflow-auto" data-transcript>
          <FindQueryContext.Provider value={find.query}>
            <Markdown streaming={streaming} text={text} />
          </FindQueryContext.Provider>
        </div>
      </div>
    </StoreProvider>
  )
}

const CodeBoard = () => (
  <div className={styles.stack}>
    <Case label="command, output, and failure">
      <div className="w-full" data-testid="code-block-sample">
        <CodeBlock
          command="pnpm --filter @harnessdesk/ui exec vitest run src/components/Items"
          output={'Tests 1 failed\nDuration 1.8s'}
          exitCode={1}
        />
      </div>
    </Case>
    <Case label="the copy control">
      <CopyButton text="pnpm verify" label="Copy this command" />
    </Case>
    <Case label="the same plate in prose">
      <div className="w-full" data-testid="markdown-code-sample">
        <StoreProvider store={catalogueStore}>
          <Markdown text={'```ts\nconst opened = true\n```'} />
        </StoreProvider>
      </div>
    </Case>
    <Case label="diagram in a reply">
      <div className="w-full" data-testid="markdown-diagram-sample">
        <StoreProvider store={catalogueStore}>
          <Markdown text={'```mermaid\nflowchart LR\naccTitle: Delivery path\nDraft --> Review --> Publish\n```'} />
        </StoreProvider>
      </div>
    </Case>
    <Case label="a reply finishing while you read">
      <CatalogueDiagramReading />
    </Case>
    <Case label="diagram source preview">
      <CatalogueDiagramSource />
    </Case>
    <Case label="common diagrams">
      <StoreProvider store={catalogueStore}>
        {Object.entries({
          flow: 'flowchart LR\nA["Check<br/>Count<br>Limit<br />x < y"]:::step --> B["Collect results"]\nclassDef step fill:#abc\nstyle B fill:#def\nlinkStyle 0 stroke:#123',
          sequence: 'sequenceDiagram\nparticipant Reader\nparticipant Desk\nNote over Reader,Desk: Read<br/>Review\nReader->>Desk: Open reply\nDesk-->>Reader: Show diagram',
          class: 'classDiagram\nDocument <|-- Report\nclass Report {\n  +String title\n  +publish()\n}',
          state: 'stateDiagram-v2\n[*] --> Draft\nDraft --> Ready: Review complete\nReady --> [*]',
          er: 'erDiagram\nCUSTOMER ||--o{ ORDER : places\nORDER {\n  int id PK\n  string status\n}',
          gantt: 'gantt\ntitle Release schedule\ndateFormat YYYY-MM-DD\nsection Delivery\nReview :a1, 2026-12-10, 2d\nPublish :after a1, 1d',
          pie: 'pie showData\ntitle Work breakdown\n"Review" : 3\n"Publish" : 2',
        }).map(([kind, source]) => (
          <div key={kind} data-testid={`reply-diagram-${kind}`}>
            <Markdown text={`\`\`\`mermaid\n${source}\n\`\`\``} />
          </div>
        ))}
      </StoreProvider>
    </Case>
    <Case label="two hunks, including a new file">
      <div className="w-full" data-testid="diff-sample">
        <DiffView diff={CATALOGUE_DIFF} />
      </div>
    </Case>
    <Case label="wrapped changed words and file view options">
      <div className="w-full max-w-96" data-testid="diff-options-sample">
        <StoreProvider store={catalogueStore}>
          <DiffFilesView files={[
            { path: 'src/summary.ts', diff: '@@ -1 +1 @@\n-render("A long checkout summary stays inside this narrow pane so its final changed word is visible: before")\n+render("A long checkout summary stays inside this narrow pane so its final changed word is visible: after")' },
            { path: 'test/summary.ts', diff: '@@ -1 +1 @@\n-expect(summary).toBe("before")\n+expect(summary).toBe("after")' },
          ]} />
        </StoreProvider>
      </div>
    </Case>
    <Case label="the same plate in an opened step">
      <div className="w-full" data-testid="inline-diff-sample" data-register="light">
        <StoreProvider store={catalogueStore}>
          <ItemView item={CATALOGUE_INLINE_EDIT} root="/workspace" />
        </StoreProvider>
      </div>
    </Case>
    <Case label="an argument panel and a result, over a command — the shared step edges">
      <div className="w-full flex flex-col" data-testid="step-edges-sample" data-register="light">
        <StoreProvider store={catalogueStore}>
          <ItemView item={CATALOGUE_AGENT_STEP} root="/workspace" />
          <ItemView item={CATALOGUE_COMMAND_STEP} root="/workspace" />
        </StoreProvider>
      </div>
    </Case>
    <Case label="a result sent as text and as a record that only repeats it, drawn once">
      <div className="w-full" data-testid="restated-result-sample" data-register="light">
        <StoreProvider store={catalogueStore}>
          <ItemView item={CATALOGUE_RESTATED_RESULT} root="/workspace" />
        </StoreProvider>
      </div>
    </Case>
    <Case label="one changed file">
      <StoreProvider store={catalogueTurnFilesStore}>
        <TurnFiles turn={CATALOGUE_TURN} changes={CATALOGUE_TURN_ONE} root="/workspace" />
      </StoreProvider>
    </Case>
    <Case label="diagram that could not be drawn">
      <div className="w-full" data-testid="markdown-diagram-failure-sample">
        <StoreProvider store={catalogueStore}>
          <Markdown text={'```mermaid\nflowchart LR\nA -->\n```'} />
        </StoreProvider>
      </div>
    </Case>
    <Case label="several changed files">
      <StoreProvider store={catalogueTurnFilesStore}>
        <TurnFiles turn={{ ...CATALOGUE_TURN, id: turnId('catalogue-many') }} changes={CATALOGUE_TURN_SEVERAL} root="/workspace" />
      </StoreProvider>
    </Case>
    <Case label="put back: Close greyed until Redo or keep">
      <StoreProvider store={catalogueTurnFilesStore}>
        <CatalogueRevertedTurnFiles />
      </StoreProvider>
    </Case>
    <Case label="Undo refused: the unrecoverable file is named and the rest can be put back">
      <CatalogueRefusedUndo />
    </Case>
    <Case label="partial Undo: Close stays greyed until the half changed turn is resolved">
      <StoreProvider store={cataloguePartialTurnFilesStore}>
        <CatalogueUndoTurnFiles turn={CATALOGUE_PARTIAL_TURN} changes={CATALOGUE_PARTIAL_CHANGES} />
      </StoreProvider>
    </Case>
    <Case label="a runtime's own command record, unwrapped as the command plate">
      <div className="w-full" data-testid="runtime-command-result-sample" data-register="light">
        <StoreProvider store={catalogueStore}>
          <ItemView item={CATALOGUE_RUNTIME_COMMAND_RESULT} root="/workspace" />
        </StoreProvider>
      </div>
    </Case>
    <Case label="a runtime's own {output, isError} pair, unwrapped as output">
      <div className="w-full" data-testid="runtime-error-result-sample" data-register="light">
        <StoreProvider store={catalogueStore}>
          <ItemView item={CATALOGUE_RUNTIME_ERROR_RESULT} root="/workspace" />
        </StoreProvider>
      </div>
    </Case>
    <Case label="DeepSeek's own tools, with their output">
      <div className="w-full flex flex-col" data-testid="dsh-turn-sample" data-register="light">
        <StoreProvider store={catalogueStore}>
          {CATALOGUE_DSH_TURN.map((item) => <ItemView key={item.id} item={item} root="/workspace" />)}
        </StoreProvider>
      </div>
    </Case>
    <Case label="a runtime whose results come back empty">
      <div className="w-full flex flex-col" data-testid="empty-results-sample" data-register="light">
        <StoreProvider store={catalogueStore}>
          {CATALOGUE_EMPTY_RESULTS.map((item) => <ItemView key={item.id} item={item} root="/workspace" />)}
        </StoreProvider>
      </div>
    </Case>
    <p className={styles.rule}>
      A command and what it printed are one exact record, so they share one
      plate and one code register. Prose keeps its horizontal scroll because a
      source line is not a shell command and should not be reflowed.
    </p>
  </div>
)

/** A line of text or a rail row, standing in for real content — the same
 *  plain-rectangle convention this board already draws other rows in. */
const messageRows = (
  <>
    <div className="h-3 w-4/5 rounded-full bg-(--hd-muted)" />
    <div className="h-3 w-3/5 rounded-full bg-(--hd-muted)" />
    <div className="h-3 w-2/3 rounded-full bg-(--hd-muted)" />
  </>
)
const railRows = (
  <>
    <div className="h-4 w-full rounded-(--hd-radius-sm) bg-(--hd-muted)" />
    <div className="h-4 w-full rounded-(--hd-radius-sm) bg-(--hd-muted)" />
    <div className="h-4 w-full rounded-(--hd-radius-sm) bg-(--hd-muted)" />
  </>
)

/**
 * `PaneColumn`'s own inset, made visible rather than asserted: the outer box
 * is the pane's edge, the inner bordered box is where its content actually
 * starts, and the gap between the two — read back from `getComputedStyle`,
 * not typed here — is the padding `PaneColumn` adds. A moved token shows up
 * in this number the day it moves, rather than in a caption nobody edited.
 */
const PaneColumnDemo = (props: {
  inset: (typeof PANECOLUMN_CATALOG_INSET)[number]
  /** Only meaningful (and only ever passed) alongside `inset="reading"` —
   *  `PaneColumn` itself is what actually holds the two apart by type. */
  clearComposer?: boolean
  rows: React.ReactNode
  /** Unused here — `PaneColumn` below already carries its own. Accepted so
   *  the coverage scan (`ui-catalog.mjs`) finds the attribute in the map
   *  that renders this case, not only inside this component's own body. */
  'data-catalog-inset'?: string
}) => {
  const { inset, rows } = props
  const clearComposer = props.inset === 'reading' && (props.clearComposer ?? false)
  const column = useRef<HTMLDivElement>(null)
  const [meta, setMeta] = useState('')
  useEffect(() => {
    const el = column.current
    if (!el) return
    const read = (): void => {
      const style = getComputedStyle(el)
      const inline = Math.round(parseFloat(style.paddingLeft))
      const top = Math.round(parseFloat(style.paddingTop))
      const bottom = Math.round(parseFloat(style.paddingBottom))
      const vertical = clearComposer
        ? `bottom clears the composer (${bottom}px)`
        : top > 0
          ? `block ${top}px`
          : null
      setMeta([`inline ${inline}px`, vertical].filter(Boolean).join(' · '))
    }
    read()
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return () => observer.disconnect()
  }, [clearComposer])

  return (
    <div className="flex w-60 flex-col gap-(--hd-space-1)">
      <div
        className="relative overflow-hidden rounded-(--hd-radius-md) border border-(--hd-border) bg-(--hd-card)"
        style={{ height: clearComposer ? 132 : 104, '--composer-h': '28px' } as React.CSSProperties}
      >
        {props.inset === 'reading' ? (
          <PaneColumn ref={column} inset="reading" clearComposer={props.clearComposer} data-catalog-inset={inset} className="h-full">
            <div className="flex h-full flex-col justify-center gap-(--hd-space-1-5) rounded-(--hd-radius-sm) border border-(--hd-border-heavy) p-(--hd-space-1-5)">
              {rows}
            </div>
          </PaneColumn>
        ) : (
          <PaneColumn ref={column} inset={props.inset} data-catalog-inset={inset} className="h-full">
            <div className="flex h-full flex-col justify-center gap-(--hd-space-1-5) rounded-(--hd-radius-sm) border border-(--hd-border-heavy) p-(--hd-space-1-5)">
              {rows}
            </div>
          </PaneColumn>
        )}
        {clearComposer && (
          <div className="absolute inset-x-0 bottom-0 h-7 border-t border-(--hd-border) bg-(--hd-muted)" />
        )}
      </div>
      {/* The case's own caption line, below the pane box rather than over
          it — a case whose frame it would otherwise sit across. */}
      <Text as="div" role="meta" numeric className="text-(--hd-muted-foreground)">
        {meta}
      </Text>
    </div>
  )
}

/**
 * The transcript's own two message parts: `Message`, the row and its
 * alignment, and `Bubble`, what the words stand on. The rows below are the
 * real `ItemView` — the same component the transcript mounts, not a drawing
 * of it — so the clamp's "Show all" is measured here exactly as it is there.
 */
const MessageBoard = () => (
  <div className={styles.stack}>
    <div
      className={styles.matrix}
      data-catalog-variants={MESSAGE_CATALOG_VARIANTS.join(' ')}
      data-catalog-sizes={[...BUBBLE_CATALOG_SIZES, ...MESSAGE_CATALOG_SIZES].join(' ')}
      data-catalog-states={[...BUBBLE_CATALOG_STATES, ...MESSAGE_CATALOG_STATES].join(' ')}
    >
      {BUBBLE_CATALOG_VARIANTS.map((variant) => (
        <Case key={variant} label={`bubble: ${variant}`}>
          <Bubble variant={variant} data-catalog-variant={variant}>
            <BubbleContent>
              {variant === 'secondary' ? 'A short reply.' : 'An unframed answer, the full row.'}
            </BubbleContent>
          </Bubble>
        </Case>
      ))}
      {BUBBLE_CATALOG_COMPACT.map((value) => (
        <Case key={value} label={value === 'true' ? 'Short channel reply' : 'Full channel reply'}>
          <Bubble variant="ghost" compact={value === 'true'} data-catalog-compact={value}>
            <BubbleContent>Ready for review.</BubbleContent>
          </Bubble>
        </Case>
      ))}
      {MESSAGE_CATALOG_ALIGN.map((align) => (
        <Case key={align} label={`message align: ${align}`}>
          <Message align={align} data-catalog-align={align}>
            <Bubble variant={align === 'end' ? 'secondary' : 'ghost'}>
              <BubbleContent>
                {align === 'end' ? 'The current person, right-aligned.' : 'Everyone else, at the left.'}
              </BubbleContent>
            </Bubble>
          </Message>
        </Case>
      ))}
      {MESSAGE_CATALOG_RHYTHM.map((rhythm) => (
        <Case key={rhythm} label={`message rhythm: ${rhythm}`}>
          <Message align="end" rhythm={rhythm} data-catalog-rhythm={rhythm}>
            <Bubble variant="secondary">
              <BubbleContent>Sent, spaced at the transcript's own rhythm.</BubbleContent>
            </Bubble>
          </Message>
          <Message align="start" rhythm={rhythm} data-catalog-rhythm={rhythm}>
            <Bubble variant="ghost">
              <BubbleContent>Answered, at its own six px each way.</BubbleContent>
            </Bubble>
          </Message>
        </Case>
      ))}
    </div>
    <Case label="a sent message — end-aligned, sized to its own words">
      <div className="w-full" data-testid="message-user-short">
        <StoreProvider store={catalogueStore}>
          <ItemView item={CATALOGUE_USER_SHORT} root="/workspace" />
        </StoreProvider>
      </div>
    </Case>
    <Case label="a long sent message — clamped past twelve lines, fading its last line">
      <div className="w-full" data-testid="message-user-long">
        <StoreProvider store={catalogueStore}>
          <ItemView item={CATALOGUE_USER_LONG} root="/workspace" />
        </StoreProvider>
      </div>
    </Case>
    <Case label="a sent message with an image">
      <div className="w-full" data-testid="message-user-image">
        <StoreProvider store={catalogueStore}>
          <ItemView item={CATALOGUE_USER_IMAGE} root="/workspace" />
        </StoreProvider>
      </div>
    </Case>
    <Case label="an answer — start-aligned, unframed, the full row">
      <div className="w-full" data-testid="message-assistant-answer">
        <StoreProvider store={catalogueStore}>
          <ItemView item={CATALOGUE_ASSISTANT_ANSWER} root="/workspace" />
          <MessageFooter align="start">
            <CopyButton text="Ready to look at the change." label="Copy this message" />
            <Text as="span" role="meta" numeric>10:41 AM</Text>
          </MessageFooter>
        </StoreProvider>
      </div>
    </Case>
    <Case label="content composed directly — the surface and a footer, without a screen's own row">
      <div className="w-full" data-testid="message-content-direct">
        <Message align="end">
          <MessageContent className="items-end">
            <Bubble variant="secondary">
              <BubbleContent>Looks right.</BubbleContent>
            </Bubble>
            <MessageFooter align="end">
              <Text as="span" role="meta" numeric>10:41 AM</Text>
            </MessageFooter>
          </MessageContent>
        </Message>
      </div>
    </Case>
    <p className={styles.rule}>
      <code>Bubble</code> has two variants because two screens reach for one each:{' '}
      <code>secondary</code> is the current person&rsquo;s own words, filled and capped at two
      thirds of the column; <code>ghost</code> is everyone else&rsquo;s, unframed and the full
      row, because rendered prose is a document rather than a chip. The room&rsquo;s
      own channel line (the Channel board) stands on the same two parts.
    </p>
    <div
      className={styles.matrix}
      data-catalog-variants={PANECOLUMN_CATALOG_VARIANTS.join(' ')}
      data-catalog-sizes={PANECOLUMN_CATALOG_SIZES.join(' ')}
      data-catalog-states={PANECOLUMN_CATALOG_STATES.join(' ')}
    >
      {PANECOLUMN_CATALOG_INSET.map((inset) => (
        <Case key={inset} label={`pane column: ${inset}`}>
          <PaneColumnDemo
            inset={inset}
            data-catalog-inset={inset}
            rows={inset === 'rail' ? railRows : messageRows}
          />
        </Case>
      ))}
      <Case label="pane column: reading, clearing a composer">
        <PaneColumnDemo inset="reading" clearComposer rows={messageRows} />
      </Case>
    </div>
    <p className={styles.rule}>
      <code>PaneColumn</code> is the inline-and-bottom inset a scrolling pane's own
      reading column keeps. <code>reading</code> is that column itself — the
      transcript's own scroll box, which also clears its floating composer, and the
      room's stream, which does not — one inset, since a non-scrolling sibling's
      `scrollbar-gutter` reservation already supplies the rest for either. <code>bars</code>
      differs for a stated reason: the strip above the transcript's composer is not
      itself a scroll box, so it adds that gutter back explicitly. <code>rail</code> is
      the sidebar's own row indent. The small number in the corner of each is read off the
      rendered box's own computed style, not written here.
    </p>
  </div>
)

export const DialogBoard = () => {
  const [open, setOpen] = useState<null | 'plain' | 'form' | 'confirm' | 'approval' | 'board-tool-approval' | 'lightbox'>(null)
  const [name, setName] = useState('')
  const [ceiling, setCeiling] = useState<'read' | 'edit' | 'publish' | 'merge' | 'unavailable'>('read')
  return (
    <>
      <div className={styles.matrix}>
        <Case label="open one">
          <Button variant="secondary" onClick={() => setOpen('plain')}>Dialog</Button>
          <Button variant="secondary" onClick={() => setOpen('form')}>Form dialog</Button>
          <Button variant="destructive" onClick={() => setOpen('confirm')}>
            Delete conversation
          </Button>
          <Button variant="outline" onClick={() => setOpen('approval')}>Approval</Button>
          <Button variant="outline" onClick={() => setOpen('board-tool-approval')}>Approval · board tool</Button>
          <Button variant="outline" onClick={() => setOpen('lightbox')}>Lightbox</Button>
        </Case>
      </div>
      {open === 'plain' && (
        <Dialog
          title="Add a workspace"
          icon={<FolderIcon size={16} />}
          onClose={() => setOpen(null)}
          footer={
            <>
              <Button variant="default" onClick={() => setOpen(null)}>
                Add
              </Button>
              <Button variant="secondary" onClick={() => setOpen(null)}>Cancel</Button>
            </>
          }
          footerAside="⌘⏎ to add"
        >
          Sessions you start in this folder are grouped under it, and worktrees are cut from it.
        </Dialog>
      )}
      {open === 'form' && (
        /* The form grammar: the body is the form stack, a Field's label sits
           on its control, a Fieldset's legend on its group, and a ChoiceList
           explains only the answer that holds. The primary stays disabled
           until the name is written. */
        <Dialog
          title="Save as an Agent"
          size="md"
          onClose={() => setOpen(null)}
          footer={
            <>
              <Button variant="default" disabled={name.trim() === ''} onClick={() => setOpen(null)}>
                Save
              </Button>
              <Button variant="secondary" onClick={() => setOpen(null)}>Cancel</Button>
            </>
          }
        >
          <Field label="Name">
            {(control) => <Input {...control} value={name} placeholder="Checkout reviewer" onChange={(event) => setName(event.target.value)} />}
          </Field>
          <Field label="What it is for" optional hint="One line. The roster shows it under the name.">
            {(control) => <Input {...control} />}
          </Field>
          <Fieldset legend="The most it may do">
            <ChoiceList
              label="The most it may do"
              value={ceiling}
              onChange={setCeiling}
              options={[
                { value: 'read', title: 'Read', description: 'Changes nothing: it reads, searches and reports.' },
                { value: 'edit', title: 'Edit', description: 'May change files and commit in its own checkout, and never push.' },
                { value: 'publish', title: 'Publish', description: 'May push its own branch and open a pull request, and never merge.' },
                { value: 'merge', title: 'Merge', description: 'May merge what it is asked to merge.' },
                { value: 'unavailable', title: 'Run on this machine', description: "Can't do this here · the Runtime is signed out.", refused: true },
              ]}
            />
          </Fieldset>
        </Dialog>
      )}
      {open === 'confirm' && (
        <ConfirmDialog
          title="Delete conversation"
          confirmLabel="Delete"
          tone="destructive"
          onConfirm={() => setOpen(null)}
          onCancel={() => setOpen(null)}
        >
          This removes <strong>Review the sprint notes</strong> from the runtime, and the transcript
          HarnessDesk kept of it. It will not be in either window afterwards.
        </ConfirmDialog>
      )}
      {open === 'approval' && (
        <ApprovalDialog
          title="Run a command?"
          icon={<TerminalIcon size={16} />}
          focused
          focusKey="catalog-approval"
          actions={[
            { id: 'keep', label: 'Keep waiting', shortcut: 1, placement: 'safe', onSelect: () => setOpen(null) },
            { id: 'run', label: 'Run once', shortcut: 2, placement: 'proceed', onSelect: () => setOpen(null) },
          ]}
        >
          <ApprovalReason>Runs the repository's complete verification gate.</ApprovalReason>
          <ApprovalCode>pnpm verify</ApprovalCode>
          <ApprovalMeta label="in">/workspace</ApprovalMeta>
        </ApprovalDialog>
      )}
      {open === 'board-tool-approval' && (
        <div className={styles.stack}>
          {BOARD_TOOL_FRAMES.map(({ state, caseId }) => {
            const frame = boardToolFrame(state, () => setOpen(null))
            return (
              <div key={state} data-catalog-case={caseId}>
                <ApprovalDialog
                  title="Permission"
                  icon={<PluginIcon size={16} />}
                  focused
                  focusKey={`catalog-board-tool-${state}`}
                  placement="docked"
                  actions={frame.actions}
                >
                  <ApprovalReason title={frame.note.title}>{frame.note.text}</ApprovalReason>
                </ApprovalDialog>
              </div>
            )
          })}
        </div>
      )}
      {open === 'lightbox' && (
        <Lightbox
          images={[{ url: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="320" height="180"%3E%3Crect width="320" height="180" fill="%235b8def"/%3E%3C/svg%3E', name: 'Synthetic catalog image' }]}
          index={0}
          onClose={() => setOpen(null)}
        />
      )}
      <div className={styles.matrix}>
        <Case label="agent card">
          <AgentCard subject={{
            kind: 'agent',
            name: 'Review agent',
            identity: 'Codex · dev@example.com',
            tint: 'green',
            mark: <PluginIcon size={15} />,
            running: { model: 'Astra', state: 'Ready' },
            actions: [{ label: 'Open', primary: true, onSelect: () => undefined }],
          }} />
        </Case>
        <Case label="agent card budget: plenty left is untoned, low warns, spent is danger">
          <div className={styles.stack}>
            {([
              { state: 'plenty', meter: { label: 'Context', left: 740, of: 1_000, reading: '740 left of 1K' } },
              { state: 'low', meter: { label: 'Context', left: 250, of: 1_000, reading: '250 left of 1K', tone: 'warning' as const } },
              { state: 'spent', meter: { label: 'Context', left: 0, of: 1_000, reading: '0 left of 1K', tone: 'danger' as const } },
            ]).map(({ state, meter }) => (
              <div key={state} data-catalog-case={`agent-card-meter-${state}`}>
                <AgentCard subject={{
                  kind: 'agent',
                  name: `Budget ${state}`,
                  tint: 'green',
                  mark: <PluginIcon size={15} />,
                  meter,
                }} />
              </div>
            ))}
          </div>
        </Case>
        <Case label="content names: medium at the reading size; tile and navigation names keep their roles">
          <div className={styles.stack} data-catalog-case="member-name">
            <Text role="row">Alpha — tile header</Text>
            <Text role="navigation">Alpha — navigation</Text>
            <span>
              <MemberName name="Alpha" tint="violet" mark={<PluginIcon size={10} />} /> is working
            </span>
            <span>
              <MemberName name="Alpha" tint="violet" mark={<PluginIcon size={10} />} />,{' '}
              <MemberName name="Beta" tint="green" mark={<PluginIcon size={10} />} /> are not open; sending opens them too.
            </span>
          </div>
        </Case>
        <Case label="publication card">
          <PublicationCard reference={{
            kind: 'pullRequest', action: 'opened', repo: 'acme/harnessdesk', number: 42,
            url: 'https://example.com/acme/harnessdesk/pull/42', title: 'Unify the interface',
            state: 'open', author: 'jane-doe', additions: 120, deletions: 38, files: 12,
            excerpt: 'One foundation and one component vocabulary.', via: 'app', signature: null,
          }} />
        </Case>
        <Case label="refused action">
          <RefusedAction reason="Finish the active turn before removing this runtime.">
            <Button disabled variant="destructive">Remove runtime</Button>
          </RefusedAction>
        </Case>
      </div>
      <p className={styles.rule}>
        Actions sit bottom-right with the proceeding one rightmost, because that is where every
        macOS dialog puts them. Nothing is focused on open, so a stray Return cannot confirm, and
        the confirm hands the first Tab to Keep. Escape closes either dialog; a click on the ground
        closes only the plain one, because a question has to be answered.
      </p>
      <p className={styles.rule}>
        The cancel action says the verb for keeping things as they are — <code>Keep</code>, not{' '}
        <code>Cancel</code>. Someone reading quickly sees two verbs and picks one;{' '}
        <code>Cancel</code> beside <code>Delete</code> reads as two ways to stop.
      </p>
      <p className={styles.rule}>
        A footer has one filled button: the act, in ink — or filled red (<code>danger</code>) when it
        destroys — and a quiet way out. A disabled act keeps its own hue, dimmed, so it still reads as
        the act. A form dialog&rsquo;s body keeps one rhythm: a label 6px over its control, the next
        field 16px down, a legend on its group the way a label sits on its field, and a choice list
        that explains only the answer that holds.
      </p>
    </>
  )
}

/**
 * The team channel, with the traffic from a real run: the user opens the
 * board, Codex claims and finishes work, Cursor reviews it and messages the
 * verdict — including the refusal the host issued when Cursor addressed a
 * conversation by a name nobody has.
 *
 * One density: the channel is read in the room, where it *is* the
 * conversation, and it is built from the transcript's own parts.
 */
const ChannelBoard = () => (
  <div className={styles.stack}>
    <Case label="the story of a piece of work">
      <div className={styles.channel}>
        <ChannelDayDivider label="Today" />
        <ChannelSignal by="You" said="added #1 — verify never builds the renderer · script/verify.mjs" at="03:29 PM" />
        <ChannelSignal by="Reviewer" said="claimed #1 — verify never builds the renderer" at="03:30 PM" />
        <ChannelSignal by="Reviewer" said="completed #1 — Committed 86e1bdb: verify now runs the root build." at="03:31 PM" />
        <ChannelSignal by="Builder" said="claimed #2 — Review the verify fix" at="03:33 PM" />
        <ChannelMessage
          from="Builder"
          brand="cursor"
          tint="violet"
          to="Reviewer"
          at="03:34 PM"
          state="delivered"
          refusedFirst={'no conversation in this room is named “(untitled)”. In this room: Reviewer.'}
          text={REVIEW_TEXT}
        />
        <ChannelMessage
          from="Reviewer"
          brand="codex"
          tint="green"
          to="Builder"
          at="03:35 PM"
          state="delivered"
          text="Understood — taking the CI parity point as the headline in the commit message."
        />
        <ChannelMessage
          from="Reviewer"
          brand="codex"
          tint="green"
          at="03:35 PM"
          state="delivered"
          grouped
          text="Nothing else is open on my side."
        />
      </div>
    </Case>

    <Case label="a long message, folded past nine lines">
      <div className={styles.channel} data-testid="channel-long-sample">
        <ChannelMessage
          from="Reviewer"
          brand="claudecode"
          tint="teal"
          at="03:35 PM"
          state="delivered"
          text={Array.from({ length: 14 }, (_, index) => `Line ${index + 1} of a review long enough to fold.`).join('\n')}
        />
      </div>
    </Case>
    <Case label="a notice, and a message with its envelope">
      <div className={styles.channel}>
        <ChannelNotice
          about="Opus"
          cause="limit"
          text="You've hit your usage limit. It resets at 3:20 PM."
          at="03:36 PM"
        />
        <ChannelMessage
          from="Builder"
          brand="cursor"
          tint="violet"
          to="Reviewer"
          at="03:37 PM"
          state="delivered"
          envelope={'Message from Builder — “Review the verify fix”\n\nThe verify fix looks right.'}
          text="The verify fix looks right — root build, then the suites. One thing: the fixture copy runs before the renderer build, so a changed fixture needs two runs to land."
        />
      </div>
    </Case>

    <Case label="states — held, refused, queued">
      <div className={styles.channel}>
        <ChannelMessage
          from="Builder"
          brand="cursor"
          tint="violet"
          to="Reviewer"
          at="03:40 PM"
          state="held"
          reason="The receiver holds inbound messages; release it when you want it read."
          text="Picking up #4 once you land the rename."
          onDeliver={() => {}}
        />
        <ChannelMessage
          from="Smoke runner"
          brand="anthropic"
          tint="amber"
          at="03:41 PM"
          state="refused"
          reason={'no conversation in this room is named “build-bot”. In this room: Reviewer, Builder.'}
          text="@build-bot can you re-run the packaged smoke?"
        />
        <ChannelMessage
          from="You"
          face={<Face avatar="astronaut" />}
          tint="blue"
          to="Reviewer"
          at="03:42 PM"
          state="queued"
          reason="The reviewer is mid-turn; this lands when the turn ends."
          text="When you get a moment — does the gate need the renderer in CI too?"
        />
      </div>
    </Case>

    <p className={styles.rule}>
      One density, and the transcript&rsquo;s parts. Sender names are semibold; expected delivery
      stays off the visible header line and is available from the timestamp title and screen-reader text. Each row is a transcript
      item &mdash; a grouped message and a board event are its light register
      &mdash; the face is the room&rsquo;s identity tile on the sender&rsquo;s
      tint, the attribution is one run of facts at the left (name, who it
      reached, when, and how it went), and trouble is a chip in the tone it is.
      The envelope is held back until the pointer or the keyboard arrives,
      because it is a diagnostic rather than part of reading.
    </p>
  </div>
)

const REVIEW_TEXT = `Reviewed your 86e1bdb fix. Verdict: correct and complete.

1. CATCHES BROKEN RENDERER: Yes. Before, verify ran build:node (tsc only — server packages). A broken Vite import, bad CSS module, or asset issue in @harnessdesk/ui sailed through. Now it runs the full build, which includes vite build. That's the class of error tsc cannot see.

2. CI PARITY: This was the real win. CI (ci.yml line 40) was already running pnpm run build. The local gate was running build:node — a strict subset. verify.mjs lines 6-9 literally warn about this exact drift. The fix closes it.

3. SPEED: Yes, it adds the Vite bundle to every verify run — probably 5-15s. But CI was already paying that cost, and the alternative (green local / red CI) is worse.

One-line fix, right target, no regressions. Ship it.`

export const BOARDS: Board[] = [
  {
    id: 'sidebar',
    title: 'Sidebar',
    about: 'The shipped navigation column, with real session and room states and the same action rails as the app.',
    render: SidebarBoard,
  },
  {
    id: 'queue',
    title: 'Sortable list · Trigger picker',
    about: 'Work waiting beside the composer, and the list that inserts into it.',
    render: QueueBoard,
  },
  {
    id: 'button',
    title: 'Button · icon size',
    about: 'One button; the variant says what pressing it costs.',
    render: ButtonBoard,
  },
  {
    id: 'state',
    title: 'Dot · Chip',
    about: 'Whether a thing is ready, said the same way everywhere.',
    render: StateBoard,
  },
  {
    id: 'control',
    title: 'Switch · NativeSelect · Segmented',
    about: 'Answering a question that takes effect immediately.',
    render: ControlBoard,
  },
  {
    id: 'row',
    title: 'Rows · Row · RowChoice',
    about: 'The line every settings page is built out of.',
    render: RowBoard,
  },
  {
    id: 'head',
    title: 'Page and subject type',
    about: 'Naming the screen you are on, and the thing you drilled into.',
    render: HeadBoard,
  },
  {
    id: 'face',
    title: 'Face',
    about: 'A person, drawn: the face they chose, or the house mark.',
    render: FaceBoard,
  },
  {
    id: 'checklist',
    title: 'Checklist',
    about: 'A runtime\u2019s plan, in the Tasks panel and the transcript: the mark says the state, centred on the step\u2019s first line.',
    render: ChecklistBoard,
  },
  {
    id: 'qr-code',
    title: 'QrCode',
    about: 'A code a phone scans, drawn from its text: dark modules on a light ground in either theme, because that is all a scanner reads.',
    render: QrCodeBoard,
  },
  {
    id: 'notices',
    title: 'Notice',
    about: 'One notice, one layout: neutral composer plate, tone tile, title over earned detail. Hosts choose standard, compact or floating.',
    render: NoticeBoard,
  },
  {
    id: 'code',
    title: 'CodeBlock',
    about: 'A command and its output, kept together as one exact record.',
    render: CodeBoard,
  },
  {
    id: 'message',
    title: 'Message · Bubble',
    about: 'A sent message and an answer, and what each one stands on: sized to its words, or the full row.',
    render: MessageBoard,
  },
  {
    id: 'channel',
    title: 'Channel',
    about:
      'Agents talking to each other, and the board recording what they did. A face finds the sender, a run of messages groups, a long review folds, and a retry after a refusal is one message rather than two copies.',
    render: ChannelBoard,
  },
]
