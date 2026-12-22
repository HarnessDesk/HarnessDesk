/**
 * The frame each window gets, by platform — every decision, none of the drawing.
 *
 * On macOS the main window draws its own chrome: the title bar is hidden, the
 * traffic lights sit inset over the sidebar (the renderer reserves their
 * space when the shell reports macOS), and the sidebar shows the desktop
 * through `vibrancy`. Those options mean something else on Windows: any
 * `titleBarStyle` but the default removes the whole frame there, and with it
 * the minimise, maximise and close buttons and the strip a window is dragged
 * by. A window you cannot move or close is not a window. So Windows keeps the
 * system's own frame, and the application menu, which on Windows hangs inside
 * the window rather than at the top of the screen, stays out of the way until
 * Alt is pressed.
 */

/** The main window's frame options. */
export const mainWindowChrome = (platform) =>
  platform === 'darwin'
    ? {
        // The renderer reserves space for the traffic lights in its own chrome.
        titleBarStyle: 'hiddenInset',
        trafficLightPosition: { x: 14, y: 12 },
        vibrancy: 'sidebar',
        visualEffectState: 'followWindow',
        backgroundColor: '#00000000',
      }
    : { autoHideMenuBar: true }

/** The About window's: a hidden title bar on macOS, the system frame elsewhere. */
export const aboutWindowChrome = (platform) => (platform === 'darwin' ? { titleBarStyle: 'hidden' } : {})
