import { judgementHolds, type JudgedRoots, type SessionRecord, type SessionRegistry } from './registry.js'

/** What judging a conversation's extra folders needs of the host around it. */
export interface RootsJudgeHost {
  /** Where the conversations are held: the judgement is laid there, and a conversation not found there is gone. */
  readonly registry: Pick<SessionRegistry, 'get' | 'judgeRoots' | 'forgetRootsJudged'>
  /**
   * Which of `roots`, other than `cwd`, the host gave the conversation from its project's links, rather than a caller
   * asking for them. It asks the disk, so it answers later than it is asked.
   */
  given(roots: readonly string[], cwd: string): Promise<readonly string[]>
  /** Has every window holding the conversation told what it now says of itself. */
  tell(record: SessionRecord): void
  /** Whether the host has shut down, after which nothing is asked or told. */
  stopped(): boolean
  /** A judgement could not be made. */
  failed(error: unknown): void
}

/**
 * Has the host judge which of a conversation's extra folders it gave the conversation itself, when there are any, and
 * lay the judgement beside the session (`registry.judgeRoots`) once the disk has answered. Until then, and wherever the
 * host cannot tell, the conversation says nothing of them, which a reader takes as none of them being the host's.
 *
 * A folder is extra when it is not the working folder as the conversation spells it: what a window holds a conversation
 * back for, so what the host has to say something of, whether or not it would count the folder as the working folder's.
 *
 * What is asked is the folders as they were when it was asked, and the answer is kept only if the conversation still has
 * exactly those, and only if no later question has been asked since: a conversation moves on, and so do the project's
 * links, while the disk is read.
 */
export class RootsJudge {
  /** The question under way for a conversation, of which only the latest is kept. */
  readonly #asking = new WeakMap<SessionRecord, Pick<JudgedRoots, 'cwd' | 'workspaceRoots'>>()

  constructor(private readonly host: RootsJudgeHost) {}

  /**
   * Judges the conversation's extra folders unless they are judged, or being judged, already. `again` asks whatever was
   * judged before, for when the project's links may have changed: what was judged then no longer stands for them, and
   * is taken off the conversation, and the windows told so, until the disk has said what the links now give. What was
   * judged of folders the conversation no longer has is let go too, so it is not laid over them if they come back.
   */
  judge(record: SessionRecord, again = false): void {
    if (this.host.stopped()) return
    const settings = record.session.settings
    const roots = settings?.workspaceRoots
    if (!settings || !roots || !roots.some(root => root !== settings.cwd)) {
      if (again) {
        this.#asking.delete(record)
        this.host.registry.forgetRootsJudged(record)
      }
      return
    }
    if (!again && (judgementHolds(record.rootsJudged, settings) || judgementHolds(this.#asking.get(record), settings))) return
    const mine = { cwd: settings.cwd, workspaceRoots: roots }
    this.#asking.set(record, mine)
    // What the links gave may be more than they give now, and is not left standing while the disk is read to find out.
    // The question is out first: taking it off changes the conversation, which is not a reason to ask a second one.
    if (again && this.host.registry.forgetRootsJudged(record)) this.#tell(record)
    void this.host.given(roots, settings.cwd).then(projectRoots => {
      if (this.#asking.get(record) !== mine) return
      this.#asking.delete(record)
      if (this.host.stopped() || this.host.registry.get(record.runtime, record.session.id) !== record) return
      if (this.host.registry.judgeRoots(record, { ...mine, projectRoots })) this.host.tell(record)
    }).catch(error => {
      if (this.#asking.get(record) === mine) this.#asking.delete(record)
      this.host.failed(error)
    })
  }

  /** Tells the windows from where nobody is waiting on it: a window that cannot be told is reported, not thrown at the caller. */
  #tell(record: SessionRecord): void {
    try {
      this.host.tell(record)
    } catch (error) {
      this.host.failed(error)
    }
  }
}
