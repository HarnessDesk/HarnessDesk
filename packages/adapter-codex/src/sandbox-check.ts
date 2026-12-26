import type { CodexAppServer } from '@harnessdesk/codex'

/**
 * What a card says on a Linux computer that refuses the agent's sandbox. It
 * names the computer the agent runs on, because the person may be reading it
 * on a phone or in a window somewhere else.
 */
export const SANDBOX_BLOCKED = 'The computer the agent runs on does not let its sandbox start.'

/** How long the check may take. It takes under a tenth of a second where it was measured. */
const CHECK_MS = 5_000

/**
 * How bubblewrap, which Codex's Linux sandbox is made with, says that the
 * system does not allow it. `execvp` is about the program and comes after the
 * sandbox has started, so it is not that.
 */
const REFUSED = /^bwrap: (?!execvp\b).*(?:not permitted|permission)/im

/** Codex's own words on a card for what failed in its sandbox, and not a model's that only speaks of one. */
const RETRY = /^command failed; retry without sandbox\b/i

/**
 * Whether the system lets Codex's sandbox start, on Linux.
 *
 * A new Ubuntu 24.04 does not, and then every command fails or Codex asks to
 * "retry without sandbox", as if the command were at fault. Codex has no call
 * that says so, so it is asked to run a program that does nothing inside its
 * sandbox: when it is up, as each turn starts and with each such card, because
 * a person can change the system's rule while the agent runs. Nothing waits
 * for the answer. A card is given the last one there is.
 */
export class SandboxCheck {
  #blocked = false
  #asking = false
  /** Counts the times the answers were dropped: one asked for before the last of them is nobody's. */
  #epoch = 0

  constructor(
    private readonly server: CodexAppServer,
    /** The system this desk runs on, and so Codex beside it. A test names Linux here. */
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  /** Asks in the background, one question at a time. Only a yes or a refusal changes what is known. */
  ask(): void {
    if (this.platform !== 'linux' || this.#asking) return
    const epoch = this.#epoch
    this.#asking = true
    this.server
      .request('command/exec', {
        command: ['/bin/true'],
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
        timeoutMs: CHECK_MS,
      }, { timeoutMs: CHECK_MS * 2 })
      .then(({ exitCode, stderr }) => {
        if (epoch !== this.#epoch) return
        if (exitCode === 0) this.#blocked = false
        else if (REFUSED.test(stderr)) this.#blocked = true
      }, () => {})
      .finally(() => { if (epoch === this.#epoch) this.#asking = false })
  }

  /** The agent stopped: what comes next may be another build, or the same one under another rule. */
  forget(): void {
    this.#epoch++
    this.#blocked = this.#asking = false
  }

  /** A card's reason, with what stands in the way where Codex asks to go on without its sandbox. */
  explain(reason: string): string {
    if (!RETRY.test(reason)) return reason
    this.ask()
    return this.#blocked ? `${reason}${/[.?!]$/.test(reason) ? '' : '.'} ${SANDBOX_BLOCKED}` : reason
  }
}
