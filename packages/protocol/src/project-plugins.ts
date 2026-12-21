/**
 * A project's plugins, and what a plugin needs of a computer.
 *
 * A project names the plugins it works with in `.harnessdesk/plugins.json`:
 * each by id, with the versions it accepts, where to install it from, the
 * digest of the manifest it was pinned to, and the plugin's settings for this
 * project. The host reads the file, holds every installed plugin to it while
 * a call runs in that project, and answers each plugin's `ctx.config` from it.
 * These are the shapes the desk and the window share; the reading is the
 * host's (`project-plugins.ts` in `@harnessdesk/cordis-host`).
 */

/** Where a project names its plugins, relative to the project's folder. */
export const PROJECT_PLUGINS_FILE = '.harnessdesk/plugins.json'

/** The systems a manifest's `requires.os` may name. */
export const PLUGIN_OS = ['macos', 'linux', 'windows'] as const
export type PluginOs = (typeof PLUGIN_OS)[number]

/**
 * What a plugin needs of the computer it runs on: the manifest's `requires`.
 * Checked when it is installed, each time it starts, and before a step of
 * it is put on another machine.
 */
export interface PluginRequirements {
  /** The systems it runs on. Absent, any. */
  readonly os?: readonly PluginOs[]
  /**
   * The programs it runs through `ctx.shell`, by command name. The host looks
   * each one up on its own PATH; the plugin is never given a way to look.
   */
  readonly programs?: readonly string[]
}

/**
 * How one plugin a project names stands on this desk.
 *
 * - `ready`: installed, inside the range, the pinned build, and its settings
 *   hold to its schema.
 * - `missing`: not installed.
 * - `outOfRange`: installed at a version the project does not accept.
 * - `mismatch`: installed, but not the build the project pins.
 * - `refused`: its entry, or its settings, cannot be used; `reason` says why.
 * - `builtin`: part of HarnessDesk, so there is nothing to install or pin.
 *
 * Anything but `ready` and `builtin` refuses the plugin's tools and its
 * `ctx.config` in this project, with the reason.
 */
export type ProjectPluginState = 'ready' | 'missing' | 'outOfRange' | 'mismatch' | 'refused' | 'builtin'

export interface ProjectPlugin {
  readonly id: string
  /** The versions the project accepts, as written; absent, any. */
  readonly version?: string
  /** Where the project says to install it from, as written: an npm package, or a folder inside the project. */
  readonly from?: string
  /** The manifest digest the project pins: `sha256:` and 64 lowercase hex digits. */
  readonly digest?: string
  readonly state: ProjectPluginState
  /** Why it is not ready, in a sentence. */
  readonly reason?: string
  /** The installed copy's version, when one is installed and says. */
  readonly installedVersion?: string
  /**
   * What Install passes to `plugin/inspect` and `plugin/install`, with the
   * project's folder as `project`: the package, or the folder resolved inside
   * the project. Absent when it is ready, or the project names nowhere to
   * install it from.
   */
  readonly install?: string
}

/** A project's `.harnessdesk/plugins.json`, as this desk stands against it. */
export interface ProjectPlugins {
  /** The project's folder. */
  readonly root: string
  /** Whether the project has the file at all. */
  readonly exists: boolean
  /** Why the file as a whole cannot be read. Nothing in it applies until it reads. */
  readonly problem?: string
  readonly plugins: readonly ProjectPlugin[]
}
