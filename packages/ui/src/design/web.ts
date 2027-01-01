/**
 * The source entry point for a separate web app. Renderer features use
 * `design/index.ts`. Keep this graph independent of the desktop store,
 * protocol and client, the editor, Markdown, toasts, and HTML string sinks.
 */
import './ui/popup.css'

export {
  LeftColumn, LeftColumnLayout, LeftColumnRow, LeftColumnGroup, LeftColumnSettings, LeftColumnHead,
  LeftColumnBody, LeftColumnTop, LeftColumnSeat, LeftColumnList, LeftColumnRename, LeftColumnNavigation,
  LeftColumnSectionHead, LeftColumnProjectsHead, LeftColumnListOptions, LeftColumnEmpty,
  LeftColumnModeHead, LeftColumnExplorerHead, LeftColumnExplorerFoot, LeftColumnSeats, LeftColumnBulkBar,
  type LeftColumnAction, type LeftColumnMenu, type LeftColumnRowProps, type LeftColumnTopProps, type LeftColumnTrail,
} from './patterns/LeftColumn'
export { FixedShell, ShellNoticeHost, type FixedShellProps } from './patterns/FixedShell'
export { TopBar, TopBarToolButton, type TopBarProps, type TopBarAction } from './patterns/TopBar'
export { PageName, PageOptions, PageOptionsMenus, type PageOption } from './patterns/PageOptions'
export { ActInPage, BarAct, BarMark, BarPart, BarPlacesProvider, BarViews, ViewRow, useBarPlaces, type BarPlaces, type BarView } from './patterns/BarPlaces'
export { RailSection, WorkbenchRail, WorkbenchScrim } from './patterns/DockPanel'
export { PaneColumn, ReadingMeasure, useComposerHeightVar } from './patterns/PaneColumn'
export { ComposerTrack, type ComposerTrackName } from './patterns/ComposerTrack'
export { SidebarMenuState } from './patterns/SidebarMenuState'
export { Checklist, ChecklistItem, type ChecklistState } from './patterns/Checklist'
export {
  ConversationShell, ConversationThread, ConversationDock, ConversationComposerFrame, TranscriptAssistantMessage,
  scrollThreadToEnd, threadFollowsEnd,
} from './patterns/ConversationShell'
export { ConversationEmptyState, ConversationEmptyAside, ConversationEmptySection } from './patterns/ConversationEmptyState'
export { TurnItem, TurnWorkBody, TurnWorkHeader, TurnWorkHeaderLabel, TurnWorkLive, type TurnWorkState } from './patterns/TurnWork'
export { ToolBody, ToolBodySections, ToolFold, ToolGroup, ToolProse, ToolRow, ToolSection } from './patterns/ToolBody'
export { CodeBlock, type CodeBlockProps } from './patterns/CodeBlock'
export { FileChangeChip } from './patterns/FileChangeChip'
export { DecisionActionGroup, DecisionCard, DecisionCardContent } from './patterns/DecisionCard'
export { ApprovalCode, ApprovalFilePath, ApprovalMeta, ApprovalQuestionText, ApprovalReason } from './patterns/ApprovalDialog'
export { LeadAvatar, LeadGreeting, LeadIdentity, LeadLineNote, LeadTurn } from './patterns/LeadAvatar'
export { LeadWorking } from './patterns/LeadWorking'
export { UsageMeterRow } from './patterns/UsageMeterRow'
export { TeamsBoard, TeamsBoardColumn, TeamsBoardCard } from './patterns/TeamsBoard'
export { FlowGraph, type FlowGraphProps } from './patterns/FlowGraph'
export { Popover } from './patterns/Popover'
export { Menu, MenuItem, MenuGroup, MenuLabel, MenuNote, MenuSeparator, MenuToggle, Submenu, type MenuItemProps } from './patterns/Menu'
export { Dialog, DialogHead, DialogBody, DialogFooter } from './patterns/ModalDialog'
export { ConfirmDialog } from './patterns/ConfirmDialog'
export { Rows, Row, RowButton, SectionHead, Segmented, Chip, Text, CodeText, Dot, InlineName, Search, Spinner } from './patterns/Settings'
export { Page, PageColumns, PageStack } from './patterns/Page'
export { ChangeDiff, type ChangeDiffFile } from './patterns/ChangeDiff'
export { ChangeStats, FileState, type FileStateValue } from './patterns/Change'
export { Button } from './ui/button'
export { Input } from './ui/input'
export { Textarea } from './ui/textarea'
export { Bar } from './ui/bar'
export { Card } from './ui/card'
export { DisclosureChevron } from './ui/disclosure-chevron'
export { ListRow, ListRows } from './ui/list-row'
export { Separator } from './ui/separator'
export { SummaryItem, SummaryList } from './ui/key-value'
export {
  ComposerChip, ComposerChips, ComposerDock, ComposerGap, ComposerSend, ComposerShell, ComposerText, ComposerTools,
} from './ui/composer'
export { Bubble, BubbleContent } from './ui/bubble'
export { Message, MessageContent, MessageFooter } from './ui/message'
export { Switch } from './ui/switch'
export { Tabs, TabsList, TabsTrigger, TabsContent } from './ui/tabs'
export { StateMark, type WorkState } from './ui/state-mark'
export { EmptyState } from './ui/empty-state'
export { Banner, BannerAction, type BannerTone } from './primitives/Banner'
export { AvatarStack } from './ui/avatar-stack'
export { FaceBadge } from './ui/icon-tile'
export { BrandMark, HarnessMark, type Brand, type BrandMarkProps } from '../components/BrandIcons'
export {
  AddToTurnIcon, AgentIcon, AlertIcon, ArchiveIcon, ArrowLeftIcon, ArrowRightIcon, BellIcon, BranchIcon, BrainIcon, CaretIcon, CheckIcon, ChevronIcon,
  ClockIcon, CommitIcon, CopyIcon, CrossIcon, DesktopIcon, DiffIcon, ExtensionIcon, FileIcon, FlowIcon, FolderIcon, GlobeIcon, ImageIcon, InfoIcon, LocalIcon, LockIcon,
  MobileIcon, MoreIcon, PanelRightIcon, PencilIcon, PinIcon, PlusIcon, QueueIcon, RetryIcon, SearchIcon, SendIcon, SessionIcon, SettingsIcon, ShieldIcon,
  SidebarIcon, SignOutIcon, StopIcon, SubagentIcon, TeamIcon, TerminalIcon, ThemeSystemIcon, TodoDoneIcon, ToolIcon, UnpinIcon, UsageIcon, UserIcon,
} from '../components/Icons'

export { FRAME } from './frame'
export type { FlowModel, FlowRuleView, FlowStep, StepKind, FlowOverlay, FlowRuleRun, FlowStepRun, FlowStepState } from '../lib/flow-view'
export type { SegmentStepState } from './ui/chart'
export type { Tint, Tone } from './ui/tone'
