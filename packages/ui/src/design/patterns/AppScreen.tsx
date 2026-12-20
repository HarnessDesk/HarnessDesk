import { createElement, type CSSProperties, type ReactNode, type Ref } from 'react'

/**
 * A plugin's own screen: the frame the desk draws around a page it does not
 * own (docs/plugin-isolation.md).
 *
 * The page runs on an origin of its own in a sandboxed guest. Everything here
 * is the desk's: the mark it tints, the stage the page fills, and the states
 * it draws in the page's place or over it. A page cannot draw into any of
 * them, which is what lets a person trust a state they see here.
 */

/** A manifest icon the desk can draw: a PNG or SVG image, as the host read it from the plugin's folder. */
const DRAWABLE = /^data:image\/(?:png|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/

/**
 * An app's icon, drawn as a mask in the desk's own ink: a plugin names the
 * shape, never the colour, so it sits in the sidebar like every other row and
 * follows the theme. Without a drawable icon it draws `fallback`.
 */
export const AppMark = ({ icon, fallback, size = 16 }: { readonly icon: string | null; readonly fallback: ReactNode; readonly size?: 14 | 16 }) =>
  icon && DRAWABLE.test(icon)
    ? <span aria-hidden="true" data-slot="app-mark"
        className={`inline-block ${size === 14 ? 'size-3.5' : 'size-4'} shrink-0 bg-current [mask-image:var(--app-mark)] [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain]`}
        style={{ '--app-mark': `url("${icon}")` } as CSSProperties} />
    : <>{fallback}</>

/**
 * The whole main area under the desk's own top bar. `notice` is the desk's
 * own line above the page, such as being offline, never the page's; the page
 * fills the place below it, and a state the desk draws there covers the page
 * and never the notice.
 */
export const AppStage = ({ notice, children }: { readonly notice?: ReactNode; readonly children: ReactNode }) =>
  <div data-slot="app-stage" className="flex size-full min-h-0 min-w-0 flex-col">
    {notice != null && notice !== false && <div data-slot="app-notice" className="mx-(--hd-space-3) mt-(--hd-space-3) shrink-0">{notice}</div>}
    <div data-slot="app-place" className="relative flex min-h-0 flex-1 flex-col">{children}</div>
  </div>

/**
 * Where the page stands while the desk is speaking. `cover`: a state of the
 * desk's sits in its place, and the page is not drawn at all, so nothing it
 * paints can show around the state. `ask`: the desk is asking the person
 * something in its own chrome, and the page stays in view, dimmed. Either
 * way it takes no input until the desk is done.
 */
export type AppGuestUnder = 'none' | 'ask' | 'cover'

/**
 * The page itself, in Electron's guest tag (JSX has no type for it, so it is
 * made by name, as `ToolPaneGuest` makes the browser pane's). `ref` reaches
 * the tag, for the screen to learn which guest it is.
 */
export const AppGuest = ({ src, partition, under, title, ref }: {
  readonly src: string; readonly partition: string; readonly under: AppGuestUnder; readonly title: string
  readonly ref?: Ref<HTMLElement>
}) => createElement('webview', {
  ref, 'data-slot': 'app-guest', 'data-under': under, src, partition, title,
  ...(under !== 'none' ? { inert: true, 'aria-hidden': true } : {}),
  className: `min-h-0 flex-1 ${under === 'cover' ? 'invisible' : under === 'ask' ? 'opacity-40' : ''}`,
})

/**
 * A state the desk draws in the page's place: refused, stopped, starting, not
 * answering, not available here. The page under it is not drawn
 * (`AppGuest` with `under="cover"`), so nothing it paints sits beside it.
 */
export const AppCover = ({ children }: { readonly children: ReactNode }) =>
  <div data-slot="app-cover" className="absolute inset-0 flex flex-col overflow-auto">{children}</div>
