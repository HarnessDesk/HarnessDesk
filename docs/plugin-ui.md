# Plugin UI guide

Where should a build result go? Put a count in the sidebar, open a report beside the conversation, or give a release board its own screen. Follow the numbers to try each placement in the desktop app.

[![Desktop map showing Build Watch in the sidebar, a target and CI in the composer, last run and an app result in Details, and the Customize, Details and Apps entry points.](images/plugin-ui/desktop.png)](images/plugin-ui/desktop.png)

| I want to show… | Where to look | What to use |
| --- | --- | --- |
| [1 · A summary](#1-sidebar) | Below projects | `sidebar.panel` |
| [2 · A reminder](#2-and-3-composer) | Above the reply box | `composer.row` |
| [3 · A small indicator](#2-and-3-composer) | In the reply toolbar | `composer.action` |
| [4 · A conversation fact](#4-conversation) | Details → Conversation | `session.header` |
| [5 · Plugin information](#5-plugins) | Customize → Plugins | `settings.section` |
| [6 · A report on demand](#6-right-panel) | ⌘K → command → Details | `mounts: ['right']` |
| [7 · A whole page](#7-apps) | Apps → Release Board | Manifest `app.entry` |
| [8 · An app result](#8-app-results) | Details → Release Board | App + `sidebar.panel` |

The screenshots use sample data. **1–5** are fixed slots. **6** opens separately. **7–8** show how adding an app changes where its results appear.

## 1 Sidebar

<img src="images/plugin-ui/sidebar.png" width="320" alt="Build Watch expanded below projects with 32 of 40 tests passed." />

Start with one working plugin. In a terminal, run

```sh
harnessdesk plugin new build-watch
cd build-watch
```

Keep the generated package and replace the empty `permissions` field in `harnessdesk.plugin.json` with the grant below.

```json
{ "permissions": { "ui": { "contribute": true } } }
```

Replace `index.js` with this file. This removes the `hello` tool, so delete the test named `it loads in the kernel and its tool runs` from `plugin.test.js`. Keep the test that checks the manifest and entry agree.

The helper sends a label and a Markdown block to the desktop renderer. The renderer supplies the fold, spacing and theme.

```js
export const plugin = {
  name: 'build-watch',
  inject: ['ui'],
  apply(ctx) {
    function show(slot, label, text) {
      return ctx.ui.register({
        slot, label, component: 'hd.panel',
        data: { blocks: [{ type: 'markdown', text }] },
      })
    }

    show('sidebar.panel', 'Build Watch', '**32 of 40** tests passed.')
  },
}
```

Run `harnessdesk plugin check`. In **Customize → Plugins → Add plugin**, choose the local folder and review the grant. Return to a conversation, then expand **Build Watch** below the projects. Multiple sidebar panels from one plugin share this row. If the plugin has its own screen, see [8](#8-app-results).

For the next examples, add the calls inside `apply` after the first `show`. To see edits as you save, enable **Reload from the command line** in Customize → Plugins and run `harnessdesk plugin dev` in the installed plugin's source folder. [Local development](extending.md#installation-and-development) explains how to review changed grants.

## 2 and 3 Composer

![Target appears above the reply box. CI sits in the toolbar between the mode and settings controls.](images/plugin-ui/composer.png)

```js
show('composer.row', 'Target', '**Target** · Staging')
show('composer.action', 'Build status', 'CI')
```

**2** has room for a sentence or a button. **3** shares a narrow toolbar with built-in controls. Its normal width is 32 px. Keep it tiny and test at your narrowest window size. A slot name alone does not make text clickable.

For a working button, change `inject` to `['ui', 'commands']` and replace the Target line with this pair. Click **Switch target** to change the displayed example value. It resets when the plugin reloads.

```js
let staging = true
function draw() {
  return ctx.ui.register({
    slot: 'composer.row', label: 'Target', component: 'hd.panel',
    data: { blocks: [
      { type: 'markdown', text: staging ? '**Target** · Staging' : '**Target** · Local' },
      { type: 'actions', actions: [{ label: 'Switch target', command: 'switch-target' }] },
    ] },
  })
}
let remove = draw()
ctx.commands.register({
  name: 'switch-target',
  description: 'Switch the example build target.',
  run: async () => {
    staging = !staging
    remove()
    remove = draw()
  },
})
```

The action calls a [registered command](extending.md#slash-commands) by name. Keep callbacks in the plugin process. Only JSON crosses into the window.

## 4 Conversation

<img src="images/plugin-ui/details.png" width="340" alt="Last run appears inside Conversation. Release Board has a separate result card with Open farther down." />

Open **Details** and expand **Conversation**. The name `session.header` refers to the facts inside this section. The window title stays unchanged.

```js
show('session.header', 'Last run', '**Last run** · 4 min ago')
```

The sample value is global. For real per-conversation data, pass the matching [scope](extending.md#scope) to `ctx.ui.register` and replace the registration when the value changes. The separate card marked **8** follows [different visibility rules](#8-app-results).

## 5 Plugins

![The Build Watch refresh interval appears below Developer on the Installed page.](images/plugin-ui/plugins.png)

Go to **Customize → Plugins → Installed** and scroll past **Developer**. Use the plugin's name in the text so readers can identify it on this shared page.

```js
show('settings.section', 'Build Watch', '**Build Watch** · Refresh every 60 seconds.')
```

This line only displays text. To let someone edit and save a setting, declare a [configuration schema](extending.md#configuration).

## 6 Right panel

Add a report alongside the sidebar summary. The `label` names the generated command and `data.title` sets the heading in the panel.

```js
ctx.ui.register({
  slot: 'details.tab',
  mounts: ['right'],
  label: 'Build report',
  component: 'hd.panel',
  data: { title: 'Build report', blocks: [
    { type: 'progress', label: 'Tests', fraction: 0.8, value: '32 of 40' },
    { type: 'markdown', text: '**8 tests** left in Checkout.' },
  ] },
})
```

1. In a conversation, press **⌘K**, search for **build-report** and select **/build-report**.

   <img src="images/plugin-ui/palette.png" width="600" alt="Commands result for /build-report with the hint Show the Build report panel." />

2. Press **Return** in the composer to run the inserted command. You can also type `/build-report` there directly.

   <img src="images/plugin-ui/report.png" width="420" alt="The right panel shows a progress bar and eight tests left in Checkout." />

A nonempty `mounts` list removes this contribution from inline slots. The fixed desktop layout requires support for `right`. A sidebar-only or bottom-only list cannot open here. To keep a summary visible, register it separately as in [1](#1-sidebar).

## 7 Apps

<img src="images/plugin-ui/apps.png" width="320" alt="Release Board under Apps in the sidebar." />

For a canvas, board or interactive editor, create a separate plugin with `harnessdesk plugin new release-board`. Merge these fields into its generated manifest. The UI grant also enables the result in [8](#8-app-results).

```json
{
  "app": { "entry": "./app/index.html" },
  "permissions": { "app": true, "ui": { "contribute": true } },
  "proposedApi": ["app"]
}
```

Inside the plugin folder, create an `app` directory and save this page as `index.html` there.

```html
<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <title>Release Board</title>
  <h1>Release Board</h1>
  <details><summary>Build 42</summary>Ready for review.</details>
  <script src="/.harnessdesk/kit/1/kit.js"></script>
  <script src="./main.js"></script>
</html>
```

Even a static page must tell the desk it is ready. The desk blocks inline scripts, so save this call in `main.js` beside `index.html` in the `app` directory.

```js
HarnessDesk.connect()
```

Check and install the folder as in [1](#1-sidebar). Released builds require **Allow proposed APIs** under **Customize → Plugins**. Choose **Apps → Release Board** to open the page in the main area. Expand **Build 42** to see its status.

The page runs in isolation. It has no direct network, Node or desktop access. Use the [app bridge](extending.md#a-screen-of-its-own) for live data. The bridge also lets the page show a file the plugin made, ask the person to run one of the plugin's commands, and follow light or dark.

## 8 App results

<img src="images/plugin-ui/details.png" width="340" alt="Release Board shows Build 42 and an Open button below the conversation facts." />

Keep the generated tool in Release Board for this test. Add `'ui'` to its `inject` list and put this call inside `apply`.

```js
ctx.ui.register({
  slot: 'sidebar.panel',
  label: 'Release',
  component: 'hd.panel',
  data: { blocks: [{ type: 'markdown', text: '**Build 42** · Ready for review.' }] },
})
```

Reload the plugin. In a conversation, have the agent call the plugin's generated `hello` tool. Open **Details** and look for **Release Board**. **Open** returns to the full page. A conversation that started one of the plugin's jobs also qualifies. A conversation that did neither should have no card.

## If a panel is missing

- **“Release Board is not answering” after 15 seconds?** Check that `index.html` loads the kit before `main.js` and that `main.js` calls `HarnessDesk.connect()` as in [7](#7-apps). Choose **Restart** to try again.
- **No inline content?** Check the UI grant, `inject`, scope and `component: 'hd.panel'`. Omit `mounts` for inline content. Expand folded sections.
- **A slot type checks but nothing appears?** The [protocol](../packages/protocol/src/capability.ts) also names `sidebar.header`, `conversation.hero`, `conversation.item`, `details.tab` and `status.bar`. The desktop has no inline outlet for those names. In [6](#6-right-panel), the mount opens the report.
- **Need a different entry point?** Use [Add context](extending.md#context-chips-the-extension-point) to attach material to a prompt, [commands](extending.md#slash-commands) for verbs, or [phone cards](extending.md#on-the-phone-too) for mobile. Each has its own registration rules.

See the [block catalog](extending.md#the-thirteen-blocks) for tables, charts, media and editable code.
