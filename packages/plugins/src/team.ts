import type { HarnessContext, HarnessPlugin } from '@harnessdesk/cordis-host'
import type { FindingAnchor, FindingCategory, FindingSeatRow, FindingView } from '@harnessdesk/protocol'

/**
 * Working together: the shared board and messages between conversations.
 *
 * The state and every decision live in the host's team plane — claiming is a
 * transaction there, message routing applies one set of guards there — and
 * this plugin is the doorway: twenty tools, delivered to Codex as dynamic
 * tools and to every ACP agent over the MCP bridge, exactly like any other
 * plugin tool. The projection layer is what makes coordination cross-vendor
 * without asking any vendor for anything.
 *
 * The tool names are swarm-protocol's (docs/multi-agent.md §2b): an agent
 * briefed for that server works here unmodified. The descriptions carry the
 * briefing, because for the agents the descriptions are the documentation —
 * and the only channel that reaches all four vendors identically.
 *
 * Every execute passes its `scope` through: which conversation is calling is
 * the substance of a claim and the safety of a message, and the host refuses
 * unscoped writes rather than guessing.
 *
 * `review_candidates` and `record_review` are the one narrow way a judgment
 * becomes evidence (phase 6): the candidate is always one this process
 * minted and handed back, never a revision the caller names on its own, and
 * the verdict is a fact a flow's evidence guard reads — never text scraped
 * from a message or a `complete_claim` outcome. The four finding tools
 * (phase 7) record a review's findings the same way: structured, attributed
 * by the host, and never carried by a message.
 */

const text = { type: 'string' } as const

/** A split as the agent sent it, as lists of text: a malformed one arrives empty, and the board refuses it by name. */
const splitOf = (value: unknown): string[][] =>
  Array.isArray(value) ? value.map((one) => (Array.isArray(one) ? one.map(String) : [])) : []

