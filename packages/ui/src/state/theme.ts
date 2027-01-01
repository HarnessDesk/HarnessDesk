import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'

import { setNativeTheme, setWindowZoom } from '../lib/desktop'
import { useSnapshot, useSnapshotSelector } from './context'

/**
 * Resolved theme.
 *
 * `system` follows the OS, which on macOS changes without a reload, so the
 * media query is watched rather than read once. The resolved value is written to
 * `body[data-hd-dark-theme]` because that is the selector the platform sheet
 * switches on, alongside `body[data-hd-palette]`.
 *
 * The preference also goes to the desktop shell, which hands it to Chromium.
 * That is what dresses the parts of the window this document cannot: native
 * menus and dialogs, and the browser pane's page, whose `prefers-color-scheme`
 * is Chromium's and would otherwise follow the OS past an explicit choice.
 */

export type ResolvedTheme = 'light' | 'dark'

const query = () => window.matchMedia('(prefers-color-scheme: dark)')
const readSystemTheme = (): ResolvedTheme => query().matches ? 'dark' : 'light'
const subscribeSystemTheme = (listener: () => void) => {
  const media = query()
  media.addEventListener('change', listener)
  return () => media.removeEventListener('change', listener)
}
const noSubscription = () => () => {}

const useResolvedPreference = (preference: ResolvedTheme | 'system'): ResolvedTheme => {
  const system = preference === 'system'
  const read = system ? readSystemTheme : () => preference
  return useSyncExternalStore(system ? subscribeSystemTheme : noSubscription, read, read)
}

/** Window content can read its theme without applying the window's settings. */
export const useResolvedTheme = (): ResolvedTheme =>
  useResolvedPreference(useSnapshotSelector(snapshot => snapshot.theme))

export const useTheme = (): ResolvedTheme => {
  const { theme: preference, palette, accent, corners, faces, look, surface, typography, textSize, preferencesLoaded, status } = useSnapshot()
  const faceStartup = useRef(document.body.hasAttribute('data-hd-faces-pending'))
  const resolved = useResolvedPreference(preference)

  useEffect(() => {
    if (resolved === 'dark') document.body.setAttribute('data-hd-dark-theme', '')
    else document.body.removeAttribute('data-hd-dark-theme')
    document.documentElement.style.colorScheme = resolved
  }, [resolved])

  // The palette rides the same body the dark flag does: `editorial.css` and
  // `shadcn-themes.css` switch on this attribute, and the default palette is
  // its absence, so a build that predates the sheets renders exactly as
  // before. Accent and corners are the other two dials of the same customizer
  // (shadcn-themes.css), and their defaults are also an absent attribute.
  useEffect(() => {
    if (palette === 'harnessdesk') document.body.removeAttribute('data-hd-palette')
    else document.body.setAttribute('data-hd-palette', palette)
  }, [palette])

  useEffect(() => {
    if (accent === 'default') document.body.removeAttribute('data-hd-accent')
    else document.body.setAttribute('data-hd-accent', accent)
  }, [accent])

  useEffect(() => {
    if (corners === 'default') document.body.removeAttribute('data-hd-corners')
    else document.body.setAttribute('data-hd-corners', corners)
  }, [corners])

  // Faces are the fourth dial, round by default and so an absent attribute.
  useLayoutEffect(() => {
    if (faces === 'round') document.body.removeAttribute('data-hd-faces')
    else document.body.setAttribute('data-hd-faces', faces)
    if (preferencesLoaded) document.body.removeAttribute('data-hd-faces-pending')
    else if (faceStartup.current && !document.body.hasAttribute('data-hd-faces-startup-failed')) {
      // An initial outage must not hide faces forever. Re-arm before paint if
      // the socket returns while the original preference read is still due.
      if (status === 'reconnecting') document.body.removeAttribute('data-hd-faces-pending')
      else if (status === 'open') document.body.setAttribute('data-hd-faces-pending', '')
    }
  }, [faces, preferencesLoaded, status])

  // The interface is the same mechanism again, and for the same reason: Desk
  // is the absence of the attribute, so it is what the token file already
  // says and what a build that predates this dial renders. Studio is one
  // block of overrides at the foot of tokens.css — no component knows.
  useEffect(() => {
    if (look === 'desk') document.body.removeAttribute('data-hd-interface')
    else document.body.setAttribute('data-hd-interface', look)
  }, [look])

  // The surface, once more the same way: Cards is the absence of the
  // attribute, Sheet is design/foundation/tokens.sheet.css.
  useEffect(() => {
    if (surface === 'cards') document.body.removeAttribute('data-hd-surface')
    else document.body.setAttribute('data-hd-surface', surface)
  }, [surface])

  useLayoutEffect(() => {
    if (typography === 'system') document.body.setAttribute('data-hd-typography', 'system')
    else document.body.removeAttribute('data-hd-typography')
  }, [typography])

  useEffect(() => {
    setNativeTheme(preference)
  }, [preference])

  // Text size zooms the whole window rather than the type tokens alone, so
  // rows, icons and the composer's fold widths grow with the words.
  useLayoutEffect(() => {
    setWindowZoom(textSize)
  }, [textSize])

  return resolved
}
