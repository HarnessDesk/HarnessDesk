# Live website scenes

Build the production renderer for embedding with:

```sh
pnpm --filter @harnessdesk/ui build:site-demo
```

`packages/ui/site-demo/scenes.ts` registers these views. The older demo
views keep their existing entry points. Load `index.html?view=<view>&theme=light`
or `theme=dark` at the registered logical size.

| View | Logical size | Content |
| --- | --- | --- |
| `dashboard` | 960 × 600 | All Dashboard bands, scrolling inside |
| `dashboard-spend` | 672 × 432 | What it cost, chart mode and range |
| `dashboard-limits` | 672 × 432 | What is left, shape filters and expandable accounts |
| `dashboard-activity` | 672 × 432 | When it ran, stats and all three heatmap views |
| `tour-teams`, `tour-run`, `tour-flows`, `tour-library`, `tour-runtimes`, `tour-chats` | 800 × 500 | The App window on one destination |
| `hero-race` | 1200 × 750 | Two agents' pages side by side, the judge's pick, then a pointer to Merge |
| `showcase-run` | 1260 × 520 | A Run's path drawn as it happens, ending on the step that waits for you |
| `showcase-board` | 1480 × 540 | The Team's board: twelve jobs, one taken up, one finished into Ready |
| `home-team` | 1200 × 656 | The home page's story: a Team's page as one change goes from written to waiting for a person |
| `home-race` | 1200 × 618 | The hero race again, for the home page, from the two agents' headers down: it opens on the pick and then plays from the start |
| `home-limits`, `home-switch` | 588 × 510, 440 × 510 | What is left on each plan; a conversation that changed agent, with the work each agent did |
| `home-point`, `home-walkthrough` | 440 × 556, 588 × 556 | The Browser's annotation layer on a page; Review's walkthrough of the repair |

The iframe has no window shell, sidebar or page heading. The focused views
paint the app's surface with a 20px inset, without a frame, border or radius;
the website owns the surrounding panel. Spend and Activity fit without scrolling,
including after changing their controls. Limits scrolls inside when an account
opens. All three reuse the full Dashboard's fictional data and shipping controls;
their layout adjustments are scoped to the site views.

The site scene starts with **What it cost** beside **Where it went**, followed
by **What is left** and **When it ran**. The desktop Overview starts with its
summary strip and **What is left**. The window scrolls inside. Chart mode, range,
spending pivots, account details and activity tabs are interactive. The Dashboard views have no playback loop or pointer. Host actions are quiet
no-ops; no agent or external service runs. The site omits the cost chart's
scan-accounting footer while the app retains it.

`packages/ui/site-demo/dashboard-data.ts` owns a compact fictional year, shared by daily
charts, model/project pivots and hourly summaries. Every weekday has activity
in every month, with lighter ordinary weekends, rotating quiet days and a
gradual ramp toward recent months. Covered zero days remain zero. Names and marks come from the demo roster's
`RuntimeInfo.presentation`. Identities are the two public demo accounts or
placeholders. Keeping this data outside `src/preview/` preserves the persona
through the shared preview rewrite. The build refuses any address outside
`example.com`, `acme.dev` and the two approved `harnessdesk.app` accounts.

The parent owns scaling: keep the iframe at its logical size, then apply a
CSS transform with its origin at the top left. After the frame posts
`{type: 'hdDemoReady'}`, the parent may send:

```js
iframe.contentWindow.postMessage({ type: 'visible', value: true }, '*')
iframe.contentWindow.postMessage({ type: 'theme', value: 'dark' }, '*')
```

Visibility messages govern timers only; the Dashboard views have no playback
timer. Clicks and scrolling remain available while hidden or before a visibility
message. `?motion=reduce` and the system's reduced-motion preference disable
transitions and animations without changing the selected view or disabling
controls. The three looping scenes (`hero-race`, `showcase-run`,
`showcase-board`) play their loop and the hero draws its pointer only when
motion is welcome; under either setting they hold their settled picture and
draw no pointer. The pointer is drawn only (`[data-race-pointer]`, with a
`data-phase`): it never clicks the Merge button. Fonts and assets are local.