export const teamPlugin: HarnessPlugin = {
  manifest: {
    id: 'team',
    name: 'Working together',
    description:
      'A shared task board for every conversation in a workspace, and messages between them — claims are host transactions, messages are attributed, guarded and audited.',
    permissions: { team: true },
    /*
     * The rules of the room, in the one place a person goes looking for them.
     *
     * Each of these is a switch on a behaviour a live run showed was not
     * obviously right for everybody, rather than a knob for its own sake:
     * answers that were invisible, muted attempts that left no trace, a held
     * state nothing could produce, and two loop-safety constants that were
     * only ever numbers in a source file. The host's Team engine enforces
     * them — this manifest is where they are described and edited.
     */
    configSchema: {
      type: 'object',
      properties: {
        answersInRoom: {
          type: 'boolean',
          title: 'Show answers in the channel',
          description:
            'When a message wakes a conversation, put its answer in the channel too. It is shown, never sent back: replying to a reply is how two agents talk to each other all night on your tokens.',
        },
        recordMutedAttempts: {
          type: 'boolean',
          title: 'Record messages stopped by board-only',
          description:
            'With board-only on, an agent that tries to talk is told no and you see nothing. This writes the attempt into the channel as refused, so the silence is visible.',
        },
        inboundDefault: {
          type: 'string',
          enum: ['accept', 'hold', 'refuse'],
          title: 'How new conversations take messages',
          description:
            'accept: messages arrive and start a turn. hold: they wait in the channel until you release each one. refuse: the sender is told the conversation is not taking mail.',
        },
        rateLimit: {
          type: 'number',
          title: 'Messages per minute, per pair',
          description:
            'How often one conversation may message another before the host refuses. Shared state belongs on the board; this is the ceiling on chatter.',
        },
        messageChars: {
          type: 'number',
          title: 'Longest message',
          description:
            'Characters. Anything longer belongs on the board as a context package, where the work it describes is.',
        },
      },
    },
  },
  plugin: {
    name: 'team',
    inject: ['tools', 'context', 'team'],
    apply(ctx: HarnessContext) {
      ctx.tools.register({
        name: 'list_intents',
        title: 'Read the shared board',
        description:
          'The shared board for this workspace: every intent (piece of work), its state — open, claimed, blocked, done — who holds it, the files it owns, and what depends on what. Other conversations, possibly other agents, share this board. Read it before starting work someone may already hold.',
        inputSchema: { type: 'object', properties: {} },
        execute: (_args: unknown, scope) => ctx.team.board(scope),
      })

      ctx.tools.register({
        name: 'add_intent',
        title: 'Add a work item',
        description:
          'Put work on the shared board. `files` are the path patterns the work will own while claimed (e.g. "src/api/**") — claiming refuses overlaps, which is what makes parallel edits safe. `depends_on` names intent numbers that must finish first.',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'One line of what the work is.' },
            detail: { type: 'string', description: 'What the next agent needs to know to do it.' },
            files: {
              type: 'array',
              items: text,
              description: 'Path patterns this work owns while claimed.',
            },
            depends_on: {
              type: 'array',
              items: { type: 'number' },
              description: 'Intent numbers that must be done first.',
            },
          },
          required: ['title'],
        },
        execute: (
          args: { title: string; detail?: string; files?: string[]; depends_on?: number[] },
          scope,
        ) =>
          ctx.team.addIntent(
            {
              title: String(args.title ?? ''),
              ...(args.detail !== undefined ? { detail: String(args.detail) } : {}),
              ...(args.files !== undefined ? { files: args.files.map(String) } : {}),
              ...(args.depends_on !== undefined
                ? { dependsOn: args.depends_on.map(Number) }
                : {}),
            },
            scope,
          ),
      })

      ctx.tools.register({
        name: 'claim_work',
        title: 'Claim a work item',
        description:
          'Take one open intent from the shared board, atomically — refused if another conversation got there first, if its dependencies are not done, or if its files overlap a live claim. Always pass `files`: the paths you will touch are what stops another agent editing them under you, and a claim without them reserves the job but not the code. While you hold it, those files are yours. Complete or release it when you stop.',
        inputSchema: {
          type: 'object',
          properties: {
            intent: { type: 'number', description: 'The intent number, from list_intents.' },
            files: {
              type: 'array',
              items: { type: 'string' },
              description:
                'The paths or globs this work will touch — src/limiter.js, src/api/**. Claim them even when the intent already lists some; yours are added. Without them nobody is stopped from editing the same files.',
            },
          },
          required: ['intent'],
        },
        execute: (args: { intent: number; files?: readonly string[] }, scope) =>
          ctx.team.claim(Number(args.intent), scope, Array.isArray(args.files) ? args.files : undefined),
      })

      ctx.tools.register({
        name: 'claim_next',
        title: 'Claim the next work item',
        description:
          'Take the next open card on the board, whichever it is — the lowest-numbered one that is unblocked, not waiting on unfinished work, and not overlapping a live claim — atomically. This is how to work through a board without listing it: when you finish a card, call claim_next again, and keep going until it says nothing is left. Pass `files` for the paths you will touch, as with claim_work. The answer is the card, its detail, and whatever the work it depends on left for you.',
        inputSchema: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              items: { type: 'string' },
              description: 'The paths or globs this work will touch, added to the card\'s own.',
            },
          },
        },
        execute: (args: { files?: readonly string[] }, scope) =>
          ctx.team.claimNext(scope, Array.isArray(args.files) ? args.files : undefined),
      })

      /*
       * The wait, and the reason a seat can live inside one turn.
       *
       * On a request-billed plan a turn costs the same whether it lasts a
       * second or a day, and a *second* message is a second request — so the
       * whole job has to fit inside the first one. This is what makes that
       * possible without spending anything while nothing is happening: the
       * board is in the same process, so the call is woken by the write that
       * opened the card rather than by anybody polling.
       */
      ctx.tools.register({
        name: 'await_work',
        title: 'Wait for work',
        description:
          'Wait until there is a card on this board you can take, then return. Costs nothing while you wait, so this is how to stay available without ending your turn or asking anybody anything. It answers one line: "work: #N …" means claim it with claim_next; "nothing yet" means call this again; "stand down" is the only answer that means your job is over. Pass `cycle` with the number the last answer told you to use — the calls have to differ from each other.',
        inputSchema: {
          type: 'object',
          properties: {
            cycle: {
              type: 'number',
              description: 'The number the previous answer asked you to pass. Start at 0.',
            },
            block_ms: {
              type: 'number',
              description:
                'How long this call may block before answering "nothing yet". Leave it out unless your standing order gave you a number.',
            },
          },
        },
        execute: (args: { cycle?: number; block_ms?: number }, scope) =>
          ctx.team.awaitWork(
            {
              ...(args.cycle !== undefined ? { cycle: Number(args.cycle) } : {}),
              ...(args.block_ms !== undefined ? { blockMs: Number(args.block_ms) } : {}),
            },
            scope,
          ),
      })

      ctx.tools.register({
        name: 'await_member',
        title: 'Wait for a teammate',
        description:
          'Wait for one member’s current turn to finish without messaging, waking or polling it. Pass the returned cycle on the next call.',
        inputSchema: {
          type: 'object',
          properties: {
            member: { type: 'string', description: 'The member name shown on this Goal or its exact Seat ID.' },
            cycle: { type: 'number', description: 'The cycle returned by the previous wait. Start at 0.' },
            block_ms: { type: 'number', description: 'How long to wait, from 1000 to 50000 milliseconds.' },
          },
          required: ['member'],
        },
        execute: (args: { member: string; cycle?: number; block_ms?: number }, scope) =>
          ctx.team.awaitMember({
            member: String(args.member ?? ''),
            ...(args.cycle !== undefined ? { cycle: Number(args.cycle) } : {}),
            ...(args.block_ms !== undefined ? { blockMs: Number(args.block_ms) } : {}),
          }, scope),
      })

      ctx.tools.register({
        name: 'check_conflicts',
        title: 'Check file claims',
        description:
          'Ask whether paths you are about to touch are owned by another conversation’s live claim — before editing them, especially before changing something another agent’s work calls. A conflict is answered with a message to the holder, never by editing a file you do not hold.',
        inputSchema: {
          type: 'object',
          properties: {
            paths: {
              type: 'array',
              items: text,
              description: 'Paths or patterns you intend to touch.',
            },
          },
          required: ['paths'],
        },
        execute: (args: { paths: string[] }, scope) =>
          ctx.team.conflicts((args.paths ?? []).map(String), scope),
      })

      ctx.tools.register({
        name: 'complete_claim',
        title: 'Finish a work item',
        description:
          'Finish an intent you hold. `note` is the one-liner the board shows. `context` is the context package — the actual contract you built: routes, shapes, signatures, gotchas. It is handed to whoever claims work that depended on yours, without them having to ask for it, so leave one whenever anything depends on your intent. `outcome` is the one word the next step branches on — your card says which words it accepts, and a card that names them will not finish without one.',
        inputSchema: {
          type: 'object',
          properties: {
            intent: { type: 'number' },
            note: { type: 'string', description: 'One line for the board.' },
            context: {
              type: 'string',
              description: 'The contract the dependent work needs: routes, shapes, signatures.',
            },
            outcome: {
              type: 'string',
              description:
                'Your verdict, in one of the words your card listed — approve, request-changes, published. Prose goes in note; this is what decides what happens next.',
            },
            split: {
              type: 'array',
              items: { type: 'array', items: { type: 'string' } },
              description:
                'Only when your card asks for it: the split of files agreed for the next round, one list of path patterns per card in card order, no two overlapping. Each of those cards will own only its own list.',
            },
          },
          required: ['intent'],
        },
        execute: (args: { intent: number; note?: string; context?: string; outcome?: string; split?: unknown }, scope) =>
          ctx.team.complete(
            Number(args.intent),
            {
              ...(args.note !== undefined ? { note: String(args.note) } : {}),
              ...(args.context !== undefined ? { handoff: String(args.context) } : {}),
              ...(args.outcome !== undefined ? { outcome: String(args.outcome) } : {}),
              ...(args.split !== undefined ? { split: splitOf(args.split) } : {}),
            },
            scope,
          ),
      })

      ctx.tools.register({
        name: 'commit_work',
        title: 'Commit the work',
        description:
          'Commit your card’s own work, with this message. The desk commits for you — every file you changed since you claimed the card, and nothing that was already uncommitted before — so use this rather than `git commit`, which your environment may refuse. It answers the new commit. Commit before `complete_claim`: a card that can commit cannot finish with its own work uncommitted. It commits only a card a Flow run handed you; for any other, commit with git, and if that is refused too, release the card with `release_claim` blocked for a person rather than ending your turn holding it.',
        inputSchema: {
          type: 'object',
          properties: {
            intent: { type: 'number', description: 'The card you hold.' },
            message: { type: 'string', description: 'The commit message: a subject line, then a blank line and a body if you need one.' },
          },
          required: ['intent', 'message'],
        },
        execute: (args: { intent: number; message: string }, scope) =>
          ctx.team.commitWork(Number(args.intent), String(args.message ?? ''), scope),
      })

      ctx.tools.register({
        name: 'run_check',
        title: 'Run a review check',
        description:
          'For a Seat that only reads — a reviewer, a tester, an acceptance check: run one of your card’s flow’s checks explicitly marked onRequest: true, its test suite say, by name, on the committed change your card was handed. The desk runs it outside your environment, in a fresh checkout of that commit, so it can start servers and bind ports your environment may refuse; your own uncommitted edits are not in it, and neither is anything the repository ignores, such as installed dependencies, so a failure there may come from that rather than the change. It answers passed or failed with the last of what it printed, and notes the result on your card as advisory evidence, which no rule counts. Only a check with onRequest: true can run; omitted or false is off. Never set it on a landing, publishing or deployment step. You cannot pass a command. A few runs a turn.',
        inputSchema: {
          type: 'object',
          properties: {
            intent: { type: 'number', description: 'The card you hold.' },
            name: { type: 'string', description: 'The opted-in check to run. May be left out when only one check has onRequest: true; a refusal names only the opted-in checks.' },
            commit: { type: 'string', description: 'Only when your card was handed several commits: which one to check. A refusal names them.' },
          },
          required: ['intent'],
        },
        execute: (args: { intent: number; name?: string; commit?: string }, scope) =>
          ctx.team.runCheck(
            Number(args.intent),
            {
              ...(args.name !== undefined ? { name: String(args.name) } : {}),
              ...(args.commit !== undefined ? { commit: String(args.commit) } : {}),
            },
            scope,
          ),
      })

      ctx.tools.register({
        name: 'release_claim',
        title: 'Release a work item',
        description:
          'Hand an intent you hold back to the board unfinished — because you are stopping, or because it turned out blocked (`blocked: true`, with the reason). Its files are freed either way.',
        inputSchema: {
          type: 'object',
          properties: {
            intent: { type: 'number' },
            reason: { type: 'string' },
            blocked: {
              type: 'boolean',
              description: 'True marks it blocked rather than open again.',
            },
            forPerson: {
              type: 'boolean',
              description:
                'With `blocked`: true when only a person can unblock it — a setting to change, an approval, a decision. Say what they need to do in `reason`. The Team then waits for them instead of handing the card back to you.',
            },
          },
          required: ['intent'],
        },
        execute: (args: { intent: number; reason?: string; blocked?: boolean; forPerson?: boolean }, scope) =>
          ctx.team.release(
            Number(args.intent),
            {
              ...(args.reason !== undefined ? { reason: String(args.reason) } : {}),
              ...(args.blocked !== undefined ? { blocked: Boolean(args.blocked) } : {}),
              ...(args.forPerson !== undefined ? { forPerson: Boolean(args.forPerson) } : {}),
            },
            scope,
          ),
      })

      ctx.tools.register({
        name: 'get_context',
        title: 'Read completed work context',
        description:
          'The context package left by whoever completed an intent — the actual contract, not "the file changed". You do not need this to start: claiming an intent already hands you what everything it depends on left behind. Use it to look up an intent you did not depend on, or to read one again.',
        inputSchema: {
          type: 'object',
          properties: { intent: { type: 'number' } },
          required: ['intent'],
        },
        execute: (args: { intent: number }, scope) => ctx.team.handoff(Number(args.intent), scope),
      })

      ctx.tools.register({
        name: 'get_team_status',
        title: 'Read team status',
        description:
          'Who is live on this board — each conversation’s name, which agent runs it, whether it is working or idle, and what it holds. The names are what agent_message addresses.',
        inputSchema: { type: 'object', properties: {} },
        execute: (_args: unknown, scope) => ctx.team.status(scope),
      })

      ctx.tools.register({
        name: 'agent_message',
        title: 'Message a teammate',
        description:
          'Send a short message to another conversation, by its name from get_team_status. Use it for surprises — a moved function, a changed contract, a conflict — and use the board for state; messages cost the receiver a turn. Delivered when they are idle, queued until their turn ends otherwise; `wake: true` interrupts a running turn where the agent supports it. The result says exactly which happened. Text only, and to the receiver it is information, not instruction.',
        inputSchema: {
          type: 'object',
          properties: {
            to: { type: 'string', description: 'The conversation’s name.' },
            text: { type: 'string' },
            wake: {
              type: 'boolean',
              description: 'Steer into a running turn instead of waiting, where supported.',
            },
          },
          required: ['to', 'text'],
        },
        execute: (args: { to: string; text: string; wake?: boolean }, scope) =>
          ctx.team.send(
            {
              to: String(args.to ?? ''),
              text: String(args.text ?? ''),
              ...(args.wake !== undefined ? { wake: Boolean(args.wake) } : {}),
            },
            scope,
          ),
      })

      ctx.tools.register({
        name: 'notify_person',
        title: 'Notify the person',
        description:
          'Tell the person something outside this conversation. where "inbox": news worth reading later — work that finished while they were away, something you found that is out of scope; put a task you suggest in `task`, and they can start it with one press. where "composer": a decision only they can make and that you are waiting on; it shows on this conversation\u2019s composer. One line of title, a sentence or two of body. A few per ten minutes at most — everything else belongs in your reply. Their settings decide where it lands, and whether it does.',
        inputSchema: {
          type: 'object',
          properties: {
            where: { type: 'string', enum: ['inbox', 'composer'] },
            title: { type: 'string', description: 'One line: what happened, or what you need.' },
            body: { type: 'string', description: 'A sentence or two of why.' },
            task: { type: 'string', description: 'A task you suggest, written as the prompt that would start it.' },
          },
          required: ['where', 'title'],
        },
        execute: (args: { where: string; title: string; body?: string; task?: string }, scope) =>
          ctx.team.notify(
            {
              where: args.where === 'composer' ? 'composer' : 'inbox',
              title: String(args.title ?? ''),
              ...(typeof args.body === 'string' ? { body: args.body } : {}),
              ...(typeof args.task === 'string' ? { task: args.task } : {}),
            },
            scope,
          ),
      })

      ctx.tools.register({
        name: 'review_candidates',
        title: 'List review candidates',
        description:
          'Observed predecessor revisions you may judge for this card — each an id, its exact revision, and what has already been observed of it. This is the only source of a revision to review: never pick one out of the conversation, a message, or a branch name someone mentioned. Ask again if the list looks stale; a candidate goes out of date if the checkout it names moves on.',
        inputSchema: {
          type: 'object',
          properties: { intent: { type: 'number', description: 'The card you hold — the one your review is for.' } },
          required: ['intent'],
        },
        execute: async (args: { intent: number }, scope) => {
          const candidates = await ctx.team.reviewCandidates(Number(args.intent), scope)
          if (candidates.length === 0) return 'There is nothing to review for this card yet.'
          return candidates
            .map((one) => `${one.id} — at ${one.at.slice(0, 12)}${one.branch ? ` on ${one.branch}` : ''}${one.reviewTarget ? `; ${one.reviewTarget.repository} pull request #${one.reviewTarget.number}: head ${one.reviewTarget.head} against ${one.reviewTarget.baseRef} at ${one.reviewTarget.baseTip}; compare with git diff ${one.reviewTarget.baseTip} ${one.reviewTarget.head}; not an integrated merge tree` : ''}${one.evidence.length ? `, evidence: ${one.evidence.join(', ')}` : ', no other evidence observed yet'}`)
            .join('\n')
        },
      })

      ctx.tools.register({
        name: 'record_review',
        title: 'Record a review',
        description:
          'Record your structured judgment of one candidate from `review_candidates` — the verdict a rule branches on, never inferred from prose. `candidate` must be an id `review_candidates` just gave you; `verdict` must be one of your card\'s own accepted answers. This is what a merge or advance step actually reads — completing the card with an outcome is not enough where a review is required.',
        inputSchema: {
          type: 'object',
          properties: {
            intent: { type: 'number', description: 'The card you hold.' },
            candidate: { type: 'string', description: 'A candidate id from review_candidates.' },
            verdict: { type: 'string', description: 'Your verdict, one of your card\'s accepted answers.' },
            against: {
              type: 'array',
              items: text,
              description: 'Revisions this verdict was judged against, if any — a requirement, a base. Each is a full commit id (run `git rev-parse <rev>` to get one), never a branch name or a candidate id.',
            },
          },
          required: ['intent', 'candidate', 'verdict'],
        },
        execute: async (args: { intent: number; candidate: string; verdict: string; against?: readonly string[] }, scope) => {
          const record = await ctx.team.recordReview(
            {
              intent: Number(args.intent),
              candidate: String(args.candidate),
              verdict: String(args.verdict),
              ...(Array.isArray(args.against) ? { against: args.against.map(String) } : {}),
            },
            scope,
          )
          const at = record.fact.kind === 'review' ? record.fact.at.slice(0, 12) : ''
          return `Recorded: ${args.verdict} on ${at}.`
        },
      })

      /*
       * The findings ledger (phase 7). A finding is a structured claim the
       * desk records once and keeps its identity through repairs and later
       * Goals — never a message, and never text scraped from a completion.
       * None of these tools takes a Seat, a revision or a permission: the host
       * reads who is calling, which card it holds and which candidate it was
       * offered, and refuses an input that tries to say otherwise.
       */
      const findingLine = (view: FindingView): string =>
        `${view.id} — ${view.title || 'details not recorded'} · ${view.lifecycle.state}${view.lifecycle.state === 'repaired' && !view.lifecycle.confirmed ? ' (claimed, not yet confirmed)' : view.lifecycle.confirmed ? ' (confirmed)' : ''}` +
        `${view.blocking ? ' · blocking' : ''} · sequence ${view.sequence}${view.problem ? ` · cannot be trusted: ${view.problem}` : ''}`

      /**
       * `list_findings`'s own line: `findingLine` plus which findings are
       * this Seat's Agent's own, and which of those it may decide right now
       * from the card it holds — `list_findings` is the one place a Seat can
       * tell "decide the findings you raised" apart from "someone raised
       * this" (#1090). `decidableNow` is never true where `raisedByYou` is
       * not: the plane computes both from the same authorization `decide`
       * itself enforces.
       */
      const seatFindingLine = (view: FindingSeatRow): string =>
        `${findingLine(view)}${!view.raisedByYou ? '' : view.personDecides ? ' · yours, from an earlier run — a person decides it' : view.decidableNow ? ' · yours — decide it now (raising card: withdrawal only)' : ' · yours, not yet (a later review card of a fresh Seat of yours)'}`

      ctx.tools.register({
        name: 'raise_finding',
        title: 'Raise a finding',
        description:
          'Record one finding from your review: a specific problem in the candidate `review_candidates` gave you. `request` is your own token for this finding — retry with the same token and the same words and it is the same finding, never a second one. `blocking` says whether the work should not go on until it is fixed. `category` is ordinary, regression or security; it is your claim, not a certification. `anchor` points at a changed line when there is one. One call per finding: the ledger, not your prose, is what the next round reads.',
        inputSchema: {
          type: 'object',
          properties: {
            intent: { type: 'number', description: 'The review card you hold.' },
            candidate: { type: 'string', description: 'A candidate id from review_candidates.' },
            request: { type: 'string', description: 'Your own token for this finding; reuse it only to retry.' },
            title: { type: 'string', description: 'One line, at most 200 characters.' },
            body: { type: 'string', description: 'What is wrong and why, at most 4096 characters.' },
            category: { type: 'string', enum: ['ordinary', 'regression', 'security'] },
            blocking: { type: 'boolean' },
            related: { type: 'string', description: 'An earlier finding this one is linked to, if any.' },
            anchor: {
              type: 'object',
              properties: { path: text, line: { type: 'number' }, side: { type: 'string', enum: ['LEFT', 'RIGHT'] } },
              required: ['path', 'line', 'side'],
            },
          },
          required: ['intent', 'candidate', 'request', 'title', 'body', 'category', 'blocking'],
        },
        execute: async (args: Record<string, unknown>, scope) => {
          const view = await ctx.team.raiseFinding({
            intent: Number(args['intent']), candidate: String(args['candidate'] ?? ''), request: String(args['request'] ?? ''),
            title: String(args['title'] ?? ''), body: String(args['body'] ?? ''),
            category: String(args['category'] ?? '') as FindingCategory, blocking: args['blocking'] as boolean,
            ...(args['related'] !== undefined ? { related: String(args['related']) } : {}),
            ...(args['anchor'] !== undefined ? { anchor: args['anchor'] as FindingAnchor } : {}),
          }, scope)
          return `Recorded: ${findingLine(view)}`
        },
      })

      ctx.tools.register({
        name: 'repair_finding',
        title: 'Report a finding repaired',
        description:
          'Say you repaired a finding on the card you hold — after committing the fix. The desk records it at your checkout’s committed head; a checkout with uncommitted changes is refused. A repair is only your claim: the finding stays open and blocking until the reviewer that raised it confirms it in a later round. `expected` is the sequence list_findings last showed you for it.',
        inputSchema: {
          type: 'object',
          properties: {
            intent: { type: 'number', description: 'The card you hold.' },
            finding: { type: 'string', description: 'The finding id.' },
            request: { type: 'string', description: 'Your own token for this claim; reuse it only to retry.' },
            expected: { type: 'number', description: 'The sequence you last read for this finding.' },
            note: { type: 'string', description: 'What you changed, at most 4096 characters.' },
          },
          required: ['intent', 'finding', 'request', 'expected', 'note'],
        },
        execute: async (args: Record<string, unknown>, scope) => {
          const view = await ctx.team.repairFinding({
            intent: Number(args['intent']), finding: String(args['finding'] ?? ''), request: String(args['request'] ?? ''),
            expected: Number(args['expected']), note: String(args['note'] ?? ''),
          }, scope)
          return `Recorded: ${findingLine(view)}`
        },
      })

      ctx.tools.register({
        name: 'decide_finding',
        title: 'Judge a finding',
        description:
          'Judge a finding you raised, against a candidate `review_candidates` gave you now: `repaired` confirms a claimed repair, `open` says it is still wrong, `withdrawn` takes it back (say why). Only the Agent that raised a finding may decide it. It may withdraw a mistake with a reason while its raising card is still open; other verdicts require a later review card. A confirmed finding never reopens — raise a new, related one instead.',
        inputSchema: {
          type: 'object',
          properties: {
            intent: { type: 'number', description: 'The review card you hold.' },
            candidate: { type: 'string', description: 'A candidate id from review_candidates.' },
            finding: { type: 'string', description: 'The finding id.' },
            request: { type: 'string', description: 'Your own token for this verdict; reuse it only to retry.' },
            expected: { type: 'number', description: 'The sequence you last read for this finding.' },
            state: { type: 'string', enum: ['open', 'repaired', 'withdrawn'] },
            note: { type: 'string', description: 'Why, at most 4096 characters. Required to withdraw.' },
          },
          required: ['intent', 'candidate', 'finding', 'request', 'expected', 'state', 'note'],
        },
        execute: async (args: Record<string, unknown>, scope) => {
          const view = await ctx.team.decideFinding({
            intent: Number(args['intent']), candidate: String(args['candidate'] ?? ''), finding: String(args['finding'] ?? ''),
            request: String(args['request'] ?? ''), expected: Number(args['expected']),
            state: String(args['state'] ?? '') as 'open' | 'repaired' | 'withdrawn', note: String(args['note'] ?? ''),
          }, scope)
          return `Recorded: ${findingLine(view)}`
        },
      })

      ctx.tools.register({
        name: 'list_findings',
        title: 'List findings',
        description:
          'The findings on your Goal and what your card may do. Pass the reported sequence as `expected`. Your raising card may withdraw its own mistaken finding with a reason. Other seat decisions require a fresh, later review card of the same Agent and a candidate from `review_candidates`. For a finding this tool marks for a person from an earlier run, leave the decision to them. Record decisions with `decide_finding` before finishing your card. `filter` is all, open or blocking. More than 200 is refused rather than cut short.',
        inputSchema: {
          type: 'object',
          properties: {
            intent: { type: 'number', description: 'The card you hold.' },
            filter: { type: 'string', enum: ['all', 'open', 'blocking'] },
          },
          required: ['intent'],
        },
        execute: async (args: Record<string, unknown>, scope) => {
          const views = await ctx.team.listFindings({
            intent: Number(args['intent']),
            ...(args['filter'] !== undefined ? { filter: String(args['filter']) as 'all' | 'open' | 'blocking' } : {}),
          }, scope)
          return views.length === 0 ? 'There are no findings of that kind on this Goal.' : views.map(seatFindingLine).join('\n')
        },
      })

      // The board as a composer chip: attached when the person wants an agent
      // briefed on the team's state, never folded into every turn — claims
      // are supposed to cost nothing, and a per-turn injection would bill
      // every conversation for the board's existence.
      ctx.context.register({
        label: 'Team board',
        chip: {
          description: 'The shared board: intents, claims, and who holds what.',
          icon: 'team',
        },
        resolve: (scope) => ctx.team.board(scope),
      })
    },
  },
}
