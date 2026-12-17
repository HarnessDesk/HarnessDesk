import { forwardRef, type ReactNode, type HTMLAttributes, type CSSProperties } from 'react'
import { WorkbenchCanvas, WorkbenchRail, DockPanel } from './DockPanel'
import styles from './FixedShell.module.css'
import { FRAME } from '../frame'

export interface FixedShellProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  readonly viewportWidth: number
  readonly left: ReactNode
  readonly top: ReactNode
  readonly main: ReactNode
  readonly rail?: ReactNode
  readonly right: ReactNode
  readonly bottom: ReactNode
  readonly leftFloating: boolean
  readonly panelFloating: boolean
  readonly leftOpen: boolean
  readonly rightOpen: boolean
  readonly bottomOpen: boolean
  readonly railOpen?: boolean
  readonly railFloating?: boolean
  readonly railStacked?: boolean
  readonly paneExpanded?: boolean
  readonly mainHidden?: boolean
  readonly children?: ReactNode
}
/** Stable regions: folding and closing affect geometry, never body identity. */
export const FixedShell = forwardRef<HTMLDivElement, FixedShellProps>(({ viewportWidth, left, top, main, rail, right, bottom,
  leftFloating, panelFloating, leftOpen, rightOpen, bottomOpen, railOpen = false, railFloating = false, railStacked = false, paneExpanded = false, mainHidden = false, children, className, style, ...props }, ref) => <WorkbenchCanvas {...props} ref={ref}
    style={{ '--frame-window-width': `${viewportWidth}px`, '--frame-reading-min': `${FRAME.main.min}px`, '--frame-rail-width': `${FRAME.infoCard.width}px`, '--frame-right-min': `${FRAME.rightPanel.min}px`, '--frame-canvas-gutter': `${FRAME.page.canvasGutter}px`, '--frame-right-max': `${FRAME.rightPanel.max}px`, ...style } as CSSProperties}
    data-slot="fixed-shell" data-left-floats={leftFloating} data-panel-floats={panelFloating}
    data-left-open={leftOpen} data-right-open={rightOpen} data-bottom-open={bottomOpen}
    data-rail-open={railOpen} data-rail-floats={railFloating} data-rail-stacked={railStacked} data-pane-expanded={paneExpanded} data-main-hidden={mainHidden} className={`${styles.shell} ${className ?? ''}`}>
  {children}
  {/* Landmarks, so a screen reader can jump between the regions (#2400): the sidebar is the window's navigation,
      the centre column its one `main`, and the rail and the tool panel named complementary regions. Roles on the
      existing boxes rather than new elements: the layout audits and their records name a box by its tag. */}
  <WorkbenchRail role="navigation" aria-label="Sidebar" data-frame-region="left" className={styles.left} inert={!leftOpen}>{left}</WorkbenchRail>
  <div data-frame-region="top" className={styles.top} inert={panelFloating && rightOpen}>{top}</div>
  <div role="main" data-frame-region="main" className={styles.main} inert={mainHidden || panelFloating && rightOpen}>{main}</div>
  <WorkbenchRail cards sheet={railFloating} stacked={railStacked} role="complementary" aria-label="Details" data-frame-region="rail" className={styles.rail} inert={!railOpen || panelFloating && rightOpen}>{rail}</WorkbenchRail>
  <DockPanel data-slot="frame-panel" data-frame-region="right" role="complementary" aria-label="Side panel" edge="left" rule={!paneExpanded && !panelFloating} floating={panelFloating} className={styles.right} inert={!rightOpen}>{right}</DockPanel>
  <DockPanel data-slot="frame-panel" data-frame-region="bottom" edge="top" rule={false} className={styles.bottom} inert={!bottomOpen}>{bottom}</DockPanel>
</WorkbenchCanvas>)
FixedShell.displayName = 'FixedShell'

/** A notice portal contributes only its Banner's height, including in flex main. */
export const ShellNoticeHost = forwardRef<HTMLDivElement>((_, ref) => <div ref={ref} data-shell-host="main-notice" className="contents" />)
ShellNoticeHost.displayName = 'ShellNoticeHost'