The identical scenes are available at
`preview.html?site-scene=<view>&theme=light` for synthetic frames. Run the
focused browser proof through the machine-wide gate:

```sh
node script/site-scenes.mjs
```

It scans the built bundle for allowed addresses and preserved persona,
exercises the build and preview in both themes, and checks controls, tooltips,
internal wheel scrolling, live theme changes, reduced motion, square calendar
cells, month-label bounds, iframe scaling and local-only requests. It also checks
the focused views' size, unframed surface, scrolling and fit in every chart range
and heatmap mode. Then it opens every other scene — the tour pages, the hero
race and the two showcases — and checks each one's size, its own line of text,
live theme changes and local-only requests. A frame per capture goes to
`.lead-out/site-scenes/` with `sheet.png`: the full Dashboard's top, expanded
accounts and year, the three focused views, and each other scene, all in light
and dark — thirty with today's `SCENES` in `packages/ui/site-demo/scenes.ts`.
Keep `.lead-out/` in `.git/info/exclude`.

`node script/site-scenes.mjs --tour-only` skips the Dashboard scenes and their
interaction proof, and checks and captures only the other scenes.

## The home page's story

The `home-*` scenes tell one story, and its names, files and commits are in
`packages/ui/site-demo/home-story.ts`: a studio's booking app, and one change
to it. Codex writes "Add a waitlist for full classes", the tests run, Claude
Code finds that two people can take the last seat, Codex repairs it, and the
merge waits for a person. A new home scene reads its words from that file, so
the page keeps telling one story.

`home-team` has no pull request, so each review it finishes is kept on the
desk, and its row in Recent activity says "This desk only", as the app says
of such a review (a posted one names its pull request). The Flow's own box
keeps the verdict. A walk of the published 0.8.0-beta.4 with the real agents
showed the same words.

The seats in `home-team` are the ones New Team can seat today. A step that
writes is held to local edits and commits, which Codex can be held to; a step
that reviews is held to reading, which Codex and Claude Code can be. So it
seats Codex to write and Claude Code to review. Change the seats only when the
app's own seating changes.

`home-race` is not part of that story: it is the README's race, a real run
between Codex and Claude Code that was started from the command line, with
both games as the agents wrote them. The website's questions say that a race
between two vendors starts there today.

A wide `home-*` scene has a `-narrow` twin: the same picture in a phone-wide
window, which the website loads at 640px and below, because a wide window
scaled to a phone can no longer be read. `home-limits` has none: its table
needs all of its width to show a whole address.

The smaller scenes share a row on the page, two at a time, a wide one beside
a phone-wide one. The two in a row have one height, and each is drawn at the
size the page shows it, so neither is stretched.

`home-team` and `home-race` play a story, and both open on its last picture:
the step that waits for a person, and the pick. That is the still the website
shows before the scene has loaded, so the scene takes its place without a
jump. Each stays on it until it has said it is ready, holds it for four
seconds more, plays the story from the start back to it, and goes round; the
loop starts again when the page first says the scene has come on screen. Under
reduced motion both stay on the last picture.

A home scene says it is ready (`hdDemoReady`) only when its own picture is in
the page: `packages/ui/site-demo/home-ready.ts` knows each by words only it
draws, and the scenes that hold a page wait for that page. The website covers
its still with the scene on that word, so a scene that spoke before it had
drawn would show an empty window where a picture was.

Every size ends its picture on a whole row: a table on its last row, a diff
between two lines, a list after an item. When a scene's content changes,
measure where it ends and move the size, on the wide scene, on its twin and
on the scene it shares a row with. `home-point` runs the Browser's own
annotation script (`ANNOTATE_SOURCE`) in the class page, served beside the
demo from `public/home/`.

`packages/ui/src/preview/site-home.test.ts` checks the story's shape, the
seats, the twins, the rows and the page.
