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
export { TeamsBoard, TeamsBoardColumn, TeamsBoardCard } from './patterns/TeamsBoard'
export { FlowGraph, type FlowGraphProps } from './patterns/FlowGraph'
export { Popover } from './patterns/Popover'
export { Menu, MenuItem, MenuGroup, MenuLabel, MenuNote, MenuSeparator, MenuToggle, Submenu, type MenuItemProps } from './patterns/Menu'
export { Dialog, DialogHead, DialogBody, DialogFooter } from './patterns/ModalDialog'
export { ConfirmDialog } from './patterns/ConfirmDialog'
export { Rows, Row, RowButton, SectionHead, Segmented, Chip, Text, CodeText, Dot } from './patterns/Settings'
export { Page } from './patterns/Page'
export { ChangeDiff, type ChangeDiffFile } from './patterns/ChangeDiff'
export { ChangeStats, FileState, type FileStateValue } from './patterns/Change'
export { Button } from './ui/button'
export { Input } from './ui/input'
export { Switch } from './ui/switch'
export { Tabs, TabsList, TabsTrigger, TabsContent } from './ui/tabs'
export { StateMark, type WorkState } from './ui/state-mark'
export { EmptyState } from './ui/empty-state'
export { Banner, BannerAction, type BannerTone } from './primitives/Banner'
export { AvatarStack } from './ui/avatar-stack'
export { FaceBadge } from './ui/icon-tile'
export { BrandMark, HarnessMark, type Brand, type BrandMarkProps } from '../components/BrandIcons'
export {
  AgentIcon, ArrowLeftIcon, ArrowRightIcon, CaretIcon, CheckIcon, ChevronIcon, CrossIcon,
  FileIcon, FolderIcon, MoreIcon, PlusIcon, SearchIcon, SettingsIcon, SidebarIcon,
} from '../components/Icons'

export type { FlowModel, FlowRuleView, FlowStep, StepKind, FlowOverlay, FlowRuleRun, FlowStepRun, FlowStepState } from '../lib/flow-view'
export type { SegmentStepState } from './ui/chart'
export type { Tint, Tone } from './ui/tone'
