# Changelog

User-facing changes, newest first — the view for someone deciding whether to
update. If a change does not alter what the app does, shows, or refuses, it
does not earn a line here: a refactor, a build-config tidy or a documentation
move is real work and is not news to a person weighing an upgrade.

## 0.8.0-beta.9 — 2027-01-01

This beta gives your work more room on the screen, keeps long and old chats whole, and tells you on your phone when an answer is there. If you are on an earlier beta with Updates to get set to Beta, it arrives by itself.

**More room**

- **Every page starts higher.** Its name, its views, search and what you can do there now share one row at the top, so a chat, a board or two agents side by side get the room that two or three rows took. In a narrow window search moves into the page and the tools into More.
- **The message box is one line until you use it.** It says what a message from it will do and keeps Stop in reach. Press it or just type, and it opens upwards; nothing you are reading moves.
- **What stands over the message box is one line each:** the goal, waiting messages, running commands, a server. Press a line to see all of them. A receipt leaves by itself once everybody has your message.
- **Several agents side by side** each have one low head, and what they say starts under their own name.
- **An agent's request stands above the message box,** so the box, Stop and your waiting messages stay in reach. It shows what is asked before the answers. In a window too short for that it is one line with **Review**, and you answer once it is open.

**On your phone**

- **Your phone tells you when an answer is there.** Write to Dex or to a chat from the phone and put it away: the alert has the name and the first line of the answer. None comes while the app is in front or while somebody is reading that chat, and writing on from the computer ends them. The line leaves your computer sealed and only your phone can open it; it does show on the lock screen. **Settings › Notifications › Finished chats** turns off the ones from chats.
- **A question an agent lets you skip can be left blank,** and a form can be declined.
- **Stop also closes the question or form the agent had open.** Before, what you filled in afterwards was said to be sent and reached nobody.

**Chats**

- **Opening an old chat never changes what HarnessDesk has of it.** When its agent's own record is shorter or different, your copy stays and only what came later is added. A chat that beta.8 left without its last turns shows them again.
- **What is said in a chat is saved again after a failed save,** and after the chat was opened on a phone or in a browser while it rested here. Before, such a chat could stop being saved until a restart.
- **A long chat opens on its latest turns and stays quick,** also while a long answer is written. Find, copy and print reach all of it, and what you are reading stays where it is while older turns load.
- **The name you give a chat is the one you see,** also when it is long and begins with the chat's first message. Such a name was kept and never shown.
- **A chat you go on with comes up the list,** with the time of its last answer. After a restart some kept their old place and an old time. Cleaning up worktrees that were not used for a month counts from there too.
- **An old chat stays in its project when you open it,** also when its agent's own history names another folder. It keeps its date too.
- **When an agent runs out, going on with another one takes you there.** Your last message goes along, and what can't is named. Claude asks the same question as Codex, and the app says which limit ran out and when it is back.
- **No connection, and a sign-in that was refused, are said in plain words** instead of an error code, and a refused sign-in no longer keeps you waiting.
- **A waiting message you were changing is still being changed when you come back to the chat.** **Send now** is off, and says why, while there is no turn to act on.

**Git and changes**

- **A merge you asked for ahead happens when the work is done,** whether or not you are looking. Anything you do in that chat calls it off; it says so at once and can be asked for again. It is never made by itself after a restart.
- **After you send work back, Review opens on what is new since your last message.**
- **A race of three or four can keep any attempt.** The result card compared only two and offered only one other to keep, and said that a commit was missing when none was.
- **A draft starts in the worktree that was made for it,** also when you read another chat in between.
- **A worktree with nothing left in it but a Playwright report goes with its chat or Team,** and the report goes to the Trash. A report with pictures or other files of its own keeps the worktree, and so does any report when you archive or wrap from the phone or a browser.
- **Changes are right as soon as a merge is made.** For up to ten seconds they still showed what was there before.
- **A merge preview that Git could not work out says so.** With Git before 2.45 it could be told as a conflict.
- **A push or a read of a credential is known in more of its spellings.**

**Teams**

- **Wrap asks one question instead of a form.** It shows what goes, what stays and why, and what is recorded.
- **A Team without a Flow reviews its own work** when it has a member who reviews: a finished card is read, and what the review found goes back to the writer, at most three times.
- **A finished card says what is known of its review:** approved and by whom, waiting, changes asked for, or changed since. Whoever may have made part of the work does not count as its reviewer.
- **A member's changes open from its page and from the Board,** and no merge is offered of a change that can't be opened.
- **A Team's page names the model that did the work,** also when it is over.
- **A Team that stops says why in one plain sentence,** with what a failed check printed behind **Show output**.
- **Choosing who sits is one list.** Automatic says which agent and model it takes. Whether two agents use different companies' models is asked once, and only when HarnessDesk can't tell.

**Projects and tools**

- **An agent's tools work in the chat's own project, whatever the window shows.** That holds for reading files, search, Git, pull requests, tests, servers and checkpoints, and for chats started by an assistant, on a phone or by Dex. If the chat's folder is not open in HarnessDesk, the tool says so and what to do, while the browser, the task list and everything else that needs no folder go on working.
- **An open folder is that folder.** With one folder of a repository open, a chat's tools work there and not in the rest of the repository, and a project you closed stays closed while a worktree of it is still around. Worktrees of a bare repository work, and a project that gets Git after you opened it goes on without being opened again.
- **A plugin's checks and commands follow the chat too.** The checkpoint taken before a change is one of the chat's own project, and a command you give in a chat works there, on the desk and on the phone. **@** in the message box finds files of that chat's folder.
- **What a task changed no longer includes what already lay there.** Files you had changed, or had not added to Git, before you or an assistant started the task are left out of its changes. One that is different since then is named as such, without its text.
- **A chat's worktree is no longer listed as a project.** The worktrees HarnessDesk makes for your chats are gone from Settings › Workspaces › Folders and from the composer's project list, including those already there and those left as *Folder not found*. No file is touched. A worktree you made with git and opened stays a project.
- **Every folder in Settings › Workspaces has Forget on its row,** except the project you are in. It asks first only when the folder is set to *Allow without asking*, since that choice goes with it.
- **An assistant is told why HarnessDesk did not go to a project** that an older version added: you open it once, and from then on it goes there.
- **An assistant waits longer for your first Allow and goes on by itself.** Claude Code waits up to five minutes; one that may cut a call off sooner waits 40 seconds, as before. It is told at once that a page waits for you, and **Don't allow** ends the call right away.

**Also**

- **⌘Z (Ctrl+Z on Windows and Linux) takes back the last archive or removal,** as the notice's **Undo** does. An archive can be taken back after the notice has left; a removal for the same few seconds as before. Pressed while an archive or removal is still under way, it takes back that one once it is done, never an older one. Text you can still undo keeps the key, and so does the terminal.
- **Delete on several chats moves the ones that can go to the Trash.** One question says how many go and which stay, and why each stays: its agent can't move it to the Trash, or the chat changed agents. What stays is still selected. When none can go, **Delete** says why and what works instead.
- **A greyed Delete everywhere says why.** For an agent that erases a chat for good, it now says so and that you delete it there.
- **Remove and Archive say what becomes of the chat's worktree.**
- **Where macOS lists Accessibility under a newer name, the app says that name,** and what to press when HarnessDesk isn't in the list.

## 0.8.0-beta.8 — 2026-12-30

This beta keeps more of your work and says more plainly what is going on, on the Mac, in the browser and on the phone. If you are on an earlier beta with Updates to get set to Beta, it arrives by itself.

**What an agent asks you**

- **Words you are typing no longer answer a request.** They stay in, or go back to, the message box. On every request 1 is no and 2 is yes, this once; answers that last have no number key. Escape no longer answers a request or ends the turn.
- **A request on a phone or in a browser says all that Allow will do:** the file it reads, the address it opens, both names of a moved file, the folder a command runs in, and which folders an agent may read or write and for how long. When something is missing or can't be shown, the card says so and you allow it on the computer. **Decline** works from anywhere.
- **A change you declined no longer counts as made.** The chat's list of changed files leaves it out, and its step says that it was declined.
- **A request to use a connected tool shows what the tool is given,** such as the title and text of an issue it is to save. What doesn't fit opens on the computer.
- **Changes on a phone or in a browser show each line of code exactly as it is in the file.** Code that only looks up a token stays readable. Where a key or a folder of your computer is left out, the line says so, and an edit with a hidden part is allowed on the computer.
- **An edit inside the project is no longer marked High risk** only because the agent asked for it as a permission. Files that run later, such as `package.json` or CI settings, keep the mark.
- **What you answered stays in the conversation,** where it was asked. Codes, logins and card numbers you typed are not kept.

**Nothing lost when HarnessDesk closes**

- **Words you had not sent are in the message box again after a quit or a crash,** for up to 30 days, also in New session and New Team. After a crash the last second or two of typing can be missing. Pasted pictures are not kept.
- **Replies you typed while an agent worked are kept when HarnessDesk closes.** They wait above the message box and go when you press **Send now** or **Continue**.
- **A message set with Send later is still there after a quit, an update or a crash,** and goes at its time. If the app was closed at that time, it waits for you instead of going late.
- **After a restart a conversation never comes back with wider permissions than you left it with.** If that can't be told, your next message waits and says which one it was on.
- **A chat says when its agent did not take back its model or effort after a restart.** Your next message waits once, so nothing runs on another model unnoticed.
- **An answer that Quit or Stop cut off still says so after a restart,** and still offers **Continue**.
- **An answer that was on the screen is kept when HarnessDesk closes unexpectedly,** up to its last save a few seconds before. A chat whose agent closed by itself says that, not "Stopped", and Dex no longer reads such work as finished.
- **The window opens again where you left it,** at the size and place it had.
- **Work that goes on after its turn is no longer ended by a refresh.** A dev server, a test run or a sub-agent keeps running when HarnessDesk refreshes its agent or lets a quiet chat rest. Changing effort or output style while Claude works no longer stops it either. Quit and **Restart to Update** ask first and name what stops for good.
- **Stop also ends sub-agents that go on after a reply,** from the phone, the browser and Dex as in the window. It is for the turn you saw, never for the next one.

**Git and worktrees**

- **Drop, Apply and "Apply and drop" act on the stash you see,** even when an agent has stashed something since.
- **"Commit and merge" does both from the notice.** It names the files and the branch, and stops when either has changed since.
- **"Bring it back" says what is in the way,** with the files, before the worktree goes, and takes only what you were shown. Switching away from commits that are on no branch asks for a branch name first.
- **A project whose folder is another one now says so.** After a disk was replaced or a folder was copied back, it reads **Folder changed**, and **Open again** puts it right. The first message after it can wait up to a minute while the agent ends its earlier session, and says so.
- **Removing a worktree says what goes with it.** It counts every commit that is on no branch, names staged files and a submodule's own commits, and asks again when something is added. **Prune** keeps a record that still holds such work.
- **A copy of a chat starts in the project's main folder,** never in another chat's worktree.
- **A conversation comes back even when its worktree's folder is gone.** The worktree is made again from its branch. When that can't be done, the conversation opens in the main checkout and says why.
- **A file that Git has only in part no longer blocks a worktree,** and a slow new worktree says what it waits for.

**Teams**

- **A Team that stands still says why** on your phone and in the browser, in the same words as the app, and can be stopped or run again from there.
- **A Team's card is no longer finished without commits** that Git cannot read or that a rebase left out: the Team stops and says so first.
- **A branch a Team works on is not renamed under it.** A card whose worktree is on another branch gives the command that puts it right, and then goes on.
- **Wrapping a Team cleans up after it.** Branches HarnessDesk made for it go once their work is merged, and the review says what stays and why.

**Dex**

- **Dex goes on when a project's folder is gone,** and answers your newest message first.
- **Write to Dex while it works.** Your messages wait in a list you can change, and go one by one as it finishes. If Dex asks you something, they wait until you answer or press **Continue**. On the phone and in the browser this is as before.
- **Dex says why it was refused,** and when its own project folder needs opening.
- **An answer to Dex that is sent twice counts once.** After a dropped connection it no longer says that the question was already answered.
- **Dex goes on after you change what runs it,** also when a saved key can't be read.

**On the phone and in the browser**

- **Change a chat's model and effort from the phone or a paired browser.** A new model never leaves the agent asking less than before. On the iPhone this comes with a later version of the app.
- **Picking another agent for a new session shows its models, effort and permissions,** or says why it cannot start.
- **Long answers and your own long messages show whole,** up to 32,000 characters.
- **Links and file names in an answer can be read there.** Keys, addresses that let somebody in and folders outside the project stay hidden, and each hidden part is marked. So does a value that is named as a sign-in code, however short; a code an agent tells you in a sentence is shown.
- **A phone's Sessions list no longer fills with chats whose folder is gone,** and a phone that drops off while you pair it can come back with the same code for two minutes.
- **When a macOS prompt or System Settings covers the app you use from your phone, the phone says so** instead of asking you to tap somewhere else. An app you had hidden with ⌘H opens again.

**The sidebar**

- **A chat or Team that waits for you is in sight whatever its project,** also when the open project fills the list.
- **A project you add with Open Folder stays until you remove it.** Folders that are gone are counted together and can be forgotten. Two clones of one repository are one project from the start.
- **A question says that it waits for your answer,** not your approval, and the bell shows how many things need you.
- **Removing a project says when its Approvals choice goes too.**

**Also**

- **A chat without a name gets a short one** instead of its whole first sentence. The agent is asked once, with the first message and the start of its answer. **Name chats automatically** in Settings › General turns it off. A name you gave is never replaced.
- **A refused change of agent names the setting in the way,** and which one to choose.
- **Search finds an old conversation by its name,** on every page of the list and of every agent, also one of a Team that is gone. It finds HarnessDesk's own conversations only: a chat you had in Codex or Claude Code itself comes in through Settings › Conversations › Imported.
- **Remove project works again after a chat changed agents.**
- **A test run no longer buries the answer under its refused pushes.** Hundreds of **Not pushed** lines fold to one.

## 0.8.0-beta.7 — 2026-12-27

This beta is repairs. We used HarnessDesk to work on HarnessDesk, from the Mac, a browser and a phone, with up to ten conversations at once, and fixed what got in the way. If you are on an earlier beta with Updates to get set to Beta, it arrives by itself.

- **Your projects stay after the Mac restarts.** At some restarts macOS gives its disk another number, and HarnessDesk then took every saved folder for a different one: projects and their conversations read as gone. They come back by themselves, also the ones already marked gone. A check, attachment or trigger you allowed may ask again after such a restart.
- **What an agent types in its browser stays in its browser**, forms inside a page included. When you stop the agent, it types nothing more. On a busy computer its words also stay behind the key it pressed before them.
- **When an agent reloads the page in its browser, only that page reloads.** The whole HarnessDesk window did, and a message you were writing was cut off where you were. An agent can no longer close the app from there either.
- **Dex keeps going when Codex pauses to wait.** With a current Codex, Dex could hand out work and then stop for good, saying its agent tried to do something other than manage.
- **Stop stays where you reach for it while Dex works.** The question about working while you're away came in under the pointer and could take the press as its answer. It now waits until Dex has replied.
- **You can type while an agent uses its browser.** Your words stay in the field you are in, also when the agent moves through its page.
- **An approval no longer takes a key of the sentence you are typing.** One that opens while you type waits until you pause.
- **Stop holds what is waiting.** A reply in the queue no longer goes out after you press Stop, on the Mac or on the phone, and Continue sends it. Stop also holds back work Dex was about to publish.
- **A first message is not lost when a session cannot start.** It stays in the Inbox, and Retry sends it once.
- **Send now sends once.** A reply that may already have arrived waits for you to look at it.
- **Write to an agent of a Team while it works**, from the Mac, a browser or the phone. The next cards of the same role get your words too.
- **Send a change back before you merge it.** On the merge step, say what the writer should change. The new version goes through your Flow's checks and the review again before it returns to you.
- **A finished Flow says when nothing was merged**, and which branch the work is still on.
- **A step that stopped says what it waits for** and which button goes on. After you answer one question, the other agents go on by themselves.
- **Your project's check runs before the review**, and not twice for the same commit. When you choose between attempts, each one shows its own checks.
- **Run works in the Browser pane.** Run, and Install and run, start the command when you press them.
- **Changing the agent of a new chat no longer closes the page beside it.**
- **A question the agent has moved on from leaves the screen.** A plugin's question reads like any other approval, no longer as raw data.
- **A phone or a paired browser shows the whole command** before you allow it, with your home folder's name hidden.
- **What Dex checked stays in the conversation** after the work is finished.
- **An account that reached its limit comes back when it should.** One that said "limit reached" without a time stayed out, or came back too early.
- **HarnessDesk opens again after a power cut**, on a Mac too.
- **What you archive stays archived.** A chat that was on screen, or belongs to a Team, came back after a restart, in the agent's own app too. Now only you bring one back: open it, or write in it.
- **Archive many at once, and undo it in one click.** It is several times faster and says how many went and where. A Team's conversations and one that is still working stay.
- **A restart keeps more:** paused replies, what you undid, and the latest name of a chat.
- **A new session that cannot make its worktree says why**, in Git's own words, and leaves nothing behind.
- **Small things:** line numbers above 999 stay on one row, a long history answers a search in time, ⌘J returns from Terminal to the message box, and in a narrow window Details sits below the conversation.

## 0.8.0-beta.6 — 2026-12-26

Four things lead this beta. Dex, who runs your desk in Settings › Lead, works on an agent you are already signed in to, with no API key. A Team no longer stands still with nobody working. A browser you pair can do work, not only look. And Cursor's agent goes by its new name, Grok Build. If you are on an earlier beta with Updates to get set to Beta, it arrives by itself.

- **Dex works without an API key.** It runs on an agent you are already signed in to: Codex or Claude. Claude runs it only while you are there. The name beside Send says which one, and a click changes it. A key you saved keeps working.
- **Finished work shows what was checked.** Dex writes down what you asked for, line by line, and each line says what shows it is done: a check your computer ran, the files that changed, another agent's opinion, or your own look. A line nothing shows says Not shown, with Check it beside it. Dex can't tick a line itself.
- **Work in several projects at once.** Dex can start and follow tasks in every project you have open, and keeps them in one list: Needs you, Working, To check and Done. "Use Opus for this" starts on Opus; if this computer has no such model, nothing starts and Dex says what there is.
- **You decide who carries on.** When the agent Dex runs on reaches its limit, another one you chose can take over, or Dex waits. Which agents may work while you are away is off for each until you allow it.
- **The morning summary is on by default.** At 7:30 Dex tells you what finished, what waits for you and what stopped, and says nothing when there is nothing to tell. Change the time or turn it off in Settings › Lead.
- **Lead settings are shorter.** The first page is who runs it and what it may do on its own. The rest is one click further.
- **A Team no longer stands still.** When an agent ended while it held a card, or its conversation would not open again, nobody had the card and the run went on saying Working. The card is now handed out again, and if the agent still does not begin, the run stops and says why.
- **A run says who stopped it**, and a step nobody had answered then says Stopped, not Done. After a restart, a stopped Team shows no work under way.
- **A Team that worked on your own branch is approved, not merged.** The question names what is already on the branch and shows the whole change, and the answer, the chat and the terminal say approved.
- **A Team's last step names the findings that are still open.** It used to give only their number. They stand beside your answer, and one opens to be read whole. The keyboard reaches the answers too.
- **A browser you pair can do work.** Two switches for each browser in Settings › Mobile, both off, let it start work and answer what waits for you. It can read your conversations, and what it asks is checked again at the moment it would act. A switch goes off after thirty days without use. The website needs an update before it shows this.
- **After a limit resets, a chat goes on by itself only if you said so.** That is when you chose Wait until reset on its card, when you are there, or when you let that agent work while you are away. Otherwise the card says the limit has reset, and Continue is one click.
- **A second account is always your pick.** No rule moves a chat to another account of the same agent any more; the card still lists it, for that one time. A new rule, Continue with another agent, can take its place, for every agent or for one.
- **An account keeps its number.** Account 2 used to become account 1 when the first one signed out.
- **Usage shows the account's weekly limit again when one model's limit is tighter.** The warning that an agent will run out names the limit that ends first.
- **A plugin says how each of its steps will start before your first yes:** by itself, after asking you, or not at all.
- **An assistant opens HarnessDesk on the project it works in**, when you have opened that project before. It is told what a new task will really be allowed to do, and the task keeps its name in the list.
- **On a computer with no screen**, you can answer a Team's step from the terminal, which prints what it asks first. After a power cut the host starts again by itself where it can prove the machine restarted, and otherwise says what to do. A card says when Linux keeps an agent's sandbox from starting.
- **A second copy of the app closes quietly**, and one opened on sessions a newer version saved says what to do.
- **An agent that is still starting is listed under Not checked yet**, and an agent is listed once.
- **A command you decline reads as declined**, not as failed.
- **"Skills and servers to share" appears only when one of your agents has something another could use.**
- **Small things line up.** The dot beside a chat event, a run's page when it scrolls, the tabs in Customize and the command boxes on a project's page no longer sit a few pixels off, and New job opens a dialog with that name.

## 0.8.0-beta.5 — 2026-12-25

This beta fixes what we found walking through the whole app, from a computer with no agents to a finished Team. If you are on an earlier beta with Updates to get set to Beta, it arrives by itself.

- **New Team shows its whole Flow.** The Flow was cut off at both sides. It is now drawn as on the Team's own page, with every step's choice of agent in one list above it.
- **A run says the same thing on every page.** Run history could say Running while the panel said Needs you, and Settled where other pages say Done.
- **Your answer in a Flow looks like a choice.** The dialog now shows which option is selected.
- **The jobs list is easier to read.** Roles and answers have plain names, and the buttons line up.
- **Names stay readable in Split.** An agent's name was cut to two letters. The model's name now gives way first, and the full name is there when you point at it.
- **The message box spaces its controls evenly.** When an agent has only one mode, it is shown as a word and no longer looks like a menu.
- **Findings show which filter is on.**
- **An agent in a Flow gets its card back once, not twice.** When its turn ended without an answer, one turn used up two of its tries.
- **An agent you install in a terminal is found when you come back to the window.** HarnessDesk used to go on saying Not installed until you opened that agent in Settings.
- **The install commands in Add a runtime have a Copy button**, and Settings › General has Get help.
- **A Team's reviewed work can be approved in a project with one branch.** The last step used to ask for a merge into a base branch that did not exist, and only Drop it was left. Show diff now compares with where the Team began.
- **Start from a Flow on an empty Teams page opens the Flows.**
- **The list of agents stays put.** It no longer empties or goes back to an older state when one reading of it fails or ends late.

## 0.8.0-beta.4 — 2026-12-25

Three things lead this beta. You can start and follow a Team from your phone, an assistant you already use can work with HarnessDesk once you allow it, and a Linux machine with no screen can be reached from your phone. All three are off until you turn them on. The phone app is still in testing and not in the App Store yet. If you are on an earlier beta with Updates to get set to Beta, this version arrives by itself.

- **Start a saved Flow from your phone.** With the phone app paired, you can start a Flow saved in an open project as a new Team, see what it will do before it starts, follow it, and stop it. It is off until you turn it on in Settings › Mobile › Let paired phones start a saved Flow, and it allows ten starts a day. Only a Flow whose writers work in a checkout of their own can be started this way, so your project's own files are not touched. Sending the same request twice starts one run.
- **The phone shows whether a Team's work can be trusted.** For each run it lists the checks with the command, its exit status and the commit it ran at, and each review with the commit it read. A check or a review of an older commit is marked as out of date and does not count. The merge is still decided at the computer.
- **A run started from a phone says so.** The run's details and the runs list name the phone and show the same Run ID the phone shows.
- **An assistant you already use can work with HarnessDesk, once you allow it.** The first time one asks, HarnessDesk shows **Allow this assistant?** with three permissions: Read, Start work and Change settings. It can then open the app, see your agents and change how they work, start a task and read what it changed, and use plugins, only in the projects you have open. Settings › Permissions › Assistants lists each one, and takes it back. This replaces the single switch **Let MCP clients start work**; if you had it on, you are asked once. It never answers a request meant for you. Not on Windows yet.
- **Reach a computer with no screen from your phone.** On a machine that runs the HarnessDesk host, such as a Linux server, `harnessdesk-host phone on` and `harnessdesk-host phone pair` show a code to scan. The terminal asks before the phone is let in, and `phone list` and `phone remove` show and end what is paired. It is off until you turn it on.
- **Use that computer from anywhere.** `harnessdesk-host account sign-in` and `account reachable on` let your phone reach it away from its network, with no port to open. This needs encrypted storage: start the host with `--unlock` and type a passphrase, which is never kept on the machine. Without it, the host refuses to sign in rather than store the secret unprotected.
- **Keep that computer up.** `harnessdesk-host service on` starts the host by itself after a Linux machine restarts. It comes back locked: start it again with `--unlock` for what needs your passphrase. `install.sh --replace` in a newer archive takes the place of the one you have while the host is stopped, and shows how to keep a way back.
- **More to do from your phone.** With the phone app paired you can add words to a turn while the agent is working, send a waiting reply now, see and stop a session's background tasks, mark a session unread, read a review's findings, run a failed check again after seeing the exact command, and say something to the worker the Lead has running. Each needs the same permission on the phone as its nearest neighbour: reading needs Read, and anything that makes an agent or a process act needs Run.
- **A browser can follow your Teams, read only.** Settings › Mobile has a second button, Show link, beside the phone's Show code. A browser that pairs with that link can read your sessions and Teams as a list, and a Team's run and its changes. It cannot start, answer or stop anything, and it is sent less than the phone app. It needs this computer signed in with Reachable from your phone on. Paired browsers are listed apart from phones and can be removed there. The account's own list is called Linked devices once it holds a browser, and says what each entry is.
- **The computer holds up to eight paired devices**, phones, browsers and assistants together.
- **A phone you remove is told that it was removed, wherever it is.** Away from home it could only tell that it was no longer linked to this computer.
- **Your phone finds the computer again sooner.** When the connection that links them away from home dropped for a minute or more, the computer could take up to a minute and a half to come back after it returned. It is now back within about fifteen seconds.
- **A plugin can use another plugin's tools, if you agree.** The install review names each tool, and says what the plugin behind it can reach or why the tool cannot be used yet. Whenever such a tool needs your say, for a step, a site, an app or a push, HarnessDesk asks every time, names both plugins, and takes your yes for that one call. The other plugin's access is never handed over, only its answer.
- **Removing or replacing a plugin says what happens to its saved data.** Uninstalling tells you first that any data the plugin saved will be removed. If the question mentioned no saved data and the plugin saves some before you answer, nothing is removed until you confirm again. If you install a plugin from another place over one you have, the review says where each came from, or that HarnessDesk has no record of it, and that the new one takes over the saved data and secrets.
- **A plugin's background job ends what it still has under way.** When it finishes or is stopped, the requests and programs it is still running end with it.
- **A command you allow from a plugin's own screen runs in the folder that was open when it asked.** Opening another project before you answer takes the question back.
- **Sign an agent in from your phone.** For a phone you allow in Settings › Mobile, the phone opens the agent's own sign-in page and carries the code, and the sign-in stays on the computer. It works for Codex, Claude Code, Cursor and the newer Grok Build. The phone app needs an update before it shows this.
- **The Lead no longer puts an amount beside its work.** Plans, results and activity leave what was spent to Dashboard and Usage. The spending limit is still in Lead settings, Off unless you set one, and Limits shows it with the rounds.
- **With no spending limit, a cost the Lead cannot read no longer stops the work.** Rounds, the deadline and Stop still do.
- **The Lead's away card and morning brief come only when there is something to tell.** You can still ask for a recap at any time.
- **The first page helps on a computer with no agent installed.** Such an agent says Not installed, where it used to say Not working in red, and the command that installs it can be copied. One that needs nothing installed comes first. The page also says where a first task's changes will be: in a separate copy, until you merge it.
- **An agent that is there and fails says how to see why.** The message used to say how to install it.
- **The sign-in window ends on Done.** Once an agent is signed in, the window says so, with Add another account beside Done.
- **HarnessDesk says which credentials it keeps, and what a restore replaces.** A sign-in stays with its own agent; a key you paste is kept by HarnessDesk on this computer. Restore from a backup replaces your preferences with the ones in the file, and now says so.
- **Settings › Mobile says where the phone app comes from.** Get the phone app gives the address to open on your phone. The app is still in testing and not in the App Store yet.
- **Team pages show each state one way.** Working is a turning ring, Needs you an orange dot, Done a check and Failed a red dot, on every page. A Flow is a row of steps you can read without zooming, with a frame around the step at work. What waits on you is a card above it, with the way to answer.
- **Split uses the whole window.** The pages run to the bottom and the shared message box floats over them. If the box covers something, Expand tile in the tile's ⋯ menu gives that page the whole space.
- **Dialogs are one plain sheet.** The bands above and below are gone, and the second button looks the same everywhere. A thin line shows when there is more to scroll.
- **Buttons and icons line up.** A page's main button is always last and filled, and buttons in one row share a height.
- **On Windows, a project goes by its folder's name.** The full path is there when you point at it.

## 0.8.0-beta.3 — 2026-12-24

This beta lets plugins do more, and repairs something every 0.8.0 beta carried: after HarnessDesk updated itself, a few of its files could no longer be read. If you are on an earlier beta with Updates to get set to Beta, it arrives by itself.

- **An update leaves every file of the app readable.** Ten files could not be read after the app had updated itself. We found nothing in the app that stopped working because of it. Updating to this version puts them right.
- **Files an agent makes in the background keep your usual permissions.** When HarnessDesk runs without a window, what its agents made or installed could be opened only by you, even in folders you share with others on the same computer. New files now follow your own setting. HarnessDesk's own records stay private.
- **Plugins can keep their own data.** A plugin can now remember things between runs, for each project and outside your files. The install review says so before you agree, and uninstalling the plugin removes what it kept. A plugin's background job can also save images, video and other files in its own temporary folder without permission to change your project.
- **Plugins can work with more online services.** A plugin can now send and receive images, audio and other files, not only text. A service's API key can go where that service expects it, and the plugin still never sees the key. The install review names the place. Stopping a plugin's background job now also ends the request it was waiting for.
- **Plugins can ask for less, and show more as they work.** A plugin can now name the programs it runs, so the install review says "Run ffmpeg and xcrun" where it used to say "Run programs", and it is refused any other. A plugin's background job can show what a program reports while it is still running, such as how far an export has come.
- **A plugin's own screen can do more, and still asks you first.** It can show the pictures and videos its plugin made. It can ask to run one of its plugin's commands, such as Publish: HarnessDesk asks you over the screen, shows exactly what will run, and runs it only when you say yes, that one time. The install review names the commands it may ask for. A plugin's screen also follows light and dark.
- **Edges are lighter around the rounder shapes.** Boxes, cards, menus and dialogs have a thinner-looking edge in light and dark. An unselected choice in a dialog is easier to see.

## 0.8.0-beta.2 — 2026-12-24

A small beta, mostly about looks. If you are on 0.8.0-beta.1 with Updates to get set to Beta, it arrives by itself; this is the first update sent from one beta to the next.

- **Corners match across the app.** The message box, your messages, menus, dialogs, cards and code blocks are softer and rounder, and what sits inside each one follows the same curve. Menus and dialogs have a lighter shadow. The Square and Round choices in Settings › Appearance change them all.
- **A growing reply stays in view.** Scrolling down with the trackpad while a reply was being written could stop the conversation from following it. Scrolling up still pauses it, and returning to the end resumes it.
- **You can see which part of a switcher is chosen.** Its fill was missing in the installed app, which left only an outline. An empty checkbox is easier to see too.
- **A code block keeps its edge all the way round.** The edge disappeared once the code was coloured.
- **Go to file counts only files.** Folders took up part of the count. When a search finds only folders, it suggests a more specific one.
- **The Dashboard shows an account's state in full.** In a narrower window, a state such as "May run out" was cut short. It now stays whole until the window is too small to hold it beside the account's name.

## 0.8.0-beta.1 — 2026-12-23

This is the first beta of 0.8.0. It is for people who want to try the new parts early; the finished 0.8.0 follows once they have had some use. If you are on 0.7.3 you are not offered this version: download it by hand, and later betas then arrive by themselves. To go back to finished releases only, choose Stable in Settings › General › Updates to get; the version you are running stays until a newer finished one is out.

**There is no going back to an older HarnessDesk after this one.** It keeps your conversations in a newer form that 0.7.3 cannot open.

**Not ready yet.** The phone app is not in the App Store, so Settings › Mobile is for people testing it. The Windows and Linux builds run from source and are not in this download.

**What is new**

- **Agents and conversations.** Switch to another agent in the same conversation. Start a conversation from an issue or a pull request. Quote words from a reply. Send a message later. Mark a conversation as unread, and jump to the next one that needs you with one key. Limit a conversation to the folders it may change. Looking through your conversations no longer starts an agent for each one.
- **Reviewing changes.** Review can walk you through a change step by step. Add notes on the lines of a diff and send them to the agent together. Allow or deny an edit after seeing exactly what it writes, and say why when you deny it.
- **Teams.** New Team lists who does each step before anything starts. Set each seat's agent and model yourself. Compare attempts side by side, pick one and merge it. Stop one seat without stopping the rest, and stop a run that is waiting for you.
- **Browser, Mac apps and simulators.** With your approval for each app, agents can use Mac apps. Agents can start a named development server, use a page while it moves, and test on more phone sizes. Sign in to a site once and choose which agents may use it. Click the Simulator pane to tap the device.
- **Plugins.** Install from git, update in one place, and roll back in one click. A plugin can have a screen of its own, show progress and charts, run long jobs and keep what they make. On a Mac an installed plugin runs inside the system's sandbox.
- **Other machines.** Open a desk that runs on another computer, over SSH. HarnessDesk builds and runs on Windows 11 and on Linux.
- **Dashboard.** Recent figures appear within seconds of a first scan, and every chart says whose use it counts.
- **Updates.** Choose finished releases or betas. An update never goes back to an older version.

Every change is listed below.

- **Agents can use Mac apps, one app at a time.** Turn it on in Settings › Computer use; it starts off. The first time an agent touches an app, a card names the app and asks, for this conversation only. Browsers stay view only, and terminals and editors take clicks but no typing. It needs macOS 14 or later.
- **Switch agents in the same conversation.** The conversation keeps its one row in the sidebar, and you can see exactly what was handed to the next agent before and after it takes over.
- **Agents ask before they use a website.** The first visit asks once per site, and Settings › Browser › Sites lists the answers you gave for good. An agent can also hand you the page for a step only you should do, and wait until you return control.
- **A conversation has one browser.** Codex and Claude Code no longer bring their own browser and computer use beside the one in HarnessDesk. Nothing in their own settings changes.
- **Quitting over running agents asks first,** and a turn that quitting cut short says so.
- **HarnessDesk starts faster when it restores large conversations.**
- **Request independent review** starts a review by another agent from the conversation itself. A Team's Runs can be compared, and on the Lead page a pull request shows its checks, its review and each repair.
- **Settings › Simulator** checks Xcode and the iOS runtimes, sets the default simulator and removes ones HarnessDesk made. Taps and drags reach the simulator sooner.
- **Agents start with the environment variables they need, not all of yours.** An agent that relies on another variable can be given it by name; `docs/runtimes.md` says how. Agents that work with a provider you choose still get all of them.
- **An agent's own turn ends.** When an agent went back to work by itself just after answering, a step that had already finished could look as if it were still running, and your next message waited behind it.
- **The side panel is a tidy column again.** Every row is one line, counts and times end on the same edge, and a long server name no longer breaks into pieces. A running server is listed once. Its log, and a background task's, open when you press the row, and finished tasks share one line. Team and Lead panels use the same rows.
- **How full the context is shows as a blue bar, beside the model and in the side panel.** It turns red from 90%. The ring it replaces looked like something loading. Hover over the bar for the exact figures.
- **Approval buttons stay under the pointer.** In Team Chat, the first click on Allow could miss when keyboard shortcuts appeared.
- **Short conversations stay where you scroll.** Read the first line in a small window, then use Jump to latest to return to the end.
- **Go to file highlights what Return will open.** Use the arrow keys to choose another match. You can also open a file from the empty Editor with the sidebar hidden. Long names in Explorer keep their endings.
- **CSV and TSV files open as tables.** Scroll across wide tables to read whole identifiers, or choose Source to edit the text.
- **Server addresses are easier to click and copy.** A long-running server shows hours and minutes in the conversation. After you stop it, its row in Background tasks says **Stopped**. Hover over the row for the full duration.
- **A phone can open everything a session changed.** The desk reads the change from the session's folder, so one an agent made with a script is there too. A request only the desk can allow now says so on the phone, with Deny still there.
- A phone shows which files an agent asks to change, and the first lines of the change, before Allow, for every agent that says so.
- A walkthrough reads as its words on a phone, without the data Review draws.
- Stopping an agent takes its question about starting a server away with it.
- An agent that reads a status again after doing something else is no longer stopped as if it were stuck.
- Lines quoted in a message you sent are drawn as code instead of showing the marks around them.
- A walkthrough keeps each step's words beside the steps while its lines are on screen, and no longer lists blank lines as left out.
- In a long diff, what you can do with the lines you picked stays in view.
- A conversation says it is merging while its work is merged, instead of saying the work is not merged yet.
- Merging an attempt names the attempt and a short commit.
- New Team waits for an agent that cannot list its models once, not twice each time it opens.
- Each attempt in a comparison is named by the model it ran on, also when its seat was left on the agent's own model.
- A conversation that was sent notes on its changes no longer warns, after a restart, that its activity could not be saved.
- A machine you open for the first time says Connecting, not Reconnecting.
- A conversation its agent refused to open, because it is archived there or open in another window, can be opened again as soon as that is put right, and an archived one offers Unarchive. It used to say it was still finishing an earlier open until the agent restarted.
- Pressing Forward straight after Back is no longer ignored.
- When you deny a request with a reason, an agent that takes messages during a turn gets the reason right away.
- A reason typed for a deny goes with it when you click the deny button, not only with Enter.
- Undoing a turn on a computer without Git says that Git is not installed.
- The project's name in the message box is no longer cut short after the model's label grows.
- With only one agent added, New Team says how to get the second one a review needs.
- A Team's review can finish in a project that already had untracked files, such as a dependency folder git was never told to ignore. The reviewer used to stop and leave the run waiting for you.
- In a Team's Flow, a file is named from the project's folder instead of by its whole path, and the word on a returning arrow no longer covers what a working step is doing. An agent setting its task list reads as "Updating the plan", not the tool's name.
- When a Team brings one attempt to approve or merge, it arrives chosen, so only the answer is left to pick.
- New Team no longer picks a reviewer that is not installed.
- Open conversation on a stopped seat opens that seat's conversation.
- Long folder, branch, Agent and Flow names stay on one line in the side panel and show whole on hover.
- The notice about an account that could not be opened can be closed.
- A Python server started from a conversation is ready as soon as it listens, and one listening on every address opens on this machine's own.
- The line under a running turn says what a tool is doing in words.
- Cancelling a turn from one of its questions also takes away its question about running a server.
- The offer to unarchive a conversation names it, and an address inside a command you send stays as you typed it.
- On Linux, a one-line commit from an agent keeps its co-author credit apart from its subject, and code uses a monospace font that is installed.
- Opening a plugin, a skill, an agent or a flow from far down its list starts at the top of its page, and going back finds the list where you left it.
- **A phone can answer when an agent wants to start a server.** Its Allow once was refused, so the agent waited until somebody reached the desk. The question now has an Allow once for that start, and the phone shows the command.
- Settings › Mobile says that the phone app is still in testing.
- **Choose which updates to get.** Settings › General follows finished releases, or betas as well for new features earlier. It asks before you join, and you can leave at any time: you keep the version you have until a newer finished release comes out.
- **An update never goes back to an older version.** An older build cannot open the conversations of a newer one, so a release that is withdrawn is replaced by a newer one.
- **A file's Changes view in the Editor highlights the changed words inside a line, as Review does.** A one-character change in a long line showed only as a whole line removed and a whole line added. Highlight changed words, in a diff's view options, turns it off in both.
- **Archiving a conversation removes its separate copy of the project when HarnessDesk’s data folder is reached through a link.** The copy was left on disk.
- **Claude Code starts on an Intel Mac that has no copy of its own.** The Intel app carried the Apple silicon build of the bundled Claude Code, so it could not run it.
- **Scheduled runs work on a seat billed by a plan.** They stopped at the first step with “Spend is unknown”, because a plan's work often has no cost in dollars. The run now goes on while the plan has allowance left, and still stops at its rounds, its hours or no progress. If the desk cannot read the plan, it stops as before and says so. Arming a trigger names the seats billed by a plan instead of promising a dollar limit.
- **You can stop a Team run that is waiting for you.** Stop run… was off with “This Run is not running” while the run said Needs you, so Wrap… was the only way out.
- **Stop one seat of a Team without stopping the rest.** A seat's menu has **Stop this seat…**, which ends its turn, closes the seat and keeps its conversation. If the seat held a card, the run waits for you and says why.
- **Looking through your conversations no longer starts an agent for each one.** Clicking down a sidebar of 25 conversations could start 25 agents and use 19 GB until they were let go ten minutes later, and it made switching slow. A conversation now shows at once, and its agent starts when you stay on it, press something in the message box or type. An agent started for a conversation you only read is let go after a minute, and at most three are kept. A conversation that is working, asking or running something in the background is attached at once, as before.
- **Work an agent goes back to by itself shows in the conversation.** When a command it left in the background ended, an agent such as Claude Code went on working out of sight, and its replies and final summary never arrived. Each time is now a turn of its own that opens with what ended. The conversation reads as working, Stop and approvals work, a message you send reaches it, and you are told when it finishes. It is still there once after a restart.
- **Allow this phone? shows the match code on its own line.** It ran into the phone's name, so it was hard to compare with the phone.
- **The sidebar stays yours when plugins are installed.** A plugin with its own screen shows only its row there, with Needs you and how far its job is. Its panels show in Details, beside a conversation that used it. Any other plugin gets one folded row.
- A plugin's screen knows its project after a restart. It said “no workspace is open” until the project was opened again.
- **Settings has the sidebar to itself.** An open plugin panel stayed under the list of Settings pages and hid most of them. It is put away in Settings and in the file explorer, and comes back as you left it.
- A long name in a plugin's panel no longer covers the value beside it.
- A refused plugin tool now names the plugin and the power it has, instead of saying a merge was refused.
- New Team warns before the start when a plugin Flow's seats may not use the plugin's tools.
- A plugin's own screen no longer stays on "not answering" when its page was already ready.
- New Team lets you choose who sits on a plugin Flow for one Run, with the plugin's steps unchanged.
- **A Team’s Split view no longer hides the bottom of a browser behind the message box.** Each browser tile ends above it, so controls in its bottom corners can be seen and clicked.
- **A small browser screenshot no longer says “View only”.** It gives the factor for full screenshot coordinates, so an agent does not take it to mean clicking is refused.
- **Screenshots work in a conversation you are not looking at.** They timed out, and could leave the page drawn small in the corner of its browser.
- Sidebar conversations show the start of their titles unless nearby titles share the same opening.
- Background jobs show their result and duration, with raw output behind Log.
- New Team shows project and personal Flows before built-ins and tells you when a Flow needs updating.

- **A plugin's own screen uses the desk's typeface.** It fell back to a serif face, because the desk's font setting never reached the page.
- **The desk waits for your answer when a plugin hook asks.** Declared plugin commands also follow the project's consent settings from the composer, palette and panels.
- **Start a plugin Flow in New Team.** Preview the jobs and approval steps, follow progress in Tasks or Activity, and answer live requests from the board or Inbox. You can customize a personal copy. After an interruption, check the recorded result before starting again. The desk never repeats an upload automatically.

- **A Team's message box lines up like a conversation's.** The model and More sit beside Send, with permissions and mode at the start. The line about what sending will do has its own ground, so it reads over the pages behind it. A menu that several Agents cannot use says why once.
- **⌘F finds text in a terminal.** With a terminal focused, ⌘F opens a find bar in that pane that highlights every match in its output and scrollback, says which match you are on or "No results", and steps with Enter and Shift-Enter. Escape closes it and gives the terminal the keyboard back; Control-F still goes to the shell.
- **The phone's done-today and Dashboard finished counts no longer come out low.** An ongoing conversation could lower the count of finished work when its live update time differed from the activity time the desk had saved.
- **The phone shows when a background job ends.** An agent's reply could appear without the job that prompted it. When no turn started, the desk's note about why was missing from the phone.
- **A reopened conversation tells you when its previous model is no longer offered.** The desk used to switch models without showing the note. You can turn the note off in Settings › Notifications.
- **Plugins that use proposed APIs start when the desk reopens with Allow proposed APIs on.** After a restart, they used to show Failed and their tools were missing until you turned the switch off and on again.
- **Lead permission rules offer only methods the Lead can use.** Settings › Lead marks saved rules for other methods as unavailable and lets you edit or remove them.
- **New conversations start in their folder without Git.** A desk without Git used to refuse the first message and ask you to retry or choose Local. The desk now tells you once that it will use the folder itself, and Changes and History say when Git is missing.
- **The phone shows only plugin cards that apply across the desk.** Panels scoped to a workspace, agent, conversation or turn stay on the desk, and a global card with the same name still appears on the phone.
- **Computer and iOS Simulator tools are offered only on supported computers.** Customize › Plugins now says why a plugin is unavailable on this computer. Previously it appeared to be on and agents could try tools that could never run there.
- **The phone shows API routes written as inline code in an agent's reply.** The desk checks that the route is outside its projects and local folders before showing it.
- **A plugin that throws while checking a tool call, or whose process does not answer in time, stops that call and says why.** A check that is only slow is skipped.
- **An installed plugin starts once with your saved settings.** The same settings are in place from the first start after a crash.
- **Plugins install from git, update in one place and roll back in one click.** Add plugin takes a git repository at a tag or a full commit, with the plugin's folder after a colon (`git+https://example.com/acme/plugins.git#v1.2.0:word-count`); the desk fetches that one commit itself, anonymously, and records it. An address starting `git+` is no longer handed to npm, and one without a tag or commit is refused. Customize › Plugins checks plugins from npm, git or an index for something newer when it opens and when you choose **Check for updates**, never on a timer. The update dialog shows only what the new version changes in what the plugin may do — permissions, steps that wait for you, proposed APIs and what it needs — and links to the upgrade guide when it takes a major plugin API step. What is installed is the package the dialog showed. A git tag stays at the reviewed commit, and an npm `latest` that changed is refused. An update keeps the copy it replaced, and the row offers **Roll back** to it. A failed install or update leaves the plugin exactly as it was. Customize › Plugins can also read a plugin index you choose, empty by default, again whenever it opens and on **Check for updates**; an install from it goes through the same dialog and is refused unless the package matches the digest the index lists.
- **Uninstalling a plugin asks first, and an install that cannot start says so.** Uninstall on a plugin's page asks before it removes anything, as its app's page and sidebar entry already did, and every one of them names the stored secrets it deletes, with a choice to keep them for a later install of the same plugin; that install's review names them. The install dialog lists the proposed APIs a plugin uses and, in a released build, offers **Allow proposed APIs** beside them; an install that leaves the plugin not started says so and why, instead of that it was installed.
- **A plugin that keeps crashing just after it starts is stopped, and its page says why.** It gets the same three restarts as any plugin that crashes, then waits for you to turn it off and on again.
- **On a Mac, an installed plugin runs inside the system's sandbox too.** Its process can read only the desk's plugin code, its own folder and the system's files, and macOS itself refuses it any file write, network connection, program or signal to another process. A plugin that only uses what the desk serves it works as before. If the Node that runs plugins cannot run under the sandbox, plugins run as they did, held by the desk's own confinement, and the plugin host's status says why.
- **A plugin that runs away is stopped and started again, and its page says why.** An installed plugin's process that goes over 1 GB of memory, or stops answering for 30 seconds while nothing it was asked to do explains it, is stopped by the desk and started again on the usual backoff. Its page shows what happened under Last stopped, and a call or job it was running fails with that reason instead of waiting. Long calls and long jobs are work, so they never count as not answering, and neither does a computer that was asleep.
- **Sign in can be finished on another device.** The sign-in card above the seat now names the page to open, such as `app.harnessdesk.app/link`, and offers **Copy link** beside **Open the page again**. When the desk could not open a browser, as on a Linux desktop with none installed, the card says **Couldn’t open a browser** and leads with **Copy link**, rather than waiting for a page that never opened. On Linux the desk now hears when no browser opened, even when the desktop's own error is closed only later.
- **Plugin panels can show progress and charts, and mark themselves for the phone.** A plugin's panel can now hold a progress bar, with the plugin's own figure beside it, and a short line or bar chart, both drawn in the desk's own colours in light and dark; `ctx.ui.blocks` writes each block for the plugin. A panel button, tree row or code block save whose command performs one of the plugin's declared steps asks first, in that step's own sentence, and runs only after a yes; a plugin that changes the step or the control, or moving to another conversation, while the question is open withdraws it. Every control in a plugin's panel runs that plugin's own command, never another plugin's of the same name. A plugin that asks for **Show cards on your phone** at install may list a panel for the phone app too, and the desk refuses, with the reason, a panel a phone could not draw: a block the phone does not know, one drawn on the desk only, or a card over 64 KB. The plugin API moves to 1.4 for these.
- **A paired phone can read plugins' cards and press their buttons.** A phone lists the cards of the plugins allowed to show them, reads one as data it draws itself, plays a picture or video a card shows from the plugin's own files, in pieces, and hears within a second when a plugin's cards change. Reading needs the phone's Read, a press Run; a button that performs one of the plugin's declared steps asks on the phone first, needs Answer, and its answer is kept with the desk's. A card's words are scrubbed as the phone's other text is, and a button reaches the phone as its label, never the command behind it. A card is weighed as the phone is sent it, at most 64 KB, and a plugin shows at most 16. `docs/phone-cards.md` is the contract the phone app follows.
- **Plugins can send a note to your phone, and their jobs show on the lock screen.** A plugin allowed to show cards on your phone can ask the desk to send you a note under its name; a tap opens its card. Three of a plugin's notes reach the phone in an hour and the rest arrive as one summary, and each phone can mute a plugin's notes without muting the questions that need you. A plugin's running jobs appear as rows in the desk's Live Activity, two at a time with the rest counted. When a plugin stops or is removed, its notes and rows go with it.
- **`harnessdesk plugin inspect` shows what a desk offers plugins, and one plugin as the desk sees it.** Without an id it lists the plugin API version, the services every plugin gets and each proposed API with whether it runs on this desk. With an id it shows the plugin's state and the reason for it, what it may do, its tools, job kinds, the steps it asks you about and the shape of its settings, in text or with `--json`. It shows names and shapes only, never stored settings or a secret's value. Agents can read the same through the `plugin_inspect` MCP tool.
- **A conversation says when a plugin installed during it is not in it.** An agent that takes its tools as its conversation opens cannot be handed new ones mid-conversation, so a plugin installed while the conversation was open was simply missing there, and the agent said its tools did not exist. That conversation now shows one line saying the new tools arrive in the next conversation you start. It is a note for you, not a message to the agent, and a conversation whose agent picks up new tools by itself shows nothing.
- **A plugin can be tested the way it will run.** A plugin's tests can start the real plugin host from a HarnessDesk checkout, install the plugin by path into a process of its own behind the permission gate, and play everyone it talks to: an agent calling its tools, the person answering its steps that wait for a person, the programs it runs and the agents it asks. They can also start its jobs and read what they kept, and read its panels. What its manifest does not grant is refused exactly as in the app. The plugin API is also kept as declarations alone, versioned with it, and every built-in plugin is now checked by packing it, installing it from the package and running it in its own process. `docs/extending.md` shows how.
- **Plugins can use your API keys without seeing them.** A plugin can declare the secrets it needs — a token, a username and password, an App Store Connect API key or a Google service account key — and you enter each one on the plugin's page in Plugins, saying whose key it is (yours or the Lead's) and its role. The desk stores it encrypted, signs the plugin's requests with it only to the hosts the plugin was granted, and afterwards shows only that it is set. A plugin can read a value itself only when it asked to at install, on a line of its own. Secrets are a proposed API: a plugin names `"secrets"` in `proposedApi` to use them, and a released build runs it only with Allow proposed APIs on in Customize › Plugins.
- **A project names its plugins, their versions and their settings.** A project's `.harnessdesk/plugins.json`, committed with its code, names the plugins it works with: each with a version range, where to install it from (an npm package or a folder inside the project), the build it pins, and its settings, which are checked against the plugin's own settings form. Customize › Plugins lists them under **This project** with how each stands on this desk and why when it is not ready, and **Install** on a row opens the usual install dialog, which refuses a package outside the project's range or pinned build. **Pin to this project** in a plugin's More menu writes its version, build and source into the file. A tool call in a project that refuses an installed plugin is answered with the reason. Plugins read their settings for the project through `ctx.config`, a proposed API. A plugin can also say in its manifest which systems and which programs it needs: one this computer cannot run is refused at install and listed as failed at start, with what is missing. The plugin API moves to 1.5 for that field.
- **A refused menu says why once.** A wrapped Team's menus, including the board's More menu, printed "This Team is wrapped" under every action, and a stopped Seat's menu repeated that it was stopped under six of its seven rows. Each now says it once, above the rows it refuses, and those rows are dimmed with no line of their own; the reason is still on each row's hover and is read out with it by a screen reader. The same goes for a composer setting the agent will not change right now (its note no longer repeats under every choice), a room composer setting no member has, and a Team seat picker's Add rows while another agent is being added.
- **The Permissions menu lists names, not paragraphs.** Each level, approval choice and reviewer used to carry a sentence under its name, so on an agent with all of them the menu ran past the window. Each now says what it does on hover (and to a screen reader), the widest levels such as Full access, Never ask and Bypass permissions wear a **Risky** chip, and the note above the list says in a few words whom the setting is for. On a Windows computer whose agent sandbox is not ready, the menu still says, in one line under the list, that Workspace write asks before each edit. The agent menu's **Switch this chat to** says what it shares on hover too, and menus no longer print every row's hover as a line while one of their actions runs (the Git pane's More menu, and Add under Installed on this Mac).
- **Signing a computer in again keeps it as one computer on your account.** A desk that lost its saved sign-in, such as after a keyring reset, and signed in again was listed on the account a second time under the same name, and a phone linked to it kept trying the old copy, while the desk called the phone not signed in. The desk now remembers which computer it is on the account outside its encrypted file, and signing in again to the same account picks up that same entry with its phones still linked. For a computer that lost that too, the browser page you approve on lists your other computers with the same name, with the day each was added, so you can remove the old copy in the same step. A paired phone that the account does not link to this computer is now told, on the desk, to scan a new code.
- **A plugin that other plugins use stops after them.** When a plugin that provides a service to other plugins is turned off, updated or removed, it now waits until the plugins using that service have finished stopping, so their last steps can still reach it. When a plugin's step fails in several places at once, the agent reads every reason, not one line that only names the event.
- **A deny's reason reaches the agent, and the phone can release held replies.** When an agent took a refused command as the end of its turn, the queue held, and the reason you had just typed waited behind your earlier replies until you went to the desk. The reason now goes next, before anything already waiting, on the desk and from the phone; a Stop you press still holds. The phone also shows the replies waiting in a conversation and why they are held, with **Continue** and **Discard**, and a reply sent from the phone while they are held now releases them and goes after them, where it was refused before.
- **The phone shows when a conversation last worked, after the desk restarts too.** After a restart, a conversation could list the time it was opened, or its time from the day before, because the agent's stored list did not include its latest turns, and the list's order followed. The phone's list, its Dashboard and its counts now use the end of the last turn the desk saw finish when that is later, and the desk keeps that time with the conversation, so it is the same after a restart as before.
- **A connected phone hears when the Lead is turned on or off.** Turning the Lead on in Settings › Lead sent nothing to connected phones, so a phone that had seen it off kept showing it off until it reconnected. The desk now sends the Lead to connected phones when it is turned on, and tells them when it is turned off, once each time.
- **A phone away from home connects the moment the computer comes back.** When the phone reached the account relay while the computer was asleep or offline, the relay turned it away, and the phone asked again at growing intervals, up to five minutes apart, so a computer that woke could wait minutes for a phone already open. A phone that says it can wait is now held by the relay, shown the computer as away, and connected as soon as the computer is back; a computer that leaves mid-session is waited for the same way. A hold lasts up to six hours, and a phone that does not ask to wait is turned away as before.
- **The phone can find a conversation by what was said in it.** The desk now answers a phone's search with the conversations whose messages hold the words, one matching line for each, as well as the titles it matched before. It searches only the conversations the phone lists (the open ones, or the archived ones under the Archived filter, and the Teams the phone can open), never tool output, and the line is cleaned the way a conversation's text is on the phone, so it never shows an address, a key or a path the conversation would not show. A phone talking to an older desk keeps searching titles.
- **Each project keeps a run record, and agents can hand over files as a turn's result.** `harnessdesk record` lists, newest first, the plugin jobs that ended in a project with the commit each ran at and what it made, every answer to a step a plugin waited on and who gave it, what the desk published from the project and where, and for each turn the files it changed. An agent can now name the finished files it made as the turn's result. The desk keeps a copy of each for 30 days, outside the project, and the record lists them with that turn. A file outside the project, a missing file or a folder is refused, and nothing is handed over. Nothing in the record can be edited or removed. A plugin reads it with the proposed API `runRecord` and permission to read the workspace.
- **The phone keeps a desk app for five minutes in the background.** Going to another app on the phone (a password manager, Messages for a code) paused **Use apps**, and after a minute the desk ended the session; it now waits five minutes. The phone holds the computer all that time, as it does in front: the desk's indicator stays up, agents that ask for the computer are told it is busy, and Esc at the desk or **Stop** in Settings › Mobile still ends it at once.
- **Claude signs in without a separate Claude CLI.** With none installed, sign-in, sign-out and the account check run the copy of Claude Code that ships with HarnessDesk, the same one the agent already ran, instead of failing because `claude` was not found. Settings shows that copy as the one in use, and installing the CLI stays optional.
- **A paired phone is told whether the desk is a Mac, a PC or a Linux computer.** The desk now says which, as one word, inside the encrypted session when a phone pairs or signs in, so the phone can name the computer rather than say "computer" for every desk. Nothing else about the computer is sent.
- **A second request in a conversation reaches a closed phone.** After you answered a conversation's request, another request from it within ten minutes sent no notification, so a phone in a pocket never heard of it. A request that follows your answer is now pushed like any new one; a request that keeps coming back unanswered still notifies once.
- **Windows approvals read like Windows.** On a Windows desk, the agent's commands show the way they would be typed, each backslash once, on the desk and on the phone. The phone counts PowerShell's own reads inside the project (`Get-ChildItem`, `Get-Content`, `Get-Location`, `Get-Date`, `Test-Path`, `Select-String`) as harmless, so one can be allowed with one tap or for the rest of the session. Workspace write says when it will still ask before each edit because the agent's Windows sandbox is not set up.
- **A plugin's request stays on the sites it was granted, redirects included.** When a site answers a plugin's request with a redirect, the desk now checks the new address against the plugin's network access before following it, and refuses a site the plugin was not granted. A request is stopped after five redirects, and a redirect to another site drops the request's sign-in and cookie headers.
- **A plugin can have a screen of its own.** A plugin granted **Show its own screen** at install gets a page in the sidebar, under **Apps** below the desk's own rows, and in ⌘K as **Open** and its name. The page runs sealed: an origin of its own, no network and no view of the desk, and one line to its own plugin process, which answers with the grants it already has. The desk keeps its top bar above the page (where the plugin was installed from, Reload, Restart, its log, Plugin settings and Uninstall) and draws the row's state and every state in the page's place: starting, not answering, refused at start with the reason and **Review and allow**, stopped after a crash with the time and exit code, closed by the desk with why, and offline. A page that sends its plugin too large a message, or too many or too much text in a second, is closed, and a page opened before its plugin was turned off, restarted or installed again is closed too; what a page sends is read outside the desk's window, so even a very large message does not hold it up. A call from the page that runs past 30 seconds is answered with an error and its handler told to stop, while the plugin runs on; a handler still running five seconds later has its process restarted, and until it ends its call still counts toward the page's limit. After three such restarts within ten minutes, the next stops the plugin, and its page says why, with Restart. If the process quits, the desk restarts it once; a second quit within five minutes waits for you. An update that adds a screen marks that line **New** and waits for you to agree. Right-click an app to hide it from the sidebar; it stays in Customize › Plugins and ⌘K. The page and its grant are manifest fields, and the plugin API moves to 1.2 for them; the plugin answers its page through `ctx.app`, a proposed API, so a released build runs such a plugin only with **Allow proposed APIs** on, and a screen whose plugin does not ask for `ctx.app` is not shown.
- **Plugins can run long jobs and keep what they make.** A plugin can define a job — a build, a render, an export — that an agent or a panel button starts: it answers with an id at once and runs in the background, beyond the turn and the conversation, at most two per plugin at a time. Its card among the conversation's background tasks shows its step, how far along it is, its log and Stop, which also ends the programs it runs; Activity lists every job on the desk; a job the desk's restart cut short says it was interrupted. Files a job keeps are stored on the desk, outside the project, by content and with their facts, and are pruned by kind; an agent gets a reference to each, never the bytes, and a plugin's panel can show a kept picture or video. Jobs and artifacts are proposed APIs: a plugin names `jobs` and `artifacts` in its manifest's `proposedApi` to get them.
- **An agent hears when its background job ends.** An agent that started a long job no longer has to keep asking whether it is done. When the job ends, the desk tells the conversation that started it, once, with the job's state, why it failed, the end of its log and what it kept. During a turn the notice goes into that turn. In an idle conversation it opens one turn, marked as the desk's words rather than yours, so the agent carries on. Jobs that end together share one notice. The agent is not woken for a job you stopped, after you stopped its turn, in a conversation that is closed, archived, waiting on you, or run by the Lead or a Team run, for jobs a desk restart cut short, or after five wakes since you last wrote there. In those cases a line in the conversation says what ended and why nobody was woken. Settings › Permissions › **Wake the agent that started it** turns waking off and keeps the notices. An agent can also wait up to 20 seconds for a job, and each read of its log starts where that conversation's last read ended.
- **A Linux desk with a locked keyring opens without the wait, and Sign in says what to unlock.** In a session whose login did not unlock the keyring, such as a remote desktop, the desk waited 20 to 28 seconds on every start before its window, and Sign in then said it needed "secure encrypted storage from the desktop app". The desk now asks the keyring without blocking, for three seconds at most, and starts. Sign in says that it needs an unlocked keyring (GNOME Keyring or KWallet), and to unlock it or sign in to the desktop session with one. A saved account that cannot be opened is kept, with the same reason. A keyring unlocked after start, at its own prompt, is heard: Sign in then says to open HarnessDesk again, and the next start uses the keyring. The log in the diagnostics bundle records both.
- **Needs you says why a chat waits, in words.** The phone's Needs you row for a chat showed an internal code such as `worker-approval` as its second line, and a Team with no question of its own sent that code as its notification text. Both now say it in words ("Waits for your approval"), the same words the desktop bell uses, and a reason with no words leaves the line to the project.
- **Deny on the phone can say why.** The phone's Deny only refused, so the agent learned nothing about what to do instead and the person had to send a second message. A deny from the phone can now carry a reason, which the desk sends to the agent right after the refusal, as the desk's own Deny with a reason already did. If the reason cannot be sent, the phone keeps it.
- **A new approval never shows an old answer after a restart.** Codex numbers its requests from the start again in each process, and the desk used that number as the approval's id. After the agent or the desk restarted, the phone could label a new approval with an answer given to an older one, such as "Allowed once" at a time before the request was made. Each approval's id now names the agent process that asked it.
- **A turn cut by a desk restart stays stopped, with its time.** A command that was waiting on its approval when the desk went showed on the phone as "Ran" with no output, and the turn's "Stopped after" time kept counting. The turn now reads as stopped when the desk quit, its time ends where the desk last saw it, and the phone says the command stopped before it finished.
- **A save reloads the plugin you are writing.** With a desk running and the plugin installed by path from the folder, `harnessdesk plugin dev` has the desk load each save that passes its check, and says what happened: reloaded, waiting for you, or not reloaded and why. A save that leaves the manifest as you agreed to it loads at once; one that changes the manifest loads nothing, and the desk opens the same review as **Update from source**. It never installs a plugin or turns one on, and it reaches only a plugin installed from that same folder. A released build does this only once **Reload from the command line** is on in Customize › Plugins, under Developer; a build run from source has it on. Code that fails to start leaves the plugin stopped, with the reason on its page.
- **The command line helps you write a plugin.** `harnessdesk plugin new` makes a working plugin folder with a test, `plugin check` says in one line each what to change before it installs, `plugin pack` makes a tarball the installer accepts, and `plugin dev` checks the folder again on every save. None of them needs a desk running; `plugin dev` also reloads the plugin on a desk that allows it.
- **Plugins can try new APIs before they settle.** A plugin may name proposed APIs in its manifest, and only a plugin that names one gets it. A released build runs such a plugin only once **Allow proposed APIs** is on in Customize › Plugins, which says that these APIs can change or be removed in any update; until then the plugin is listed as failed with that reason and Uninstall. A build run from source always allows them. Each change to what plugins can reach now moves the plugin API version by the step it needs, and `packages/cordis-host/plugin-api.md` lists that surface member by member.
- **A plugin API change that breaks no plugin takes a minor step.** Adding optional properties to a type, or optional parameters after a function's last one, now moves the plugin API by a minor step. So does letting a type that a plugin only writes accept more, such as a manifest field that takes a new kind of value. Before, either counted as a major step, which refuses every installed plugin. Any other change to a member is still major. So is adding a required member to a type a plugin writes, which used to count as a minor step. `pnpm plugin-api` and its `--check` print each line counted this way, with the rule it followed. `plugin-api-history.json` now records the text of each line, and earlier versions keep their digests.
- **The phone shows relative paths as they are written.** Code, diffs, approvals and messages on the phone shortened the inside of a relative path, so `require('../src/health')` read as `require('..health')` and `./lib/util` as `.…`; an approval could show different code from what the agent wrote. Relative paths now pass through whole, and only paths on this machine outside the project are shortened.
- **A plugin's release steps wait for you.** A plugin can declare the steps it takes outside the conversation, such as uploading a build for testing, submitting it for review or releasing it, and HarnessDesk decides each one before the plugin runs it. Settings › Lead › Plugin steps sets each step to Off, Observe (a dry run), Ask or Act for each project; Ask puts the step on a card in its conversation and on a paired phone, and no answer by the step's deadline, 24 hours unless it names one, is a no. From now on is offered only where a step can be taken back or stays private, so a public release that cannot be undone is asked every time, and every answer is recorded. The card sets the values an agent filled in apart from the plugin's own words and shows every argument; it is withdrawn when the call that asked is gone, and asking the same step again reuses it. A value too long for the card is cut short with a control that shows all of it, and a step whose values are too large to show is refused. A yes is good only for the step, details and call it was given for, and is recorded before the plugin may act on it. Observe is offered only for a step that can be undone, and a From now on lapses when the plugin is installed from elsewhere, changes version or package, declares the step differently or gives it to another tool. The declared steps and a tool's `action` are manifest and tool fields, and the plugin API moves to 1.3 for them. A plugin that asks partway through its own work names the proposed API `consent` in its manifest.
- **HarnessDesk builds and runs on Linux.** An unsigned x64 `.deb` can be built from source for Ubuntu 24.04. It installs the desk with a `harnessdesk` command, opens `harnessdesk://` links, and pairs a phone from Settings › Mobile, near or through your account. Signing in needs an unlocked keyring (GNOME Keyring or KWallet). As on Windows, what needs macOS stays off. Releases still ship for macOS only.
- **A desktop or host run from source signs in to the staging account service.** Without `HARNESSDESK_CLOUD_URL`, `pnpm app` and a host started from a checkout now use `app-staging.harnessdesk.app`, so development and test desks no longer create production accounts or wake production's database. Released apps and hosts installed from the archive still use `app.harnessdesk.app`, and `HARNESSDESK_CLOUD_URL` still wins over either. A desk run from a checkout that finished signing in to production, and not to staging, stays on production with its account and phone links; once it is signed out there, from this desk or from anywhere else, it moves to staging.
- **The desk no longer reads your HarnessDesk account every minute while Mobile is on.** It reads it when Mobile or Reachable from your phone is turned on, and then only when something says the linked phones changed: the relay says a phone was unlinked from another device (connected or not), the relay refuses this computer, the relay comes back after the computer sleeps (at most once in ten minutes, and a return sooner is read when they end), or a push is refused because the phone is no longer linked or this computer was signed out. Reads for what the relay or a push said are at least a minute apart, and one asked for sooner happens when the minute ends. A read that fails is tried again after 30 seconds, then at growing intervals up to 15 minutes, instead of every 30 seconds.
- **Side by side can accept an answer, not only merge a change.** When the chosen attempt made no changes, the person card offers Accept, which completes the run; the desk checks again at that moment that the attempt has nothing committed or left uncommitted.
- **HarnessDesk builds and runs on Windows 11.** An unsigned x64 installer can be built from source; a desk starts there, opens projects, runs agents installed with npm (whose `.cmd` launchers Windows refused to start directly), shows the transcript and Settings, and pairs a phone from Settings › Mobile. The window keeps the Windows title bar and menu. What needs macOS stays off: computer use, the phone's view of this computer's apps and the iOS simulator say they need macOS (Settings › Mobile says so before anything is turned on, on any computer that cannot share its apps), and the menu bar, the updater and the command-line launcher are not offered. Agents there run without HarnessDesk's own tools for now, and git steering does not apply. Releases still ship for macOS only.
- **Flow runs watch for the pull request they need.** The app and terminal name the branch to push or merge, and a preview warns when the project has no GitHub remote. The desk checks on its own, and running `run wait` again checks right away. Person cards in the terminal show their choices, the reviewed pull request and revision when available, and how to answer.
- **The terminal is clearer about which flows can start.** The catalogue shows summaries, unopened folders get an Open command, and preview groups repeated warnings and suggests seats or flows when a reviewer would share the writer’s provider. `run show` puts the waiting reason after the timeline and gives each seat one line, with full loadouts under `--seats`.
- **A plugin made for a different HarnessDesk is refused before it runs.** A plugin can name the plugin API it was made for; installing or starting one this HarnessDesk does not match stops with the reason and whether to update HarnessDesk or the plugin. An installed plugin that no longer loads stays in the plugin list as failed, with the reason and Uninstall, instead of disappearing.
- **The phone never brings an app over a password prompt.** The phone's **Bring to front** and a key typed from the phone could pull the app over a password manager, a system password or security prompt, or the desk app's own window. They are refused now, saying a password or security prompt is open on the Mac, and nothing is moved. Starting an app or a link from the phone no longer brings it forward as it opens, so that cannot cover one either; the phone raises it afterwards only where nothing is in the way. The check now looks at every window over the app, whatever its layer, rather than only the topmost, and again before each step of bringing it forward, and before a later tap in the same gesture that would bring it forward on its own, so a prompt that appears partway stops it. An agent that once had no models is asked again after a minute, so the phone no longer refuses every Start until the desk restarts, and an agent that stops answering its model list is shown as unreadable instead of loading forever.
- **The phone's match code reads the same on both screens.** When a phone asks to join, the desk now sets the eight-character match code in a fixed-width face, in two groups of four, the way the phone shows it.
- **Apps from the phone fill the phone, and the launcher knows your Dock.** A window that will not shrink to the phone, such as a browser with a 500-point minimum width, became a short strip across the phone; it now takes the phone's shape at its own minimum and fills the screen. A window that cannot be resized, such as Calculator, no longer says it was not fitted when it already fills the phone. The app list tells the phone where each app sits in the Mac's Dock and when it was last opened, so the phone can lay out its launcher the same way.
- **The phone's Sessions list no longer waits for a cold agent.** Opening the phone while the default agent was still starting held the whole list for about ten seconds, and an agent whose model list failed to load showed an empty picker with no reason. The list now arrives at once, marks an agent whose models are still loading and fills them in when they come, and an agent whose models could not be read says so before Start.
- **Using a Mac app from the phone brings it to the front, and keeps the picture honest.** A tap on an app another window was covering was refused as blocked, because macOS ignored the desk's request to bring the app forward; the desk now checks that the window really came in front, asks again through a path macOS honours, and says plainly when it still would not come (it never brings an app over HarnessDesk itself or a password or security window). The Mac's pointer is no longer drawn into the picture, so direct touch shows no stuck arrow and trackpad mode shows one pointer; a window renamed at the Mac (a document saved under a name) updates the phone's title; a window that will not shrink to the phone says so, so the phone can stop offering to retry the fit; and a zoomed phone gets video of just the part it shows.
- **The phone says when a week's spend is an estimate.** Usage on the phone headed the API-price value of what ran as "Spend · last 7 days", which read as money paid on a subscription. Each range now says how its figure was priced, in the same words the desktop's Spend view uses (**List-price estimate**), with a sentence saying it is not a bill.
- **Stop ends the command a Codex turn is running.** Stopping a turn that was running a command, such as `sleep 60`, ended the turn but left the command running to the end; the command now ends with the turn. A server an earlier turn left running keeps running, and the Tasks panel still ends it.
- **An agent with no models available says so before you send.** An agent whose account offered no models showed a bare **Model** and then failed the first message with an internal error. The model picker now reads **No models**, the composer says the agent has no models available and offers **Open Settings**, and Start is refused until the agent offers a model again; the phone gets the same sentence for that agent.
- **The command line keeps work in reach.** Find and stop briefs, read card results, see available models and flow inputs, and use shorter Team ids. Each command has its own help, and MCP tool errors stay readable with tracing on.
- **Runs say when a checkout needs you.** The Team and command line show why the run is waiting and what to do next. Command-line waits also return when a tool approval is pending.

- **Network requests name the site.** When the sandbox blocks a command, the approval asks about the site it wants to reach. If the agent stops waiting for an answer, the conversation and Inbox show that the request expired.
- **Hover fills keep even, whole bounds.** Everything that fills on hover keeps the same padding on both sides and its rounded corners, in the composer, cards, sidebar, tabs, Git and toasts, including at larger text sizes; the folder button no longer ends flush against its last letter, and a card's Details fold sits at one even inset.
- **Saved sign-ins.** Add an account in Settings › Browser to let the browser fill a password and optional one-time code with your approval. You can allow one use or remember your choice for the conversation.
- **The Browser keeps the page you're using.** Switching device size keeps the page as it was, zoom shortcuts work while the page has focus, a new tab puts the caret in its address, and a permission card shows the size it asks for with its choices kept together.
- **What you type while a conversation starts is kept.** A follow-up and its attachments carry into the new conversation, a page comment's chip opens its full text, New shell hands the keyboard to the new prompt, and long identifiers in a diff stay whole and scroll.
- **The model picker is easier to read.** Free models show in the first menu, a choice that also sets the agent's default says so, and long names no longer crowd out the project and runtime.
- **Choosing between attempts follows the keyboard.** Tab reaches **Show diff** before any merge action, Escape from the confirmation returns to the chosen attempt, the diff names the attempt and both commits, and long titles keep the attempt and model.
- **Teams keep their seats steady.** Choosing a folder from Teams stays in Teams, seats keep their order as agents finish and show the model chosen in Chat, Welcome names the installed agents, adding an agent says which roles it could change, and a seat's refusal describes local-only editing without mentioning publishing.
- **Adding an agent that is already there shows it instead of failing.** Adding the same agent twice ended in an error about an id already running; the add now points at the existing one with **Show runtime**. A custom command that is not on your PATH is refused at the Command field before anything is saved.
- **Removing an agent finishes cleanly, and it can be added back.** The registration was deleted before the agent had stopped, so a failed stop could leave half an agent behind; removal now waits for the stop. An agent still installed on this Mac is offered again under **Found on this Mac** right after you remove it.
- **A message to a removed agent says what happened.** Sending, queueing or reading tasks on a conversation whose agent was removed showed a raw host error; it now says the agent is not added, and Team seats whose agent is gone read **Unavailable** with **Add a runtime**.
- **A reopened conversation keeps every earlier reply.** When an agent's replay skipped a tool step, the reply after it could take over an earlier turn's place; saved turns now keep their identity and the next turn gets a fresh one.
- **Every screen holds at small windows and large text.** At 900×640 or 150% text, panes, menus, tables and dialogs no longer clip, overlap or run off the window; Teams, Dashboard, History, Settings and the library reflow instead.
- **Side panes keep the conversation in reach.** When a browser or terminal pane has to take the window, it offers **Back to conversation**; a docked pane can be dragged until the conversation reaches its minimum, and long code lines scroll instead of being cut.
- **Tables read as one family.** Headers, row heights, number alignment, truncation and empty states match across Dashboard, Settings and the library.
- **Menus say less.** Rows that explained their own label lost the extra line, sentences wrap instead of ending in an ellipsis, and a disabled row's reason is drawn no louder than its label.
- **The model picker keeps the model's name.** It truncates at the end, keeps its chevron, and its context ring no longer spins forever in a narrow composer.
- **History lines up.** Commit messages share one edge with branches after them, the toolbar stays on one row, and more commits fit at large text.
- **New Team and seat settings show their decision.** The required reviewer choice comes before the diagram and the footer points to it; a seat's Instructions control is no longer cut off.
- **A seat's agent menu says what it cannot do before you pick it.** An installed agent could be added and picked for a race attempt or judge, then refused after a check. Each agent that cannot hold the seat's access now says why on its own row, and adding an installed agent from the menu leaves the seat as it was.
- **A Team you set up yourself lets you choose each seat's agent and model.** **Just a Team** and **Seat an agent** showed only roles and seated a default agent; both now carry the same agent and model controls as a race.
- **A Team with work and no seats asks for a seat.** It counted as Working while nothing could run; it now sits under **Needs you** with **Seat an agent**.
- **Keep reading after you remove an agent.** Add it back from the conversation to pick up where you left off. Built-in Team roles can now use a fourth agent even when it’s the only one you’ve added.
- **A model your account may not use says so.** A provider's account or data-policy refusal arrived as an unknown error with raw provider text. The turn now says the model is not available to your account, keeps the provider's reason behind **Provider details**, and offers **Choose another model**, which opens the conversation's model menu with the refused model marked.
- **Spend counts sessions from newer agent databases.** An agent that moved its sessions to a new table read as having no recorded usage; both tables are read now, and a session copied between them is counted once.
- **Reads stay folded while a turn runs.** File reads and searches opened their output as they ran and pushed the turn down; they now stay a compact count until opened.
- **Adding an installed agent from a new conversation starts that conversation on it.** The typed prompt stays as it was.
- **A shared tab marks its agent without crowding the titles.** The badge took the room page titles needed; a small mark now sits on the tab, with the agent's name on hover.
- **A page comment opens as a proper card.** Commenting on a page in the browser opened a bare field whose button wrapped onto its own line, with nothing to say what the comment was about and no visible way back out. The card now names the mark's number and what it is about, grows with the comment, and ends in a footer with the key for a new line, **Cancel** and **Add comment**. The card, its buttons and the marks are drawn in the app's own theme and accent, light or dark.
- **A race whose attempts agree on a commit finishes.** When both attempts left the same commit, the judge's pick could not be matched and the Team stayed Working with nothing under **Needs you**. Each attempt is now told apart by its own checkout, and reviews that truly disagree stop the run under **Needs you**.
- **A merge decision names one destination.** It named one branch while the attempts loaded and another after; it now names the destination once it is known, and its choices hold still while loading.
- **A wrapped Team keeps its record.** Wrap changed a finished step's time and saved its seats without names or models; both now stay as they were measured.
- **Side by side says each attempt must commit.** A run stopped three turns in on uncommitted work and blamed write permissions; New Team says it before you start, the stop says it plainly, and **Run again** starts from the first step.
- **Race lanes lead with their attempt.** Tasks cards and **Work in** rows began with the whole repeated task; they begin with **Attempt A** or **B**, and the task is cut to two lines.
- **A new Team opens as soon as it exists.** The dialog no longer waits behind two “Starting” lines for the first round.
- **Teams without a folder offer Choose folder.** New Team was greyed out with no way forward.
- **The attempt chooser works from the keyboard.** Closing a diff returns to **Show diff**, the focus follows the attempt you pick, and **Show diff** stays in reach.
- **A pending decision stays in reach.** With Changes filling the window at a larger text size, a permission card disappeared until you toggled the split.
- **Browser presets keep your place.** Switching between Mobile and Desktop jumped back to the top of the page.
- **Closing the last tool tab gives the conversation its width back.** It left an empty column reading “No open tabs”.
- **The two send buttons during a turn are named.** **Add to this turn** and **Queue for after this turn** say which they are on hover and focus.
- **Developer access says what it runs.** The card said only “Call Runtime.evaluate”; it says “Run JavaScript in the page” and shows the code.
- **Settings › General holds still.** Its row buttons share one look, and the rows that arrive a moment later no longer push the page down. Changing Text size keeps Settings' navigation open.
- **Push says when there is nowhere to push.** In a repository with no remote it is disabled with the reason, instead of failing after a click.
- **Money shows cents everywhere.** Activity rounded a day's cost to whole dollars.

- **See when a running conversation has gone quiet.** Its sidebar row shows a clock, and the conversation says how long it has had no activity. Quiet updates across windows, including Team seats and sidebar search. Choose **Stop** or **Keep waiting** beside the live step.
- **Start a conversation from an issue or pull request.** Open the picker from the command palette or the composer’s **+** menu. Search the verified checkout’s open items by title or number, even before the project’s first push. Confirming a number waits for its match and attaches the row’s title and reference when found. The palette opens the draft directly, keeps your words, and fills an empty draft with an editable message that opens with the item’s title, so the conversation is named after it. The conversation starts when you press Send.
- **See diagrams in finished replies and Markdown previews.** Switch to **Code** to read the source, copy it from either view, or select the drawing to open it larger. Find in conversation goes to the matching source line. A long fence stays in **Code** while you are reading it, and diagrams with author colors use a light surface in both themes.
- **Keep your simulators separate.** Automatic device selection and screen comparisons use only simulators HarnessDesk created. You can still name another device explicitly. Remove unused HarnessDesk devices in Settings › Simulator.
- **Test on more phone sizes.** A conversation can reserve its own simulator, compare the same app across screen sizes, build a scheme and inspect app logs and crashes. Android tools can swipe, drag, long press, pinch on supported devices, rotate, open links, stop apps and change appearance or text size.

- **Keep pictures from a play test.** Agents can save browser and phone screenshots with the conversation and make labelled comparison sheets. For a pair of matching sizes, they can outline what changed.

- **Compare play reports in Findings.** See the tested commit, steps, pictures and console errors together. Split reports that were grouped by mistake, mark a verdict and add a real issue to the board. Declare planted faults to compare testers. Individual briefs also return findings.

- **Run a brief from the command line.** Give one agent a file with `harnessdesk run start --brief FILE`. Wait for its answer, save the result as JSON, or continue the conversation later. The desk can run it with the window closed. Older builds cannot open the updated local session index.

- **Test this commit** starts a read-only conversation in a separate checkout. Choose a hash, branch or tag, or leave it at HEAD. The title and handoff keep the tested commit while you continue editing. Older builds cannot open the updated local session index.

- **Agents can run named development servers.** An agent can reuse a server in the same checkout, wait for its address and read recent errors. You can open the address or stop the server from the conversation.
  If the sandbox blocks listening on a port, you can allow servers to run outside it for that conversation, including in **Test this commit** and read-only briefs.

- **Agents can try a moving page.** They can hold keys together, press, drag or pinch by touch, and take timed pictures during a sequence of browser actions.

- **Agent page sizes fit the Browser pane.** Screenshots and clicks use the full page size, and you can see the custom size or choose a preset in Device sizes.

- **A first message that is only a picture stays in view.** While the session started, the pane showed a spinner and no sign of what you had sent. Pictures and files now show with the message.
- **Two new conversations that begin with the same words both start.** Sent at the same moment, they could reach for one branch name and one of them failed. Each now takes its own.
- **“No, and tell the agent what to do differently” asks what.** Choosing it ended the turn with nothing told; it now opens a field first, and your words follow the refusal.
- **A permission dialog's answers line up.** The answers sat in rows of different shapes, some with an edge and some as bare centred words. Every answer in the dialog but the primary one now has the same outlined button, and Reject is no longer red: it is the safe choice. The card over the composer keeps its quieter answers.
- **A browser step you turned down says declined.** It read “failed” in the conversation, as if something had broken. The steps beside it are still counted, and a page you refused is no longer named as opened.
- **A new chat says its model sooner.** The model button read “Model” until the agent had answered for the folder, which can take seconds. In a project you have used before, it now names the model the agent last started there, or your own pick.
- **A Flow's next step reads straight across.** A step with a way back drew even its way forward as a loop under the cards; the forward route is now one straight line, and only the way back goes round. On a Team's Work page, Wrap, Full record and the activity below also end on the same edge as the Flow above them.
- **Review can show a walkthrough of your change.** Ask in the original conversation for an ordered explanation, jump to the relevant diff lines, and see which parts the walkthrough left out.
- **Open a desk on another machine.** Add a Linux or Mac host in Settings › Machines to run conversations, open files, and use the terminal and Git there. Closing the window leaves its work running.
- **Your phone can tell you when a Team's Run finishes.** The alert says whether the Team is ready to wrap, has work left, or still has known work running. Control it in Settings › Notifications › **Goals ready to wrap**.
- **Closing New Team keeps what you typed.** Closing the dialog without starting threw the task away; it is there when you open it again, and cancelling a race gives the composer its draft back.
- **New Team says what would start, and what would not.** The choices a step passed over were drawn as a card inside a card; they now sit under their step, marked **Not used**.
- **Saving a Flow changes only the lines you changed.** Changing one seat re-quoted names, reordered the file and dropped its comments. The order, quoting and comments you wrote now stay.
- **A built-in Flow says it makes your own copy.** It opens from **Edit a copy**, and **Save a copy** asks for the copy's name first.
- **A Flow's route words can be read.** A long condition was cut mid-word, and a word could land on another route's line. Words now wrap and keep clear of steps and lines.
- **Attempts are named by their model.** The chooser opens on the attempt you picked and shows its answer whole, and a finished race's worktrees carry those names in **Work in**.
- **Jump to latest no longer covers the reply.** It has its own row above the composer.
- **A narrow composer stays inside its box.** The folder gives way before anything else is cut, and the model keeps its name where there is room.
- **Worktree and folder paths keep their last folder.** Settings › Workspaces cut each path at its end, so worktrees read the same; a long path now gives way in the middle.
- **A conversation whose seat has no recorded folder opens again.** Its composer failed to draw.
- **An agent using the browser leaves your side pane alone.** Its browser pulled the pane away from Changes or History; it now works in its own tab and what you opened stays.
- **A local address and a page comment can be read and used.** A bracketed local address in a reply opens in the browser, and a page comment shows every line you typed.
- **Attach a screenshot or workspace file to an answer.** Use **Attach** on a card that accepts a typed answer, or paste or drop an image onto it. The files follow your answer in one message. When the running turn cannot take that message, it goes through the queue. If queueing fails, you can restore it from the conversation’s composer.
- **Deny an approval and say why.** A command, file change or permission request with Deny offers **Deny with a reason…**. The field opens below the request and above the buttons. Enter denies and sends your reason as your next message. An empty field is plain Deny, and Escape cancels.
- **One key to the next conversation that needs you.** **⇧⌘U**, or **Next conversation that needs you** in the command palette, opens the next conversation waiting on an approval or a question, then the unread ones, in the sidebar's order, starting after the one you are in. Press it again for the one after. With nothing waiting it says "Nothing needs you right now."
- **A table in a reply can be copied as cells.** Its Copy table button sits above the right edge and remains visible when the table scrolls. It pastes as rows and columns in a spreadsheet or as a table in a rich editor.
- **An empty replay no longer overwrites previous messages.** When a conversation reopens without replaying its history, new messages appear after the transcript the desk already holds.
- **Workspace file picks stay available during typing.** If you refine an `@` search while the list is open, Enter still chooses from the visible results while the search refreshes.
- **A message can be sent later.** The clock button beside Send times what you typed: in an hour, tomorrow at 9:00, or at a date and time up to a week ahead. It waits in the queue above the message box with its time (**Sends at 2:00 AM**), where it can be edited, removed or sent now, and goes at that time, or when the running turn ends. Messages without a time are not held up behind it. It is sent only while HarnessDesk is running, within a minute of waking if the computer slept through the time, and a waiting message keeps no agent running.
- **Select words in a reply and quote them into your next message.** Selecting text in an answer, or in one of your own messages, offers **Quote in message ⌘L**; it adds the words to that conversation's draft as a quote, after what you already wrote, with the cursor at the end. Nothing is sent.
- **A conversation can be marked as unread.** Its row menu offers Mark as unread once it has finished a turn; the blue New mark stays, across restarts and on the phone, until you open it again. The Inbox is not affected.
- **Move between your own messages in a long conversation.** Once you have sent six messages, **Your messages** in the conversation's tool area lists them in order, by first line and time; choosing one scrolls to it and highlights it. **⇧⌘↑** and **⇧⌘↓** step to the message you sent before or after the one at the top, except while you are typing in a field.
- **Control-Tab goes back to the conversation you were just in.** Hold Control and press Tab again to walk further back through the ones you used recently; Control-Shift-Tab walks the other way, and letting go of Control stays on the one you reached.
- **Conversations can be limited to the folders they may change.** The details panel shows whether each limit is held or only asked.
- **A conversation held to limits asks you, and no saved rule answers for it.** Its commands, file changes and permission requests come to you and no saved rule approves them; a conversation set to Allow without asking is turned back to Ask me when limits are set, and a change to a file outside its folders is refused, with the reason said in the conversation.
- **A fork or a review of a limited conversation keeps its limits, and switching it to another agent is refused.** The copy starts under the same limits, which you can clear in Access, and a review of it no longer starts with none. Switching a conversation that has limits to another agent says "Switching keeps no access limits yet. Clear the limits in Access, or start a new conversation." and changes nothing.
- **A conversation limited to some folders starts Claude Code without its project's hooks, settings and servers.** The hooks a project's settings name, its own settings files and the servers it names do not run in such a conversation, as in a read-only one; your own settings stay, and the project's own memory file is not read there.
- **A conversation limited to some folders asks before it uses the browser, the computer, a device or the project's tests.** Each change those tools make waits for you (Allow it once, or Refuse), is asked every time and is never kept as a rule. A call outside the folders is refused as before, and what the tools only read does not ask.
- **A helper of a conversation with no limits is no longer held up because another conversation is limited.** Whenever any conversation of the same agent had limits, its helpers waited ten seconds for desk tools, were refused, lost the ability to ask another agent, and had their approvals put to you.
- **A limited conversation's change to a file is judged by where the file really is.** A file reached through a link that leads out of the folders is declined as one outside them is, and one in a folder reached by a different spelling of the same place is no longer declined for it.
- **A conversation closed because its agent cannot be held to its limits says so in the conversation.** When the agent is on a setting that lets it act without asking and will not go back to asking, or cannot be told to, the conversation is closed. Where nothing was waiting on that, a restore for one, it used to stop without a word; it now says so once, with the way out: clear the limits in Access.
- **A conversation with no folder can have its limits cleared.** A conversation this desk did not open in a folder, such as a copy that was carried limits, could not have them lifted in Access. It can now, and the line for one with no folder to limit it to says how to have one. The refusal of a tool that runs in a folder the conversation was not given, or in none, now says how to allow it.
- **Switching a conversation to another account of its agent no longer carries a choice that lets the agent act without asking.** Allow without asking, bypassing permissions, an approval policy of never, full access, an automatic reviewer and Claude's Auto are set back, and the conversation starts on an ordinary setting of the new account instead, its recommended one when that is ordinary. If the account offers none, the switch is refused and the original conversation stays as it was. A switch to another agent that opens on Auto is refused the same way.
- **The Lead starts conversations on an ordinary permission setting.** A saved Auto, or an automatic reviewer, is no longer carried into a conversation the Lead starts in a project, as bypassing permissions already was; your own new conversations keep what you saved. The Permissions chip shows Claude's Auto as a warning. On an account that opens on Bypass and recommends nothing else, a start the Lead makes now goes ahead on a setting that asks, where it used to open on Bypass or give up with "New-session choices changed while starting"; an agent that offers no ordinary setting is refused in words, and nothing is created. A conversation started from a phone is held to the same, and keeps what you pick on the phone.
- **There is no going back to an older HarnessDesk after this one.** Conversation limits add a version to the local session database, and an older build refuses to open it ("Session index is from a newer schema").
- **A Flow whose writer loops back to itself counts its rounds right.** A six-round self-loop read **Round 3 of 3** while rounds 4 to 6 still ran; it now counts each of its rounds.
- **Opening a Team whose Seats all name a model no longer wakes their agents.** The start form asked each agent what model it starts with even when the Seat already named one, which could leave an untitled conversation behind on an agent that cannot delete one. It now asks only for a Seat that names no model, once per agent and folder.
- **A seat that moves twice gets a notice for each move.** When a seat's replacement also reached a limit and moved on, the second move replaced the first notice under the first seat's name, or stayed hidden if that notice was closed. Each move now has its own notice, under the seat that moved.
- **Review again cannot cross a merge on the same card.** With the same review step open in two windows, **Review again** in one could set the card aside while the other was merging; it now waits for that decision to finish. Whether a review came after the approval is also read from the order reviews were recorded, so a clock change can no longer mark a reviewed head unreviewed.
- **An approval's shortcut numbers follow its buttons.** A card numbered its choices in the agent's own order and drew them in another, so a plan approval read **5 · 2 · 3 · 4 · 1** across its row. The numbers now run 1, 2, 3 from the left.
- **A plan to approve is titled as one.** Leaving plan mode asked **Grant additional access?** over **Approve Plan**. It now asks **Approve this plan?**
- **An approval's keys work while a side panel has the focus.** With focus last in Changes, a terminal or another side panel, the conversation's approval dialog ignored its number keys and Esc, even after a click inside it. Those keys now answer it, and a key pressed inside the dialog always does. A conversation docked beside it still keeps its own keys.
- **A declined command reads as declined.** A command you declined read **Ran curl … Declined**; it now reads **Declined curl …**, and its output says it was not run.
- **The merge-back notice notices a merge you finished yourself.** After **Review first** or **Resolve myself**, a merge concluded in Changes or aborted in a terminal left the notice offering its commit and conflict steps until the next turn. While it shows, it now reads the worktree again when the window comes back and every few seconds while the window is in front (#2557).
- **Abort merge aborts only the merge it showed.** If that merge was aborted elsewhere and the same commit merged into the same branch again, the stale button passed its check and threw away the resolution work in the newer attempt. Each stopped merge now carries an identity that changes between attempts, and a stale abort is refused (#2558).
- **A second Run setup click on another draft starts its own setup.** While a worktree was still being created for one draft, Run setup on another draft or project returned the first one's answer and did nothing (#2560).
- **A merge's concluding message keeps the right lines on Git before 2.45.** A repository that sets both `core.commentChar` and `core.commentString` had its message stripped by the string, which those Git versions ignore; the character git wrote with is now used there (#2592).
- **Picking an agent in a new chat's composer is for that chat.** It used to change the agent every new session runs as, without saying so. The default now moves only from the account menu or Settings › New conversations, and the next new session starts on it again.
- **The slash menu lists each command once, best match first.** A command the app and the agent both offer, such as `/autocompact`, is listed once, as the app's. Typing `/comp` puts `/compact` first, then other names that start with it, then names that contain it; a description is searched only when no name matches. A command the agent lists as removed is not offered, and the menu opens at its top row.
- **A conversation started with a bare command is not named after it.** Starting with `/pence-check` alone titled the conversation **/pence-check**; it now takes its name from the next message that says something.
- **An agent that names no model shows no model.** A restarted agent that reported no model showed its own name, such as **Claude**, as its model in the Team view.
- **An agent's home is said to be moved only when it was.** Settings › Runtimes read **~/.claude (moved by CLAUDE_CONFIG_DIR)** when the variable was not set. It now shows the default home, with the variable on hover, and names the variable beside the moved path only when the agent's settings set it.
- **A command an agent asks to run shows the command and where it runs.** The **Run this command?** card from an ACP agent showed only the agent's one-line title. It now shows the command as the agent sent it, line breaks kept, with the folder it runs in beneath it. OpenCode's folder is the one it names for the command, not the conversation's, and a folder the desk cannot place is left out rather than guessed. Control and invisible characters in a command or folder are shown as escapes instead of being dropped, so a command cannot hide part of itself. A second request for the same command that leaves the details out keeps the ones the first request sent.
- **Agents can finish after you quit (macOS).** Turn on **Keep agents running after HarnessDesk quits** in Settings › General. Quitting while agents work then closes the window and leaves HarnessDesk in the menu bar until they finish, then it quits. Open it again to keep working, or choose **Quit Now** in the menu bar to stop them. A sleeping Mac runs nothing.
- **Whether alerts reach a phone with its app closed stays true on both sides.** After a phone was linked through your account, Settings › Mobile said it was not signed in for up to a minute; a phone paired on this network that then signed in kept being told to sign in; and a phone that signed out kept reading that alerts reach it. The computer now checks the account at once for a phone it does not know is linked, a phone says whether it is signed in when it asks, and the computer tells every paired phone to ask again whenever its answer changes, so the phone and Settings › Mobile change together without reopening a page. A phone signed in to an account that does not link it to this computer is told to show a new code and scan it. A phone app that says nothing of itself keeps the cautious wording it has today.
- **A phone's row says when it was last seen in short form.** Settings › Mobile read **Last seen 12/11/2026, 3:15:54 PM**; it now reads **Last seen 3:15 PM**, **Yesterday 9:04 AM** or a date, as elsewhere in the app.
- **An account with no name is shown by its address once.** The account menu named such an account by its address and then repeated the address under it.
- **Dex's conversation on a paired phone can show when things happened.** The desk now dates what it keeps of Dex's thread (each message, card and request, a stop and a failed request) and sends those times to the phone, so the phone can date messages, split them by day and say when a request began waiting. A stop kept after the conversation moved on, such as after a restart, now reads **This goal was stopped.** with the stop's time instead of a bare **Stopped.** Nothing is dated that the desk did not record: lines from before this version show no time.
- **The computer checks a notification's answer itself.** An Allow once or Deny given on a phone's notification is taken only for the request that notification was about, and an allow only while that request still reads as plain (reading files or the repository, or running the project's own checks such as `pnpm test`); a request with a warning, an answer after the computer restarted, or anything that changed since opens HarnessDesk instead.
- **A plain request can be allowed from the phone's notification.** A notification about an agent's request only opened the app. The desk now tells the phone which request it is about and whether it is a plain one, so the notification for a request the phone would show without a warning offers **Allow once** and **Deny**; anything that deserves a closer look still opens its card. This needs the phone app that reads it.
- **A phone can open Calculator, TextEdit and the other system apps, and sees their icons.** The phone's **Open an app** list read only the Applications folders, so the apps macOS itself ships (Calculator, TextEdit, Preview, the Utilities) were missing and could not be found. They are listed now. The desk also sends an app's icon when the phone asks for it, so the list no longer has to draw letter tiles.
- **Opening an app from the phone no longer starts on a file browser.** An app with no document open, such as TextEdit, shows only its Open panel, and the phone was shown that panel with the names of your folders in it. The desk never puts a file panel in front of a phone itself: opening an app makes a new empty document, or the phone says a file choice is waiting on the computer, and an Open or Save panel standing alone is not listed as a window. A panel you open yourself from the phone during a session (⌘O, say) is still shown, so you can choose the file.
- **A phone says a conversation is running from the moment its message is sent.** The phone could read **Nothing running** and **Untitled** for a conversation this window was already working on, until the agent reported that its turn had started and repeated the first message. The desk now counts a message handed to the agent as running, and names a new conversation by its first words at once, here and on the phone.
- **A phone no longer reads "Worked for 8s" while the agent is still working.** The time on a running turn counted only its finished steps and jumped when the turn ended. It is now the turn's time so far, and the desk tells the phone the turn is still going.
- **Dex's conversation keeps a stop and a failed request.** **Stopped** and a failed request's line were drawn only while they were the latest thing, so both vanished with your next message or Resume. Each is now kept in the conversation where it happened, here and on the phone.
- **An answered note stays where its card was.** Keeping a note Dex proposed removed the card and added **Kept** under whatever had been said since, and declining one left nothing. The line now sits where the card sat, and **Not kept** is recorded the same way.
- **Dex's model is named in plain words.** Settings › Lead and a paired phone now read **Claude Sonnet 5.5** where they showed the model's id.
- **An agent's allowance says which window it is ready on.** An agent could read **Ready** over a **Monthly credits** window at 0% left with no word why. The desk now tells the phone which window limits work, in a sentence, marks monthly credits as extra credit on top of the plan, says that an empty one stops nothing while the plan still has room, and marks a used-up window that does hold the agent. The Dashboard's own rows say **extra credit** too, with the same sentence on hover.
- **The pairing link is shown as text, and the device notice can be closed.** Settings › Mobile now shows the pairing link under **Or paste the link on the phone**, where one click selects it. **Copy link** also works when the window does not have the keyboard, and still says **Copied**. The **A device tried to connect** notice has a close button and stays closed until another device tries.
- **A phone is told whether notifications can reach it.** A phone paired on this network with no HarnessDesk account hears that something waits only while its app is open. The desk now tells the phone so, and what would let notifications through while the app is closed, so the phone no longer promises alerts that cannot arrive.
- **The warning mark on a phone's approval means something.** It was drawn on every request that could not be allowed with one tap, a plain `sleep 20` included. The desk now marks only what deserves a second look: deleting, the network, permissions, a place outside the project, a file that holds a secret, or a command it cannot read. What may be allowed with one tap is unchanged.
- **A notification can update the phone's app badge.** Each notification the desk sends now carries how many things are waiting on you, so the phone can show that number on its icon while the app is closed.
- **Plainer words on the phone.** An archived conversation whose worktree was kept now reads **The session’s separate copy of the project was kept. Check it in Archive on the computer before deleting it.** A Dex request whose cost is unknown says **What it cost is unknown, so its full estimate counts toward the spending limit.**
- **A phone shows which model a conversation is on.** A paired phone named a conversation's project and agent in its header but not its model. The desk now sends the model's name with the conversation, and the phone shows it beside them.
- **A phone sees that a question was answered on the computer.** When an agent's request waited on a paired phone and you answered it in this window, the card on the phone just went away. The phone's conversation now keeps the line **Answered on the computer** with what was asked.
- **A paired phone asks for a closer look less often.** An agent that asks first often sends plain reads, such as a search or a `git status`, alone, joined in one line, or inside a shell wrapper. The phone marked all of these for a closer look, with a warning and Face ID before **Allow once**. It now reads the command the card shows word by word: a line made only of reads and project checks it knows, with options it knows, has no warning, and offers the session choice where the agent does. Anything it cannot account for still gets the closer look, and some commands that used to pass now get it too.
- **A paired phone follows a working conversation.** The phone read an open conversation again only when a turn started or ended or an approval came, so a long command's output and the steps in between stood still on it while the window kept moving. The desk now tells the phone, at most once a second, that the conversation moved, and the phone reads it again: steps, output and the answer arrive as they happen. This needs the phone app that listens for it.
- **A paired phone keeps a conversation's name.** A conversation started here and never renamed is called by its first message. Once it had been idle for a while, the phone listed it as **Untitled** in Sessions, its menu and the archive, while this window still showed the name. The name is now kept with the conversation, so the phone, and this window after a restart, go on showing it. A conversation listed before this version gets its name back the first time it is opened or read.
- **Claude Code's usage is read again while no Claude chat is open.** Claude Code answers a usage question only from a running conversation, so with none open the desk kept showing the copy Claude Code last saved, for as long as nobody chatted with it (a week, on one desk). A reading that is an hour old, or whose window has reset, is now asked again on its own, starting the agent quietly if it rests, at most once every 15 minutes, and never for an agent that needs signing in; **Refresh** always asks. When the new read fails or cannot reach the agent, the card says **Couldn't read usage:** and why, beside the old figures.
- **A usage reading from a past window is no longer shown as what is left.** A reading taken before its window reset (a weekly read a week ago, say) kept showing its old share as **97% left** and **Ready**, on the Dashboard, the agent pages and the phone. Once a window has reset since the reading, no surface shows its percentage: that row says **Reset since it was read**, and the windows still inside their cycle keep their figures and decide the standing. When none is, the card says **Not current** and **Not read since Dec 2 — the window has reset since**, and the phone says the same. An old reading still inside its window keeps its figure with when it was read.
- **A tap from the phone now works in every app.** Using one of this computer's app windows from a paired phone showed the picture, but a tap, a drag or a scroll did nothing in most apps. The phone's pointer is now the computer's real one while the phone holds the session: it moves to where you touch and clicks there, and it shows in the picture. A tap where another app's window or a system alert is in front is refused, and the phone says **Something else is in front of that on the computer.** instead of doing nothing. Moving the mouse at the computer takes the pointer back: the phone waits and says **Someone is using the computer.** until the mouse is still. Typing still goes only to the app you opened.
- **A second copy of an app no longer shows in the phone's picture.** With two copies of one app running, such as two browser profiles, the phone showing a window of one could also show the other's windows over it. Only the windows of the copy you opened are shown.
- **The phone's picture keeps pace on the local network.** It now runs at up to 60 frames a second once the phone is known to be on the local network, and 30 through the account relay.
- **Dex says why a request failed, and a request that was never sent costs nothing.** A failed request used to read **The request was interrupted** whatever went wrong, and could be counted against the goal's limit though nothing was sent. Each cause now has its own sentence and what to do: no model key, a saved key this computer can't read, a key or a request the model service refused, a conversation too long, a model service error, a rate limit, no connection, or no answer in time. A keychain that did not release the key after sleep says to unlock the computer and try again, and works again without a restart. When the key is the cause the notice offers **Open Lead settings** in place of **Resume**, and Settings › Lead shows **Can't be read on this computer** on a key another build saved. A rate limit says how long the model service asked to wait, and while Dex waits to retry its live line says so. A try that was never sent, or that the model service refused before running it, is settled at nothing, so trying again no longer uses up the goal's limit. A try that ended in a model service error or no answer is still counted, because it may have run, and now says so; **Cost unknown** shows only when the cost really is unknown. The desk log names each failed request's stage and reason.
- **A phone is told when Mobile was turned off.** Turning **Enable Mobile** off now tells a connected phone on the same network why it was dropped, so the phone can say Mobile was turned off on the computer instead of that the computer is asleep.
- **A folder holding several repositories opens as one project.** Changes shows each repository, Commit all commits each repository in turn with one message, and a conversation there can work across all of them.
- **A phone shows answered requests where they happened.** A conversation the phone opened after its requests were answered listed every answered request after the whole conversation, out of order. Each one now follows the turn it was asked in, in the order it was asked, and a request still waiting stays at the end.
- **A short window keeps the chat list above the sidebar card.** At 125% text size on a 1280×800 window the card at the foot of the sidebar, such as **Skills and servers to share**, took so much height that two chats were left in view. In a short window the card now shows its title and its button, and its sentence moves to the title's hover.
- **A floating details rail no longer covers a Run's Flow.** Below 1100px, or at a larger text size, the Run and Seats cards float over the page, and the Flow drawing was fitted to the whole width, so its steps sat underneath them. The drawing now stops where the rail begins.
- **Fast mode says what it costs.** Its hover in the model menu said only that answers come faster, so **Fast mode Off** could read as the cheaper or the dearer choice. It now says the same model answers faster at a higher price per token, and that Off is the usual speed and price.
- **A new chat's agent menu uses the same words as a conversation's.** A new chat listed its agents under **Start with**, while a conversation's menu called the same thing **Switch agent**. Both now say **Switch agent**, and each agent's hover says it starts this chat with that agent. On the welcome and under a new chat, the hover on **Add** beside an agent found on this Mac now says it adds that agent to HarnessDesk and that it is already installed.
- **Background tasks no longer counts a quick search as failed.** Every command one agent ran was listed as a background task, so a search that found nothing showed **Background tasks — 1 failed** after a one-sentence question. Only work still running when its turn ends is listed now, and hovering the **failed** count names the task and its exit code.
- **The model menu no longer changes under the pointer.** Opened while a new chat's agent was still reading its models, the menu listed the models it already knew, then swapped to the agent's own short list while it was open, so a click could land on a different model. A menu opened while waiting now keeps its rows until it closes, lists each model once instead of naming one twice, and folds the longer list under **More models** as the finished menu does.
- **A diff shows a dash that is not a hyphen.** An em dash, en dash, minus sign or non-breaking space looks like a hyphen or a space in the diff's monospace font, so a change between them seemed not to happen. Such a character is now outlined in the diff, and its hover names it, for example **Em dash (U+2014), not a hyphen**.
- **Switching agent is easier to find.** In a conversation the agent menu groups its choices under **Switch agent**: **Start fresh with**, **Switch this chat to** and **Bring this chat’s work to**. The agent chip under a running conversation keeps the agent's name at the widths where it used to shrink to an icon; the permission and mode chips fold first.
- **Conversations with the same name are told apart.** When two conversations in one project end up with the same title, the later one shows **(2)** after it in the sidebar, the next **(3)**, and so on.
- **The phone pairing code counts down.** Settings › Mobile now says **Expires in 4:32** and counts down every second, instead of a clock time. When the ten minutes are up it says **Expired. Choose New code.** The phone uses the same words.
- **Dashboard charts say whose use they count.** The usage chart on Overview and Spend now says under its figure that it counts **all agent use on this Mac**, not only this app's. While the first read runs, the line under **Counting…** gives only the progress, such as **460 of 7,473 files read**, instead of repeating **Still counting**.
- **New Team reads more easily.** The **Example path** choice no longer runs every condition into one cut-off line: it names the route of steps, with the whole route and its conditions on hover. **Referee** and any other step a person takes now say on hover that you take it, not an agent, and what you choose there. The question about a different kind of reviewer is three sentences instead of four and no longer says a model "can't be read here".
- **A diff note can be sent from where it is written.** On picked diff lines, **Quote in message** and **Add note…** looked alike; each now has its own icon, and their hovers say that Quote puts the lines in your next message and that a note is pinned to the lines for the agent. The note editor now has **Send note to agent** as its main button, beside **Add note** for keeping it with others, so sending no longer depends on finding the list above the diff.
- **The permission menu says whom it applies to.** The permission chip never said whether a level moved this chat or every chat. Its menu now opens on one line saying so, such as **This chat. New chats in this project start at the same level when it is a careful one.**
- **A stopped turn's line and its change card agree.** Stopping a turn while an edit waited for approval showed **Stopped, nothing was written** above a **1 file changed** card for the edit that never landed, and the phone listed it as **Edited**. A write cut off by Stop is no longer counted as a change, on the desk or the phone, and the phone's step says **Stopped before editing** the file. An edit that landed before the stop still counts, and the phone no longer says nothing was written when one did.
- **A careful permission level you pick in a chat is where the project's next one starts.** Choosing Manual in a running conversation used to apply to that conversation only, so the next new chat with the same agent was back on the default. The project's next chat with that agent now starts on it, and its permission menu says it came from your last chat. Only a level no wider than the agent's own default carries; a wider one, such as Auto or Never ask, stays in the chat you chose it for.
- **The New Team question says what it decides.** Asking whether one agent's model is made by a different company than another's read as jargon. It now asks whether the agent that reviews should be a different kind from the agent that writes, naming the steps as the cards do, since a second opinion catches more; the answers read **Yes, a different kind** and **No, the same kind**, and **Completion and dry run** says what it holds on hover.
- **Remove from HarnessDesk says what it does.** In a conversation's menu, Remove now says under its name that it leaves the sidebar and that the agent keeps its own copy, so it is no longer confused with Archive or Delete everywhere.
- **A new chat names its permission level in an ordinary window.** On a 1280px window with the side panel open, a new chat's permission chip showed only its shield, though the row had room. It now reads **Permissions Auto**, or the level alone when that is long, such as **Workspace write**; the collaboration mode shows its mark first, and the agent keeps its name.
- **A notice no longer covers an open dialog's footer.** A notice raised just before the command palette opened, such as **Archived**, sat over the palette's bottom row and cut its key hints short. While a dialog or the palette is open, notices now stand above its footer, and drop back when it closes.
- **New Team no longer jumps as it fills in.** After choosing a Flow, the dialog grew when its question, cost line and agents arrived, and since it is centred its top edge moved up under the pointer. It now takes the window's full height from the moment a Flow is chosen, so its top stays put.
- **The permission chip says Permissions.** The shield chip read only its value, such as **Auto**, so a person looking for the permission setting tried the chips beside it first. While the composer has room it now reads **Permissions Auto**, with the first word quieter; when the row is tight it goes back to the value alone, after **More** has folded to its mark.
- **Add says what it commits you to.** Adding an installed agent from a new chat's agent menu, the welcome strip or a conversation's new-chat choices said only **Nothing on this Mac is installed or changed**. It now says that Add puts the agent among your agents here, using its own sign-in, and that nothing is installed.
- **Committed worktree work no longer asks to be merged.** When an agent committed in a worktree and its turn ended, a card over the composer asked **Merge 1 commit into main?** though nobody had asked to merge. It now says **1 commit is not in main yet.** on one line with a **Merge into main** button and a × to put it away; nothing merges until you press the button.
- **A new chat's agent chip gives the agent's whole name on hover.** The chip shows the agent's name in a fixed place, so a long one is cut short, and its hover said only **Which runtime starts this conversation**. The hover now begins with the agent's name.
- **The model's name stays put when a new conversation starts.** In a narrow composer the model picker filled the place it keeps for longer names with its name at the left, and that place is narrower in a new conversation than once it starts, so the model's name jumped sideways under the pointer the moment you sent. The picker is now only as wide as its name and sits at the end of that place, beside Send.
- **Each phone's apps switch says which phone it lets in.** Settings › Mobile had **Use this computer's apps from a phone** for the computer and, below it, a switch per phone that also read as **Use apps**, so the two were easy to mix up. Each phone's switch now reads **Let** *the phone’s name* **use apps**.
- **Settings › Mobile has one way to turn Mobile on.** With Mobile off, the page offered both the **Enable Mobile** switch and a **Turn on Mobile and show code** button, which did the same thing. The button is gone: turning on **Enable Mobile** with no phone paired yet now shows the pairing code at once, and with a phone already paired it just brings that phone back.
- **Local says it means the project folder itself.** The composer's **Local** chip and the **Local** row of its **Work in** menu did not say that Local works in the project folder rather than a copy of it. Their hover now ends with **works in the project folder itself (no copy)**, and the **Main checkout** row says the same of the main folder.
- **The New worktree dialog's button says what it does.** Its button read **Open new session**, but pressing it only chooses a new worktree for the message being written; nothing opens until that message is sent. It now reads **Use a new worktree**, and its hover says the worktree is made when you send.
- **A first message always says where its conversation went.** Sending from New session while the window was still moving to the conversation's new worktree, and opening another page in that moment, left the draft on screen with nothing to say the message had started. It now shows the same **“…” started** notice with **Open** that a New session pressed during the start already showed.
- **The phone keeps showing a permission control once it is as careful as it goes.** After a phone set approvals to ask for everything, the control dropped out of the session's thread, because there was nothing left to move to, so the phone could no longer show that the session asks first. A control at its most careful value, or held still while another control answers for you, is now listed with its current value as its only choice. What a phone may change is unchanged.
- **Where a conversation runs is said in words.** With **Local** chosen, the composer's place chip showed the folder's name under a laptop, right beside the folder chip saying the same name, so it never said Local; it now reads **Local**. Once a conversation runs in a worktree, the side panel's **Workspace** shows a **worktree** chip beside the folder's name, whose hover says the project folder is left as it is; before, the worktree's name read like any other folder.
- **Every Dashboard standing chip says what it means on hover.** **Not reporting** and **Unavailable** on an Overview account card had no hover, unlike **Ready**, **Short** or **Not current** beside them; they now say what happened and, for Unavailable, to sign in from Agents. **Short** adds what to do: slow down, or move work to another account, until the limit resets. The Browser's empty page now speaks of the tab marked with the agent's name, matching the chip on that tab.
- **The Act and Plan menu explains only Act and Plan.** In a Claude Code conversation the note about what **Manual** asks for showed under **Act** and **Plan** as well as under the permission levels, so a person looking for Manual opened the wrong chip. The note now shows only in the Permissions menu, Act and Plan each say what they do on hover, and the mode chip's name and hover start with **Collaboration mode:**, as the permission chip's start with **Permissions:**.
- **Rename starts with the conversation's name.** Renaming a conversation named by its first message, from the sidebar or the conversation's title menu, opened an empty box, so a small fix meant retyping the whole name. The box now holds the name the row shows, selected, so typing replaces it and the arrow keys edit it; confirming it unchanged renames nothing.
- **Enter sends after you pick where a new conversation runs.** Choosing **Local**, the main checkout or an existing worktree from the composer's **Work in** menu left the keyboard on the menu's own chip, so pressing Enter reopened the menu instead of sending the message. Picking a place now hands the keyboard back to the message box; Escape still leaves it on the chip.
- **A phone's Use apps switch works even while the computer's switch is off.** Settings › Mobile held each phone's **Use apps** switch until **Use this computer's apps from a phone** was on, so a person reaching for the phone's own switch found it dead. Turning a phone's switch on now turns the computer's on too, in that one act, and the note above the phones says so. The computer's switch still never turns a phone on by itself.
- **Archiving a conversation says where it went.** Archive took the row off the sidebar with a toast that said only **Archived "…"** and **Undo**, so once it was gone there was no telling where the conversation was. The toast now adds **It is in Settings › Archive**, and that link opens the page where it can be read and restored.
- **A sidebar row says what its dot means when you point at it.** The orange and blue dots beside a conversation explained themselves only on their own hover, but pointing at the row swaps the dot for the row's **⋯** button, so the explanation could never be read. The row's own hover now ends with it, for example **Needs you: waiting for your approval or answer. Open it to reply.** or **New: finished since you last opened it.**
- **New Team lists who does each step, and asks its question by name.** The agent taking each step could only be changed from the cards of the plan's drawing, below the question and the cost line, so it was not found; and the question read **Does Claude run a model from a different company than the agent on the fixer step?**, which left you to work out who was on the fixer step. **Who does what** now lists each step as a row with its agent's picker, above the drawing, and the question names both agents: **Is Claude's model made by a different company than Codex's?** What the answer decides is unchanged.
- **Changes shows an agent's edit as soon as it lands.** Asking the agent to revise a line it had already changed (a long dash to a hyphen in a README title) left the file listed and counted as before, and nothing read the tree again until the turn ended or you did something else, so the Changes panel and the full review could go on showing the previous lines while the agent worked. Each edit the agent finishes now re-reads the diff on its own, mid-turn as well as at the end.
- **The permission chip says it is the permission setting, and each level says what it allows.** A chip reading only **Auto** did not say what it set. Its name and hover now start with **Permissions:**, and every level in its menu has one line under it saying what the agent may then do without asking. For example, **Accept edits**: edits files and runs file commands such as `mkdir`, `mv` or `rm` in the project without asking, and asks before other commands. Claude Code's levels use clearer lines than its own.
- **The model menu offers the models it already knows while a folder's list loads.** A new conversation's model menu said **Reading the models … offers…** for several seconds, because reading a folder's list opens a conversation on the agent first. The models the desk already knows are now listed under that line, and a pick applies as soon as the list arrives. A pick belongs to its folder: another folder's menu starts with nothing picked. No model is marked as the default until the folder's own answer comes back.
- **New Team's independence question offers No as well as Yes.** The question whether the reviewer step runs a model from a different company had one button, **Yes, a different company**, so it read as the only way on. **No, the same company** now sits beside it, drawn the same; it starts nothing and moves to that step's agent so you can choose another.
- **Settings › Mobile says why the apps switch went off.** Removing the last phone, at the desk or with Disconnect on the phone, turns **Use this computer's apps from a phone** off so it is never left on with nothing to use it, but afterwards the switch just read Off. Its line now says **Turned off when the last phone was removed**, until you set it again or pair a phone.
- **The phone can change a running session's permissions.** A session's permission level could be chosen on the phone only when starting it; to make a running session ask before each edit, you had to go to the desk. A session on the phone now lists its permission controls (for example **Approvals: Ask for everything / Agent decides**) with their current values, and a phone allowed to Run can make them more careful: from **Workspace write** to **Read only**, or from **Agent decides** to **Ask for everything**, but never the other way. The phone lists only the current level and the more careful ones. Wider levels, a session that is planning, a level the agent has not ranked, and any change while a reviewer agent answers in your place (other than handing approvals back to you) are left to the desk. A Team's sessions and a conversation the Lead is managing stay as they are.
- **A stopped turn on the phone says it stopped.** On the phone, a turn stopped before it had done anything countable read **Worked for 18s · Worked**. Its fold now reads **Stopped, nothing was written**, or what it did followed by **then stopped** (**Ran 1 command, then stopped**), matching the desktop's **Stopped after 18s**.
- **A diff shows that its lines take notes before you hover.** The **+** that adds a note on a line of a diff appeared only while the pointer was on that line, and the tip about clicking line numbers can be put away, so the way to give line feedback was hard to find. The first added line of the hunk in view now keeps its **+** button drawn; every other line shows its own on hover or keyboard focus, as before, and the drawn one steps back meanwhile so only one **+** shows at a time.
- **Sidebar rows stay put while you point at them.** A conversation that started or moved went to the top of its project and pushed every other row down, so a click aimed at one row could open the next. While the pointer rests over the list, rows a conversation elsewhere would move keep their places and a new one waits at the end; anything you do yourself — a click, a drag, a key, a pin, a new chat — and the pointer leaving or the window losing focus bring back the newest-first order at once, so a chat you start is never parked at the end.
- **The model chip no longer names one model and then another.** While a new chat's agent was still starting, the composer's model chip named the agent's default as last read elsewhere (**Sonnet 5.5**), then switched on its own to the default the agent reported for this folder (**Opus 5.5**). Until the agent answers, the chip now reads **Model**, or the model you last chose for that agent if there is one, so the first model name it shows is the one the chat starts on.
- **Settings › Mobile shows the pairing step while Mobile is off.** The phone's pairing steps say to press **Show code** in Settings › Mobile, but with Mobile off that page had only the **Enable Mobile** switch, so the step could not be found. **Add a phone** now shows with Mobile off too: **Turn on Mobile and show code** turns Mobile on, as the switch does, and shows the code in one press. Opening the page still turns nothing on.
- **New Team holds still while it checks the agents, and asks its question plainly.** The New Team dialog showed two short **…** rows while it checked which agents could take each step, then grew into the plan's drawing, so the dialog jumped. The drawing now shows at once, each step saying **Choosing an agent…**, and the checked form takes its place. The independence question read **They use different providers** beside Claude and Codex, which plainly do; it now asks what you decide, **Does Claude run a model from a different company than the agent on the fixer step?**, names each step as a step (it read **the agent doing fixer**), says why it is asked (an agent can run another company's model, and which one can't be read here), and the answer is **Yes, a different company**.
- **The permissions menu says Permissions.** In a Claude Code conversation, the shield chip (**Auto**, **Manual**…) opened a menu headed **Mode**, beside the **Act** / **Plan** chip whose own menu is about a mode too, so a person looking for permissions opened **Act** first. Once Plan and Act move to their own chip, what remains is the permission level, and its menu is now headed **Permissions**; hovering the chip already said **Permissions — Auto** with what Auto lets through.
- **Another agent installed on this Mac is one choice away from a conversation.** In a conversation's agent menu, an agent installed on this Mac but not added to HarnessDesk was offered only as **Add**, under a note that this chat keeps its agent, so going on with it meant working out Add, then a new chat. Such agents now sit inside **Start an empty chat with** and **Continue in a new chat with**, under **Installed on this Mac, not added yet**. Choosing one adds it (nothing on this Mac is installed or changed) and goes straight on: an empty chat opens with it, or the hand-off asks what to bring from this chat, as for any other agent.
- **A phone's Read, Run, Answer chip says what each word allows.** In Settings › Mobile › Phones, hovering a phone's chip now says what that phone can do: see sessions, Teams and the dashboard (Read); start, message, stop, rename and delete sessions (Run); approve or deny requests and answer the Lead's questions (Answer); and use this computer's apps where allowed.
- **Spend today says what it counts.** A few dollars of spend after a minute's task looked wrong. The figure was right: it is everything each agent ran on this Mac today, in HarnessDesk or not, mostly priced at public API rates. The agent menus' **$… today** now says so on hover, and the phone's dashboard receives the same sentence to show beside its **Spend** figure.
- **A new chat's agent chip names the agent.** In a new session at an ordinary window width, the agent chip in the composer showed only its icon while room sat unused beside the model's name. The model now gives up the spare place it keeps for longer names before the agent's name folds, so the chip reads the agent's name until the toolbar is really short of room.
- **A new chat starts on the model you last chose for that agent.** A model picked in the composer before sending was kept for the agent's next chat, but one changed during a conversation was not, so the next new chat with that agent went back to the agent's own default (for example from **Haiku 5.5** back to **Opus 5.5**). Either way of picking a model now counts, and the model chip shows it before you send.
- **A new conversation shows your first message the moment you send it.** After pressing Enter in a new session, the pane could go back to the empty **What should we build?** welcome for several seconds while the agent took its first message, so the message looked lost. The pane now shows the message as sent, with **Starting the session…** under it, from the moment you press Enter until the agent's reply begins.
- **A file read no longer shows an [unreadable content] box.** In a Claude Code conversation, a **Read** of an ordinary text file could show a grey **[unreadable content]** box above the file's lines, which looked like the file was damaged. Claude Code hands back a text file's contents as plain text, which was being shaped as if it were a picture or a document; the file's lines now show on their own.
- **The agent menu says what happens to this chat.** In a conversation's agent menu, **New empty chat with** and **Hand off to a new chat with** read as two ways to do one thing, and **Add** under **Installed on this Mac, not added yet** did not say what it changes. They now read **Start an empty chat with** (nothing from this chat goes with it) and **Continue in a new chat with** (this chat's history comes along; this chat stays). One line over the Add rows says Add lets HarnessDesk start chats with the agent, that nothing on this Mac is installed or changed, and that this chat keeps its agent.
- **Archive's Undo stays long enough to use.** Archiving a conversation from the sidebar showed **Archived "…"** with **Undo** for four seconds, which was gone before you looked up from the row, so Archive seemed to do nothing. A toast that offers something (**Undo**, **Open**, **View changes**) now stays ten seconds, with a × to close it sooner.
- **One model has one name in the composer.** A Claude Code conversation's model picker read **Sonnet 5.5** while the agent started and **Default (recommended)** once its menu opened, for the same model. Claude Code lists its default as a row of its own beside the model it runs; that row now carries the model's name, the picker lists the model once, and a **Default** chip marks that row. Only a row the agent marks as an alias folds this way; two models that merely share a name stay two rows.
- **Settings › Mobile's Use apps switches stay where they are when the apps switch goes on.** Turning on **Use this computer's apps from a phone** removed the line above each phone's **Use apps** switch, so the switches moved up a line just as you reached for them, and the click missed. The line now stays and says the next step in each state (**Choose which phone may use this computer's apps.** once it is on, and Turning on / off while it settles), so the switches keep their place.
- **New Team's independence question says why it is asked.** The question opened on **Can't tell which company runs the model behind Claude…**, which read like a fault with a working agent and never said why it mattered. It now starts with what the choice is for: the checking step should use a model from a different provider, because a model from the same provider tends to miss the same things. Then it says what can't be read, and the two ways on: say the two use different providers, or choose another agent. Nothing starts until you answer, as before.
- **The composer's controls stay put when the agent or model changes.** The model picker was exactly as wide as its name, so choosing another agent, or an agent reporting its default a moment after it started (**Sonnet 5.5**, then **Default (recommended)**), moved every control on its left in a full composer, and a second click landed beside the one aimed at. The model picker now keeps a fixed place for the usual names, beside Send; only a longer name widens it.
- **The Dashboard's first read of the transcripts no longer looks stalled.** On a desk's first read, the figures sat at **Reading transcripts… 0 of 7,296 files** while the newest and largest transcripts, which are read first, went by in one batch of twenty. Each of the first twenty files is now reported, so the count moves as soon as one is read, and the caption says **Reading transcripts for the first time…**, with its hover adding that only this first read takes long.
- **Stop stays in the composer while an agent's background work runs.** A command an agent left running after its turn, such as `sleep 60`, kept the conversation's sidebar row spinning, but the composer showed no Stop, so the work looked impossible to end. The composer now offers Stop for it (**Stop the work still running in the background**), beside Send; a running turn is still stopped first.
- **Continue after Stop picks up where the reply stopped.** **Continue** under a stopped turn sent the single word "Continue", which an agent could read as a new request: one asked for a poem, stopped halfway, started the poem again from the first line. It now tells the agent its last reply was cut off, asks for the rest rather than a fresh start, and quotes where the reply ended, so the agent can find its place even when its runtime kept nothing of the cut-off reply. Your own message still reads **Continue**: the request travels folded beneath it, as **Where the stopped reply ended**.
- **Removing the last phone says the apps switch goes off with it.** Removing the only paired phone in Settings › Mobile also turned off **Use this computer's apps from a phone**, which is on purpose (nothing should stay allowed for whichever phone pairs next), but the page only said so afterwards. The **Remove** confirmation now says it, when that phone is the last one and the switch is on.
- **A phone asking to pair is asked about once.** With Settings › Mobile open, a phone that showed the code was asked about twice at the same moment: an **Allow / Not now** row on the page and the **Allow this phone?** dialog over it. Only the dialog asks now, on every page as before.
- **Adding an agent from a conversation's agent menu leads to a chat with it.** **Add** beside an agent installed on this Mac added it and stopped there: the conversation stays with its own agent, and the way to use the new one was a second menu, **New empty chat with**. The row you pressed now turns into **New chat with** that agent, in the same place, so the next step is one click.
- **Manual says it does not ask before `sleep`.** In a Claude Code conversation set to **Manual**, an agent ran `sleep 20` without a request, which looked like Manual had not reached the agent. Claude Code's own list of harmless commands includes waiting as well as reading, and Manual leaves those to run, as it always has. The note under the permission modes now says so: commands that only read or wait, such as `ls`, `cat` or `sleep`, run without asking.
- **Worktree setup folds away when the project has none.** A new conversation in a new worktree showed a **Worktree setup** card saying **No setup command saved** beside even a one-line question. With nothing saved the card is now one line, **Worktree setup · None saved**; open it to read what a setup command does, where to keep one (**Settings › Workspaces**), and to save the one the project suggests.
- **The Dashboard shows the last 30 days while it is still reading older history.** On a desk's first read of the transcripts, the usage figures and the chart stayed at **Reading transcripts…** until every file on the Mac had been read, which can take minutes on a long history. The read goes newest first, so once it has read back past the start of the chosen range its figures are final, and they now show while the older history is still read. Before that, each empty figure says how many files have been read so far.
- **New Team's independence question no longer reads like a sign-in problem.** When the app can't tell which company runs an agent's model, New Team said **Can't read which provider Claude uses — often because it isn't signed in yet**, even with the agent signed in and working. It now says the app can't tell which company runs the model behind that agent, asks whether to treat the two as independent, and offers **They use different providers** or choosing another agent. Nothing starts until you answer, as before.
- **The permission chip says where a new conversation's choice comes from.** Hovering the composer's permission chip (**Auto**, **Manual**…) already read **Permissions —** and what the choice does; it now also says that a change in a running conversation stays with that conversation, and that new conversations start on the default in **Settings › New conversations** or on what you pick before the first message. A project's **Ask me** / **Allow without asking** choice says it is kept for the project.
- **Escape closes an open list before it closes Settings.** Pressing Escape to close a pop-up list in Settings, or in a dialog, also took you out of Settings or closed the dialog, because the system's list hands the same key on to the page. The first Escape now only closes the list; the next one leaves.
- **Settings › Appearance's choices open as menus.** **Text size**, **Typography**, **Surface**, **Corners**, **Faces**, the code font and size, **Indent width** and the session list's **Density** and **Sort by** used the system's own pop-up list, which the system draws outside the window: in a screen recording or a screenshot it looked like it never opened, and it behaved unlike the menus beside it. They now open the same menu as every other choice in the app.
- **Every working and folder-gone mark in the sidebar explains itself on hover.** A Team row's **Working** spinner and a conversation whose folder is gone now say what the state means, and the folder-gone mark says to start a new conversation in an existing folder to go on.
- **The Settings gear says its shortcut.** Hovering the gear at the bottom of the sidebar now reads **Settings (⌘,)**; its accessible name stays **Settings**.
- **A Flow's example says it is a preview, and New Team speaks of agents, not seats.** The note under a Flow's example read **Local illustration… No agents or checks run.**, which looked like a fake demo; it now says **A preview of how this Flow goes. Nothing runs until you start a Team with it.** The New Team dialog says **It starts 2 agents**, **writer · Agent**, **Include** an agent and **The agents share the project checkout** where it said seats, and its cost note reads **each agent is charged for all its work in this run, not only for starting**.
- **A New Team dialog shows its Flow at once and waits half as long.** Choosing a Flow showed **Reading Flow…** for seconds, because the check of which agents can take each step read every agent's account once per step, one step after another. The steps are now checked together, so a two-step Flow such as **Write and review** waits for each agent once, and the Flow's graph appears straight away from the list of Flows while the check runs. The footer says what it is waiting for: **Checking which agents can take each step…**.
- **Status marks and words say what they mean on hover.** The sidebar's orange dot, blue dot, spinner and red dot now explain themselves (**Needs you: waiting for your approval or answer. Open it to reply.**, **New: finished since you last opened it.**, and so on) instead of repeating one word. The Dashboard's **Plans** table explains **Short**, **Not current** (shown there as **Unverified**) and its other status words the way the Overview cards already did. Customize's **Needs attention** filter says what it collects, a skill card counts **1 agent** rather than **1 runtime**, and the command palette's **Tool output** filter says it also searches what tools printed.
- **Settings › Mobile says the next step for a phone's Use apps.** Under **Use apps**, the held switches came with "Turn on Use this computer's apps from a phone first." in body text, which read like an error. It is now a quiet line that says what to do: turn on the switch above, then choose which phone may use the apps.
- **A phone sees what a file change will write before it allows it.** A request to change files reached the phone as **Change 1 file** over `$ add hello`, which read like a command and showed neither the file's place nor what goes into it. The request now carries each file's path, its line counts and its first lines (up to three files and eight lines each), so the phone can show them above **Allow once**.
- **A conversation in the project folder reads its own files while a worktree is open.** With a worktree of the project open on the desk, a conversation working in the project folder itself (one started from the phone, for one) had its workspace file tools and Git context look in the open worktree instead. The agent could write a file and then be told it did not exist, which showed as a failed step on the desk and the phone. These calls now run in the folder the conversation works in.
- **No folder stays inside its own button.** On a new conversation in a narrow window, such as 125% text size, the label shortened under the agent beside it, which was drawn over its last letters. It now ends in an ellipsis inside its own button.
- **The new-worktree default keeps its words, and says what it means.** When the composer was short of room, the place beside the folder shrank instead of the folder's name, so the default read **New worktr…**. The folder's name now shortens first (its whole path is on hover) and **New worktree** stays whole. Its hover now says each session gets its own fresh worktree, and that choosing **Local** works in the folder itself. The default is unchanged.
- **A new desk's welcome leads with the folder.** With an agent ready, **Choose folder…** is now the page's one filled button and sits right under the welcome, above the list of agents. That list shows two programs installed on this Mac but not added yet and folds the rest behind **N more installed on this Mac · Show**, so a Mac with many agent programs no longer pushes the folder out of view. A desk with no ready agent still lists every program, since adding one is how it gets ready.
- **Only Delete everywhere wears the bin in a conversation's menu.** **Remove from HarnessDesk** used the same bin icon as **Delete everywhere…**, so two of the three ways to clear a conversation looked like deletions. Remove now shows a cross: it hides the conversation here and leaves the agent's own copy, and only the deletion, alone below its separator in red, carries the bin.
- **The Dashboard's read time agrees with its cards.** The header gave only the oldest reading, unnamed, so it said **Read 5d ago** while the Codex card said **Read just now**: the 5 days were another agent's figures from its own cache. The header now gives the newest reading and names an older one with the age its card shows, such as **Read just now · Claude 5d ago**.
- **A permission request's path wraps at its slashes.** A long file path in a request such as **Write hello.txt** used to wrap inside a word, splitting even the **File** label into "Fi" and "le". The label now stays on one line and the path breaks after a `/`, inside a name only when one name is wider than the dialog.
- **The review page follows an amended commit too.** The full-width review (**Open review** in Changes) read the tree only when it opened and on a quiet interval while the window was in front, so after an agent amended its commit it went on showing the first commit's lines. It now reads again when the conversation's turn ends, as the side panel does.
- **The composer's agent menu says how its choices differ.** **Reply here with**, **New chat with**, **Switch agent** and **Hand off to** read as four ways to do one thing. The current agent is now **This chat:** and its name, and the others are **New empty chat with**, **Switch this chat to** and **Hand off to a new chat with**, each with its full sentence on hover. An agent installed on this Mac but not added yet now sits under **Installed on this Mac, not added yet**, and its **Add** says on hover that it adds the agent to the ones HarnessDesk can start and changes nothing on the Mac.
- **The composer's controls stay where they are when a conversation starts.** In a new conversation the folder's name was counted at full length, so a long one folded the model and the agent to bare icons, and their words came back once the conversation started, moving the model picker under the pointer. The folder's name now shortens first (its whole path is on hover), and the model keeps its name and its place in both.
- **New session works while the last conversation is still moving to its worktree.** Pressing **New session** while the previous one said **Starting the session…** used to look ignored: the conversation finished opening its worktree and then took the pane back, so the next message queued behind its turn. The new draft now stays, and the other conversation says “<title>” started, with **Open**.
- **New Team's independence question says what you vouch for, and the plan stays in view.** The answer is now **They use different providers**; its hover says the rule: an agent whose provider can't be read never counts as independent unless you say so. The note after it names the role in words instead of a key such as `roles.reviewer`, the footer points to the question instead of repeating its paragraph, and with a Flow chosen the dialog grows to the window's height, so at 1280×840 the **Who does what** cards are in view under the question.
- **Install and run names what it runs before you press it.** Under the empty Browser pane's **Install and run** (or **Run the project**, when the command is too long for the button), a line now shows the exact commands, such as `npm ci`, then `npm run dev`; before, they were only in the button's hover text. The commands are read again when you press it, and the line then says what actually ran.
- **The Dashboard no longer shows a partial sum as its total.** While the first read of the transcripts is still going, **Usage cost**, **Turns**, **Tokens** and the chart's headline read **Counting…** with how far the read has got, instead of a figure that grew from $168 to $6,669 as more files were read. The totals show once the read finishes.
- **New Team asks its independence question plainly, and shows who does what.** When an agent's provider can't be read — often because it isn't signed in yet — the dialog now asks **One question before it starts** as a warning, says why, and names what you can do: say the two agents use different providers, sign the agent in, or choose a different agent for the role. The **Who does what** plan is sized to its cards, so they are in view instead of below an empty band. An empty Teams page also points to **Start from a Flow** for a Team with set roles, such as one agent writing and another reviewing.
- **A new session started while the last one is still starting keeps your message.** Pressing **New session** while the previous conversation was still being made, then sending, used to drop the typed message: the send was held behind the other conversation, which then took the pane. The new draft now sends its own first message. The other conversation opens in the sidebar when it is ready, with a notice — “<title>” started — and an **Open** button. Closing a conversation or switching folders counts as a new draft the same way.
- **Stopping an agent closes the permission request it was waiting on.** A request to run a command or use a tool, from Codex, Claude Code or Cursor, still waiting for an answer when its turn was stopped or ended, used to stay on the desk and on a paired phone with **Allow once** still offered; it now closes with the turn, the agent is told it was cancelled, and a late answer to it is refused. A question the agent asked still stays on the desk, so a late answer to it is heard.
- **The permission chip says what its mode does on hover.** Pointing at **Auto** (or any mode) shows the agent's own description of it, such as what Auto lets through, without opening the menu.
- **The Dashboard's tabs stay put while it reads.** Plans' **1 low** used to vanish during a refresh and pull Spend, Activity and Projects left under the pointer; its space is now kept until the refresh lands.
- **Settings › History is now Settings › Imported.** The page only ever held conversations imported from a runtime's own history, so its name sent people looking there for their own; it now says your conversations are in the sidebar under their project, and archived ones in Archive. Searching settings or ⌘K for "history" still finds it.
- **Keyboard shortcuts opens on ⌘K.** The page listed the command palette last, below the fold; Finding things (⌘K, ⌘F, ⌘P) is now its first group.
- **Changes follows an amended commit.** When an agent amended its commit, the diff in Changes could keep showing the first commit's lines until the window was refocused; it now reads the branch again when the agent's turn ends, however the turn's start and end reached the window.
- **New Team says why Start Team is off.** When a dry run refuses a Flow, the footer now names the refusal instead of "Resolve the dry-run errors above." (the first one, and how many more, when there are several), and the list of refusals sits over the plan rather than below its graph, where it could not be seen.
- **Settings › Mobile tidies up after a phone leaves.** Removing the last paired phone, at the desk or from the phone, now turns **Use this computer's apps from a phone** off, and once a phone that used a pairing code has been allowed or turned away the page offers a new code instead of still saying **A phone used this code.** Each paired phone's **Use apps** switch now sits right under the desk's switch from the start, held until that switch is on, so turning it on no longer moves the page. With Mobile off, its row says that turning it on shows a pairing code for the phone.
- **Opening a project shows one folder dialog.** On the Mac, a folder chosen in the system dialog that could not be opened used to bring up a second, in-app folder list at your home folder; it now says why it could not open. ⌘O and File › Open Folder use the system dialog too. Where the in-app list is used, it starts beside your latest project, filters as you type, and explains itself plainly. The Starts in panel no longer repeats **Open folder…** next to **Not chosen**.
- **A first message shows it was sent.** Sending the first message of a new conversation used to leave the empty "What should we build?" page up for seconds while its worktree and agent started, which invited a second send. The page now says **Starting the session…** until the conversation opens, and Send waits for it. The worktree's setup card no longer flashes a refusal with the worktree's full path while it is being made.
- **The phone's Dashboard counts a conversation's agent time.** A conversation that had just run used to show **No agent time on the desk today**, because the desk kept its last activity at the moment it was opened; a turn that runs on the desk now counts until it ends, so the time shows.
- **Describe what you want to find a reviewing Team.** ⌘K and the New Team picker now match a sentence word by word, so *have another agent review the work* finds **Start with a team** and the **Write and review** Flow.
- **A diff says how to add a line note.** The first diff in Changes or on the review page that takes notes opens with one quiet line — click a line number to add a note for the agent — until you add a note or choose **Got it** (Settings › Notifications can bring it back); picking lines puts their actions in that same row, so the lines never move under the pointer. **Quote in message**, **Add note…** and **Revise…** now say on hover what each does.
- **A new conversation keeps its agent named.** In a draft the agent chip keeps its name while the More, context and mode chips give up theirs, so a narrow composer still says which agent the message goes to.
- **The model control is usable while a new agent starts.** It used to be greyed out for several seconds after picking an agent; it now names the model the conversation will start on and opens to a line saying what it is waiting for. A model picked in a new conversation shows at once instead of after the agent answers.
- **The permission chip names its mode.** Once a mode is chosen, the composer's Permissions chip shows its short name instead of an icon alone; on Codex it names the approvals choice you changed rather than the sandbox. In a narrow composer the agent, More and context chips drop their names and chevrons first, then the collaboration mode, so Plan or Act, the permission mode and the model stay named longest; a conversation's single mode keeps its mark at the narrowest widths instead of disappearing.
- **Use apps on the phone follows the desk at once.** Allowing a phone at the desk used to leave its open Use apps page on "Not allowed for this phone yet" for up to half a minute, or until it was reopened when the computer also lacked a system permission. The desk now tells the phone the moment the switch or the phone's permission changes.
- **The phone's approval card speaks the desk's words.** It offers the agent's **Allow for this session** for an ordinary request where the agent offers one, and shows the desk's own word for the refusal (such as **Cancel turn**). Anything that lasts beyond the session is still decided at the desk. A command that deletes or reaches out still offers Allow once only. A command waiting for approval no longer shows as already run, and a declined one reads **Declined to run …** rather than as a failure.
- **Start a new chat with another agent from the agent menu.** In a conversation with turns, the agent chip's menu offers **New chat with** first, which opens an empty conversation with that agent in the same project, beside **Switch agent** and **Hand off to**.
- **A command an agent asks to run says so.** Its approval card is titled **Run this command?**, not **Grant additional access?**, which is kept for requests that widen what the agent may do.
- **Run in the Browser installs first when it has to, and stays in the Browser.** In a fresh checkout or worktree whose packages were never installed, the empty Browser pane's button is **Install and run**: it runs the project's install (such as `npm ci`) and then its run command, on the one press. The terminal now opens as a tab beside the page rather than in front of it, and if the command stops before printing an address, the page says so with its last line and an **Open terminal** button.
- **An empty Browser pane offers to run the project.** It shows the project's saved run command, or the one its package.json names (such as **Run `pnpm dev`**). Pressing it runs the command in a terminal below and opens the address the server prints in that tab. Nothing runs until you press it.
- **The Dashboard fills in while it reads your history.** On a first scan its figures used to show a dash for minutes; they now show what has been counted so far, labelled **Still counting · 760 of 7,115 files**, and the scan itself does less work per file. The selected Dashboard tab follows a click at once.
- **The Dashboard's recent figures appear within seconds on a first scan.** It reads the newest transcripts first and shows what it has counted as soon as anything is (still captioned **Still counting**), instead of waiting a tenth of the way through a long history; a transcript holding a pasted image no longer takes seconds on its own. The page says once that its figures count each agent's whole history on this Mac, not only work done in HarnessDesk, and **Short**, **Not current** and the other standing words explain themselves on hover.
- **The phone and the desktop describe a turn the same way.** A finished turn's work line on the phone now counts what the agent did, and how long it took, exactly as the desktop's turn line does.
- **A phone's new session starts on the desk's defaults.** The effort and model a phone start begins on are the ones the desk would use, instead of always High, and the new-session sheet can set the agent's permission mode (starting on the desk's default; modes that let the agent run unchecked are not offered from a phone, and a phone start never begins on one, even where the agent would).
- **Settings › Mobile says when no phone can use the apps.** With the apps switch on and no phone paired, its line says no phone is paired yet; the switch stays on for the next phone you allow.
- **A phone can start a session in a project again after a session has run in a worktree of it.** The desk records a session's worktree as an opened folder that takes its project's name, so the project's name had two folders and the phone was offered no folder at all; New session on the phone showed "No folder" and could not be changed. The phone's project list now leaves out a worktree whose project is also open, so the project is offered and picked.
- **Settings › Mobile is easier to find.** It sits in Preferences after Notifications, settings search finds it by "iPhone", "connect a phone" and "use apps", and ⌘K offers **Connect a phone**.
- **Pairing reads plainly.** The pairing link's copy is a labelled **Copy link** button, and **Allow this phone?** says what the phone may do without the tier names in brackets.
- **The apps switch says what an allowed phone sees.** Settings › Mobile › **Use this computer's apps from a phone** now says the phone sees your open windows by title.

- **Changes shows work the agent has already committed.** In a worktree where the agent committed its edit, Changes said "No changes yet" and Review opened an empty editor. Changes and the review page now show **Committed since this conversation started** beside **Not committed** (only while the checkout is still after that start, so switching branch in a shared folder does not list another branch's work), Review opens the turn's file there, and its lines take notes like any other diff. Review no longer switches the window to Editor mode or moves the conversation to the other side.
- **Request independent review works after the agent has committed.** It refused with "no recorded starting commit" whenever the agent committed during its turn, which Claude Code and OpenCode do on their own. The desk now records the commit a conversation starts on when its first message is sent, and reviews from there; an older conversation with none reviews from where its worktree branched.
- **Add a note on a line of the diff and send them all to the agent.** Pick a line (Shift for a range) in Changes, choose **Add note…**, and write what should change. The notes collect above the diff, and **Send notes to agent** sends them as one message with each file, lines, quoted code and note.
- **A Flow that reviews changes says so instead of refusing a project start.** In Flows, its **Start Team** is off with a line saying it starts from a branch, a pull request, or a conversation's review.
- **Adding an agent says what it really runs.** Cursor's command line and Grok Build are one program on this machine; its row now carries a **Cursor** chip, searching for Cursor finds it, and the row says which command it runs. An Antigravity row says when `agy` is installed here and that HarnessDesk runs its own ACP server, a separate download.
- **First-run rows keep their place.** Adding one agent no longer reorders the rest of the list; it is sorted once when the card opens.
- **A new chat remembers where you started the last one.** In a project, the choice between this folder and a new worktree stays as you left it instead of going back to New worktree each time.
- **A new session no longer starts on a model that just failed.** It opens on the last model that finished a turn.
- **Switch agent is offered after a failed turn.** A conversation that ended in an error, such as a rejected key, can be switched to another agent instead of only handed off.
- **Click the Simulator pane to tap the device.** The pane used to show only the agent's last screenshot. It now reads the device's screen itself, taps where you click, and shows the result; a refresh button reads it again. If the screen changed since the picture was shown, nothing is tapped and the pane says so.
- **Simulator screenshots work on a two-screen iPhone Duo.** `ios_screenshot` and `ios_open_url` failed on a Duo with "Invalid argument" because the simulator wants to be told which screen to capture. The tools now capture the screen the hinge posture has lit.
- **Agents that ask before every step can be told to go ahead.** For an agent with no permission control of its own, the composer's Permissions now offers **Ask me** (the default) and **Allow without asking**, which allows each request once for that conversation. Questions, and anything asked while the agent is planning, still come to you, and a Team seat's requests always do. The approval card names HarnessDesk's own tools by what they do, and its choices read Deny, Always allow and Allow as on every other agent's card. **No permission setting** now appears only where that is true; an agent that has not reported its settings yet says so.
- **Approvals is remembered per project.** Choosing **Ask me** or **Allow without asking**, in the composer or in a conversation, is kept for that project (a worktree counts as the project it came from), and the next conversation you start there from the composer begins on it. A default saved for the agent in Settings › New conversations still wins. A conversation keeps its own choice across a restart. Team seats, the Lead and phone starts never begin on a remembered Allow (a phone start ignores an Allow saved in Settings too), removing the project forgets it, and a different repository put at the project's path starts on Ask me. A choice made in one window reaches every other window.
- **Fork works with every agent.** Where an agent cannot branch a conversation itself, Fork (and Branch from here) opens a new conversation in the same agent that carries the full transcript, instead of failing; the original is left as it was. Agents that fork natively still do.
- **Settings › Mobile can copy the pairing link, and takes a code away once it is spent.** Beside the QR code, **Or paste the link on the phone** copies the code's link for pasting on the phone, without printing it on the page. Once a phone has used the code, or its ten minutes are up, the QR code and the copy go and the row says the code was used or has expired; New code makes another.
- **A new pairing code in Settings › Mobile ends the older one.** Pressing **New code** used to leave the earlier code working until its ten minutes ran out, though no window showed it. Now only the newest code pairs a phone, and a window still showing an older one says **A newer code replaced this one.**
- **A long message above a pane is shown whole.** The notice strip cut a message wider than its row off with an ellipsis, so the instruction at the end of it (such as what to run when an agent will not start) never appeared. It now wraps onto as many lines as the message needs, and stays one slim line when the message fits.
- **Notices that wrap line up the same way, and a notice never squeezes its message beside its action.** A notice above the composer pinned its icon to the first line of a long message while the slim notice above a pane centred it; both now centre the icon and the action on the message and keep × in the top corner. When the room beside the action would leave the message only a few words wide, which a long link and the page counter can do in a pane of any width, the action moves to its own line under the message instead: the slim notice's link where the message starts, the composer notice's button at the right.
- **A paired phone can use one of this computer's app windows.** Turn on Settings › Mobile › **Use this computer's apps from a phone**, which lists any missing Screen Recording or Accessibility grant with a button to allow it, then turn on **Use apps** for each phone that may. The phone picks a window, an app or a link, and the window is fitted to the phone, streamed to it end to end and operated by touch and keyboard; nothing is recorded. The desk names the phone in its “is using your computer · Esc to stop” indicator, and Esc, the page's **Stop** or turning the switch off ends it and puts the window back. Needs macOS 14.
- **Existing Cursor seats can run the unified Grok Build CLI.** Add a runtime shows Grok Build once when both commands point to that install. Older Cursor installs still use the bundled bridge. Unified seats stop reading the Cursor IDE usage ledger. The Library shows skills and MCP servers from `~/.grok` (or `GROK_HOME`) as read-only. Sign in with a method the agent offers, a device code, or an API key. Settings shows the email reported by the signed-in CLI.

## 0.7.3 — 2026-11-26

A merge conflict can be settled block by block in Changes, and a conversation whose worktree was removed can put it back from its branch. The composer stops on Escape, shows when a long think is still going, and its menus are lists of names. CSV files preview as tables, and on a recent Claude Code a skill's shell commands ask before they run.

- **A Codex seat runs the model it shows.** When your Codex configuration names a model this Codex does not offer, the model picker shows the default it falls back to, and a conversation or Team seat started without a model now runs that model instead of the configured one the account refuses.
- **A session's branch is listed by its conversation's title.** The merge dialog, the composer's place menu, the Worktrees dialog and the History branch list showed `harnessdesk/session-<id>`; they now show the conversation's title, with the branch name on hover. The merge dialog preselects the branch of the conversation you are in, or nothing, instead of whichever branch came first.
- **Open as the workspace switches the window when a conversation is open.** From the Git pane's worktree menu or the Worktrees dialog, opening a checkout used to change only the sidebar while the conversation stayed in front; the window now lands on that checkout's new-session page.
- **Create pull request… is grey, with its reason, when the remote is not a forge.** The branch menu used to offer it and refuse only after the click; it now says up front that the remote is not a forge a pull request can open on.
- **The Worktrees dialog keeps working after a removal when your open conversation sits behind a symlinked folder.** A surviving checkout that a conversation opened through a link (such as `/tmp` for `/private/tmp`) now counts as open, so the dialog reads on through it instead of showing its stranded state.
- **A conflicted file can be settled block by block in Changes.** Each conflict shows its two sides named by branch, with a diff3 base when there is one, and **Keep current**, **Keep incoming** or **Keep both** writes the choice; previous and next step through them with a count, and once no markers are left **Mark resolved** stages the file (#2340).
- **A merge's other files stay in Changes while it is stopped on a conflict.** The files the merge staged are listed under Staged for the merge beside the conflicts, instead of the pane reading as if one file had changed (#2340).
- **The commit that concludes a merge starts from git's own message.** Committing after a merge, cherry-pick or revert opens with the message git prepared for it, unless you already typed one (#2340).
- **The merge-conflict notice no longer stays after the merge.** A merge or pull that stops on a conflict no longer leaves a warning over the diff and the editor; the conflict bar and Changes show it until the merge is concluded or aborted (#2446).
- **Branches left behind by archived conversations can be cleared.** History › Worktrees › Session branches lists them with which are merged into the main branch, deletes the merged ones in one click, and asks before deleting one with unmerged work. A new setting in Conversations › Archive chooses whether Archive keeps the worktree, removes it (the default), or also deletes its branch once merged (#2447).
- **A conversation whose worktree was removed can carry on.** When its worktree is removed while the conversation stays, it remains under its project and offers Recreate worktree, which puts the worktree back from the conversation's branch; opening it no longer leaves it read-only with nowhere to go (#2443).
- **A worktree removed by hand always shows as removed.** If it was removed while the app happened to be checking its folder, the conversation could go on showing it as present; the next check now notices (#2602).
- **History shows the conflict bar on a checkout that is already mid-merge.** Opening History on a checkout where a merge, cherry-pick or revert is stopped — started in a terminal, by an agent, or before a reload — now shows the bar with Open Changes, Ask a runtime to fix this and, for a merge, Abort merge. When the checkout is not your conversation's folder, the bar names it (#2442).
- **Open Changes from History opens the folder History is showing.** The conflict bar's Open Changes and the uncommitted-changes row now open Changes on that repository, instead of on the focused conversation's folder (#2442).
- **Every waiting message has a Send now button.** It works mid-turn on every agent: one that can take a message into its running turn gets it there, and one that cannot is stopped and starts the next turn with that message. Its hover says which will happen. The rest of the queue keeps waiting as before.
- **The composer's menus are lists of names.** Model, effort, mode, permissions, More, the agent menu and the worktree row no longer print a grey explanation under each row; every description is on hover. "Manage models…" sits at the foot of the model menu beside "Refresh models", whose hover now names the agent's build.
- **A long silent think shows it is still thinking.** Claude Code now streams a summary of its reasoning (a display you chose yourself, with `--thinking-display` or the `showThinkingSummaries` setting, still wins), and between steps the live line says Thinking instead of going blank. Once one step has run for 10 seconds, the line adds how long it has been on that step, counted from when the step began, so it survives reopening the conversation.
- **Escape stops the running turn.** The draft stays. Stop shows Stopping until the turn has actually stopped, ignores a double-click and the tail of the click that sent the message, and its hover names the key. Holding ⌘ over a message the running turn can take shows Add to this turn before you click.
- **Speed, Fast mode and Max mode moved into the model menu.** They belong to the model, so they now sit below effort for every agent instead of in More, and the model button names one while it is on. More keeps the conversation's own settings.
- **Sign out works while your account is unreachable.** If the account service is down or offline, Sign out still signs this desk out instead of failing; the desk stays listed on your account until you remove it from another device, and the confirmation says so before you click.
- **CSV and TSV files preview as a table.** The preview pane shows up to 1,000 rows and says how many were left out; Source goes back to the editable text. Markdown files remember whether you last chose Source or Preview (#2590).
- **A skill's shell commands ask before they run in Claude Code 2.1.332 or later.** On that version and newer, a command a skill runs on its own is decided like any other shell call: allowed in bypass mode, refused in don't-ask mode, and otherwise asked, naming the skill. An older Claude Code, or one whose version cannot be read, runs them as before (#2597).
- **Claude Code no longer reads a relayed message as yours.** A message another agent sends into a Claude Code turn (a Team message, the Lead's steer) now reaches it marked as relayed rather than as the person's own words; what you type, Send now and a steer from your phone are unchanged (#2597).
- **Codex shows which tools have their own approval reviewer, and which servers start on first use.** Reviewed by lists a reviewer set for one tool, in the composer and in Settings, and an optional MCP server that has not been needed yet reads Not started yet instead of looking stopped (#2596).
- **A Codex reply the service withheld stays withheld.** When Codex marks a reply hidden or blocked, the conversation shows "This message was withheld" with the reason it gives, and a helpline note when Codex attaches one, instead of the original text (#2596).
- **Runner sign-in tokens written without their `sk-ant-` prefix are recognised and hidden.** Diagnostics, phone redaction, the Lead's checks and the other credential screens now catch a bare `oat02-` token, while ordinary words such as `oat02-mode` are left alone (#2598).
- **A conversation from before this release still warns when its model is gone.** A remembered model on a control the agent has since renamed or removed is now reported once and updated, the same as for a newer conversation (#2570).

## 0.7.2 — 2026-11-24

A new desk opens on a welcome that gets each runtime ready, a Team seat that runs out of usage asks on Work, and a worktree merges back from its own conversation. Changes can stage, unstage and discard a file, a diff line quotes into the message box, and usage limits say when they reset. Underneath, reopened conversations keep their names, models and replies, and quitting saves what was recovered.

- **A failed update download no longer restarts the app.** When an automatic update could not be downloaded or handed to macOS (for example, with the app opened straight from its disk image), the app treated the failure as a crash and relaunched itself. The failure is now logged and the next check runs as usual.
- **A spent credit cap no longer reads as Limit reached while the plan has room.** A workspace's monthly credit cap pays only for use past the plan's 5-hour and weekly windows. While every plan window still has room, the sidebar and seat choice no longer treat a spent cap as a block; once a plan window is spent, the cap counts again (#2565).
- **Quitting saves every recovered conversation.** A conversation recovered on open and not touched again is saved when the desk quits, instead of the quit reporting "Conversation activity remains unsaved". Anything that still cannot be saved is named, with a count (#2287).
- **Failure notices name the agent and what it was doing.** A notice about an agent's failure says which agent and which action failed, and an error that arrives as JSON is read for its message instead of printed raw (#2285).
- **A refused command is described as what it was.** A refused credential command no longer reads "Git write refused", and a forge change that ran and then failed reads as a failure, not a refusal (#2286).
- **A tidier Conversation card.** It no longer adds "… not reported for this conversation." rows when an agent does not report a fact, and the folded Trajectory card shows its elapsed time whole instead of cutting it mid-word (#2284).
- **An agent not checked yet offers Sign in.** Where the agent has a way to sign in, its row offers it before the first check instead of waiting for one (#2263).
- **Settings › Runtimes says when each account resets.** The reset time sits beside each runtime's reading, and when a refresh after a restart fails, the earlier reading stays visible with its date and marked unverified (#2253, #2252).
- **Spend charts leave days without records unknown.** A day with no recorded rows is no longer drawn as zero, and agent trends skip a current period that is not complete yet (#2272).
- **Phones and the desktop agree on what is unread.** Opening a conversation on one marks it read on the other (#2277).
- **Claude Code keeps a conversation's model when you change its other controls** (#2279).
- **The command line's help works without a running desk** (#2256).

- A conversation can receive the name its agent chose after a restart when the process exited during the earlier title lookup (#2568).

- Sub-agents stop spinning when their owning agent process dies, while completed work and recorded usage remain intact (#2486).

- Multi-select forms accept empty bounds, and withdrawn idle questions leave a notice (#2484).

- Conversation names arrive despite concurrent history reads, reopened conversations can retry naming, and failed draft cleanup is retried (#2483).
- Model availability warnings no longer prevent reopened conversations from saving later replies (#2489).

- Completed replies saved after a conversation is reopened are protected from later incomplete agent updates (#2555).

- The Write and review handoff includes findings carried from an earlier Goal in its open count (#2497).

- Merge subjects preserve an explicitly empty destination name from the branch’s merge options (#2491).

- Removed conversations retain their last model for reopening, and an unavailable model control is reported once (#2489).

- Reopened conversations keep saving when a reply takes long enough to be saved before it finishes (#2555).

- Conversations renamed by their agent while the app is closed keep saving after they are reopened (#2482).
- Restarting a runtime keeps its unchanged account verified after a temporary unavailable state (#2569).

- Removing the Worktrees dialog’s own folder continues through an already-open checkout when available, including when adding another worktree (#2492).

- Signing in as another account clears completed-turn proof from the previous sign-in in Settings › Runtimes (#2496).

- Changes reloads its diff immediately when a workspace is closed and reopened (#2488).

- A turn stopped mid-step keeps the failure and decline counts from steps that had already finished (#2486).

- A turn’s files card merges edits after a rename, and its shell-write notice counts only explicit write operands (#2485).
- Projects found only in Archive keep the same name regardless of which conversation is returned first, while projects with live history keep the sidebar’s name (#2566).

- Starting a draft in a new worktree leaves other conversations’ Browser panes and terminals exclusively in the source folder (#2566).

- Migration and uninstall guidance explains saved agent paths, downloaded-agent reinstallation, custom conversation folders and the app’s Keychain item (#2493).

- Search, Archive and the sidebar use the same project name when old clones are archived or a former project folder is gone (#2519).

- A draft’s Browser pane moves into its new worktree without reappearing beside unrelated conversations in the source folder (#2518).

- Browser panes you use through Back, Forward, Reload or device sizing stay open when the agent closes its browser (#2487).

- Conversation Details and the empty Browser pane offer the agent’s running dev servers, with local URLs and Stop (#2326).

- **A new desk opens on a welcome.** Until a first task has finished, a new conversation shows **Welcome to HarnessDesk**: every runtime with its state and the one button that gets it ready (Sign in, Use, or Add for one installed on this Mac), the folder the task will run in, and three example tasks that fill the message box. It goes away by itself once a task has finished.
- **A Team agent that runs out asks on Work.** When a seat reaches its usage limit mid-run and the desk is set to ask, the Team's Work page opens with a card naming that agent: move its work to the best agent or account with room, wait for the reset, or stop it, with **Other agent…** for the rest and **Always do this** to make it the rule. Its row in the Agents table reads Needs you; after the move a notice says where it went and opens the new conversation, and the old row reads Moved. The chat's "usage limit" line now only records the stop.
- New worktrees offer Run setup with the project’s saved setup command; nothing runs before that click (#2329).

- Save one run command per project and start it in a conversation’s sandboxed terminal, with Stop and retained output (#2330).

- **Quote a diff line into the conversation.** In Changes and on the review page, click a line number (Shift-click for a range) and choose **Quote in message**: the lines go into the message box with the file and line numbers, so you can point the agent at exactly what to change.
- **The review page keeps its file list in view, and J and K step between files.** The filter, totals and file list sit in a column beside the diffs and stay there while you scroll a long change; J goes to the next file and K to the previous one.
- **Merge a worktree back from its conversation.** When a turn ends in a worktree with work that is not in main yet, a notice over the composer offers to commit and merge it, merge it, or push main once merged. A merge that would conflict leaves the main checkout untouched and stops in the worktree, where you can let the agent resolve it, resolve it yourself or abort it. The Git pane's conflict bar gains **Abort merge**.
- **A seat uses its agent's configured model.** A Flow preview now names the model a bare seat would start on in that checkout, and the agent's model catalogue follows its current model control when its older model declaration disagrees. A seat without a model keeps the agent's own choice.
- **A conversation's open page survives a switch.** The Browser pane of a conversation started in its own worktree, and the page in it, are still there after you switch to another conversation and back, instead of an empty "Nothing open yet" tab.
- **A request waiting for your approval no longer blurs the conversation or sits over the Inbox.** The conversation behind it stays sharp and scrolls, so you can read back what the agent was doing before you decide, and the Inbox and other menus open above the request instead of behind it. The request's own buttons are the only part that takes a click, and it sits at the bottom of its pane.
- **"Couldn't load an agent's options" is said once.** When reading what a new conversation would start with fails, the notice appears once for that failure and no longer returns each time a health change or a folder switch re-reads it, over whatever conversation is open. An agent that will not take its recommended Effort now starts on the Effort it holds, instead of asking you to choose a default in Settings.
- **A restored conversation returns to its project.** Restoring a conversation from Settings › Archive puts it back under its own project straight away, instead of under the folders that are gone until the window is reloaded.
- **The details rail floats under 1100px.** In a window narrower than 1100px the conversation details rail no longer takes a column; it opens over the conversation from its button, so the transcript keeps its width. Wider windows dock it as before.
- **Search results and the archive name the project.** A conversation that ran in its own worktree is shown under its project's name ("shop-east") in ⌘K search results and Settings › Archive, not its worktree folder (`session-…`); the folder is on hover, and searching the archive by project name finds it.
- **Back returns to the conversation you came from.** After switching to a conversation in another project or worktree, Back (⌘[ or the title row's arrow) returns to the one before it, in its own folder, and Forward comes back again, instead of landing on an empty New session page.
- **A tidier Changes review.** A file with a very large change folds behind Show all, and that sentence, like "No diff to show", lines up with the file's name inside its card instead of touching the card's edge. The diff view options sit once in each file's header rather than in an empty bar above every hunk, and the commit view's patch notes line up the same way.
- **Cursor past its included requests reads as working while on-demand has room.** A request-quota account at 503 of 500 requests with on-demand budget left no longer reads "Limit reached · 0% left" or is refused as a seat; the on-demand budget is the headline, and the out-of-quota banner says "Requests resets in …".
- **A first launch starts on a runtime that can run.** With no runtime picked yet, a new draft moves off a runtime that is out of quota, signed out or not working onto the first ready one; pressing Add on an installed runtime while the draft's runtime cannot run also makes it the draft's runtime; and the offer to share skills and servers waits until a runtime has finished a turn here.
- **Permission modes say what they allow.** In Claude Code's Permissions menu, Auto, Accept edits, Bypass permissions and the rest each show a line saying what the agent may do without asking, instead of only on hover. Act and Plan no longer repeat a permission level's description.
- **The Help menu points somewhere.** **Documentation**, **Keyboard Shortcuts**, **What's New** and **Report an Issue…** now sit above Open Diagnostics Folder. The links open the project's own pages in your browser; Keyboard Shortcuts opens that page in Settings.
- **The Agents page points to Add a runtime.** Its line under the title now ends with an **Add a runtime** link that opens Settings › Runtimes, so a first-time person looking to add another coding program lands on the page that adds one.
- **The usage-limit card says when the limit resets.** When an agent's own refusal says when its window comes back ("resets in 1h 54m", a clock time, or the provider's retry time), the card above the composer says "Resets at …" and Wait until reset can be chosen, instead of "No reset time known" beside a message that named the time.
- **A runtime whose refusal said when its limit resets reads Limit reached until then.** For an agent that reports no usage of its own, Settings › Runtimes, the account menu, Sign in and Setup read "Limit reached" from a failed turn's stated reset time until that time passes, then clear. A refusal that states no time still changes nothing.
- **A Team waiting on a Seat's usage-limit card reads Needs you.** While the card asks what to do, the Team's header and the Seat's row say "Needs you", as for any card that needs the person, instead of "Running" and "Idle".
- **A spent window reads as a sentence, not the provider's JSON.** A turn that an agent refused for its usage limit says "… reached its usage limit. It resets at 4:19 PM." in the conversation, instead of "Internal error:" followed by the provider's raw reply.
- **Changes can stage, unstage and discard a file.** An open file row offers Stage or Unstage and Discard changes…, and each section header does the same for all its files. Discarding asks first, names the file and says the changes cannot be brought back; a new file goes to the Trash instead, where it can be put back.
- **A runtime that has answered reads Ready.** Once a runtime has completed a turn, Settings › Runtimes and the account menu no longer file it under "Not checked yet", and its account is no longer called "Unverified". If only its usage figures are old, the account says "Usage not current", and its usage cards say "Not current" rather than "Unverified", and the account menu and context panel say "Usage not current" in the same words. Setup and Sign in read a runtime that has answered as ready too, and Sign in lists it under Signed in.
- **A registry agent already installed on this Mac is offered on a new draft.** It appears in the Installed on this Mac strip with the same one-click Add as the others, without moving the words above it.

- **A failed registry read in Add a runtime has Try again in place.** You no longer close and reopen the list to ask again.
- **Long turns read calmly.** A finished turn with more than three described steps folds to one line counting what it did (commands run, files edited and read, failures), like any other finished turn. Open it to see every step as before; short turns of one to three steps still stand open. A step you declined is no longer counted as run; it is shown as declined.
- **"Revise this hunk…" reaches the message box.** On the review page it now puts the quoted hunk into the conversation's message box and puts the cursor there, instead of reporting that the box did not take it.
- **A read-only seat reads without asking.** A reviewer seat held to read now runs its own read tools and read-only shell commands without a card for each one; writes, other shell commands and network access are still refused or put to the person.
- **A command waiting for your answer no longer reads as running.** When an agent asks permission before a command, the strip above the composer says the command is waiting for approval instead of showing a spinner and a running clock.
- **The host log stops growing.** `host.ndjson` is set aside at 10 MB, keeping the two files before it and nothing older, so a desk that runs for weeks no longer fills its disk with one log, and the diagnostics bundle no longer reads all of it to keep its last lines.
- **An agent's proposed plan reads as written.** A plan from plan mode is drawn as Markdown, with its headings, lists and code, instead of a to-do list with one empty circle per raw line.
- **Right change counts on a large file.** A few edits spread through a long file no longer read as thousands of changed lines on the file view's Changes toggle; the count follows the edits, as the Changes list already did.
- **A signed-in desk checks your account only while Mobile is on.** With Mobile off, the desk reads your account when it starts and when you sign in, instead of once a minute, so an idle desk no longer keeps the account service busy. Turning Mobile on resumes the minute-by-minute check that notices a phone unlinked elsewhere.
- **File links in answers open without a line number.** A link to a whole file (`src/cart.js`, `README.md`) or to a range (`src/cart.js:12-20`, `#L12-L20`) used to do nothing when clicked; it now opens the file in Source, at the first line of a range or the top of a whole file.
- **Terminals say what they are.** A terminal's shell now starts with `TERM=xterm-256color` and `COLORTERM=truecolor`, so `clear`, `tput`, `less` and test runners work and keep their colour instead of printing "TERM environment variable not set."
- **Seat a model whose id has a slash.** `--seat reviewer=opencode=opencode-go/kimi-k3.1-pro` now seats that model instead of reading its last part as an effort level; the effort is the part after the last slash, and only when it is a known level (a seat with no model takes any effort word).

- **Conversations take the name their agent gives them.** An agent that names a conversation after its first reply, without announcing it, now has that name shown in the sidebar instead of the first prompt; a name you gave is never replaced.

- **Reading model options leaves fewer sessions in an agent's history.** The draft session used for option reads is reopened rather than created again, and removed from the agent's history where the agent can delete one.
- **OpenCode and Claude Code can ask you questions.** A question from either agent opens the question card, with its choices and several questions at once; your answers go back to the agent. Dismissing the card withdraws the question, as Esc does in the agent's own terminal. A question asked outside any conversation, while an agent signs in or starts, is declined with a note in the Inbox.
- **Type your own answer to an agent's question.** When the agent takes one, the question card has a field under its choices, or only a field when there are no choices. For a single answer, typing replaces the choice; for several, the typed answer goes after the chosen ones. Enter sends a one-question card, number keys typed into the field stay text, and Escape leaves a field without losing what you typed.
- **The "Edited N files" card shows what the turn changed.** A file the agent edited several times is counted once, by its net change, not by the sum of its edits. When a shell command wrote files the agent's edits do not list, the card says that more files changed and that Undo puts back only the edits it lists; Review shows the rest.
- **A conversation survives its agent process dying, and a turn cut off by quitting says so.** When Claude Code's process is killed mid-turn the turn ends with one line saying it stopped, Background tasks no longer read "1 running", and the next message (or Try again) starts a fresh process on the same conversation instead of failing with "Resource not found". A turn that was cut off (the app quit, or the process died) reads "Stopped after …" with a neutral "Stopped before it finished. Send a message to continue." instead of an unexplained "1 failed", and the resumed process keeps the model and permission mode you had picked.

- **The Browser pane no longer stays open empty.** When an agent closes its browser, the pane it opened closes with it; one you opened or used stays as you left it, and a blank page offers to reopen your last closed page or to enter an address. Closing the last tab also closes the panel instead of leaving it drawn.
- **Changes and the review page keep up with your working tree.** An edit in your own editor, a `git restore` or `git add` in a terminal, or a commit made elsewhere now shows when the window comes back, and within ten seconds while it stays in front, instead of only after an agent turn.
- **A conversation keeps its model after a restart.** A chat you never picked a model for now reopens on the model and effort its last reply ran on, instead of the agent's current default. If that model is no longer offered, the conversation says so.
- **Where your data lives, moving it and uninstalling.** Getting started now lists the folders HarnessDesk keeps, says that a backup (not a copied folder) is how to move to a new Mac, and lists what to move to the Trash to remove everything.
- **Findings left open by an approve go back to the writer.** In Write and review, a reviewer's approve that still lists open findings sends the writer back once to answer them, with a re-review before the handoff. The handoff card says how many findings are still open, and a finding you declined is not counted.
- **A security finding is never quietly dropped by a review.** A regression or security finding a reviewer marks as not blocking now stops the run for you to admit or decline in Findings, instead of passing to the approval card unseen.

- **Cleaner model picker, tables and browser tabs.** When every model an agent offers is named under one provider, the picker names that provider once and shows plain model names, and an untouched effort no longer reads as a second "Default" on the composer. Tables in answers keep their words whole instead of breaking a narrow column letter by letter. A browser tab a conversation owns names that conversation's agent between turns instead of "Runtimes".

- **Your account, desk and app icon each have their own setting.** Edit your account's display name with Save/Cancel, rename this desk under General even while signed out, and change the app and Dock artwork under Appearance. Missing account pictures use a person glyph. Room messages keep their recorded author across account switches; older anonymous messages remain You.

- **Repair an incomplete installation.** If the installed app is missing its interface, it offers Downloads and keeps update checks available instead of asking for a source build.

- **Set a separate allowance for mention assessments.** Automatic mention assessments now have their own daily allowance in Settings › Lead, separate from goal spending. They start Off until you set a cap.

- **Old quota readings no longer look current.** The account menu stops showing stale percentages as current allowance and labels the last known figures with their age. Usage refreshes through an existing agent process when supported, without starting a conversation; repeated requests share a read and failures back off. An independent account reads its own cache, and a previous login's cache cannot supply its allowance.

- **Keep steered replies readable after reopening.** Matching prose replayed in separate turns no longer repeats messages from the saved conversation. If the histories cannot be matched safely, the saved copy stays protected with its history warning.

- **Reduce retained conversation text.** Composer, conversation-menu and navigation callbacks read the current conversation when used, reducing retention of older snapshots after their text is released. When the conversation cache fills, the desk may release additional older closed conversations; their saved text is restored when reopened.

- **Stopped chats stay stopped after restart.** Finished counts no longer include retained stopped chats after reopening the desk. The Work list and recap keep their stopped status.

- **Browser tools keep working while HarnessDesk is hidden.** An agent that opened, read or clicked a page while you were in another app used to fail every browser step with "The browser profile did not become visible in time" and go looking for a browser of its own. The driven tab still comes forward, and the step now runs on it.

- **Keep reading while the Lead replies.** Holding a long scroll gesture no longer lets an arriving reply pull the conversation back to the bottom. A pending upward scroll is noticed before the new reply follows it.
- **Keep words after a clipped reply.** Quoted words and citations following incomplete Lead output no longer lose their opening fragment.
- **Continue after withheld earlier content.** Rejected text and tool content in the Lead's saved context are replaced with a durable placeholder, and the conversation shows one notice. Later requests stop re-sending that content.
- **Keep saved pins during an upgrade.** Changing how the conversation list is sorted while its history is still loading no longer loses pins saved by an older desk. Unpinning a conversation or pinning another during that load keeps the change you made.
- **Turn Lead and Mobile on from Settings.** Both pages stay available while off, and their switches apply immediately and remember your choice. Turning Lead off stops its work and keeps history; turning Mobile off disconnects phones and keeps pairings. Account sign-in stays separate. Interrupted settings offer an explicit repair. Backups carry acknowledged choices, including Off, and a failed activation reports an error on restore.
- **Settings follows the work.** Preferences, Agents, Conversations and Access group the pages in that order, with Lead under Agents and Mobile first in Access. Existing links still arrive, and every navigation glyph shares the app's hover motion, respecting reduced motion.

- **The Lead names the task it is doing.** Setting or canceling a reminder no longer leaves the previous task on its activity line. An action without its own label shows Working.

- **Keep remembered notes whole.** Angle brackets no longer consume extra space in a note’s character limit, and older saved memories remain available after an upgrade.
- **Recognize a direct reminder.** The Lead now checks “Hey Dex remember: …” like other requests to remember, including its existing safety checks.

- **Keep earlier answered messages in order.** Earlier answered reminders and follow-up messages stay in order when a step’s saved record is missing.

- **A delayed carry-on note is recorded once.** If saving the updated ledger fails after a delayed transcript marker was written, retrying after a restart keeps the original marker instead of inserting it again.

- **Ask before another attempt.** The Lead no longer uses an existing work item to bypass a retry question. A matching positive answer is used for one attempt; an unrelated message or a negative answer cannot start another chat.

- **Mention stops keep their uncertainty visible.** A stop requested from a GitHub thread is attempted once and remains in trigger history when the desk cannot confirm its effects, including after disarming or removing the trigger. Mark reviewed acknowledges the warning; it does not retry the stop. A new comment can request another attempt, and you can still stop work yourself. Trigger history keeps at most 500 identities; when protected records fill that space, new stop requests are refused until capacity is available. Older desktop and phone versions do not show the new records.
- **Stopped GitHub work stays stopped.** A mention thread’s queued Lead requests are dropped when you stop it. Requests still waiting after its issue closes are refused and recorded, while other threads and new requests keep their own place.

## 0.7.1 — 2026-11-13

Your phone now hears when something needs you, sealed so the account service cannot read it. Sub-agents show as one flow, and Stop reaches them and what they left running. A conversation or a Team seat can carry on past a usage limit by a rule you set, an MCP server can be tested from the Library, the desk can be used from any MCP client, and a GitHub comment can ask the Lead. The Lead keeps a memory, rules and reminders you can read and correct, and tells you what changed while you were away. Codex 0.167 works.

- **Your phone hears when something needs you.** While the desk is signed in with Reachable from your phone on, each phone the account linked to it gets a notification when something newly appears in the Inbox as needing you: the Lead's question, the Lead waiting on you, or a conversation or Team waiting on an approval or an answer. It names the conversation and says what it waits on, such as the command an approval asks to run. The desk seals it with that phone's own key, so the account service passes it on without being able to read it. Each item is pushed once, what already waited before is not pushed, and a phone paired only on this network gets none. A phone paired before this version receives its key the next time it connects.
- **See sub-agents as they work.** When an agent starts sub-agents, its turn shows one card for them instead of a row per call: how many it started, which are working, done or failed, each child's model, time and tokens, what it was asked, and Open for a child with its own conversation, with a line while the agent waits on them. A strip over the composer names the children still working, the sidebar shows them as rows under their conversation, and the Agents panel groups them and draws who ran when on one clock. It reads the same for Codex, Claude Code and other agents that report sub-agents, including Codex 0.160, which announces its sub-agents in a new way. A Claude Code sub-agent that runs in the background no longer reads as done the moment it starts.
- **Stop also ends a Codex sub-agent's background shells.** Stopping a conversation stopped its sub-agents' turns, but a shell a sub-agent had left running in the background, such as a server or a long wait, kept running. Those shells now end with the Stop. The conversation's own background shells keep running, as before; the Tasks panel still ends them one at a time.
- **What happened? says where each setting ended.** A setting changed several times while you were away is now one row at its latest value, such as Desk-change reports, Act, or How to talk to me, version 3, and a mode switched back to where it started is left out, so the card's places go to work that moved. The Lead's account of your absence names the same reminders the away card shows, even one cleared since. Clicking the same Settings › Lead row again from a card focuses it again, and a reminder's door into a folded Work card unfolds it.
- **DeepSeek delegations appear as sub-agents.** Spawn calls show named, non-openable members through the root turn; sends, waits and interrupts remain rows naming the member. A cancelled root keeps Stop available until the next non-cancelled ending or a Stop attempt.
- **Choose the co-author line on the desk's commits.** Settings › Extensions › Git has a Commit co-author row: the line added to each commit the desk makes for an agent, `Co-authored-by: HarnessDesk Agent <agent@harnessdesk.app>` by default. Blank adds none, and a value that is not one `Co-authored-by: Name <email>` line is refused when saved. The agent's own co-author credit is still added either way.
- **The Lead names chats by short handles.** Each chat the Lead sees gets a short name from its project and model, such as `web-opus` or `web-opus-2`, which it uses in place of the long id. A name always means the same chat, is never given to another one, and survives a restart; a name the desk does not know is refused with a pointer to the chat list, and a name reaches no chat its id could not.
- **An attachments MCP server starts with only the environment it needs.** It gets the same small set of names a connection test gets (tools, locale, proxy, certificate locations, and the system folders on Windows) plus its own configured `env`; a variable a server needs beyond those goes in that `env`. On macOS and Linux it starts in its own process group, so closing it also closes everything it started; on Windows only the server itself is closed.
- **Stop stays while sub-agents outlast the turn.** When a conversation's own turn ended but sub-agents it started were still working, the composer offered no Stop, so they could only be left to finish. Stop now stays until they end and stops them without starting a turn: a Codex conversation's running sub-agent threads are stopped, and an ACP agent whose cancel leaves its sub-agents running has its session closed and reopened in place. A message typed meanwhile is still sent at once.
- **Test an MCP server from the Library.** Each usable copy has Test connection, and the list offers Test beside its result: the app starts the server from its declaration, asks for its tools, stops it, and shows Connected with the tool count or why it failed (did not start, timed out, needs sign-in, a protocol or HTTP error), with the server's own output folded underneath. A server declared in the project's own file shows its exact command or address, and the variables that change what starts, before anything runs; the dialog names every desk variable the declaration reads while keeping resolved values private. Tests expand the supported references for the reading format, and a failed result opens its full reason by touch or keyboard.
- **A request from GitHub or a trigger reads as what it is, not as your message.** When a trigger opens a goal for the Lead, its thread showed the instructions written for the model, fence and all, as if you had sent them. It now shows one line from the desk saying what happened and where, such as "Request on pull request #12 from you", linked to the comment, with the asker's words quoted beneath it. The Lead still reads the same request as before, and goals opened before this update look as they did.
- **Stop also stops a Codex conversation's sub-agents.** Stop ended only the conversation's own turn, so the agents it had spawned, and theirs, kept working; every running turn below it now stops too, and the conversation stays open.
- **A failed turn offers the fix that helps, for every agent.** A turn that fails says what kind of failure it was and offers one button beside the reason: Sign in when the agent needs a sign-in, See when it resets for a spent usage limit or a rate limit, the agent's page in Settings when it needs an update or stopped running, and Try again, which sends the turn's prompt again, for a network or unexplained failure. An interrupted turn, a sandbox refusal and a turn the agent is already retrying get no button. Turns from ACP agents (Claude Code, Cursor, Gemini and others) now carry the kind of failure too, so a sign-in refusal mid-conversation reads as one rather than as the agent being unavailable.
- **A DeepSeek reply that waits on a helper reads as two messages.** When DeepSeek handed work to a subagent, said it was waiting and answered again once the subagent reported, both answers were joined into one message with no space between them. Each answer is now its own message.
- **Ask the desk from a GitHub thread.** Write a comment whose first line starts with `@harnessdesk` on an issue or pull request, and a trigger with `events: [mentioned]` and `opens: { lead: true }` hands your words to the Lead, which drafts a plan for you to approve. *Every time…* offers it as When someone asks @harnessdesk, with Who may ask; only your comments ask unless you choose collaborators or anyone. On a pull request a comment or a review's inline comments ask; quoted lines, code, a review summary, bots and the desk's own posts never do, and neither does a comment GitHub says was edited, or one whose edit history it could not give; those are kept in the trigger's history as skipped, with the reason. Comments are read in one repository-wide call whatever number of pull requests moved, each request's edit history in one more, nothing starts or runs until you approve the plan, and nothing is posted back to the thread.
- **Codex 0.167 works.** The app now speaks Codex 0.167.1's protocol: a Science plan and a Google Cloud sign-in are named instead of shown raw, and a model the provider does not know, or a capacity failure caused by policy, is reported as a failure rather than a busy server. Older Codex versions down to 0.145 keep working.
- **A plugin enabled, disabled or updated reaches conversations already open.** The tool bridge every ACP agent uses now says its tool list can change and tells the agent when a plugin is added, removed, reloaded or updated, so the agent asks for the list again instead of seeing the change only in a new conversation.
- **The away card and What happened? list everything that moved, and each row opens it.** Besides the work that needs you, stopped or finished, they now list reminders that fired, Teams that came to need you, chats that finished, notes kept in memory and settings applied, each under its own heading; a reminder opens the Lead's Work list at that reminder, and a note or a setting opens its row in Settings › Lead. A note you kept from a proposal is now yours in Settings, not marked as the Lead's note, including ones kept before this version. The Lead's Work rail now lies over the thread instead of beside it whenever the window, less the sidebar actually drawn, cannot fit both, so it no longer squeezes the thread at 800–900 px with the sidebar open. A long card over the composer scrolls inside itself, keeping its title and Dismiss in view, instead of pushing them above the page. Clicking the same reminder again reopens the rail at it; a row whose note was forgotten or whose reminder was cancelled since stays in the list but no longer opens; and a morning brief that only lists notes and settings no longer pushes "Nothing new."
- **The Lead's words agree with what the desk shows.** After you apply a settings change, the Lead's very next reply knows it, even when it looks something up before answering, and it stops bringing up memory you kept, since the thread's Kept line already told you. Counting what waits on you, it uses the Inbox's own number, its open question included, and lists the same things it counted. Asked when it last summarised, it says how long ago in the desk's words (2h ago) instead of just now. A reply that looks something up partway no longer opens twice with the same lead line, and on the phone the Lead points you to the Inbox or Work tab to open a Team instead of sending you to the desktop. Asked what happened while you were away, it gives the window and the spend the away card shows, lists the reminders that fired in it, and can link the Teams, chats and work it names.
- **The Lead stops retelling its settings and summarising every exchange.** A reply now counts as having shown the Lead its settings even when it was written from a tool turn, so it stops bringing them up unasked; its summaries leave settings, rules and memory out, and a pending memory proposal says when it was made. A conversation of many short questions is summarised once and then left alone for a good while, instead of on nearly every exchange, and a summary that would save almost nothing is skipped. The wake ledger no longer fills with a silent desk change every minute: collapsed, it shows the wake behind the latest reply. Asked about usage, the Lead says resets and reading ages in the Dashboard's words (in 21 d 3 h, 8d ago) and says when a stored reset has already passed.
- **A question the Lead asked stays open until it is settled.** Writing to the Lead about something else no longer drops its question from the Inbox or greys its options on the desktop: the question stays listed and its options stay live until you answer it, it expires or the Lead asks a newer one, and the Lead is told which of its questions is still open. A floating Work rail now goes away on Escape or a press outside it, as the floating sidebar does, and a Work row opens its Team or chat when you press the row itself. Keeping a memory or applying a settings proposal leaves one line in the Lead's thread, such as Kept · Fact: … or Applied · How to talk to me, version 2.
- **The Lead reads its settings as they are now.** When you edit, restore or reset a rule or a mode by hand after applying the Lead's proposal, the Lead sees the current words and value and who changed them last, so it proposes again instead of saying the change is already in force, and it no longer brings up its settings unless you ask or one changed since its last reply. Each message you send keeps whether it came from your phone or the desktop, so the Lead's directions follow the device you are writing from, even right after it proposes a change. Its replies and Settings no longer show proposal ids such as s1: Recent changes reads Applied from Dex's proposal. What happened? is now a button in the Lead's top bar, so the Work rail no longer covers it at narrow widths.
- **The Lead's thread no longer goes blank after a toast.** A page with a composer showing, such as the Lead's, reserved room under itself for a toast that already sat above its composer, which lifted the composer and grew again until the thread had no height left and only a reload brought it back. A Lead reply with no links of its own now links the Teams and chats its words name, as the phone does; the wake ledger sits after the latest reply instead of at the top of the thread; and the thread keeps following a new reply when the browser moves the content down itself.
- **Rule and memory changes keep their history.** A Lead proposal to add a line to a rule section shows the words the section will hold, with the added line marked, so it reads as an append. A section's history ends with its shipped words and Restore, so a first change can be rolled back, and every save, a restore included, appears in Recent changes at once. A paired phone now receives each section's recent versions and the shipped words, so it can show earlier wording and what changed. Settings and the proposal cards call the Lead by its chosen name, as the phone does. After Forget, memory history says what was forgotten and what each earlier change did instead of only no change.
- **Usage reads the same on the desktop, the phone and the Lead.** The Lead's allowance summary now gives the figures read through another sign-in that the Dashboard draws for an agent, instead of saying it has no data, and says Not reporting for an account that answered with nothing, as Settings › Runtimes does; the desktop and the phone decide Not reporting by the same test. The phone's agent, allowance and session rows carry the key of the mark the desktop draws for each agent, so the phone can show the same icons. Ages round down everywhere (14h 50m reads 14h ago), and the phone counts the same sessions as the Lead's desk summary.
- **The Lead says a reminder once, and you can clear one.** A reminder the Lead has told you about is marked said when its reply is written, so it is not repeated on every later turn, and a fired reminder in the Lead's Work card has a Clear button that takes it off the card and out of what the Lead is told. Older replies that showed raw JSON or tool tags, and older reminders shown as your own message, now read as the Lead's words and as a Reminder line.
- **The Lead asks before it tries stopped work again, and does what your answer says.** One stop of a chat is now enough for the Lead to ask before another attempt, even when you asked for one. Picking an answer that says to change nothing no longer starts a chat. The Lead knows you stopped a chat the moment the stop lands, including from the Work list.
- **The Lead knows whether you are on your phone.** It no longer tells you to press Apply or Keep on the desktop when the card is on your phone too, and the desktop's settings cards name the Lead by its name, as the phone's do.
- **No tool tags in the Lead's replies.** Tags a model sometimes writes as text when it means to call a tool are removed before a reply is shown, on the desktop and the phone.
- **An account that has to sign in stays marked through an outage.** When an account's usage source said it needs signing in and a later read failed for another reason, such as the source being down, the card lost that mark or went away, so a conversation carrying on past a usage limit could pick that account. The mark now stays until a reading or a fresh answer from the source replaces it.
- **Seats can ask another agent.** A Flow role may say `ask: { seats: [...], times: N }`, and its seats get an `ask_agent` tool: one question to one of the named agents, answered once. The desk opens that agent hidden from the sidebar, Teams and search, in the caller's checkout, held read-only and declining any approval it raises, then deletes the conversation once it answers. The answer appears in the caller's transcript under "Asked" and the agent's name. Each seat gets `times` asks per run, kept across a restart; a question or its context over 16 KiB is refused, an answer over 32 KiB is cut and marked, and an answer that takes longer than `timeoutSeconds` (300 by default) is refused. On a trigger's Goal the ask counts against that Goal's budget, read from the asked agent's conversation before it is deleted; an agent that reports no usage, or a final total below one read earlier, leaves the spend unknown and refuses the next ask; a missing one is repaired only by a recorded reading from the end of the asked agent's turn, and a reading the record hands back again is never mistaken for a reset; the cap is checked again right before the question goes, and a question withdrawn while it is being sent is not sent. Insight counts the consult under the seat that asked. Anything the asked agent hands work to is held read-only too. Only an agent whose adapter can be held read-only is asked; whether each agent's read mode truly prevents writes is still to be recorded agent by agent. A person's own chats, seats whose role says nothing about asking, and the asked agent itself never get the tool.
- **The Lead's Work list names everything its header counts.** A Team or chat that needs you and that no item of the Lead's work holds, such as a Team someone else started, is listed under Needs you with a button that opens it, so "1 needs you" and the list agree; a paired phone receives the same rows in `workWaiting`. The Work badge counts the open items plus those rows, and a Team is one Team whether the Lead's work names it by its board or the inbox by its goal, so neither the badge nor the list counts it twice. A desktop reply now shows the same Team and chat links under it as the phone does, when the reply names a Team by its board. A thread you were reading at the bottom follows a new reply even when the window was in the background as it arrived, and a Not sent warning goes away once you clear the words it was about.
- **Every usage surface lists the same accounts and says the same word.** The Dashboard, Settings › Runtimes, the phone and the Lead's allowance summary all list each agent you track, leave out one you stopped tracking, and say Not reporting for one that was asked and gave no reading, where the phone said Unknown and left some out. Just after the app starts, before the first read has finished, no agent is called Not reporting, and a read that failed still says Unknown. When one agent's read fails, the others still show and a silent one is still called Not reporting, where one failure had hidden every reading and every Not reporting card until the next refresh. An agent added while the app is open is read at once and is not called Not reporting until its own read is back. A silent agent's card says Not reporting once, in its chip, with one line saying nothing came back when it was last asked, instead of a dash, a second "not reporting" and a sentence claiming the agent never reports. A cached Dashboard reading says the time it was read. When the Lead suggests the account that resets soonest, it says that this is only the order to use them in rather than presenting it as a note some screen shows. An 80% or 95% usage notice leaves the bell and the phone once a newer reading puts the window back under the line or in a new cycle, whether that reading came from a refresh or from opening the app, instead of staying for days with a countdown that no longer matches; a notice from before this release leaves only once its own agent has been read again.
- **An agent's mark draws on every card.** The Codex mark on a Settings › Runtimes usage card drew nothing, so the name sat a mark's width in from the figure and the note under it. A copy of the mark in a page kept open in the background held the gradient every other copy pointed at; each copy of a mark now has its own, and every line of a plan card starts on the card's text edge.
- **Settings search finds the Lead's rows, and the window says Settings.** Searching Settings for mention, autonomy, memory, reminder, quiet hours and the Lead's other rows finds Settings › Lead, and opening Settings from a Lead thread titles the window Settings rather than after a chat you are not looking at.
- **A conversation that reaches its usage limit can carry on.** It continues on another account of the same agent, or in a new conversation with another agent, after asking you or by a rule you set in Settings. The card over the conversation offers Switch now, Wait until reset and Stop, each once or with Always do this; Settings › Permissions › When a usage limit is reached sets the rule for every agent, and each agent's When an account runs out can follow it or set its own. The switch is marked in the conversation. (Agents that do not report their limit are not covered yet.)
- **A conversation that carries on past a usage limit says so where you read it.** When a conversation moves to another account or agent, waits for a reset or stops, a line in the conversation names where it was and where it went (agent, account and model), why, and when the limit resets. A conversation handed to another agent links to the new one with Open, and the new one links back with Earlier history; a stop that found the conversation open elsewhere links there. The phone shows the same line. Accounts are named by their label, never by an email address.
- **Use the desk from any MCP client.** Run `harnessdesk mcp` as an MCP server (for example `claude mcp add harnessdesk -- harnessdesk mcp`) and an agent can see your Teams and runs, wait on a run, and read cards. Starting work is off until you turn on Let MCP clients start work in Settings › Permissions › MCP clients, and then counts against a daily number you choose; runs it starts carry an MCP chip.
- **A Team or Flow seat that hits its usage limit can carry on.** The seat's usage limit notice in the Team view offers Switch, Wait until reset and Stop, following the same rule as a chat, and "Always do this" makes the answer the rule. A switch seats a replacement for the same card on another account or agent. Another account picks up the same conversation; another agent is handed the work so far, without the recent turns for a blind reviewer. A replacement is never on a provider the run needs this step to be independent of, and the notice says which ones it skipped and why. A run at its budget is not switched. While the question is open, the seat's card is not handed out again.
- **A reminder is said even while the Lead waits on you.** A reminder you asked for that comes due while the Lead's thread waits for you, after a failed request, a summary or a plan you have not decided, is now written at its time as the Lead's message and recorded as said, and the thread goes on waiting where it was. It used to stay unsaid and read Missed an hour later.
- **Open a prepared prompt from a link.** A `harnessdesk://new?repo=…&prompt=…` link brings HarnessDesk forward with a new chat in that project and the prompt in the composer, marked From a link until you edit or send it. It never sends, and a repository that is not already a project on your desk gets Open this repository first instead.
- **The menu bar shows the agent you are using.** Its figure was the least left across every agent, so one plan spent for weeks read 0% for weeks. It now shows what the current agent has left, or when it is back (↻4d) once it is out, names that agent when you hover, and checks it in Usage. With no reading it shows the mark alone.
- **A reminder is said when it is due, and shown as the desk's.** A reminder you asked for wakes the Lead at its time instead of up to a minute later, shows in the conversation as a Reminder line rather than as a message from you on the desktop and the phone, and the Lead writes the reminder to you even when its conversation is summarised in the same turn. The Work list says Said once the Lead's message was written; if it was not, the Lead is woken once more, and if that also says nothing, or an hour goes by, the reminder reads Missed and the Lead is told it never reached you, instead of Fired as if it had.
- **The Lead knows what time it is, and summarises less often.** Every Lead request carries the current date and time in your time zone, so "how long ago" is answered from fact. Desk changes the Lead lets pass no longer fill its conversation, which was what made it summarise itself several times an hour on a busy desk, and a summary is written against the work list as it is now, so it no longer keeps facts that have changed. Settings › Lead shows when the last summary was made, as the phone does.
- **The Lead's questions wait for your answer, and both surfaces show who answered.** A question at the end of a report the Lead made on its own was refused as expired the moment you tapped an answer, on the desktop or the phone, and nothing was done. It is now answered like any other question. A question with no deadline waits until you answer it or the Lead asks a newer one; the older one then reads Replaced by a newer question, and its buttons do nothing. Once a question is answered, its buttons go inert on both surfaces with the choice marked and one line saying who answered, on which device and when; an expired question keeps its buttons, inert, and says nothing was done. The open question is an item in the bell and the phone's Inbox, counted in what needs you, and it leaves both when it is answered, expires or is replaced.
- **Ask the Lead to change how it works, and you decide.** When you ask the Lead to stop reporting desk changes or to write its reports a certain way, it proposes the change to that setting or rule section instead of keeping a note, as a card under its reply with Apply and No, on the desktop and the phone (new words for a whole section, or a line the phone had to hide part of, are applied on the desktop, where you can read them in full). The card says what changes and when: a mode at once, a rule's words at the Lead's next conversation epoch. Nothing changes until you press Apply, and Apply is recorded as your change; words you edited since the proposal are never written over. The Lead says only what the desk recorded about a proposal or a reminder, never that it asked before, that you declined, or that it reminded you when it did not. A chat you stopped reads You stopped it in the Work rail, the digest and the Lead's replies, and once you have stopped a piece of work twice the Lead asks whether to continue the last chat, start fresh or drop it before it tries again, and asks again after each later stop.
- **The Lead only says it remembered something when it did.** Asking for the same thing again while it still waits for your Keep shows the one proposal again under the newer reply, marked Asked again on the desktop, instead of the Lead saying it was already recorded. After you decline, forget or undo a note, the Lead no longer claims to have it, even when it wakes on its own for desk activity, and when you say it again it proposes it afresh and may mention you declined it before. A note and its opposite ("never…") are no longer taken for the same note. A memory file the desk cannot read no longer stops the Lead when it wakes; the wake goes on without the memory status.
- **The away digest opens what it names, goes away everywhere at once, and says who stopped a chat.** Each item in While you were away opens its chat, Team, pull request or decision card. Dismissing the card on the desktop or the phone dismisses what it showed on both: anything that happened after the card was built is still told, and a longer card a phone holds keeps what the desktop never showed. A chat you stopped, from either the desktop or the phone, reads You stopped it, and one the Lead stopped names the Lead; only a stop the desk did not see made says it was stopped without saying by whom. The card now reads like the side panel's cards, with its title, group labels and rows on one edge, and it sits below the last message instead of over it. When more happened than the card lists, it says that dismissing clears those too.
- **The Lead picks up open work instead of starting it twice.** Before the Lead starts a chat, the desk compares its title with the open work in the same project, and with work whose chat was stopped in the last day. Words like "retry", "attempt 2" or "2nd try", and a bracket holding only such words or a count like "(#2)", are set aside, and a message you both quoted loosens the match. On a match the desk hands that item back instead of starting. The Lead names it and offers to continue there, or asks with Try again and Not now before it starts another attempt on the same item. Work that finished does not count, so a recurring task starts fresh each time. Stopping a chat the Lead started is an ordinary stop: the item reads as stopped on the Lead's next turn, and nothing waits on a Resume. A newer attempt on the same item decides how it ends, so an earlier stopped try no longer closes it.
- **Reminders you can see and cancel.** A reminder the Lead sets is a scheduled entry with its due time, listed under Reminders in the Lead's Work card and in Settings › Scheduled tasks, each with Cancel. One you asked for fires once when it is due, even in quiet hours. One the Lead set for itself, while checking on work or during a trigger, mention or scheduled run, is marked Check-back and waits for quiet hours and your autonomy settings. The Lead only says a reminder arrived after it fired, and says so when it is late. A reminder on work that is already closed is refused with the reason. A paired phone gets the same list in `work.reminders` and cancels through `lead/reminder/cancel`.
- **A Lead message in a worker chat reads as the Lead's after a stop.** A chat the Lead started and that was stopped and reopened showed "[Request interrupted by user]" and the raw desk envelope as one bubble from you. It now shows the stop where it happened and the Lead's message as Sent by the Lead, on the desktop and the phone, and a reopened chat shows its history once, with its thoughts and edits.
- **A cleared Lead draft stays cleared.** Emptying the Lead's message box and coming back to the page shows it empty, rather than the words you had deleted.
- **See what the Lead is doing while it works.** The live line under the conversation says the step the Lead is on, such as Reading your work, Starting a chat or Writing the reply, and the phone reads the same words.
- **A failed usage refresh no longer wipes what you knew.** When an account's refresh fails after a good reading, the Dashboard card, the Plans table and the phone keep showing the last figures with when they were read, marked stale and saying the refresh failed, instead of Unknown or a dash. A prepaid balance whose refresh fails keeps its last amount too. The order of the cards, the sidebar strip and the recommendations still never rely on a failed reading.
- **Which account to use first, and why.** When an account's window is about to refill with most of it unspent, the Dashboard's What is left line and Settings › Runtimes say "Use … first — its Weekly has 70% left and resets …". The Lead answers "which account should I use first?" with the account, its reset time and how old the reading is, and the phone receives the same recommendation. The source line under a card that says where its reading came from now lines up with the rest of the card.
- **Everything in a side-panel card lines up with its title.** Group labels and older-items lines in the Lead's Work list, What happened?, Flow settings' Rules, a run's Run again and Conversation not kept lines, Seats and Workers rows, and a plugin panel's buttons, tables and trees sat against the card's border or 4px short of its title; they now start on the same edge as the title and the rows. A group's label reads as a quieter label of the rows under it, sits closer to them than to the group above, and rows in a card no longer draw a rule from border to border. A plugin panel's text actions are small buttons with their words, where they were icon-sized squares whose label spilled out to the left.
- **The Lead answers again after it summarises its conversation.** The first request after a summary stopped the Lead before it was sent, so every message and every Resume failed with "stopped unexpectedly" while nothing was spent. The Lead now records which memory that conversation reads without being stopped for it. Each stop and each failure the Lead recovers from is written to the desk log with the step where it happened. When the Lead stops twice in a row at the same logged step, it says so and points at the desk log instead of offering Resume again; sending a message still tries again.
- **The Lead's questions and links read as they should.** A question the Lead asks with options shows as one-tap choices wherever it sits in the reply, never as raw JSON, and while it is open a repeated request waits for your answer instead of starting work. The chats, Teams and work a reply names show as links under it that open them, and only when the desk has what they name. Chats the Lead starts never take the Bypass permissions you saved for your own chats.
- **One inbox, one count.** The bell lists what needs you (the Lead's open question, chats and Teams waiting on you) above the notices it keeps, and the phone lists the same inbox with the same count, so the two no longer say "1 needs you" and "0 need you" about the same work. The Dashboard's badge counts only accounts you must act on, and the number of conversations is counted the same way everywhere.
- **Stop from the Work rail.** Each item's ⋯ menu has Stop, and a stopped chat reads Stopped rather than idle. Waits name the Lead you chose, and sending a message scrolls the thread to it.
- **A request to remember words aimed at an agent is refused before the model sees it.** Nothing enters the thread, and the composer says why.
- **See who changed the Lead's autonomy and rules.** Each switch and each rules section keeps its history of who changed it and when, and a settings change names what it changed. The Lead can read how full its own conversation is, the same figure Settings and the phone show.
- **Usage and pacing in Settings › Runtimes.** Each agent's page shows its accounts' usage and pacing with the same card as the Dashboard. The phone shows figures borrowed from another sign-in apart from the agent's own, and lists the armed comment triggers beside its Mentions.
- **One line in a chat the Lead read no longer stops it for good.** A worker's output line that the desk had clipped to `authorization: …` was taken for a credential, so the desk refused every Lead request after the Lead read that chat, wrote each one off at about $0.23 and told you to send a message, which failed the same way. A value that is only a placeholder (`…`, `***`, `[redacted]`) is text now; any other value still counts, in any script. Anything in the conversation that does look like a password, key or token is replaced with a short notice before the request is built, so the rest of the conversation still goes, and the desk log counts what was held back without saying what it was. A request the desk refuses before sending costs nothing, the desk log names the check that refused it, and the Lead says the request was not sent and what to do instead of that it is waiting for you; the Lead window carries a `failure` with the reason code and that sentence, so a phone can say the same. The wake ledger shows a failed request as failed, not as stayed silent. A Lead already stuck this way answers the next message you send after the update.
- **Choose what the Lead does on its own.** Settings › Lead has a table with Off, Observe and Act for each thing the Lead does without being asked: reports of desk changes, nudges for a quiet run, scheduled goals, answers to comments that address it, and the morning brief. Observe does nothing but writes what the Lead would have done to its record, so you can see a setting before you turn it on. The desk enforces every row; the Lead cannot change one. A paired phone shows the same table with working switches.
- **Write how the Lead works with you.** Three sections of your own words, "How to talk to me", "What to delegate and to whom" and "What counts as done", each with View full prompt, Reset to default, a version history you can restore from, and a "Default updated" note when a new build changes the shipped words under an edit of yours. An edit reaches the Lead at its next conversation epoch, never in the middle of a turn, and cannot widen what it is allowed to do. A paired phone reads the sections.
- **Your messages are never left waiting behind the Lead's own work.** The Lead starts at most three runs a time on its own (from a schedule, an issue, a comment, a stuck run or a desk change), and starts none while the account's allowance is nearly spent. A message you send is never refused by that limit, and the Lead is told why when it is.
- **A goal's deadline stops new work.** A goal with a deadline gets a report from the Lead after 80% of the time has gone. When all of it has gone the Lead starts no new round, chat or run for that goal and is no longer woken for it, but still answers you and says the time has run out.
- **The Lead keeps a memory you can read and correct.** What the Lead reads at the start of every conversation (Core, at most 6 KB) and what it searches when it needs to (Archive) now live in Settings › Lead › Memory, with who wrote each note, how much of Core is used and every change in History with Undo. When the Lead wants to remember something it proposes it, and the proposal waits under its reply with Keep, Edit and No, on the desktop and the phone; Keep the Lead's notes without asking lets facts and lessons skip the wait. A proposal that reads like an instruction, carries a secret or quotes a tool's output is refused. The Lead can search its Archive and its whole past conversation with you, including parts already summarised. Once a day a small model merges the Lead's duplicate notes and moves ones unused for 60 days to Archive; your own notes are never changed, a tidy that would lose more than a third of what the notes said is refused, and one Undo puts everything back. Export saves the memory as JSON, and Forget all removes every note and every saved version. Notes kept before this update carry across unchanged.

- **The Lead tells you what changed while you were away.** After half an hour away the Lead's conversation opens with one card of what finished, what waits for you and what stopped, the same on the desktop and the phone. Settings › Lead › Morning brief sends the same card once a day at a time you choose (off until you turn it on, never during quiet hours), and What happened? in the side panel shows the last day on demand. A question the Lead asked with a time limit now shows Expired · nothing was done and can no longer be answered; an answered one shows who answered it, from which device and when.
- **Ask the Lead from a comment.** A new trigger kind, `on: mention`, reads comments on issues and pull requests that address the Lead's name, or the trigger's own `handle`. Only the arming account, collaborators if you choose, and the people and bots the trigger names can ask. Each request is checked against the trigger's rules first and then judged by a small model, and every decision shows in the trigger's history with the reason and a Re-evaluate button; the phone lists them read-only. A new mention trigger only observes: it records what it would have accepted and opens nothing until you choose Switch to act. Accepted work stays one thread: a later comment that addresses the handle on the issue or its pull requests joins the same work, a comment asking it to stop (`@dex stop`) stops what is running and says what it stopped, and the thread closes when its pull requests merge or close, or when its issue closes if no pull request was opened. Each assessment counts against the Lead's spending limit.
- **`@dex stop` also stops the Lead's plan for the thread.** A comment that asks the Lead's work on an issue or pull request to stop now stops the Lead's plan that the thread opened, the same way Stop does: its running Teams stop and no later step of the plan starts, including a plan you have not approved yet. It never stops a run you started yourself or another trigger's work on the same issue, and the decision says what it stopped. The request and the Lead's plan for the same issue or pull request now show as one item in the Lead's work list, linked to the comment that asked.
- **A pull request repair no longer stops to ask you for nothing.** When the Lead was in the middle of a reply just as its reviewed repair was being pushed, the push stopped and waited for you to resume it. It now goes ahead.

- **Use the account that resets soonest.** An agent with several accounts can take them in the order their allowance refills, so what would expire unspent is spent first; the Lead starts its chats there too and says which account. An account with most of a window unused and that window about to refill says "Use it first", on the desktop and on the phone.

- **The Lead keeps a list of the work it started.** Each piece of work you ask for becomes one item across its chats, Teams and pull requests, grouped as Needs you, Working, In review and Done in the Lead's side panel and on your phone. A second start of the same work is refused and points at the open item. Close an item with Done or Drop; its chats and Teams are left as they are. Work the desk can no longer follow for a week moves to Done as stopped, so the list never fills with work nothing can finish.
- **The Lead keeps long conversations.** When the Lead's conversation fills, the desk replaces its earlier part with a summary the Lead writes, keeping what you asked for, what was decided, the work in hand and the facts it learned. Your later words always win over the summary. The thread marks the place with Earlier conversation summarised, and View shows the summary, on the desktop and the phone. Settings › Lead shows how full the conversation is and how much of each request the provider read from its cache, and Summarise now does it on request; so does an item in the Lead's menu. Settings says when your latest messages alone fill the conversation. Requests reuse the provider's prompt cache, so a steady Lead costs less per wake.

- **Review threads settle by outcome.** After a repair round, a thread the fix addressed is resolved without a reply, and a suggestion the agent declined gets one plain sentence, once, and stays open. A bot reviewer's threads on one pull request are settled in at most three repair rounds; a person's are not capped. Both show in the project's Git record.

- **Idle conversations read back whole.** A conversation an agent replays from its own store, such as an OpenCode one, keeps its replies, its thinking and the turn times the desk recorded, on the desktop and the phone. It no longer says recent activity is still being saved when nothing is.
- **Quitting, the conversation list and a following transcript stay steady.** A step that fails while the desk quits no longer leaves the next start thinking it crashed. Reading a conversation's history, as the phone does, no longer moves it in the list. A newly opened conversation keeps following the latest reply until you scroll, and a jump from the map stays where it landed. The built-in Agent files open from the running desk, and a file that fails to read tries again on its own, and again when you come back to the window.

- **Manage conversations from your phone.** Rename, archive, unarchive and pin the desk's conversations; delete those whose agent moves them to the Trash. Pins follow you between the desk and phone.

- **Pins show on the desktop.** A conversation pinned on the desktop or the phone now reads Unpin and sorts first in the sidebar, and unpinning it from the desktop works. Pins saved by an earlier desktop carry over instead of being dropped.

- **Select conversations together.** Cmd-click or Shift-click rows to pin, unpin, archive or delete a selection. Shift+Space toggles the focused row too.

- **New marks work you have not seen.** A conversation gets a New dot when a turn finishes off screen. Opening it, including in the reader on the right, clears the mark.

- **Simulator input on Intel builds needs an Intel-capable Xcode.** With an Xcode whose simulator frameworks are Apple silicon only, the Intel build's simulator input is unavailable; the app stays usable.

- **Ask in chat keeps the removed text you selected.** An editor redraw or scroll no longer replaces the quote with an older selection from the current file.

- **Read another conversation on the right.** Open a conversation as a live, read-only transcript while keeping the current conversation and composer in place. Closing the reader leaves that conversation open.

- **Stop ends a DeepSeek conversation's subagents too.** A subagent DeepSeek Harness started kept running after Stop, and its result reached the conversation after the stopped turn where nothing showed it. Stop now closes the conversation once the turn has stopped, which ends the subagents, and opens it again at once, so the next message carries on with the same history.

## 0.7.0 — 2026-11-08

Every installed plugin runs in a process of its own and reaches only what you granted. The optional Lead becomes a conversation that starts, follows and wraps up work, with a right rail for its plan and spend, and your phone reaches this Mac away from home, reviews work and starts sessions. An agent's accounts take turns, usage reads one standing everywhere, and simulator tools no longer need the mouse.

- **Each installed plugin runs on its own.** Every plugin you install gets a process of its own, so a crash or a hang stops only that plugin, and it is held to what you agreed to when you installed it: if its manifest changes afterwards, it stays off until you install it again. What is installed is the manifest you were shown: if the source changes between reading it and confirming, the install is refused, and **Update from source** now shows the new manifest before it installs.
- **An installed plugin reaches only what you granted.** Its process cannot read outside its own folder, write files, open connections, start programs or signal other programs by itself; HarnessDesk does those for it, within the permissions you agreed to. Where no runtime can confine it, it runs as before and the plugin host says why. A plugin package with a link leading outside it is refused at install.

- **The first conversation waits for a stored key.** When an agent must be told to use its stored key, a conversation no longer opens before that switch settles.

- **Control a simulator without owning the mouse.** On Xcode 27, simulator tools use a bundled native helper for taps, long presses, swipes, timed drags, pinch and rotation gestures, US-layout text, keys and physical buttons. Input and its screenshot stay on the chosen device. When native input is unavailable, taps alone retain the previous Simulator-window `cliclick` path; newer input tools refuse. Software-keyboard show/hide, device rotation and deterministic lock report that they are not yet verified.

- **The iOS Simulator tells you what setup needs.** Check Xcode selection, its license, iOS support and simulator runtimes without changing them. When Xcode still needs its first launch to install components, the diagnosis says so even if the simulator tool is not yet available. Simulator tools can name a device when several are booted, boot without opening a window, and read or change light and dark appearance; screenshots identify the device and original pixel dimensions. Appearance changes say whether they applied.
- **Claude Code conversations can branch, take direction mid-turn, and keep a goal.** The bundled bridge is updated, with the source conversation’s read ceiling preserved when branching.

- **Wrap a Lead's Teams from your phone.** Once you accept the Lead's result, each of its Teams offers Wrap up: the desk closes it with its own receipt and keeps every branch. Two Teams of one goal are named by their plan step, a worker's question the Lead already asks you is listed once, and the result card says which commits to check and which the review read.

- **The Lead's spending limit is Off by default.** Set one in Lead settings or from your phone. A plan the Lead drafts never goes past a limit you set, and a plan you approved keeps its figure. An untouched $1 limit from an earlier version becomes Off; a figure you chose is kept.
- **The Lead keeps answering in long conversations.** When the Lead spoke first, or a conversation grew past what one request holds, every later message was refused before it was sent. It now sends the latest turns that fit, and a request that could not be sent says nothing was spent.

- **The Lead waits, then asks when a delegated chat gets stuck.** It retries on the provider’s reset clock at most twice, then offers retry, move to another available agent with the original request and progress, or stop.
- **Lead calls work done only with evidence.** Reviews that say “should work” no longer pass, and checks that could not run ask for another check instead of a pointless repair round. Repairs focus on what failed.

- **One answer to what needs you.** Lead and phone work lists share the desk’s stages for answers, reviews, blockers, working and queued items. A Team ready to accept, a stopped Team and a failed session now count as needing you.

- **Answer the Lead with a tap.** Questions offer short choices with a recommended pick, while you can still type your own answer. Chats the Lead starts include your original words below its brief.

- **Chats the Lead starts say what they are for.** A chat the Lead starts is named by the task it was given, not "Lead message from …", and your phone lists a chat the Lead directs as the Lead's until you take it over. The Lead names a chat by its task when it tells you about it, never by an id.
- **The Lead always answers your message.** When a desk change arrived in the middle of your turn, the Lead could finish the work you asked for and say nothing, which left your message looking unanswered and let Resume start the same work a second time. It now always replies once its work for your message is done. Resume after a failed or silent turn also tells the Lead which chats it already started, so it does not start them again.

- **Review work from your phone.** Conversations show your words without desk context wrappers, with bounded, scrubbed command output and diff lines. New sessions can start on any ready agent and choose its model and effort.

- **Lead works when running from source.** Development startup fetches the same verified runtime bundled with the app, and continues if the download is unavailable.

- **Your phone reaches this Mac away from its Wi-Fi.** With your HarnessDesk account signed in, turn on Settings › Account › Reachable from your phone. Paired phones then connect through your account when they are not on the same network, still end-to-end encrypted, and the pairing code works away from home. Reachable says Connected, Connecting… or Can’t reach HarnessDesk, and Settings › Phone says how each phone is connected.

- **The Lead page has a right rail.** It shows the goal, its plan step by step, the workers the current step seats and what the goal has spent against its limit. The dollar and round limits move from under the composer to the rail's Spend card; its toggle sits in the top bar, and the rail stays open until you close it. With no folder open, the page greets you by the Lead's name with Open folder instead of a warning.

- **Settings, the right panel and the dashboard draw each group as one card.** Groups sit on the main ground with a clear edge, Settings labels line up with the main column, and counts and times read a clear step quieter than prose. Settings › Appearance › Surface adds Sheet, which lays the same groups flat with a line between them.

- **A Team page opens on its name and what it can do.** The Team's name and Stop run… sit above the tabs. Statuses such as Running, Default or Pro read as words instead of tinted pills, and the session and Team panels show their facts as icon rows.

- **An agent's accounts take turns.** Settings › Runtimes lists an agent's accounts in the order they are used, each with its plan and what is left. Move up and Move down reorder them. *When an account runs out* chooses Use the next account, Ask me or Stop. Use the next account moves new sessions to the next account with room and says so once; open conversations stay where they are.

- **Sign-in states read the same everywhere.** Sign in needed, Not working and Not checked yet replace the older mix of wording across the sign-in sheet, Settings, the usage strip and the tray. Opening sign-in from one runtime shows only that runtime.

- **Hide account addresses.** A switch in Settings › General shows accounts by name only, in the seat menu and on account pages, for sharing your screen.

- **Signing out of an agent account is on its page in Settings.** The seat menu now only switches accounts; signing out of HarnessDesk stays there.

- **Hidden, closed conversations can release cached transcripts.** The desk verifies its saved copy before releasing a body and restores it when needed. Active work, drafts and unconfirmed activity stay protected; unavailable history is reported rather than presented as empty.

- **Automatic PR merges check the review target again.** A changed destination or an older unbound review requires a fresh PR review. Queued and uncertain submissions stay unresolved until a merge is observed; a person may need to inspect or complete them outside the app.

- **Usage says one standing per account, everywhere.** The Dashboard card, Plans and the phone read the same Ready, Low, Short, Out, Overdrawn or Unknown, so an account is no longer Out on one page and Ready on another. Pace is a time ("Runs out ~3:10 PM, before its 4:50 PM reset"), a spent account says when it is back, an overdrawn balance says so, and a spent model says the others still work. Overview's What is left names the account to start on.

- **Saved extra accounts survive without a credential file.** Their status is checked when the agent runs; removing an account whose identity cannot be verified leaves its agent or system credentials in place.

- **Saved approvals end when a goal enters Following.** Their audit history remains available, and a revised plan cannot clear an unresolved worker audit. Unreviewed orphan requests require explicit Resume.

- **Worker approval recovery uses one fence across live and stored state.** Repair hand-backs retain uncertain changes, repair refreshes preserve Resume revisions, and older renewal journals remain readable. Diff actions say View changes.

- **Saved worker approvals recover safely after interruption.** Revoke and Resume survive restart, including older journals and rules whose filenames no longer qualify. Normal automatic answers no longer flash Needs review, and the diff reader distinguishes confirmed answers from changes needing inspection.

- **Unacknowledged saved worker approvals keep their diffs for review.** The diff reader marks uncertain changes with Needs review and retains them after Revoke. Requests cancelled before sending no longer leave the goal waiting; an automatic answer in flight no longer interrupts an admitted start.

- **Lead chat holds stay protected when project folders change.** Temporary read failures offer Try again and recover without clearing holds, including after repeated failures. Hand back releases the chat’s hold across project changes. An unavailable folder explains how to restore access.

- **Account status keeps the last accepted sign-in mode.** A refused key switch no longer erases it, and successful sign-in or sign-out updates it.

- **Overview seat states and costs stay readable in narrow panes.** Facts move below the name when they need more room.

- Messages the Lead sends into a chat now say so, and you can take a chat over from the Lead and hand it back. Temporary control-read failures retry without asking you to reset your holds.

- **Removing a worktree warns about ignored files even when Git hides untracked files.** A Git setting that leaves untracked files out of status no longer hides them from the confirmation.

- **An unanswered browser sign-in returns to its choices.** After five minutes without an answer, an agent's browser sign-in stops waiting and offers its sign-in methods again, without signing the agent out.

- **Overview counts the turns it knows.** When some days' turns are missing, Overview shows the partial total and leaves out a trend it cannot draw, and the heatmap's today ring stays in place while it scrolls.

- **Flow thumbnails keep loops clear of other arrows.**

- **Renamed files no longer create a false ignored-file warning.** A staged rename whose original name starts with `!! ` is no longer mistaken for an ignored file when removing a worktree.

- **Cleaning up saved accounts keeps the right files.** Duplicate saved identifiers no longer make cleanup remove another account's folder, and a folder still used by a retained account is kept.

- **Accepting a Lead result no longer fails while the Lead is re-reading.** A click that lands in the moment the Lead takes its result back to read new observations waits for it and is made on the same result when it comes back unchanged; only a result that actually changed asks you to look again.

- **Card evidence fits on one row.** A compact observed status opens the recorded facts and their details.

- **Changing a hand-off draft's project folder sets where it starts.** The Add menu now honors the chosen folder while keeping the hand-off context.

- **Trigger drafts stay open when their project folder becomes unavailable.** The selected project is retained while Flows are reread, so a draft does not move to another folder or disappear during recovery.

- **A late Codex process exit no longer disrupts its replacement.** Restarting while the previous process drains keeps replies and shutdown with the new process.

- **Lead respects a reached round allowance without losing its child.** A running round can finish, and the next round is stopped at the allowance even if the limit changes while a request is being admitted.

- **Open Teams use less CPU.** The desk no longer asks git the same questions about the same project folders over and over while it reads evidence and findings, and asks where a branch stands only after it has moved: a measured Lead run started about a third as many git processes and finished in under half the time.

- **Detached conversations can find their own pull request.** Omitting the number in view, checks, review or comment uses that conversation's unique recorded open PR. Ambiguous cases still ask for a number; detached updates remain refused.
- **Lead can repeat an approved plan, take a second look at a stop, and warn at 80% of its allowance.** Manage repeats and their last runs in Settings; raise a running goal's limits directly while keeping every publishing decision separate.

- **Backup restore counts what it saved.** A runtime configuration saved before setup fails is counted as restored once, rather than skipped or counted twice.

- **Input patch previews keep their content and leave unknown lines blank.** Later file headers no longer appear as edits, and previews without reported locations no longer invent line numbers.

- **New worktree explains when repository information is unavailable.** Unread facts no longer claim the folder is outside Git.

- **Lead is a conversation first.** Ask questions directly, or ask it to start, read, message and stop ordinary chats in its project. Simple tasks no longer need an implementer and independent reviewer. Reviewed work keeps its approval gates; setup problems explain what to change instead of repeating Resume.

- **The phone can reach older sessions and control ordinary conversations.** Paired phones page active and archived sessions, and the Run grant allows starting a session, replying and stopping a turn while keeping the desk's session settings. Approval answers still require Answer.

- **Saved face shapes appear correctly at startup.** Faces wait for their saved shape, and remain visible if the initial connection fails.

- **A large saved attribution history no longer crashes the desktop.** Obsolete checkpoints are removed within a bounded recovery pass. If retained history still exceeds the budget, capture pauses for that project, keeping its observations and leaving sign-in, capture controls and normal conversations available. Backups report omitted histories and continue with healthy projects.

- **A replacement Agent shows its own installation details.** Removing and re-adding an Agent no longer carries over the previous Agent's cached version or a late installation check.

- **Account sign-in says when the service is unavailable.** A server failure now explains that the account service is unavailable and asks you to try later, instead of reporting that the desk could not reach your account.

- **Source builds can sign in against staging.** `pnpm app:staging` launches a separate local desk with the staging account service selected explicitly.

- **Sign in to your HarnessDesk account from Settings.** Approve the named desk in your browser, then manage its name, linked phones, sign-out and account deletion separately from agent accounts.

- **The optional Lead plans and follows work from its own conversation.** Enable it to review plans and allowances, steer workers, and follow reviewed pull requests and repair requests.

- **Lead runs in the desktop app.** The app carries a Node 26 LTS for the Lead's restricted process and uses it when its own runtime cannot block that process's network. Where no runtime can, Lead says why it is unavailable.

- **Pair a phone on the local network without an account link.** With local phone access enabled, Settings › Phone shows a code to scan; allow each phone at the desk and remove it from the same page.

- **Git writes have one recorded path.** Approve pushes and steer an agent's own push through HarnessDesk, with a pinned project repository, PR and project Git records, and global or project preferences. Heads written elsewhere appear as Outside and name no one.

- **Saved conversations open reliably during brief database contention.** The desk waits for a short lock when opening its conversation store and safely coordinates concurrent upgrades.

- **Turn edits show their reported location.** Files outside known open workspace and conversation roots, or whose location is unknown, are labelled in the turn card and Changes pane. Git still reports the current working tree separately.

- **Back and Forward stay reachable in a narrow floating sidebar.** The drawer keeps the history controls inside it while the covered content is inactive.

## 0.6.1 — 2026-10-23

Customize brings Skills, MCP and Plugins into one place, agent sign-in reads what each agent actually reports, and Git, file and lane operations stay inside the folders they belong to. Lane removal and stalled network folders no longer hang.

- **Customize brings Skills, MCP and Plugins together.** One sidebar entry replaces Library and Plugins. Skills use readable two-column cards with a short reach count; runtime scope, search, a compact list and an explicit runtime comparison keep deeper management close without filling every card with icons. Settings sends skill management to Customize and keeps Hooks on its own page.

- **OpenCode stops reading “Signed out.” after you sign back in.** After signing out from Settings, signing in again outside HarnessDesk now shows the account in Settings without having to open a session first.

- **A paused or capped run keeps saying why while its cleanup finishes.** When a budget cap or a pause stops a run, the run shows that reason until the interrupted work has been cleaned up, instead of switching to a generic “waits while its interrupted work is cleaned up” message, and it is not held a second time in the meantime.

- **Git LFS repositories keep working.** A repository whose files go through a filter you have set up in your own Git configuration, such as Git LFS, shows only real changes in status again, and a new lane can be cut from it.

- **A stalled network folder no longer slows the rest of the app.** When a project's drive stops answering, its files report that the drive isn't answering right away, and the app's other file access carries on.

- **Files with more than one name on disk explain why they cannot open.** Reads and previews refuse these files, and saving one still asks for a separate copy so the other names are kept as they are.

- **Removing a lane with a running dev server works.** Files a dev server or build tool keeps writing in ignored folders, such as `node_modules/.cache`, no longer stop a lane from being removed unless a name, type, size or mode changes, and a lane whose folder stops answering is refused after twenty seconds instead of hanging.


- **Agent sign-in reads what the agent actually reports.** A missing API key is shown as a sign-in refusal with the agent's own sign-in methods, a refusal stays visible while the CLI is asked again, each row reads its identity from its own home, OpenCode shows the account its own credentials name, an unavailable agent says so before its account check finishes, and a starting agent reads "Starting".

- **Undo and rollback stay inside the repository.** A file change a turn recorded is applied only inside the repository it came from, and restored files keep their byte order mark. Workspace reads and saves stay inside the folders you opened, notes no longer wait on a named pipe, and linked Agent sources accept only files.

- **Git reads the app makes on its own run only Git.** Status, history and checkout reads turn off programs, hooks and filters a repository configures, keep sparse checkouts, and show ordinary changes in a repository with an incomplete `.gitmodules`.

- **Removing a lane confirms exactly what will go.** The confirmation changes when anything inside the lane changes, including files added under ignored folders, and removal is refused when its contents cannot be read. Card commits no longer pick up renamed work that was already there when the card was claimed.

- **A paused or stopped run finishes stopping before it resumes.** Cleanup after a budget stop stays pending and is retried until it succeeds, including after a restart, and a paused Flow waits for it before dispatching again.

- **Approval answers reach only the conversation that asked.** An answer that arrives after its conversation has closed, or one that names another conversation, no longer releases anything.

- **Teams, Settings and the Git views get ten small fixes.** Seat marks on Team cards no longer overlap, recovery banners fill the New Team dialog, the Graph column header is no longer clipped, wrapped Teams no longer add project rows, Settings no longer names a data folder that may be wrong, and the draft location shows its hand-off folder.

- **A Team's evidence stays readable after its checkout is removed,** and a second copy of the app that cannot start no longer stops the first one's tool gateway.

- **The Agent card keeps its row gap in the built app,** the same as in development.

## 0.6.0 — 2026-10-21

A Team opens on its recorded Work, Settings reads calmer and behaves the same
everywhere, and the account and macOS menus stay compact. It also carries
everything listed under 0.5.4, which was never published as a build of its own.

- **A Team opens on its Work.** The Run's frozen Flow leads the page, a short list of recent activity sits beneath it, and Full record expands the whole history in place. Tasks groups the Board and Findings; Chat offers combined and Split layouts. A destination you chose last time is restored.

- **Approvals and questions live in the Team's Chat.** They sit at the end of the thread with the composer and its draft still below, name the Seat that asked, and link to that Seat's conversation; Work keeps a single link with the pending count.

- **Starting a Team is one compact dialog.** Write the task, pick a Flow, and set each role's agent, model and effort from the node itself. A candidate that cannot start keeps its exact reason and a way to fix it, and a folder you have not opened before is refused rather than guessed.

- **Agents are a searchable catalogue of reusable roles**, filtered by source, with each role's purpose and its seating facts kept apart. Team cards show a short status instead of a whole refusal, with the full text one click away.

- **Settings lines up, and its controls behave alike.** Add a runtime sits beside the page title, the notification guide folds away until you want it, long descriptions in dialogs wrap whole and scroll from the keyboard, and the plugin list keeps what it had, with a Retry, when a refresh fails.

- **Profile pictures follow their chosen shape.** Plated artwork is clipped inside round faces and keeps the selected square shape where requested.

- **The account menu stays compact as accounts grow.** Accounts and usage have their own flyouts, with the working account's name beside its matching quota; choosing a crashed current runtime still restarts it.

- **The macOS Usage submenu keeps icons close to their labels.** Sign-in and usage rows share standard brand icons instead of reserving an empty meter-sized column.

- **Dropdown menus keep ordinary explanations on hover.** Reasoning levels and switches stay on one line, alongside a shorter Direct route and Git patch action. Model and mode comparisons, paths and consequential differences remain visible.

- **Restore the macOS menu bar icon from View › Show Menu Bar Icon.** The choice survives restarting an isolated desk. Its native menu stays compact, with usage and sign-in actions in one submenu; choosing an account's usage opens that account's dashboard.

## 0.5.4 — 2026-10-20

Development sessions start in their own worktree and branch, agents that cannot
start say exactly what is missing from the moment a desk opens, Antigravity
holds a second Google account, the Library keeps your place, and toasts move out
of the way of the composer.

- **New development sessions start in their own worktree and branch.** Local remains an explicit choice; an opened linked worktree or repository subfolder keeps its selected location. Each session keeps its own browser tabs and sign-ins, even when sessions share a checkout, and updating a PR refuses a different branch. Team sidebar rows now expose their actions on right-click.
- **A Team's seats are listed under it in the sidebar again**, and a conversation that is working shows a spinner.
- **Flow card diagrams line up, and the Run view reads cleaner.** Every step in a card's diagram is the same width on one centre line with centred labels (a Flow whose cards were moved still draws whole), a step waiting on you no longer shows "0ms", and a long revision in a Run's facts is shortened in the middle instead of running out of its column.
- **A conversation keeps its name after a live refresh**, in the command palette and every other session list, and an unavailable runtime or a model route you cannot use keeps its menu row at a steady height. An agent that declares its own mode options now has the chosen mode applied to the right option.

## 0.5.3 — 2026-10-18

- **Toasts sit at the bottom right, just above the composer when one is showing**, keeping page controls, Send and the model picker clear.
- **An agent run through a package runner (`npx`, `uvx`) says what is actually missing when the runner is not on PATH** — whether startup discovery finds the absence or a start attempt fails, the failure names the runner and what provides it (Node.js, uv) instead of offering the agent's own install command, and a required CLI that is installed but too old no longer reads as missing.
- **An agent whose program or required CLI is missing shows Not installed when a fresh desk opens**, instead of Ready until its first conversation.
- **A runtime is checked again when the shell's PATH arrives during startup discovery**, so a newly findable program no longer stays Not installed until its page is opened or the desk restarts.
- **Back to Library returns to the section and filters you left.** Leaving Changes always landed on Skills and reset the filter and search; Back now steps back to the Library page it was opened from, and each section keeps its filter, search, chip and list-or-matrix choice while the window is open.
- **Skill pages show which files can run or contain binary data**, and when a sourced skill was installed or last updated.
- **A Team's page action now lines up with its tabs.** The action beside View on a Team's Run and Findings tabs (Stop run…, Decide this run) stood two pixels taller than the tabs and View beside it; it now stands on the same control height, so the compact tab row reads one line. New `control` button size, beside `sm`.
- **Opening a Team reliably clears its blue mark**, including news from an earlier Seat and activity whose inbox save is still arriving.
- **An agent whose program cannot start appears under Needs attention** — failed spawns stay remembered after a restart, and startup discovery checks unused agents that support it before a session asks them. Settings › Runtimes shows the failure reason on its row.
- **Antigravity can hold more than one account** — Add another account asks you to name the account, then makes a second row over a folder of its own, with the token kept in that folder so two Google accounts stay signed in side by side. An empty name uses “Antigravity 2”, “Antigravity 3” and so on. Each account keeps its own conversations and can be removed on its own, which asks it to sign out and moves its folder to the Trash.
- **Starting a Team now says, under each seat, which of its Agent's skills and servers will load and names the ones that won't.**
- **The Library's counts match what is on screen.** A chip or filter count now follows the Declared by choice, so its number is the number of cards choosing it will show; "Never fired" shows no number at all until the stored conversations have been read, rather than counting every skill as idle.

## 0.5.2 — 2026-10-17

Skills open as pages in the Library, a Team's sidebar mark now tells waiting
from news, and agents that could not start, are signed out or keep their
sign-ins elsewhere report it quietly and correctly.

- **A skill opens as its own page.** Choosing a skill in the Library shows its definition beside Update, Loaded by, Source, Files and Cost, with one banner per problem above both; Remove, Resolve copies and Install to… are in the page's More menu, each previewed first. The skill sheet is gone.
- **An OpenCode row reads its own sign-ins** — OpenCode 2's sign-ins, kept in its own database rather than `auth.json`, now name the providers on the row, and a row with its own data folder reads only that folder. Its page no longer offers `opencode auth login` for such a row, since OpenCode 2 signs that command into its default folder; it says so instead.
- **Team marks distinguish waiting from news.** Orange means someone needs your answer; blue means unseen activity, an ended Run or work ready to wrap. Opening the Team clears blue across windows. After this update, finished Teams show the blue mark once. Unchecked finished cards keep their Board reason and get a quiet Overview count without raising attention.
- **A background task whose command shows nothing is still named** — a command made only of blanks or display breaks shows as "Shell" instead of an empty label or a bare "…", and no title keeps an invisible blank at either end.
- **Drafts explain why Send is disabled** while the runtime starts or is unavailable, with a short readiness chip and the reason on Send’s hover title; an unavailable runtime’s chip opens its Settings page.
- **Conversations whose folder is gone can be archived from their banner.** The folder name stays short with its full path on hover, and the copy action explains that it starts a conversation with a summary.
- **A signed-out agent no longer raises its raw sign-in refusal** — the agent's "Authentication required" answer, with its method names and settings path, is no longer shown as a toast, or as a warning under New conversations on its page or in General, while the desk already shows it signed out; its banner and Accounts card say it. A refusal from an agent shown as signed in is still reported.
- **An agent that could not start no longer reads Ready after a restart** — one whose program was missing, would not report its version or was too old is checked again in the background as the desk opens, so Settings › Runtimes lists it under Needs attention with its reason instead of Ready until its page is opened.
- **An agent's account commands answer for its own row** — status, sign-in and sign-out run with the environment the row starts the agent with and the copy of the CLI its start chose, so a row that moves the agent's home shows and signs out its own account, not the default one.
- **What the Library changed now has its own page**, reached from the Library's menu or from the toast that follows each change, instead of a list at the foot of the page.
- **Agents nobody has asked yet say "Not checked yet"** instead of "needs no account here", and are listed as Ready. Antigravity's Gemini API key is a key field the agent switches to, and its Agent Platform method shows the setup step it needs instead of a button that could only fail.
- **Skills are cards under filter chips.** The Library's skills page is now a grid of cards with filter chips (All, Needs you, One runtime, Nobody) and an Add skill menu; the problems stay on the card, and the list view is replaced by cards and the matrix.
- **Side by side browser tiles reach the bottom** behind the floating shared composer and comparison decision card, like conversation tiles, with no surrounding fade; gaps between and beside the cards pass clicks through.
- **Team tabs sit close under the top bar**, with View on the same line and less space before the tiles; narrow panes scroll the tabs while keeping View in place.

## 0.5.1 — 2026-10-17

Conversations now start without a project, with a managed Chats folder behind
them, alongside clearer runtime choices, readable background-task titles and
fixes to menus, page alignment and Team receipts.

- **A conversation can start without a project.** Send creates its own folder
  and puts the conversation under Chats in the sidebar. No folder clears a
  project choice without losing the draft; Settings › General lets you change
  the Chats folder for future conversations. Returning to a chat restores its
  saved workbench, and hand-offs from chats get a fresh folder.

- **Page sections read as headings.** Page section headings are a size larger
  and bolder, so the groups on the Teams, Agents, Library and Plugins pages
  read as headings rather than labels.

- **Pages and cards line up.** Page titles share the sidebar wordmark's line.
  Git history, profile faces, empty cards and background-task output keep
  their insets, long table labels truncate inside their cells, and a browser
  tab keeps its close button inside the tab beside its text.

- **Runtime names the program; Agent names the role.** The composer, Settings,
  Library, history and account controls use Runtime for what runs a
  conversation. Agents and Team roles keep their own names.

- **Runtimes are easier to add and recognise.** Add a runtime shows what is
  on the machine first, with Browse more… opening the third-party registry.
  Runtime faces keep a consistent colour across pages, Library marks stay
  apart, and Usage charts match their runtime faces to their legend colours.

- **New Team keeps model choices within reach.** Runtime, model and effort
  open in the same choice menus as the composer. An automatic Seat offers
  its runtime's models straight away; choosing a model or effort pins that
  Seat. Escape closes the picker before the dialog.

- **Skills stay readable and within reach.** Settings keeps Skills and
  Extensions in the same place while runtimes load. Library leaves out
  reserved skill folders and skills with only empty definitions, keeps those
  with a usable copy, and formats descriptions' inline code and Markdown.

- **Background tasks show the command you recognise.** Titles leave out a
  shell wrapper and leading folder change when the command is clear, keeping
  the original command when shortening it would change its meaning. Long or
  multiline commands stay on one title line without becoming an empty label
  or a bare ellipsis.

- **Menus keep the next choice open.** Closing one popup no longer steals
  focus from the menu opened next. Keyboard focus gives rows the same fill
  as pointer hover, refused menu rows remain readable by keyboard, and menus
  and pickers share their entrance and exit motion.

- **Repository controls wait for the facts.** The composer's place control
  and a conversation's repository actions stay available while Git facts are
  unread. A folder known to have no repository leaves those actions out.

- **Team receipts scroll to the end.** A receipt taller than its pane keeps
  its last lines reachable.

- **Read-only review Seats can load their tools.** A Claude Code Seat held
  to reading can load the desk's review tools without asking for editing
  access.

- **The headless host explains its options.** Help prints usage and exits,
  and an invalid argument reports the problem before opening a desk.

- **Stopping the app lets its runtimes close.** A stop or interrupt signal
  follows the app's ordinary shutdown, giving its runtimes time to dispose
  before the window exits.

## 0.5.0 — 2026-10-16

Flows now have their own page, with a canvas for building the work a Team will
run. Getting there brings one shared New Team dialog, a window that keeps
cards beside the work, files you can edit beside the conversation, and
reviewed skill bundles, faster history and verified Team outcomes.

- **Agent and model logos in their own colours.** Claude, Codex, Gemini,
  DeepSeek and the rest are drawn in their makers' colours wherever a logo
  appears. A logo on an account's coloured face or ring still takes that
  colour, and a maker with no colour logo stays in one colour.

- **Flows have their own page.** Browse cards with mini graphs, then build,
  connect, edit and save a Flow on its canvas. Its rail holds the selected
  step, rules, triggers and recorded Runs. New Team opens the same dialog
  everywhere, with a task, Flow picker, role choices and dry run; starting
  from a Flow keeps its current edits. Flows and Triggers leave Settings.

- **One bar, with cards beside the work.** Sessions and Teams share the same
  title menu and tool doors. Conversation facts, plans, background tasks and
  folded Trajectory stay in a separate rail; Terminal, Changes, Browser and
  Files open in a full-height pane that can swap with main. Git history lives
  with Changes, page controls start in the page body, and narrow windows float
  the rail while a tool takes main's place.

- **Diffs show the changed words.** Long lines wrap by default, modified words
  carry a stronger tint, and the view-options menu remembers wrapping, word
  highlighting, whitespace filtering and multi-file navigation choices.

- **Notices share the composer's plate.** Cards keep their tile centred beside
  wrapped copy, stack long action groups below it, and mark failures with a
  left bar. A success tone confirms completed actions.

- **Faces are round.** Agents, Team members, senders in a chat and your own
  seat are now drawn as filled circles, so a Teams card with four agents shows
  four faces instead of a strip of cropped squares, and someone no longer looks
  like the square tile of a plugin or a file. An account is a hollow ring in its
  colour, so the account beside your face never reads as a second face. Square
  faces are still one choice away in Settings › Appearance › Faces, and a desk
  that already chose square keeps it.

- **Teams shows what needs you.** The page is a board with Needs you, Working
  and Ready to wrap columns, searchable across projects. Cards show the ask,
  current step or outcome, the Run's path and its Seats. Wrapped receipts fold
  below Ready to wrap, and narrow windows stack the columns in reading order.

- **Icons move.** Sixty-nine of the app's icons — the bell, the gear, the
  copy, the chevrons, the refresh and retry arrows, the pin, the lock and
  more — now play a short motion while the pointer is over the button, link,
  menu row or tab that holds them, and rest when it leaves. An icon with
  nothing to click around it stays still, and so does every icon when the
  system asks for reduced motion.

- **Accounts name the key actually in use.** When an agent's own credential
  store takes precedence over a key saved here, the account row, balance and
  key dialog agree about that order. The stored copy stays available to
  replace or remove, and the remembered build keeps those readings consistent
  after restart. The dialog explains when that copy can be used instead.

- **Teams opens at once on a busy desk.** The page reads recorded usage only
  for the Teams its open tab shows, with one read of the usage sources for all
  of them rather than one per Team, and leaves wrapped Teams alone until
  Settled is opened. Settled no
  longer asks for every Run and review again each time one arrives, and a
  wrapped Team's review is not read at all. Time in a state rolls over to hours
  and days (`47m`, `5h`, `2d`) instead of counting thousands of minutes.

- **One composer for a Team's visible Seats.** Side by side sends one message
  to everyone on the grid, or to the Seats picked with `@`, and Chat keeps it
  once. The room draft follows between Chat and the grid; a single tile keeps
  its own composer. Approvals remain in each tile, clear of the shared box.

- **The first screen keeps its text box.** Describe the task before choosing
  a folder; Choose folder lives in the composer toolbar, and Send asks for
  one when it is still missing. Cancelling keeps the draft, and a dismissed
  picker cannot send a later message. Installed agents can be added from a
  compact row. Details leaves out unknown permissions and an empty Plan.

- **New conversations start with careful defaults.** Workspace editing and
  the agent's recommended model and effort are the starting choices, with
  defaults in Settings › General. Your explicit picks win. A refused or stale
  choice stays visible with a way to clear or replace it; a failed refresh
  cannot silently start a conversation with a different choice.

- **Permissions and planning have separate controls.** Permissions keeps the
  agent's access levels in one composer slot; Collaboration mode holds Plan
  and Act when the agent offers them. While planning, Permissions shows the
  level Act will return to. Model, effort and the chosen permission label
  keep their width while the toolbar has room, then fold together.

- **Files have an Editor mode.** Switch from a conversation to its Explorer,
  file tabs and Preview, Source or Changes view, with the conversation beside
  the file. Save explicitly, compare an outside edit before overwriting it,
  and send selected text to the draft with Ask in chat. Review opens the
  turn's first changed file; transcript links open at their line. Removed
  lines keep one minus sign and line up with added text.

- **The sidebar reads the desk first.** Conversations started or continued
  here come from a local index, fifty at a time, without waiting for every
  agent's history or a repository scan. Team conversations stay beneath
  their Team. Older conversations whose folder is unknown wait under No
  folder while the desk tries to recover it, keeping their first-ask names.

- **Projects keep a short, roomier list.** Each project shows five Teams and
  loose conversations, keeping the selected row visible; Show more opens
  the rest and Show less folds it back. Needs you and failures keep their
  marks; activity, branch, pin and unread facts stay on hover. Icons and
  trailing marks sit on the row's centre, and back and forward remain
  reachable beside the window corner. Agents, Plugins and Flows keep their
  totals on their own pages.

- **Finished Teams stay until you wrap them.** Their sidebar row says Ready
  to wrap. A Team whose project folder is gone leaves the ordinary project
  list but stays reachable through search and Teams. Forget clears the
  gone-folder count without removing its board, history or receipts.

- **Sidebar search explains an empty result.** Clear search stays reachable
  after filtering, folded matches are still counted, and removing an agent
  finishes and refreshes the search instead of leaving it loading. The
  command palette names a new conversation from its first ask straight away
  and includes file results from the chosen folder.

- **History browses conversations before adopting them.** Import an agent's
  conversation metadata on request, filter and search it in History, and
  read a cached preview without putting it in the sidebar. Continuing it
  brings it onto the desk. Imports can be cancelled and preserve newer
  names and archive choices; cached previews can be cleared separately.

- **Remove has an Undo.** Remove from HarnessDesk takes away the desk's copy
  and keeps it through the Undo window. Delete everywhere is a separate
  confirmed action, offered only when the agent can delete its source, and
  says where it goes. Either action stops an open conversation first.

- **Worktrees follow their conversations.** Archiving removes a clean,
  unused managed checkout and keeps its branch; reopening restores it.
  Uncommitted or ignored files, a detached checkout and another active
  conversation keep the folder. Discard worktree previews what would go
  and asks again if it changes. Wrapping a Team archives idle members and
  counts the ones still working.

- **Storage shows what can be freed.** Settings › Storage measures retained
  conversations and cached previews, and reviews inactive managed worktrees
  before removing them. A checkout still shown in a pane or Team tile stays
  out of cleanup, and branches remain available for reopening.

- **Reopening keeps the history you can read.** An unchanged source reuses
  its retained transcript; a failed source replay identifies the held copy.
  A refused resume leaves readable history on screen, and visible Team
  tiles reload their bodies after reconnecting. Closing conversations lets
  go of their in-memory transcripts after saving them.

- **Conversation search includes retained messages.** The desk stores turns,
  tool items and usage together and can search message text with tool output
  included when requested. A damaged retained conversation does not hide
  healthy search results, and newer-format history stays intact for a build
  that can read it.

- **Agents start when they are needed.** Startup prepares the default agent
  in the background; opening an agent's controls prepares a costly agent
  before use. Remembered model and sign-in readings keep those controls
  useful while it starts, and New Team waits for cold candidates before
  calling them unavailable.

- **A comparison starts with your choice.** Side by side makes an agent judge
  optional and defaults to You. The two attempts use signed-in agents when
  available, each with its own model and effort. `/race` opens that same
  form with the task filled in, and a new comparison opens on its tiles.

- **Attempt checks are optional.** Side by side and Mechanical contest suggest
  the selected project's test command and let you edit or clear it before
  Start. An empty command skips the check round; the dry run shows the exact
  command each attempt would run. Project Flows retain their own routes.

- **Start says what it is waiting for.** New Team and Run again name the
  inputs or Seats still being checked beside the action. A project outside
  the open workspace offers Open without losing the task or checkout choice.
  A Seat that cannot be held to its required access names the refusal and
  offers a compatible agent when one is available.

- **Write and review hands publishing to you.** The writer edits and commits
  locally under enforced editing access, then an independent reviewer reads
  the committed change. Approval opens a person step naming the reviewed
  revision and branch, where you decide whether to publish and merge it.

- **A comparison's decision stays beside its attempts.** Side by side shows
  the recorded recommendation, your pick and the confirmed merge, with
  Compare changes and the pending person choice available there. A judge's
  reviews of different revisions remain separate, so one cannot hide the
  other. Overview counts recorded attempts and names who picked only after
  that choice is recorded.

- **Merged means the destination contains the chosen attempt.** Picking,
  merging and I merged it all use the recorded attempt commit. The host
  checks that commit against the named destination branch before recording
  a merge; a refusal keeps the question open. The receipt keeps the actual
  merge commit and destination even if a checkout changes afterwards.

- **Wrap starts from the result.** Its editable summary and attempt lines
  come from recorded picks and verified person merges. A person's merged
  attempt takes precedence over the judge's recommendation; another attempt
  starts as Not kept with a reason you can change before confirming.

- **Finished Runs stop asking for finished work.** A successful landing
  completes its Run even after a retry, and Stop clears that Run's unanswered
  person steps without interrupting a later Run. Completed cards stay out of
  Needs you while independent follow-ups keep their own attention.

- **The Board keeps occupied columns in view.** Empty columns start as named
  rails with zero counts and expand in place; the badge still counts every
  card. The horizontal scrollbar remains visible at rest, and narrow panes
  keep the compact list. Running check cards stay in Working.

- **Run results use plain words.** Board tool headlines name the action;
  exact tool identifiers stay in details. A successful attempt keeps neutral
  ink when a sub-step failed, with the failure count and opened step carrying
  that fact. A stopped Run keeps its full refusal and recovery on Run, with
  Review stopped Run leading there from the other Team pages.

- **Reviews follow the checkout that finished the work.** A card records the
  writer's completion branch, including a switch and return, and a changed
  checkout refuses a stale review. Reviewing a pull request opened outside
  the Team reads that request's head. An empty review round cannot claim it
  was posted.

- **Publication states say where the review went.** This desk only names a
  review retained locally. Findings on a passed-over attempt say Not
  published beside their unchanged Open or repaired state, keeping that
  fact distinct from the attempt's Not kept result.

- **Isolated attempts can claim the same file.** Two attempts in different
  checkouts can both own the same relative path. Conversations sharing a
  checkout still contend, including when they start in different subfolders.

- **Tools follow the conversation's checkout.** Git tools, shell calls and
  branch context use an ordinary worktree conversation's own checkout.
  Switching conversations moves project tools to the folder on screen,
  including when folder reads finish out of order.

- **Each Seat can show its own browser.** A Team tile switches between its
  conversation and pages, keeping shortcuts with the focused pane. Short
  windows give the pages enough height instead of forcing four unusable
  tiles into two rows; the shared composer and comparison decision stay clear.

- **Agent edits draw as diffs.** File edits reported over the agent connection
  use the changed-files view, and running shell calls show the command while
  it runs. Board tools retain their originating Seat through permission
  checks, so a missing tool name no longer loses the desk's own request.

- **The Library installs complete skill bundles.** Add from GitHub pins a
  public repository revision, then lets you choose skills and destination
  agents. Review lists the definition, scripts and references with sizes;
  incoming runnable or binary files can be read and require acknowledgement
  before Apply. Changed previews, unreadable files and oversized bundles
  refuse before replacement, and local edits keep their backup protection.

- **Skill updates are checked when you ask.** Check for updates reads recorded
  repository origins; rows show the result and the skill detail names pinned
  and newer commits. Review fetches the current source and lists added,
  changed and removed files before Apply, with the same acknowledgement for
  incoming runnable or binary files. Origins remain visible before a check;
  checks survive an overlapping rescan but are not invented after restart.

- **A picked skill reaches the message box.** Use in composer in the Library
  and a skill chosen from the command palette return to the conversation
  before inserting the command. If no composer can receive it, the desk
  says so instead of dropping it.

- **The command line can read the Library.** `harnessdesk library list` and
  `harnessdesk library show` inspect visible skills and tool servers, their
  copies and usage. Filters narrow the inventory, and `--text` prints a
  complete readable definition or refuses without printing a partial one.

- **Conversation reports show what the agent loaded.**
  `harnessdesk session show` reads recorded skills, servers, memory files and
  agents without starting an agent, including retained epochs when asked.
  `harnessdesk run show` carries each Seat's report beside attachment
  readback. An unreported list stays distinct from an empty one, and sizes
  appear only where the agent supplied them.

- **A Flow previews its attachments before spending.** Its dry run and the
  command line show which declared attachments would load and what would
  refuse, without staging them. Removing an unused role also removes its
  completion rule, keeping the edited Flow valid.

- **Team waits reach the Inbox.** Pending person cards, picks, approvals and
  questions appear under the bell and open the Team's existing view. Repeated
  reads preserve read and cleared states; answering, stopping or wrapping
  clears the corresponding live wait, including after reconnecting.

- **Pace forecasts wait until they matter.** Dashboard keeps the forecast at
  every remaining share. Above the composer it appears after work starts and
  less than 15% of the binding window remains; elsewhere the account tooltip
  carries it. Dismissed or silenced warnings stay dismissed there too.

- **Repository actions know whether a commit exists.** A new repository offers
  its first commit. Undo on a turn's changed files is no longer offered for
  committed edits, and a stale card cannot undo them. Reopening a menu or
  refreshing a checkout reads the current repository evidence.

- **Project actions remain within reach.** New worktree appears for a saved
  repository and says why it is unavailable elsewhere. Show Terminal opens
  in the chosen project's folder even from a page, asking for a folder when
  none is chosen. Narrow composer notices put actions below their copy,
  result toasts stay above the composer, and the standing goal stays centred.

- **Pages stay in the same window frame.** Opening a page keeps the work's
  tools within reach; Settings changes the left column rather than covering
  the desk. Page titles and controls share the content's reading edge.
  Plan usage and sign-in actions live in the seat menu, background tasks
  stay with the work's cards, and the old status bar is gone.

- **Settings names the page you are on.** Each page puts its visible title
  above its description. Permissions lists agents in use first and folds
  the rest under Other agents. Buttons and tabs have more room, type uses
  lighter weights, and the composer has a softer shadow.

- **Usage keeps unknown readings unknown.** Dashboard hides Turns when no
  agent reports them, keeps a reported zero, and draws a plan with one window
  once. Plan names written with underscores read as words, and Plans filters
  wrap before squeezing the attention sentence. Sign-in guidance appears once.

- **Plugin tools have short titles.** Capabilities, plugin pages and transcript
  rows use the same action names, with full descriptions on hover or the
  plugin page. One group note explains the usual reach; only exceptions need
  a mark beside the tool. A configured default speed reads as Standard.

- **History capture leaves room for the desk.** Long attribution scans yield
  while foreground requests run and compact superseded checkpoints without
  losing recorded evidence. Wider history requests revisit earlier boundaries,
  and retained ancestry stays readable when a repository object is missing.
  Retrying a failed worktree admission closes its old capture observers first.

- **The website's Dashboard is interactive.** Explore plan spending, activity
  and time-of-day views against one fictional desk, using the same controls
  as the app.

## 0.4.0 — 2026-10-07

Teams are now something you can read and steer: a Teams page that puts what
needs you first, a Run you can follow on a timeline and on the Flow it started
with, and can stop or run again, and a `harnessdesk` command line inside the
app. Around them come a sidebar rebuilt on projects and one row grammar,
Dashboard views of what a plan paid and when the work happens, and agents that
let go of their processes sooner.

- **"Not installed" is said only when there is no copy.** Finding Codex means
  asking each copy for its version, and a copy that was there but did not answer
  (a busy machine, a launcher that could not find its `node`, a spawn refused
  under load) used to read as "Codex is not installed", with an install hint,
  and stayed that way until the app restarted. Now only a machine with no copy
  says so. A copy that is there and did not answer is reported by name with what
  it did, and the desk asks again in the background, on a short schedule from
  startup and whenever the login shell's PATH lands and changes anything,
  without holding up the window.

- **The conversation header gathers its readings on one chip.** The ceiling,
  status, background tasks, branch or folder and plan usage share a chip, and
  hovering it or moving keyboard focus to it opens one card, Conversation
  status, that names every reading in words, including those folded away in a
  narrow pane. Working and other agents' limits stay neutral; an approval, a
  failure, or this conversation's low or spent allowance takes a tone while it
  needs attention, and the other-agents count (for example "3 out") is no longer
  red. Working has a square light that stays distinct from a resting one when
  reduced motion stops the pulse, and a spent allowance names a reset only when
  one is known.

- **Quiet conversations let go of their agent.** For agents that can reopen a
  conversation and be stopped when idle, a conversation releases its live
  session when it is archived while quiet and after ten quiet minutes, and a
  finished Seat does the same, while a settled Run keeps its Seats listed with
  their conversations open for follow-ups. Closing a pane releases it too, and
  cancels that conversation's running turn and pending approvals. A working
  turn, an approval, a queued message or a running task keeps the session live,
  and opening or messaging a released conversation restores it from the agent's
  history with its picks. Claude Code and Cursor conversations also release
  their own child processes, and Gemini frees its one shared process family with
  its last conversation. In a measurement with eight Claude Code sessions, ten
  processes and about 2 GB stayed after close; now one bridge at about 133 MB
  does. Agents that cannot reopen a conversation, or cannot be stopped when
  idle, are not released after ten quiet minutes or when a Seat finishes, and
  keep their live sessions until their pane is closed.

- **A finished Codex Seat's tool servers go while other Seats keep working.**
  Every conversation of an account shares that account's one Codex process (two
  accounts, two processes), each keeping its own folder, environment, model and
  policies, and a finished Seat's tool servers go about a minute after the desk
  releases its conversation, because Codex closes an idle unsubscribed
  conversation itself. If ending the running turn fails when a pane is closed,
  the conversation stays attached for a retry. A crash or restart detaches every
  conversation of the account, and the desk reattaches them.

- **Cursor's Max mode follows what Cursor saved.** The Max mode switch now
  follows the flag Cursor saved after each turn, whatever context window the
  turn ran at; it used to switch itself off when the window was not 1M. When
  Cursor turns Max on by itself, an Auto Max chip appears beside the model name
  in the model menu and in the control's hover text, your own choice for the
  next turn is unchanged, and a choice made while a turn runs wins over that
  turn's report. Reported statuses are left out of saved presets and of the
  "Save current session" summary, and a turn finishes without waiting on a stray
  child process that holds Cursor's output open.

- **A Seat runs a check on request only when the Flow allows it.** A check must
  set `onRequest: true` for a read-only Seat's `run_check` to run it; without
  the field it stays off and `run_check` refuses, so a Flow that relied on the
  old behaviour needs the field on the checks it wants Seats to run, and a
  landing, publishing or deployment check stays out of a Seat's reach for as
  long as its Flow leaves the field off. The built-in comparison and review-pr
  Flows opt in. The host sets `HARNESSDESK_FLOW_ADVISORY` to 1 in a check a Seat
  requested and to 0 in the Flow's own check cards, so a command can refuse to
  act when it is only asked for.

- **A Run reads as a timeline.** Start, the brief, each round with its cards,
  checks and findings, and the reason the Run ended sit on one continuous rail,
  oldest first: finished steps in full ink, active work spinning, pending steps
  faint, and anything that failed or needs you in its own tone. Times and
  durations sit above each title, and an unknown one is left out rather than
  guessed. The header keeps the Run's state, start, elapsed time, round budget
  and Seat cost, and says partial when a cost is incomplete. Earlier Runs are
  restored and can be chosen beside the Run's name (a Team started by a trigger
  lists them on its Runs tab instead), and an observed pull request opens from
  the header.

- **A Team started by a trigger keeps a Runs history.** Its Runs tab lists every
  recorded start newest first, with subject, state, reviewer answers or
  findings, duration and start time, searchable and filterable by All, Running,
  Needs you, Settled and Stopped, and it keeps your search and filter when you
  open a timeline and come back. The bar shows the trigger's source and whether
  it is Armed, Off, Changed, Refused or Paused, and the header shows today's
  starts and the spend against the machine's daily dollar cap. Pause every
  trigger (Resume every trigger once paused) acts on one press, with a note on
  the page saying that it holds all triggered work on this Mac and interrupts
  its turns and checks, and Edit the trigger opens the project's declaration.

- **Runtimes shows what each runtime costs to keep running.** Settings ›
  Runtimes gains a Process cost section listing the runtimes that hold
  processes, with process count and resident memory including descendants,
  refreshed every five seconds while the page is open; a measurement that fails
  or is unsupported says so. Recycle stops an unused running runtime, and open
  conversations, work and in-flight reads prevent it. A runtime's own page
  carries the same section, where an idle runtime says Not running, and looking
  never starts one.

- **An Agent can narrow a Seat to named tool servers.**
  `runtime-servers: [docs]` in an Agent file selects servers already configured
  in the Seat's runtime (names are case-sensitive); `[]` switches every native
  server off, and omitting it keeps the defaults. It cannot enable a disabled
  server, and an unknown name or an unsupported runtime refuses the Seat before
  it opens. The choice is frozen in the Seat and shows on the Agent card as
  Native servers, and Extensions › Reload and plugin installation are held while
  such a Seat is open, each notice saying how many conversations hold it. Codex
  0.160.0 or newer only.

- **Warnings from a conversation that is still opening are kept.** A warning an
  agent gives while a conversation is still opening, before the app has
  registered it, shows once in that conversation's first turn instead of being
  lost; the newest 20 per conversation are held, and any warnings still pending
  for a conversation closed before it registered are discarded. An empty
  conversation that holds only notices still shows its explanation beside them.

- **The Board keeps its columns readable as the pane narrows.** Columns run
  Needs you, Working, In review, To do and Ready (To do used to come first),
  with Set aside only while it holds work, and open columns keep at least 220px.
  As the pane narrows, Ready and then To do fold into named rails with their
  counts that open in place; when the columns no longer fit, or under 760px,
  they share two rows; and under 600px the pane switches to a compact list
  grouped by state, with the Board choice disabled and saying why. The
  thresholds measure the scroll body's content width, so a scrollbar appearing
  cannot flip the layout.

- **The Board has a List.** Board · List puts the same jobs in a framed table
  with a Filter jobs box, state pills with counts and a view menu for sort
  (Needs you first, Most recent, Job title) and columns (Assignee, State, Pull
  request, Checks, Changes, Updated). A stale or unknown fact keeps its
  qualification, and a finished job whose evidence is still being read says
  Checking evidence. Rows keep their verbs: Put back in play on finished,
  set-aside or stopped jobs, Answer… or Pick an attempt… on a person's step, the
  rest in the row's menu. Empty evidence columns start hidden and secondary
  columns yield to the pane's width, and the files a job owns appear under its
  title and are searched.

- **A sent message keeps what you typed, even a pasted wrapper.** The desk now
  records where its own prefix ends when it sends, and only that prefix folds
  beside the message as Context added; text you paste that looks like the desk's
  context wrapper stays in your bubble. Wrappers an agent's own app adds still
  fold as Sent with your message. When the first thing you type is a pasted
  wrapper, its first line now names the conversation; before, it was read as the
  desk's own and the conversation took its label or the words after it. Messages
  sent before this release and agent-owned history keep the old layout rule.

- **A read ceiling holds across resume, and an asked one refuses writes.** A
  Claude Code Seat held at Read keeps that ceiling when its conversation is
  resumed, loaded or forked, after a restart, while already open, or while a
  read is loading it; a conversation busy with a turn refuses it until the turn
  finishes. On an agent only asked to stay at Read, the desk refuses edit,
  execute, mode-change and unknown-kind permission requests before a person or
  an automatic approval policy can allow them, with a transcript notice that the
  tool was refused by the Read only ceiling; read, search and think keep their
  ordinary approval.

- **`pr_create` no longer mistakes a pushed branch for an unpublished one.** A
  branch pushed without an upstream, or one that inherited an upstream such as
  origin/main when it was checked out, used to read as unpublished. The tool now
  asks the remote (origin, or the first remote) for the branch's own copy: no
  copy refuses with the usual "has not been pushed" message, a copy at HEAD
  proceeds, and a copy that is ahead or behind refuses with the commit counts
  and asks you to reconcile them. It never pushes or changes the upstream.

- **A card's unfinished work survives a restart or hand-back.** The snapshot of
  paths already dirty when a card was claimed is kept when the claim is released
  and reused for the same conversation in the same checkout for up to 24 hours,
  so `commit_work` and the finish check still count that work (another card
  claiming the checkout discards it); when the work predates the new claim, the
  commit answer names up to 20 committed paths and counts the rest. A Seat can
  take back its own deliberate block (`release_claim` with `blocked: true`) with
  `claim_work` by id, while a person's block stays held, and a Flow hands a
  blocked card back without spending the unfinished-turn limit, at most three
  times per Seat per hour, and then the Run stalls naming the card.

- **A Team has one frame.** Overview, Run, Board, Chat and Findings are tabs
  under a compact bar that carries the Team's title, state, member faces and
  target revision; the faces open membership, narrow windows fold the tools into
  More, and Wrap is offered on Overview only once the Team is ready. The Team no
  longer has a left rail of its own, so the app's sidebar is the only left
  column.

- **A Seat's file tools stay in its own checkout.** The desk's `read_file` and
  `list_directory` now read the calling Seat's checkout, and the editor and
  context providers stay there too, so a Seat on a project's main checkout no
  longer moves into the open linked worktree and a Seat started in the checkout
  that holds the opened subfolder follows that subfolder. Before, a Seat's
  relative read followed the folder the desk had opened last, so with several
  Teams running it could land in the wrong checkout. A path outside the Seat's
  checkout is refused ("the checkout this call runs in"), and a conversation in
  the open project still reads the project as opened. A Seat whose lane is gone
  falls back to the opened worktree, and a restarted desk re-admits a kept Seat
  on the main checkout. Plugins' `ctx.fs`, `ctx.editor` and `ctx.workspace`
  follow the call too; hooks and slash commands do not yet.

- **Run details and Steps open in the dock.** The brief, Seats, recorded pull
  request and Run facts, and the Flow's steps taken or not yet reached, sit in
  the same right-hand dock as a conversation's inspectors, with the same tabs
  and the same move, expand and hide controls. Selecting a timeline row shows
  its recorded detail there without opening the transcript: a card's input,
  handoff, findings, review and Seat cost; a check's command, folder, timeout,
  exit mapping and latest output; a person's step with its declared outcomes.
  Facts a Run did not record are left out and named together once, and leaving
  the Run puts the dock back as it was.

- **Accounts of one runtime tell themselves apart.** When two or more accounts
  of a runtime are signed in, its face carries the account's initial in the
  corner (two letters when initials collide) from 24px up, in Dashboard › Plans
  as elsewhere; smaller faces keep the account tint and a title naming the
  account, and a face that totals several accounts carries no initial.

- **Agent-written pull request text is signed with the Team role and Seat.**
  Descriptions, reviews and comments carry a signature such as Reviewer · round
  2 · the agent, model and effort · via HarnessDesk; comments were unsigned
  before. Settings › Plugins › Git has Description, Review and Comment signature
  templates (placeholders include `{role}`, `{round}`, `{team}` and `{seat}`),
  and a blank one turns that kind off. A description keeps the latest Seat for
  each role and agent pair, up to eight (a ninth drops the earliest added), so a
  fixer's edit keeps the writer's credit; text you write yourself is never
  signed. Card commits also carry the running agent's own co-author line beside
  the desk's, for agents that supply one.

- **Glyphs keep one meaning each.** The robot marks a saved Agent in the
  sidebar's Agents entry, the Agents window, the palette and Save as an Agent…,
  where a book used to; the book now means only an Agent's written brief. A
  sub-agent wears the robot with a ↳ badge at the bottom-right, and its hover
  title names the parent conversation. Hand-off wears a forward arrow, a
  conversation wears stacked bubbles, and a stale fact wears a clock with an
  alert. Settings › Runtimes and the palette's Runtimes entry use a server
  glyph.

- **Tables, lists and Settings rows share one anatomy.** The face and the
  control are centred on the whole row, however many lines the copy takes;
  headers, labels and row heights come from one set of sizes; and numbers align
  right in tabular figures. Git's history is one accessible table with resizable
  columns: PageUp and PageDown scroll it without moving the selected commit,
  long ref chips shrink to leave the subject room, group labels carry counts
  ("Remotes · 3"), and merge commits read in secondary ink. The Library's List
  view is a table of Skill (or Server), State and Loaded by; State reads Ready
  or the one thing to fix, such as "Empty on disk", a refusal that names the
  agent, or "2 copies differ", Loaded by shows faces only for the agents that
  load the entry, or None, and below 600px wide the table becomes list rows.

- **Dashboard › Plans shows one reading per row.** Account, Status (Ready, Low,
  On overage, Out, Not reporting), Left and Resets, with a Details button,
  replace the separate Shape, %, Amount and ≈ Turns columns. Left is a bar and
  percent for a window or allowance, the prepaid amount with an approximate turn
  count for a balance, the remaining budget for a metered key, and "No limit"
  for a free tier; shape filters show "All · N" and only non-zero counts, and
  meters read "N% left" with resets as "in 3 d" or "in 2 h 14 m". Project usage
  is a table of Goals or Agents with Runs, Seats and Cost, labelled Last 30 days
  or Last 24 hours. It reads each Team's Run history in batches of eight, keeps
  what it read when you switch By Goal or By Agent, and offers Try again when
  some Teams' Run counts cannot be read. Cost cells say "Estimate" or "At
  least", with "Known subtotal" for partial figures, and an "Amounts are
  incomplete for this range" banner offers Last 24 hours.

- **The wide Teams page is a table.** It groups Teams by folder with Team,
  State, Time, Turns and Cost columns (Cost drops out when every amount is
  unknown); Working and Needs you are tinted chips and quiet states are plain
  words, and below 600px the readings move into the list's second line. Row
  menus flip to stay inside the window.

- **Settings lists and project pages use compact rows.** Lists of runtimes,
  accounts, Agents, workspaces and Archive follow the same anatomy: runtime,
  Agent and gateway rows wear faces that follow the Faces setting (accounts keep
  rings), an account row shows its plan and "N% left" with no status dot, and a
  Limit reached chip only when its plan window is spent, and Remove, and
  Archive's Delete…, live in each row's More menu, with Delete… disabled and a
  note saying so where the agent keeps no way to delete one. On a project page,
  Checks, Flows and Triggers become compact rows: a check reads Approved, Not
  approved or a Changed chip, an empty list says "No checks", and a trigger's
  armed state is its switch alone, with chips only for Changed, Refused and
  Paused, a clock button for History, and its id and "once at a time" or "at
  most N at once" under its sentence. Settings › Models lists a model's effort
  levels as words after its description, and an unavailable endpoint carries a
  Not available chip and its reason.

- **The branch switcher keeps your place when its list finishes loading.** If
  the branch list finishes loading while Create and checkout new branch… has
  focus, the first arrow key now moves from that row's new position instead of
  from where it used to be.

- **Finished work releases its idle tools.** After a Team's Seats finish and the
  agent is unused, the desk stops its helper process to release retained tool
  servers, and so it does for any agent with no live conversation, running turn,
  pending approval, running task, open Seat or waiting message and no host call
  for ten minutes. Working turns and terminals keep it running. The agent still
  shows as available (health idle), conversations and sign-in remain available,
  its models, options, account and history keep being served from the last known
  state without waking it, and new work starts it again. (Fixes #1397)

- **A conversation that cannot open leaves a usable draft.** When its
  transcript cannot be read, the pane shows the error and returns to a fresh
  draft, so the next message starts a new conversation. Words and attachments
  entered while it was opening remain available to restore. Send waits for
  the conversation to load, and Restore keeps newer text and attachments
  available to swap back. (Fixes #800)

- **A usage meter that stops reporting clears its old card.** After signing out
  or removing the agent's CLI, the card and any error on it go without reloading
  the app (ledger spend still earns a card), and a late refresh reply no longer
  brings the old account back.

- **A Run says where its review went.** The Run header, Overview strip and
  Findings summary each show the publication once, and a review row carries its
  own round as one chip: Posted to #n, Waiting to post, Partly posted, Not
  confirmed, Not posted or Kept on the desk. A confirmed review that still needs
  posting makes the Team and its Run Needs you. For a finished review with text,
  the inspector keeps the host's reason whole and offers Copy review and Post to
  pull request, asking you to confirm for an earlier round; a refusal stays
  visible, and the inspector posts nothing without a press. When the intake gate
  holds a post, each unsent posting records its reason, the Run and round stay
  Waiting to post with it shown, and posting retries on its own when the gate
  allows it, including after a restart; a readiness check that cannot finish
  says so and waits for you to post again.

- **A Seat option the agent cannot take is refused before anything starts.** A
  Flow's start preview checks each Seat's chosen effort and thinking against the
  controls the agent's session offers for its chosen model. An unsupported pick
  names its reason on that Seat, for example that the model has no effort levels
  or no thinking switch, and refuses Start, so no Run, Goal or lane is created.
  If the agent cannot yet report its models or controls, or is idle, the preview
  says so and has to be read again when the agent is ready.

- **A message you typed is kept when a send fails.** The pencil on a waiting
  message, Edit queued message, edits it in its row (Enter or Save keeps it,
  Escape or Cancel leaves it), keeping its place and hold state instead of
  pulling it back into the composer; if it is sent, removed or changed elsewhere
  first, "Edit not saved." offers Restore. A refused send leaves "Message not
  sent." with Restore, and if adding a message to a running turn fails (the turn
  ended, the connection was lost or the agent timed out), its words and chips
  wait in that conversation's Restore list with the failure reason beside them,
  which survives reopening the view. Drafts and refused messages survive a
  window reload; pasted images do not.

- **Runtime information waits quietly in the Inbox.** Configuration warnings
  and retiring settings show their details, a file action and a mute option.
  Repeats update one row's count and time; unchanged content stays read across
  launches. Conversation notices stay inline, and only action results open
  toasts. Notifications settings includes every new kind.

- **A recurring standing notice returns unread when its condition returns.**
  Reading or clearing an earlier occurrence in another window cannot hide the
  new one. The host retains recent occurrence history, so a delayed copy cannot
  undo a read or clear while that history is retained.

- **Read what each room member is doing.** Conversation titles wrap beneath
  the nickname alongside the task or reason, instead of being cut off on
  the name's line. (Fixes #1185)

- **A comparison keeps the attempt its judge picked.** Findings on the other
  attempt no longer hold the person’s keep step; they stay open and explain
  why they were not kept, including advisory findings and after later reviews.
  An open list or detail updates when the pick continues, keeping a typed
  reason. Later steps honour the pick too. A blocker on the picked attempt still holds it.
  Reviewers can withdraw a mistaken finding from the card that raised it,
  with a reason kept in its history. (Fixes #1382)

- **An Agent’s brief starts folded.** A newly seated conversation and its
  Side by side tile open on one **Agent brief** row. Open it to read the
  standing order with its headings and lists intact. (Fixes #1379)

- **Choose Command Line Tools for agent commands on macOS.** Starting the app
  with `HARNESSDESK_COMMAND_LINE_TOOLS=1` supplies their developer directory to
  agents when Xcode is selected and those tools are installed, avoiding the
  Git shim's Xcode first-launch check inside a sandbox. The choice is opt-in:
  Xcode's iOS build tools need an explicit `DEVELOPER_DIR`, existing choices
  stay intact, and removing the setting and restarting undoes it. (Fixes #1221)

- **Content keeps its surface’s inset.** Team Chat activity lines keep their
  faces inside the filled strip; cards, content rows and modal questions use
  the system’s inset tiers, with equal padding above and below.

- **The focus ring follows the keyboard.** Tab, arrow-key navigation and
  keyboard activation show it, while focus handed back to a control you opened
  with the pointer, when its menu or dialog closes (even by Escape), stays
  quiet; one opened from the keyboard hands it back with the ring. Text fields
  show focus by turning their border to the focus colour, for pointer and
  keyboard alike, with no extra ring or shadow; the command palette's
  always-focused search keeps its plain border and relies on its caret.

- **A submodule's worktrees can be listed, opened and made beside its folder.**
  A submodule, or a checkout made with a separate Git directory, opened on its
  own now lists its worktrees, and a submodule's worktree can be brought home or
  removed; before, these were refused with "… belongs to …, which is not a
  project opened here. Open it first." The main checkout is its working folder,
  not its Git directory under `.git/modules`, so the composer's Main checkout
  row and the bring-home dialog start there, the Git pane's Worktrees list marks
  it current, and a worktree made for the submodule lands beside the submodule
  folder. A worktree of a separate-Git-directory checkout is still refused when
  only that checkout is open.

- **The Inbox bell sits in the sidebar's title row.** It moves from beside the
  account seat in the footer to just before Search everything (⌘K); both are now
  smaller icon buttons on the shared end rail. It keeps an unread dot and its
  "Inbox, N unread" title, and the footer keeps the account seat menu.

- **Seat ceilings read in plain words.** Wherever a Seat's ceiling shows, a held
  ceiling says Read only, Edit, Publish or Merge, and one the runtime only asks
  for adds "asked, not enforced", as in "Read only · asked, not enforced"; they
  used to read "Read · held" and "Read · asked". Check commands in a Run's Flow
  drawing, Steps list, Timeline and inspector show your home folder as ~, with
  the full command in the hover title.

- **Git actions are judged by the repository git resolves.** A folder inside an
  open project whose `.git` file points at a different repository is now
  refused, with a message saying that git there resolves to a repository that is
  not open and asking you to open it; before, branch, worktree and other Git
  actions there ran against that other repository. Linked worktrees, submodules
  and `--separate-git-dir` checkouts opened on their own keep working.

- **A wrapped Team's receipt reads as a page.** The reading column holds What
  finished; Work, each card with its title and the Seat that finished it, frozen
  when the Team is wrapped; Answers in each Seat's voice; a Record of findings
  status and wrap date; and Cost, with its source and age and a Refresh. Older
  receipts show a card's number and "Card title not recorded", and a Seat with
  no kept conversation says "Conversation not kept" in its hover title.

- **Read the same Run in a terminal and the window.** `run show` uses the
  shared timeline for rounds, cards, check results, findings and the ending,
  while keeping attendance and seat overrides. Its JSON remains the saved
  execution.

- **A Run moves through its Flow.** The Flow tab shows the route taken, completed
  steps and their times, seated faces, current work and a person waiting for an
  answer. Repeated steps and loops show counts; check counts come from recorded
  attempts and stay unknown when that history is incomplete. Selecting a step
  selects its Timeline rows, and a row selects its step. The baton and current
  ring follow live updates and stop under reduced motion; the narrow step list
  carries the same state.

- **A Seat can finish a merge it resolved.** While a merge is in progress,
  `commit_work` commits the resolved index with both parents and stages nothing
  more, with the usual message, co-author credit and your identity. It refuses
  before writing, naming the files, when any file still has conflicts or a
  staged file was already dirty when the card was claimed, so your own edits
  cannot enter the merge.

- **A busy machine no longer fails a check while its checkout is written.**
  Cutting the detached checkout a Flow check runs in has its own three-minute
  limit, apart from Git's 30-second read limit, for a Seat's `run_check` and a
  Flow's base check alike. A timeout says "Cutting the checkout took longer than
  3 minutes."; pausing or stopping reaches the write; and a failed write removes
  and prunes its partial checkout at once.

- **Stop one Run from its header or Overview.** Stop run… ends the round,
  asks its Seats to stop and starts no further step. Its question says which
  Seats stop now and which finish their current turn, accepts an optional
  note, and keeps cards, findings and recorded cost. Claimed cards read
  Stopping until their turn ends, then Stopped, with time fixed at the
  Run’s current end in the timeline and Overview, including after a resume
  and a later stop. A cleanup failure keeps
  a retry in the Team pane after its question closes. The abandon question
  offers Stop the run instead and stays with the card it was opened for;
  finishing that card or selecting another cannot carry over a late refusal.
  (Fixes #1342)

- **State stays on the sidebar row, and each Team is one row.** A running
  conversation wears a small neutral spinner whose hover names the activity, and
  a running Team wears the same spinner; both hold still under reduced motion,
  and a waiting one says Needs you. The Needs you and Working bands are gone,
  and no row says Working or Approval. Each active Team is one row in its
  project with its Seats folded under it, a chevron revealing them. Wrapped
  Teams leave the sidebar for the Teams page, and project headings lose the
  folder icon.

- **One repository is one sidebar project.** Clones of one repository (same
  remote) and its linked worktrees share its row. Gone folders leave the list
  while their conversations remain searchable, and a quiet line counts them and
  offers to forget them. Seats with no first message are named by their job and
  Team, and an agent's compaction summary is never a conversation title. Capture
  trouble is in the project's menu, with Retry or Turn on, and a stopped capture
  also shows a quiet Capture stopped label on its row.

- **A finished or interrupted check can be run again from the Run.** While a Run
  is running or stalled, the check's row in the timeline and its inspector offer
  Run again…, and the Board offers Run this check again…. The question shows the
  exact command, checkout and timeout; confirming reruns that one card, keeps
  the earlier output and evidence, and leaves sibling checks alone. The
  inspector lists every recorded attempt, newest first, with its exit, the
  commit it ran at and its output behind Show output. A stopped or settled Run
  says so and points to a new Run instead of offering a retry that could never
  apply, and a question already open when its Run settles or is stopped stays
  open and says why, with Run again off. Host-started checks are recorded by
  process group, so a restart stops the checks it left running, and an
  interrupted check waits for your consent instead of rerunning on its own.
  (Fixes #1245)

- **Provenance capture does bounded work.** A pass is skipped while the commits,
  ref moves, facts and Seats it reads are unchanged; it reads at most 128 commit
  ranges at a time and keeps what Git cannot contradict instead of asking again;
  before, a desk could re-read an unchanged repository on every wake for hours.
  A scan that finds nothing new writes nothing, so the capture journal stops
  growing and health updates stop slowing, and the private view folders capture
  makes are removed when it stops or the app exits, and any that a crash left
  behind are swept at the next start.

- **A `harnessdesk` command line comes with the app.** HarnessDesk › Install
  command-line tool… puts a `harnessdesk` command in a folder you own
  (`~/.local/bin` or `~/bin`) and, if that folder is not on your PATH, shows the
  one line that adds it, so a terminal or a script can list Teams and runs,
  start a flow, watch it, stop it and answer the cards it addressed to you;
  answering stays off until you turn on Settings › Permissions › Let
  command-line clients answer for me. It runs on the app's own runtime, needs no
  separate Node install and no password, never replaces a `harnessdesk` it did
  not put there, and keeps working when the app is updated or moved; choosing
  the item again offers to remove it. `docs/cli.md` lists every command, its
  `--json` shape and its exit codes.

- **A wrapped Team stays readable** — it opens on its receipt, in a narrow
  window as in a wide one and whether or not it ever had a Run. The receipt
  keeps each Seat's conversation where one was retained, and its page tabs and
  members popover still open those conversations and the Run. A conversation
  seated more than once is listed once; Run details still keep each Seat and
  its recorded usage,
  including a Seat whose conversation was not kept. Older receipts keep Seats without a retained conversation visible, even
  when that is every Seat, rather than saying no Agents were kept. Composers and
  work-dispatching controls say “This Team
  is wrapped”, and the host refuses new sends, steers, queued work, reviews and
  compaction too; the conversation's menus say so rather than offer them. A
  turn still running in such a conversation can be stopped. “Give this to…”
  does not list a conversation a wrapped Team keeps, and the command palette
  offers no agent skill there. A
  question already open when a Run ends and wraps its Team — deciding a run or
  a finding, posting to the pull request, running a check, stopping, adding,
  handing out, assigning or answering a card, seating an Agent, wrapping —
  stays where it is with its final action off and the same reason, rather than
  offer what the host would refuse.

- **Answer what needs you from a Team's Overview.** Each row under Needs you
  carries its answer: an approval or a question offers the agent's own
  choices beside what it asks for, and a step addressed to you offers the
  words its role declares, an optional note, and a line saying what each
  answer does next. Command approvals name the working folder. A request to
  type into a running command also names the command and the input. A step
  whose answer records which attempt you choose is still answered on the
  board. In a Run's inspector, a card that has not finished
  can be abandoned, after a question that says first what the Flow will do
  about it: open the next round, end the Run, or wait for the round's other
  cards.

- **An ended Run has a way on.** Its End row on the timeline says why it ended
  and offers Wrap, or Run again after a stop. A Run that needs you, because it
  ended without a next step, reached its round budget or stalled on an
  interrupted check, says why on one card above the Timeline and the Flow, with
  the Board, a fresh Run, or consent to the interrupted check. Run again
  prefills the saved inputs and brief, leaves Seat preferences open to change,
  and keeps both Runs on the same Team. The header's Flow revision opens the
  Flow that Run started with.

- **A Run shows the Flow it started with.** A Run's header switches between
  its Timeline and its Flow: the Flow it was started from, kept at the
  revision it began with, drawn as cards joined by arrows that name the
  outcome taking each rule, with a loop falling under the line and a step that
  opens several seats fanned. The steps and rules are listed under the
  drawing, and in a narrow pane the list is the view. Open the file reads the
  Flow's file as it is now; nothing can be edited there.

- **Notices and approvals line up.** In a one-line notice the text, lead icon,
  action and × share one vertical centre; when the copy wraps, the lead stays on
  the first line while the action keeps the card's centre, and a banner folds
  its actions under the copy when its card is under 400px wide, where it was
  600px. Composer notices end their × on Send's column, approval questions hang
  the warning mark in its own gutter so the title and the explanation share one
  text column, and the notice pager is a keyboard toolbar: arrow keys and Home /
  End move between Previous and Next.

- **A Seat's commit stays yours.** The desk adds its co-author credit once
  when it commits a card's work, using your configured author and committer
  identity. An agent no longer has to remember the credit, and commits you
  make by hand are unchanged. Git places the credit around message dividers
  and scissors cutoffs, including a comment prefix set in your global or
  system Git configuration; Git older than 2.32 is refused before staging.
  (Fixes #1277, #1310)

- **Names, small titles and meters settle on quieter weights and tones.** Names
  beside faces (a chat's sender, an agent card's name, a Needs-you row, a member
  named in a sentence) share one medium weight; the agent card's name was
  semibold at the same size. Small row titles, such as the rows of the Team
  members list, are regular weight, and a selected row shows in its fill instead
  of a heavier weight. Empty-state headings and a notice's or the Inbox's title
  are medium. A budget meter with plenty left is drawn in the neutral fill (it
  was green); low reads as a warning and spent as danger, so the one card
  running low stands out. (Fixes #1061, #1072, #1122)

- **Teams have one page, with attention first.** Teams in the left menu lists
  work by project, its Seats and recorded usage. Active, Needs you and Settled
  have counts; quiet settled work folds into Ready to wrap and leaves the
  sidebar. Hide keeps it out of Active until it changes, without deleting it.

- **A Team with a Run opens on its Overview.** The Run's round and recorded
  usage lead, then what needs you, then every Seat in attention order (Needs
  you, Unread, Working, Idle) with its face, role, card, round, what it is
  doing, time in state and cost: money for a metered account, turns otherwise, a
  dash when unknown. Finished Seats fold under an N done disclosure and come
  back when they need attention, and a Flow's Seats stay in the Team's list, the
  Overview and the sidebar after their process rests. A done Seat's Time sums
  its recorded turns' working durations, fixed when its last turn ended, and
  reads unknown when a turn's timing is missing; Now and Cost drop out when
  empty. A wait on findings, an unreadable ledger included, raises Needs you,
  while a wait on other evidence reads Waiting. On the Findings page, a finding
  raised in another Run or Goal says "Raised in round N · of another run" (or
  Goal) beside its number. A Team with neither a Run nor a Goal ready to wrap
  opens on Chat.

- **Sidebar states read as quiet coloured text.** Needs you keeps its trailing
  alignment without a pill around it, giving conversation titles more room. The
  label still folds to a dot for its row's actions; counts yield first in the
  narrow sidebar.

- **Sidebar rows keep their marks clear of their actions.** Trailing marks share
  the hover actions' end rail: a conversation's worktree glyph, gone-folder
  glyph and activity mark (a spinner while it works), a Team's held-message
  count and a project's Pinned mark sit in fixed slots, and hovering a row puts
  its actions on the rail and steps the marks left, so an action never covers a
  mark, a chip or a title. A Team and each of its Seats reveal their actions
  independently, and a full state label ends at the session dot's right edge.

- **Long briefs get their own field.** A Flow that declares an input named
  `brief` shows a Brief text area in its start dialog, apart from the Team's
  title. Paste paragraphs, or choose Attach a file… to load a .txt or .md file
  up to 64 KiB into the field; Start waits while the file is read, and a refused
  or unreadable file leaves your draft and choice intact. The area grows to
  twelve lines, then scrolls. Use `{{brief}}` in an order to hand its text to a
  Seat.

- **Project usage opens quickly after the first read.** The desk keeps parsed
  usage and a cursor per transcript while it runs, so repeat opens and timed
  refreshes read no unchanged transcript bytes, appended transcripts resume
  where they stopped, and files last modified before the range are skipped. A
  scan that reaches the per-request limit of 64 MiB of source data or 10,000
  files is marked partial.

- **A Team's review rounds post to the latest pull request the desk saw.**
  Before, a Goal whose evidence named more than one open pull request kept every
  round on the desk until a person picked one. Now the latest local observation
  binds, a tie going to the later record; if the latest pull request is closed
  or merged, none is bound; a restored observation never binds; and a round
  already prepared keeps its target.

- **A Flow can start from a fetched base without moving your checkout.** A Flow
  file can declare `base: { remote: origin, branch: main }` (the remote's
  default branch when `branch` is omitted). Start fetches that remote once,
  freezes the commit in the Run and cuts every Seat's lane from it, so a stale
  checkout no longer makes a stale Team, and your branch, index and uncommitted
  files stay as they are. The preview says Start will fetch, without touching
  the network; a missing remote or branch, or a failed fetch, refuses the start
  before any Seat opens, and a cached ref is never a fallback. (Fixes #1244)

- **Agents follow a retargeted link.** When a link at the top of an Agents
  folder, such as a dotfiles checkout linked into this machine's folder, is
  retargeted, the desk reconciles link targets every second, so a dropped
  file-system event no longer leaves the old target watched and the Agents lists
  stale. Folders that have never held a link are not polled. (Fixes #1206)

- **Undo says why Codex 0.160.0 cannot undo an older conversation.** On Codex
  0.160.0 or newer, Undo on a conversation an older Codex started (before
  0.151.0, the non-paginated kind) is refused with a message that begins "Codex
  0.160.0 and later cannot undo legacy conversations", and a conversation
  started on 0.151.0 or newer undoes as before. If Codex is upgraded in place
  while HarnessDesk runs and its app-server then restarts by itself, the app
  probes the binary again before it respawns, so that message appears instead of
  a rollback request 0.160.0 removed. An image Codex stores as a file reference,
  with no display URL, in a message or tool result now reads "[image attachment
  unavailable]" as text. (Fixes #1256)

- **An isolated seat can open its own pull request.** Git tools now run in
  the calling conversation's checkout, so status, branch context and forge
  commands see the lane's branch rather than the project's branch. (Fixes #1235)

- **`pr_merge` refuses unless the checks that gate the merge are green.** It
  reads the check-runs on the reviewed commit and takes the newest run of each
  check the base branch requires, from its rules and protection; each must be
  complete with success, skipped or neutral, so an advisory job no longer blocks
  a merge, and a rerun that has not started counts as the newest run. If the
  requirements are absent, unreadable or of a kind it does not recognise, every
  check-run on the commit must be green. The refusal names the checks holding
  the merge up, says that no CI has reported on the commit, or says that CI
  state could not be read; `pr_checks` watches CI, and you retry once it is
  green.

- **Scrolls hold still under reduced motion.** With reduced motion on, the
  interface's own scrolls no longer animate: Jump to latest, the Jump to a
  message rail and the diff's Previous hunk and Next hunk go straight to their
  target. With motion allowed they still scroll smoothly.

- **Rows, panels and menus line up.** Every navigation row in the app stands at
  30px, the settings and usage rails having grown from 29px. The last button in
  a panel's header puts its glyph on the right inset, a Settings page title and
  blurb above a card of rows start at the rows' text inset, and an Agent card's
  mark sits on its title's first line. In Side by side a tile's agent name gets
  its width before the model beside it, so a long name wraps inside its column
  instead of squeezing short names onto two lines. The seat menu at the foot of
  the sidebar is a fixed 320px wide instead of taking the sidebar's width, so
  "Usage remaining" and a long account name each fit on one line.

- **The window keeps a readable conversation.** A 400px reading column is
  protected: the sidebar floats first, through its button, ⌘B or the palette,
  when its column, the right panel and 400px do not fit; the panel covers the
  conversation only when under 400px would remain beside it; and dragging its
  seam never squeezes the conversation below 400px. In a window narrow enough
  for the panel to cover the conversation, nothing behind it shows through any
  more: the covered conversation is hidden as well as inert, which had let the
  header's plan meters draw over the panel's tab on macOS. In the panel's menu,
  Side by side and One above the other are greyed with their reason, such as
  "Needs 440px; this panel is 280px", when a half would be under 220px wide or
  160px tall, and the title bar gains a right-panel toggle that hides the panel
  or shows it with a count badge for the views waiting there.

- **Faces take one shape you choose.** Settings › Appearance › Faces (Square by
  default, or Round) sets one shape for every agent mark and person picture:
  chat senders, board-card holders, Side by side tiles, agent cards and notices,
  and the Agent page's mark and a runtime's detail head follow it too. Account
  rings and the tiles for things keep their own shape. Team composer notices
  such as "Alpha is working — …" name members with their small face and share
  one tinted strip with the live activity line. In the light theme, secondary
  and muted text are one step darker, a chat message's delivery word moves to
  the time's hover title, and long clamped messages fade on the last line.

- **A Gemini Seat's prompts for the desk's board tools say what they name.**
  When a Gemini CLI Seat asks to use one of the desk's board tools, the card
  says the agent wants to use HarnessDesk's board to do what the tool does, and
  that HarnessDesk can't confirm which server is asking, because Gemini names no
  server and the desk never answers for it. The plain yes reads Allow once and
  the one-tool session grant reads Allow for this session, beside Gemini's own
  Allow all server tools for this session and Reject; any lasting grant sits
  quiet and apart; with none, the card says to turn on permanent tool approval
  in the agent's own settings to always allow it. The Flow preview warns that
  the first time, the agent asks once for each HarnessDesk tool it uses. (Fixes
  #1207)

- **A standing notice is drawn once.** The desk draws it above the composer that
  is on screen, the focused one when there are several, and in the notice strip
  when none is, so a narrow window or a zoomed dock no longer shows the same
  usage notice in both places.

- **Only your own desk puts an item in the menu bar.** The macOS menu bar item
  is created only when the app runs on the default `~/.harnessdesk` home,
  compared after resolving links, so a second desk or rig started with its own
  `HARNESSDESK_HOME` no longer adds a second item. `HARNESSDESK_MENU_BAR=on` (or
  `1`) forces the item on and `off` (or `0`) forces it off, and a home that
  cannot be read never stops a launch.

- **The desk's tools are held to the Seat's ceiling.** Posting a pull-request
  review or comment, or an issue comment, needs publish. Messaging another agent
  or the person, adding a board intent, writing the todo list and driving the
  browser or the iOS and Android simulators need edit; reading pages,
  screenshots, logs and devices stays read. (Fixes #1198)

- **The composer's controls stand in fixed slots.** A control's place no longer
  depends on the agent: Add, Work in (new conversations only), Agent,
  Permissions, Mode and Extension sit on the left; More, Context, Model and Send
  on the right. A slot the agent does not offer is greyed with its reason, such
  as "This agent has no permission setting", instead of vanishing; Extension and
  an empty More are absent, and Context is always drawn, saying "No usage yet"
  until the agent reports. As the toolbar narrows, labels fold to glyphs in a
  fixed order: Agent, Work in, More, Mode, Permissions, Model. (Refs #979)

- **Claude Code can be seated at a read ceiling.** The bridge enforces the
  ceiling instead of a prompt, since Claude Code's allow rules skip prompts, so
  a read-only reviewer role can seat Claude Code. A read Seat is denied every
  write-class tool, every MCP server but the desk's read-only tools and any
  shell command outside a short read-only list (git status, diff, log, show,
  rev-parse and ls-files; ls, cat, head, tail, wc, rg, grep and find), one plain
  command at a time. It runs without the project's hooks, settings, `.mcp.json`
  and `CLAUDE.md`, in default or plan mode only. (Refs #1132)

- **The Flow preview says why no Seat could review independently.** When a
  reviewer role must be independent of the writer, the preview lists each
  candidate Seat it passed over with every reason, a provider refusal such as
  "Same provider as the writer" beside any ceiling refusal, so Start shows them
  before the Run starts, where the Run used to stall at that step. A provider
  the preview cannot read is only a warning, saying that independence is checked
  when the step is reached, and a known same-provider clash is refused. Which
  Seat reviews stays your choice. (Refs #1132)

- **New session is one click.** It starts a draft in the current project with
  the default agent, like ⌘N. The ⌄ beside it opens More ways to start: New
  worktree…, the worktrees HarnessDesk made for this project, Goal…, Flow… and
  Team…. A worktree choice points the draft at that checkout, and nothing is
  made on disk until its first message.

- **The sidebar is one list of rows.** Teams, Agents, Dashboard and Plugins are
  full rows under New session, laid out like a conversation row (icon, label,
  trailing badge): Agents counts agents in force, Dashboard agents needing
  attention and Plugins live plugins. The magnifier beside the brand opens
  Search everything (⌘K) across sessions, files, agents and commands, and the
  filter and ⌘K search an ACP agent's whole listed history too. The funnel
  beside Projects filters by title and leaves a Filtered chip until you clear
  it, so a short list never reads as missing data. The Projects row's menus
  offer Sort projects (Recency, Name), Density (Comfortable, Compact) and Show
  agents (All agents, one row per agent); a project shows five conversations and
  then N more reveals 25 at a time; and the sidebar's minimum width is 200px.

- **The conversation list works from the keyboard.** It is one Tab stop, entered
  at the active conversation; ↑ / ↓ move through every visible row, including
  project headings, rooms, members and overflow rows, and Home and End go to the
  first and last. → expands a project, room or Other projects row (or moves to
  its first child) and ← collapses it (or returns to its parent); Enter or Space
  opens a conversation or toggles a group; typing a title prefix jumps to a
  matching row; Shift+F10 or the ContextMenu key opens the row's actions, and
  Escape returns focus to the row. Large project lists mount rows as focus
  reaches them and keep the focused row in view.

- **The file viewer says what a file is when it cannot show it as text.** A
  binary used to open as garbled text you could edit and save over, and a text
  file over 2 MiB opened cut short. Now images (PNG, JPEG, GIF, WebP and AVIF)
  up to 10 MiB preview, other binaries say "Binary file — N KB", a text file
  over 2 MiB says "File too large — N MB", and only a missing file offers Create
  this file. A save over a binary or oversized file is refused ("This file is
  now binary. Your save was refused." or "This file is now too large to edit.
  Your save was refused."), a save over a file the host cannot read fails
  instead of creating it, a binary is never offered Overwrite with mine, and a
  refused save keeps the edited text in the editor with Save disabled.

- **The right panel works from the keyboard.** Hiding, closing or collapsing it
  returns focus to where it was in the conversation, or to the pane's first
  control, when focus is left in the panel or on the page; focus you put
  somewhere else stays there. In the terminal, Tab stays with the shell: press
  Escape, then Tab within 1.5 seconds to reach the panel's controls, and a lone
  Escape still goes to the shell (the hint is in the terminal's title). Git's
  commit list is one Tab stop moved with ↑ / ↓ and Home / End; Enter and Space
  act like a click, the active commit is announced, and the active row follows
  when a search or refresh removes it.

- **A page that won't load says so.** In the Browser pane, a refused or failed
  main-page navigation used to leave the previous page or a blank pane with the
  footer reading Idle. The pane now shows over the page why it failed (the
  connection was refused, the address was not found, loading timed out, the
  certificate was rejected, or an error code), the address and Try again, which
  reloads the page that failed; the footer reads "Page failed to load", and a
  later successful load clears it.

- **A Flow Seat's own board tools no longer stop for a person.** On Claude Code,
  which asks before each MCP tool, one card used to stop a Seat four times,
  three of them for the desk's own claim, commit and complete tools. When a
  running Flow governs the conversation, the desk now answers that request
  itself, once per call, only after the bridge proves it came from the desk's
  own tool server. Every other server's tools, writes and `agent_message` still
  reach you, and the answers are audited without a notice. (Fixes #1177)

- **A Gemini Seat in an untrusted folder is named in the Flow preview.** Gemini
  CLI starts the desk's tool server only in a folder it trusts, and a fresh Flow
  checkout is not one, so the Seat had no board tools. The preview now refuses
  such a Seat by name, with "Gemini doesn't trust this folder, so it can't use
  the board. Open Gemini here, run /permissions trust, and start again.", or
  says it cannot read Gemini's trusted-folders file. Opening or resuming a
  Gemini conversation there leaves an Inbox notice, "Board tools are unavailable
  in this folder", once per folder per desk run. The desk does not trust folders
  for you. (Fixes #1176)

- **Trajectory reads in plainer rows for every agent.** Your words show as You
  without the desk's context wrapper (the conversation folds that as Context
  added), so Codex and ACP agents no longer show the raw wrapper. Where the time
  went is drawn against each turn's wall time, with the remainder named Model
  and waiting, or Not measured when a step carried no duration, so an ACP turn,
  whose steps report no durations, now gets the band with its whole time marked
  Not measured instead of no band at all. Empty reasoning folds into one row ("3
  steps, no summary given") instead of "Thinking · Thinking", and messages wrap
  to three lines with the whole text on hover, while commands and paths stay on
  one line.

- **A Flow role with seats but no Agent is refused by name.** "An Agent role
  needs uses: to name an Agent." replaces the count message "A round needs
  between 1 and 32 Agents or seats." for a role that lists `seats:` and no
  `uses:`. `docs/flows.md` now states that every Agent role needs `uses:`, that
  `seats:` is optional, that each list holds at most 32 entries and that
  `count:` is 1 to 32. (Fixes #1178)

- **A card finished while its round is being written is never lost.** Its
  completion used to match no Run, so the Run never settled; the same window let
  a room member claim a just-created agent card before its Seat was bound and
  let a card skip its outcome, review and dirty checks. Every card lookup now
  resolves the card from the journal or its dispatch key. (Fixes #1160)

- **The terminal's last strip takes the theme's background.** The strip under
  its last row, up to about one row depending on the panel's height, showed
  black, a bar under the prompt in either theme. It now takes the theme's
  surface and follows theme and palette switches while the terminal is open, and
  the input-method composition view takes the rows' colours too. (Fixes #1169)

- **A Team's Seats can sit Side by side.** One to four Seat conversations show
  as tiles from the Team bar's Side by side toggle, greyed until an Agent is
  seated, and a member's Watch beside puts one in a tile. Each tile has one bar
  with the member's mark, name and state, an Expand control and a menu (Open
  conversation, Pin to the grid, Take off the grid). ⌥⌘1 to ⌥⌘4 focus a tile and
  ⌥⌘↵ expands or returns it (Settings › Keyboard shortcuts). A lone tile keeps
  its own composer; on a grid of two or more there is no composer, so expand a
  tile to write to it, and words typed in a tile stay with their conversation.

- **The desk's tool server no longer runs as a second app or outlives its
  agent.** Gemini filters the environment it hands on, so the server lost
  `ELECTRON_RUN_AS_NODE` and started as an Electron app with its own Dock icon
  and a GPU and a shared-files helper process; the desk now points the server
  config at a small launcher in its own run folder that sets the variable itself
  (not on Windows). And the server now exits when its input closes, when its
  parent disappears or it is reparented, or, on macOS, when it starts already
  orphaned, where a dozen were once found still running 16 hours after their
  sessions ended.

- **A person can judge a comparison.** When a person holds the judge's step, its
  Board card offers Pick an attempt… in place of Answer picked. The dialog lists
  each attempt with its holder, branch, short head and check results (Pass,
  Fail, Timed out), records the same pick an agent judge writes; the referee
  step follows. Before, such a Flow could not finish. A second, different pick
  for the same card and round is refused, and the judge's card reads Pick the
  best attempt.

- **The Balance row draws its history.** The host now records each account's
  prepaid balance whenever the figure changes and otherwise at most hourly,
  keeps readings for 400 days; the expanded row charts the last 30 local days.
  Days before the first reading are unknown, never zero; the axis always
  includes zero, and a balance below it is drawn below it. With fewer than two
  readings the row says "Balance history starts with the next reading".

- **A Plans row shows the account's own activity across machines.** Where an
  agent's own service reports it, as Codex's does, an expanded row adds an All
  machines band: the last 30 days' tokens, the current streak and the lifetime
  total, counted across every machine the account is used on, so the 30-day
  figure can exceed what this machine's transcripts show. A band the service
  gives nothing for is left out.

- **Activity shows when in the week the work happens.** By hour, a third view
  beside Year and By agent in When it ran, draws a Monday-first 7 × 24 grid of
  this year's tokens or calls by local weekday and hour, with the total, the
  busiest hour and the busiest day. Hours carry no cost, so Cost is not offered
  there. Until a full scan has recorded hours it says "No hours recorded yet",
  and partial coverage names how many agents are known; the first launch after
  updating rescans each agent's local history once to learn them. In the Year
  heat grid, a first month clipped to a column or two is left unlabelled, so its
  name no longer runs into the next month's. (Fixes #1114)

- **A Plans row shows what it paid beside what the work was worth.** Under an
  expanded Plans row the money line reads Paid · Value · N× paid · the fee as
  set. Paid is the fee prorated over the window Value covers (30 days by
  default) plus overage only when its cycle starts inside it, and an overage
  billed in another currency stays beside it in its own. The N× chip is neutral
  at 1× or more and amber below, and is drawn only in one currency. The Overview
  strip's Value cell, its second, is now labelled Value, as it is everywhere
  else, where it used to read List-price equivalent or Plan metered; how the
  figure was priced is in its hover text.

- **An answer a Seat would not take is kept, and the Run can go on with it.**
  When a person answers, after its wait ran out, a question that stopped an
  unattended Run, and the Seat refuses the answer, even asked twice, the Run
  stops again with the answer kept, and a restart reads it back. The room's line
  for that stop offers Continue with this answer, which hands the same answer to
  the same Seat again. If the Seat is gone or the card is finished, the action
  stays, greyed, and the line says why; if the Seat is busy or a trigger's hold
  or gate applies, pressing it is refused with the reason. An answer that
  arrives just as an unattended question's wait runs out now goes into the live
  turn and the Run carries on, and the When nobody is here setting for how long
  an agent's question waits takes only its five choices. (Refs #998)

- **A Team room opened through a symbolic link stays with its project.** After
  the folder it was opened from leaves the sidebar's list, the room no longer
  sits under an empty second copy of its project; work still starts in the
  folder it was opened in.

- **The turn-files card closes.** The card under an answer that lists the files
  a turn changed has a Close button that hides it in that conversation until the
  app restarts; the files and the Changes panel are untouched. Close is greyed
  while an Undo or Redo runs, and while the card offers Redo it says on hover
  why: that card is the only way to write the edits back. A refused undo or redo
  now changes nothing; only a failed take-back leaves the turn half changed, and
  Close then stays greyed.

- **Dialogs and panes share the system's heads and bars.** The image viewer's
  head is the shared dialog head: the image's name as the title, its size and
  dimensions beneath, one close button and a divider running edge to edge. A
  dialog's title in the shared head stays on one line and truncates at its end,
  with the whole title on hover, since a finding's title can reach 200
  characters. The "Assign a conversation" and "Seat an Agent in this Goal"
  dialogs draw their choices with the shared choice rows, where a refused Agent
  stays selectable with its "Can't seat here" reason at full ink. The Browser
  pane's footer is the system's bar, with its state on the left and its sentence
  on the right, wrapping to at most two lines and hidden when the pane is
  narrower than 18rem.

- **A tool step draws a result once.** When an agent sent a result both as text
  and as a raw record, the step showed the words twice, the text and then the
  same words as JSON. The repeated record is now dropped when it only restates
  the text, including a shell call's output, while a record that carries more,
  such as an error or a path, still draws. (Fixes #1076)

- **Sonnet 5.5 is offered in Claude Code's model list.** The bundled Claude
  bridge now follows the official adapter release, whose Agent SDK knows it.

- **The Flow start dialog no longer over-promises a worktree.** A Seat's chip
  reads Own worktree only when every route into its role opens it in a worktree
  of its own at the commit it is handed, and Sometimes own worktree when only
  some routes do. Seating itself is unchanged. (Fixes #1059)

- **A finding keeps deciding against the Run that raised it.** Opened from a
  later page of a Goal's Findings list, it stays tied to its own Run even when a
  refresh of the first page drops its row while the decision dialog is open.
  (Fixes #1091)

- **A check guard can name a check by its role.** `evidence: [{ check: gate }]`
  resolves to that role's command. A name that is neither a check role's id or
  command nor a command in the project's declared checks is refused at the dry
  run and at start, with "Rule X waits for a check called Y, but no check in
  this flow runs that"; before, the guarded round waited forever for a check
  that could never run, saying only that it was waiting for a passing check.
  Saved Runs still restore. After Authorise another round (or Authorise N more
  rounds from here), the Findings round summary updates in place. (Fixes #1094)

- **Seats that share a model are named by role.** Instead of "X · X 2", they
  read "reviewer 1", "reviewer 2", or a lone role plainly, with the ordinals
  running across the room. Seats that share an Agent name still carry their
  label, and a Seat with no role keeps the label and a number. (Fixes #1115)

- **A host that never answers no longer holds sign-in forever.** An account read
  gives up after 10 seconds: the request is cancelled, a late reply is ignored,
  sign-in discovery reports the failed read, and the read is asked again with
  the usual backoff.

- **Usage turn counts stay right across scans.** A Claude Code or Qwen Code
  prompt whose reply is written after a scan boundary waits for the model that
  answers it instead of counting under unknown, and the desk's own recorded
  turns are recounted over the recent window on every scan, so a late overnight
  turn lands on the right day. A missing or unreadable transcript store leaves
  earlier counts as they were, and when a scan finishes the Usage cards restate
  turns as well as spend.

## 0.3.1 — 2026-09-27

HarnessDesk now turns Agents, Goals and flows into bounded, reviewable work — with clearer evidence, safer isolation and a Dashboard that makes progress and spend easier to follow.

- **A reviewer that already raised a finding is now told plainly how to close
  it on a later round.** A blocking finding could be fixed, confirmed fixed in
  two reviewers' own prose, and still sit Open forever: only the Agent that
  raised a finding may decide it, and only from a later, fresh Seat of its
  own — never told anywhere before now, so a reviewer's "this is closed" in
  its report never reached the ledger. `list_findings` now marks which
  findings on a Goal are the calling Agent's own and which of those it may
  decide right now, and every finding-raising Agent's brief (API, code,
  performance, security and test reviewer) says outright: decide each one you
  raised with `decide_finding`, against a candidate from `review_candidates`,
  before finishing the card — prose alone never closes it. A later review's
  own packet now names the raising Agent beside each finding still in
  question, since more than one Agent can hold the same role across a Goal's
  rounds. (Refs #1089, #1090)

- **Context usage keeps each reading with its note** — a cache verdict stays
  beside its token count when it fits, and wraps together at the row's edge
  when the panel is narrow.

- **Folder breadcrumbs now render and navigate correctly** — choosing a
  parent path in the folder picker no longer relies on invalid nested list
  markup.

- **"Decide it yourself" in Findings hardened against ever losing a typed
  reason, and against ever sending one to the wrong finding.** The person's
  own draft reason now lives with the finding's own dialog rather than the
  panel inside it, and is cleared the moment that dialog is asked to show a
  different finding — belt-and-suspenders for a decision a person only gets
  to make once a finding has already been through a full round of review.
  (#1089, #1090)

- **"Authorise another round" in Findings now takes a count, so a converging
  loop no longer needs a click per round.** The action used to let exactly one
  round past a stop, so a run against a round budget of 20 could need about
  fifteen presses in a row to keep going, each one reopening the same dialog.
  The dialog now has a small number field next to the button, 1 to 20, that
  relabels it ("Authorise 3 more rounds") and widens the round ceiling by that
  many at once; the run still stops at the new limit, and the stop still names
  the way forward. Leaving the field at its default authorises one round,
  exactly as before, and the authorization survives a restart the same way a
  single round's did. (#1083)

- **A reviewer whose sandbox will not let a server start no longer fails the
  change for it.** Codex's sandbox refuses a child process a listening socket,
  so every test that started a real server failed inside a Codex-seated review
  or acceptance turn while passing on the desk's own check — and one
  acceptance card answered not-met for that alone. A Seat that only reads now
  has a `run_check` tool: the desk runs one of the flow's declared checks, by
  name, on the committed change the card was handed, in a fresh checkout it
  cuts for that one run and removes after, with the check's own timeout and
  output cap, and answers passed or failed with the last of its output; a
  failure there says the checkout is clean, without ignored files such as
  installed dependencies, so it may come from that rather than the change. The
  commit is the one the card was handed or, failing that, the one recorded
  when it was claimed, never wherever the checkout is now. A check checkout a
  crash left behind is removed the next time the app starts. It never runs a
  command the agent writes or anybody's uncommitted edits; a Seat that can
  write is refused and pointed to the flow's own check card; it allows three
  runs a turn and ten a card, and none while the run is paused. Its result
  shows on the card as advisory evidence, which no rule's check guard counts,
  for or against. The sandbox is not widened. The shipped reviewers and the
  Requirements analyst use the tool for anything that needs a running server,
  and say that a refusal from their own sandbox is not a failing verdict.

- **A Seat that may edit can commit its card's work even where its sandbox
  keeps `.git` read-only.** Codex's workspace sandbox refuses writes to a
  checkout's `.git`, so a Seat held at `edit` wrote its files and then had
  every `git commit` refused with "Operation not permitted" — and since a card
  that can commit may not finish with its own work uncommitted, the card
  retried until the run stalled. Agents now have a `commit_work` tool: the
  desk itself commits the card's own work — every file changed since the card
  was claimed, and nothing that was already uncommitted before — with the
  agent's message, in the Seat's checkout or lane, and answers the new commit.
  The sandbox is not widened. The commit runs no hook, filesystem monitor,
  filter or signing program the repository configures; it refuses work a git
  filter such as LFS would touch rather than commit it raw, leaves submodules
  alone, and refuses while another committing card shares the checkout. The
  desk's own automatic git in a checkout an agent can write — evidence reads,
  status, lane creation — now runs none of the repository's hooks, its
  filesystem monitor or an external diff program; a filter it configures can
  still run there. Verbs you trigger yourself, like bringing a branch home,
  still run your hooks. The shipped Researcher,
  Requirements analyst and Implementer briefs use the tool, the uncommitted-work
  refusal names it, and when a card's finish is refused for uncommitted work
  turn after turn until the run gives up, the stop now says the Seat could not
  commit its work instead of only that it "ended its turn 3 times". (#1074)

- **A Seat still busy when a flow round fails, or a run stops, is no longer left
  holding its card forever, and it never sits there silently either.** Releasing
  a Seat interrupts its live turn; a Seat still found busy — or refused because
  a new turn started right as it was called — used to have that refusal only
  logged, leaving it claimed on its card and its paths with nothing on screen to
  explain why. The release now waits on the same signal the desk already uses to
  notice a turn ended, and goes through the moment it does, however long that
  takes — never a poll, and never abandoned. While a release waits, and for a
  minute past that if the signal still has not come, the room's own live line
  names which card is still held and which Seat it is waiting on, on a line of
  its own — never in place of why the run itself stopped or settled, and gone
  once the release goes through. A Seat handed new work while its old release
  still waits is never released out from under it, nor is one a person has since
  handed a different card of their own by hand. A Seat a stopped or settled run
  left claimed when the desk last quit is found and released the next time it
  starts — a run only waiting on a person's answer, or one already stalled on
  its own reason, is left exactly as it was. (#1027)

- **A card whose role can commit can no longer finish with uncommitted work
  of its own left behind.** A flow card whose Agent may commit (`edit` and
  above) used to be able to call `complete_claim` while its own checkout
  still held changes never committed — tracked or untracked — and the round
  closed as a success anyway. The work stayed outside every branch and
  outside the evidence ledger, with nothing telling the person; only reading
  the raw evidence record showed a zero diff. `complete_claim`, and a review
  that finishes a card the same way, now refuse that finish and say how many
  files are uncommitted — but a Goal's checkout is shared by default, so the
  check compares the checkout now against a snapshot taken the moment the
  card was claimed and counts only a path dirty since: a person's own
  untracked file, or another card's leftover work on the same shared
  checkout, is never held against a card that never touched it. A card whose
  role cannot commit at all is never checked, a claim with no snapshot (from
  before this shipped, a failed read, or a checkout with more than 500 dirty
  paths, which is dropped rather than carried in full) is never refused for
  dirt it cannot attribute, and a person's own hand finish is untouched,
  since they may have decided the leftovers do not matter. A prose-only round
  — one whose role produces no diff at all — is untouched too: that is
  legitimate, not the defect. Read what the desk observed on the card, and
  its diff is drawn stale when new dirt was left behind, even after a person
  finishes it by hand. The snapshot itself is host-only — stored with the
  claim so it survives a restart, but never a value any board or `goal/read`
  result shows, so a shared checkout's own file names never reach a
  renderer. (#1049)

- **Overview leads with a strip: Value, Turns and Tokens for the same
  window the Spend chart below draws, with Paid beside them.** Paid is the
  cash that actually left — each account's fee prorated across the window,
  plus any metered overage spent since the cycle started, shown beside the
  figure rather than folded in when that cycle start falls outside the
  window — never counting an account with no fee set as $0 (its own caption
  says "fee not set for N" and opens that account's Plan card instead). Paid
  has no period-over-period delta: there is no billing history to compare
  against yet, so Value, Turns and Tokens carry the deltas alone. Value and
  Turns are also buttons: clicking one switches the chart beneath the strip
  between cost, turns and tokens per day. A cache-hit chip rides the Tokens
  figure, and every cell's own caption says what needs saying — a ratio
  against Paid when every account in scope shares Paid's currency and has a
  fee set, a per-turn price, how many agents a figure is known for — never a
  repeat of the number beside it.

- **Plans is a table now, sorted by what is left, filtered by shape.** The
  card grid read fine at a handful of accounts and badly past that: nothing
  about it could be sorted, filtered, or scanned at a glance for the one
  about to run out. A row of shape chips (Windows, Allowances, Balances,
  Keys, Free, Not reporting), each with its own count, sits above one table —
  mark, account, a status chip, a "left" bar, the percent, the figure in the
  vendor's own unit, an approximate turn count, and the reset — and a row
  expands in place, on click or on Enter, into that account's own shape body:
  the existing card for a windows plan, and five new ones for an allowance, a
  prepaid balance, a metered key with its own budget, a free/local agent, and
  an agent that reports nothing at all, each with its source, its age, and
  the one thing to do about it.

- **The Dashboard's rail lists views, and the account you're looking at is a
  choice in the header.** The rail used to hold one row per account, which
  duplicated the card list a click away, mixed a plan's percentage with a
  prepaid balance and a bare dash in one column, and answered "look at one
  account" — a filter — with what read as navigation. It now holds five real
  pages — Overview, Plans, Spend, Activity, Projects — each a click from ⌘U,
  the sidebar's Dashboard row, ⌘K or the menu bar item (all landing on
  Overview); an account's own "Usage" opens Plans, scoped to it, the way
  clicking that account in the old rail used to. Picking an account from the
  new "All accounts ▾" header control scopes whichever view is open, and the
  choice survives a switch between them.

- **A run stopped at its round budget now says how to let it continue.** The
  control already existed — the Findings tab's "Decide this run" opens
  "Authorise another round" for exactly this stop — but nothing on the stall
  itself pointed there, so a person reading "This run reached its limit of N
  rounds." or "Round N ended with M open findings." had no way to find it.
  Both messages now end with "To let it continue, open Findings and choose
  Authorise another round.", in the button's own words, and only for the
  stops that action actually answers — never a design problem or a pending
  regression or security claim, which need a person's judgment first, not
  another round. (#1051)

- **A step after an isolated one now works on that step's actual commit.** A
  flow step that depends on an isolated step's finished work — a tester after
  a developer working in its own worktree, say — used to open in the project's
  own checkout, still at the commit the run started from. It ran the tests
  there and reported problems with code it never had, round after round. Such
  a step now opens in a worktree of its own, cut from that commit, and the
  project's own checkout is never moved. A step handed several different
  commits (a debate round reading both positions, a judge comparing attempts)
  is told each one's commit, branch and folder. If that work cannot be
  reached — its worktree is gone, or it was never committed — the run stops
  before the step opens and says which step and why. The dry run marks each
  step that will get a worktree this way, and a reading step's worktree lets
  its ports and browser profile go as soon as that step's conversation
  closes. (#1053)

- **DeepSeek Harness and OpenRouter no longer read "doesn't report usage" on
  the Dashboard.** DeepSeek's prepaid balance (`api.deepseek.com/user/balance`)
  shows as a credit balance, the same shape Cline's and Amp's already do.
  OpenRouter's key limit and account credit balance
  (`openrouter.ai/api/v1/key` and `/credits`) show for any agent that has an
  `OPENROUTER_API_KEY` of its own, whichever CLI that row runs. Both read the
  key from wherever the agent itself already keeps it — never a new field to
  fill in — and a 401 now reads as "sign in / check key" instead of either
  crashing or going silent. (docs/usage-dashboard.md)

- **An effort mismatch found only once a conversation opened is worded
  truthfully, and one runtime's levels are no longer copied onto another
  model's own.** Two small fixes to seating an Agent's effort. First, an ACP
  agent that names its models only through its session's own controls — never
  `session/new`'s per-model list — had every model handed whatever levels the
  first model choice with any happened to declare, silently, as though they
  were that model's own; a model with none of its own now falls through to
  the session-wide levels instead, correctly marked as a shared fallback a
  refusal must never be built from. Second, when a Seat opens and the only
  difference from what was asked is the effort it reads back — a runtime that
  settled on a different level under its own name, or answered a concrete
  level for a `default` ask — the refusal used to say the runtime "does not
  offer" the effort, which was false: it opened, and is running one, just not
  the one asked for. That line now says what actually runs, still stopping
  the seating there rather than trying another runtime in silence; "does not
  offer" is kept for a runtime that refuses an effort outright. (#1023)

- **A finished card's diff no longer keeps changing after it's done.** On a
  shared, non-isolated checkout, `Observer.observe` re-diffed a card from
  where its own work began all the way to the checkout's HEAD *as it stands
  now* — so once a later card, taking its own turn on the same branch,
  committed, every earlier card that had already finished picked up that
  commit too. In UC5's "Pair build", four prose-only cards that never wrote
  anything all showed the contract card's own file changes once it landed.
  Every way a card's claim clears — finished, released, abandoned, blocked,
  taken over, or a Goal wrapped away — now reads its checkout's HEAD once, at
  that moment, and records it on the card itself as where it stopped; a diff
  observed once the card is no longer held is bounded to that point, never to
  HEAD as the checkout stands whenever a board happens to reopen, and a
  bound that cannot be computed at all answers with no diff rather than a
  different one. A card still claimed is unaffected and keeps measuring to
  HEAD as before; an isolated lane, where each card already has its own
  checkout, was never affected either way. A card with no recorded stop —
  one that finished before this shipped, or whose checkout could not be read
  in time — is never diffed unbounded to make up for that: it keeps whatever
  it last showed, or none at all if it never had a diff, rather than being
  measured against a branch that has since moved on. Abandoning, finishing or
  releasing a card can now wait up to 10 s for a slow git to report where the
  card stopped. (#1035, #1042)

- **What a plan costs is now something you set, once, from a suggested public
  price.** The Dashboard's "Paid" figure has always needed a fee nobody could
  read off any API — Anthropic, OpenAI, Cursor and Copilot never say what
  their own seat costs — so it stayed absent. Settings › Agents now offers a
  one-click suggestion where a vendor's own pricing page gives an unambiguous
  number (dated and linked back to it), or a plain amount and currency
  otherwise; either way it is your own click that sets it, marked "you set
  this", and it stays until you edit or clear it. A key or metered account can
  also carry an optional monthly budget, unrelated to any vendor limit. No
  rate is bundled or guessed — the same rule the model-price overlay already
  keeps.

- **"What it cost" draws a line as well as bars, against its own past.** A
  Bars/Line toggle beside the range control is remembered per user. Either
  view now carries a dashed line for the previous period of the same length,
  aligned day by day, an emphasised mark on today, and a hatch for a day
  before the ledger's own coverage — never an empty, priced day. The total
  above the chart carries its own change against that previous period.
  "Where it went" replaces the doughnut and its separate table with one thin
  distribution bar and the ranked rows beneath it in the same colours; rows
  past six fold into "Other · N", and the by-agent view alone carries a
  change chip, since only an agent's identity survives between periods
  honestly.

- **Cursor's work now shows in what it cost and where it went, from every
  machine on the account.** Cursor keeps no local transcript, so it used to
  contribute nothing to the ledger. Its own per-request usage events —
  account-wide, covering every machine signed in — now sync in, so the
  Dashboard can show its tokens, its requests, and Value at the tokens' own
  list-price estimate.

- **A review's `against` can no longer wedge a Goal's findings ledger forever.**
  `record_review` used to accept any string in `against`, but the ledger's own
  reader has always required each one to be a full commit id — so a candidate
  id passed in by mistake produced a line the reader would silently skip on
  every read, and the Findings tab and the Wrap dialog said "some evidence
  records could not be read" with no way to tell which one or fix it.
  Recording a review now refuses a bad `against` entry immediately, naming
  its position and pointing at `git rev-parse` to get a real one, with the
  exact rule the reader already enforces — an id copied upper case, or from a
  SHA-256 repository, is accepted and stored the way the reader reads it; the
  whole finished record is also checked against that same reader before it is
  ever written, so no other field can drift either. And when an older,
  already-unreadable line's card can still be told apart, the ledger notice
  now says how many lines it is and which card's review to redo — always that
  Goal's own card, never another Goal's whose card numbers happen to collide,
  and never more than three named before it says how many more.

- **A mixed race no longer stalls before the judge, and a race started from
  the generic Flow-start seeds two competitors, like `/race` always has.**
  In `comparison` (race and judge), the one rule that opened the judge round
  fired only when every competitor's own check passed; when both competitors
  delivered but the check passed for one and failed for the other, no rule
  matched and the run stopped before a judge ever weighed in, on a result the
  shape exists to let a judge decide. That rule now fires once every
  competitor's check has finished and at least one passed, with every
  competitor's own result still on the board as the judge's evidence — only
  when nothing passed does the run stop for the person, naming each card and
  what it answered. Separately, starting
  `comparison` from the generic Flow-start dialog opened one competitor card,
  because the shipped file's `competitor` role had no declared width of its
  own and only `/race`'s own seat substitution ever supplied one; the role
  now declares `count: 2` itself, so either entry point opens two, and
  `/race` still adds its own real value of two distinct, chosen seats.
  (#1032)

- **A flow card no longer offers or accepts a word borrowed from a sibling
  role.** When one Agent plays two roles of the same flow with two different
  outcome vocabularies — UC1's `requirements-analyst` as both an analyst and
  an acceptance reviewer, UC5's `implementer` as both a proposer and the
  writer of the contract — a role's card used to offer, and its
  `complete_claim` used to accept, the Agent's whole cross-role vocabulary
  rather than just its own. A plausible but wrong word (a `contract` card
  answered `agreed`, which is really `proposal`'s word) passed silently, and
  the run only dead-ended rounds later with a generic "no rule takes it
  further" instead of the specific refusal at the moment it happened. A
  card's instruction and its accepted answers now exclude only a word that
  belongs to *another* role's own rules — an outcome no rule anywhere routes
  is still a legitimate answer, exactly as before, since that is how a round
  is meant to stop for a person; and when one does, the run settles at once,
  naming the exact card and word. (#1034)

- **An independent judge seats on an ordinary desk again.** Two things still
  made a provider read as unknown on a real machine, so a role
  `independentOf` a Codex or DeepSeek competitor could not seat. Codex's
  configuration was given up on whenever any value held a `{`, including a
  JSON blob in one quoted string, which an MCP server's env commonly carries.
  A fresh DeepSeek install's own patch file, comments over an empty `[]`,
  was refused as unreadable. Both now read as they are. A real inline table,
  or any other shape the reader cannot fully account for, is still unknown.

- **An agent that has not answered yet no longer reads as signed out.**
  Readiness used to have one guess for both "nobody is signed in" and "still
  loading, or the read failed" — so while an account was on its way in, the
  menu bar and the header strip claimed a sign-in was needed for however
  long that took, even though the footer and the seat menu already stayed
  neutral about the same agent. Readiness now has a state for not knowing
  yet, and every surface draws it the same quiet way. The menu bar's row
  says "Not answered yet" rather than offering a sign-in it cannot back up;
  the header strip stops naming it in its "needs sign-in" count; the
  Dashboard's "has nothing to report" card no longer appears for it;
  Settings › Runtimes lists it under a "Not answered yet" heading of its own,
  neither "Needs attention" nor a "Ready" it has not earned; the Runtimes
  row in the Settings window's own nav no longer lights for it; and the
  whole-desk survey (the empty pane's "now what?") says so instead of a
  tagline or a bare "Ready." An agent's own page says it has not answered
  yet rather than "Not signed in", says a session would not start only once
  every one of its accounts that can answer has answered, and asks before
  removing an account that has not; an extra account that could not start
  says "Unavailable" there, as the list does (#1038). A read that fails no
  longer forgets the last answer, and is asked again on its own, soon at
  first and then less often, so an agent never sits at "Not answered yet"
  with nothing asking (#1021). (#986)

- **A role `independentOf` a DeepSeek or Cursor competitor could never seat.**
  The desk could only read the vendor behind Claude Code, Gemini CLI and
  Codex, so any other predecessor made the vendor unknown and, since an
  unknown vendor is never taken for independent, the step stalled with no way
  forward. DeepSeek Harness now has its own reader; Cursor still has none,
  on purpose (below). Independence itself is unchanged — still refused the
  moment any doubt exists — but three places that used to answer a vendor
  they could not actually rule out now answer unknown instead, and the stall
  says more when it still cannot be proven.

  Codex's own reader used to scan the whole of `config.toml` as one flat
  file, which both missed real overrides (a header with a trailing comment,
  whitespace around a header's dot, a multi-line string that merely
  *contained* something that looked like a header, a dotted key, an inline
  table — each could hide a selected override from a line-based scan) and
  wrongly counted unselected ones (an inactive `[profiles.*]` or
  `[model_providers.*]` table kept around for occasional use). It now merges
  every layer it reads — home `config.toml`, each sibling profile file, and
  a project's own `.codex/config.toml` — into one decision: which `profile`
  every layer agrees is active (layers that disagree are unknown), and that
  profile's table and any root override from every layer that has one, not
  only the layer that selected it. Anything the scanner cannot fully account
  for now answers unknown outright rather than being skipped. A Codex
  launch's own `-c profile=…` override is counted the same way `-c
  model_provider=…` and `-c base_url=…` already were.

  DeepSeek Harness's reader existed but was never reached — `known-agents.ts`
  had no entry for it, so the real lookup a spawned agent goes through never
  found one. Reached now, it also checks more than a `baseURL`: a live
  `llm-pi-ai` route, an `agent-default-model` provider other than the vendor
  default, or an `insert` anywhere in either of DSH's own patch layers each
  now answers unknown too, since any of them can redirect a session's
  default provider without ever touching an `llm-deepseek*` `baseURL`. A
  `DSH_HOME` starting with `~` is expanded the way DSH itself expands it,
  and a value that is still relative afterward is unknown rather than a
  silent guess against the wrong directory.

  Cursor still has no reader: which vendor a Cursor session reaches is a
  choice made per conversation, not something a runtime- or project-level
  check can answer honestly, so guessing was refused rather than risked.

  A further review found five more gaps in these same two readers. DeepSeek's
  patch files are now parsed with the same strict YAML this desk reads a flow
  with, rather than a scanner that only understood a plain block-style list —
  a flow-style item, a quoted key, an indented list or a JSON-style patch all
  used to pass straight through unread, still answering DeepSeek's own API.
  The row's own launch arguments are checked too: only `--profile acp`, DSH's
  own template, is read as the `acp` profile now; anything else — another
  flag, a different profile — could load an overlay these two files never
  mention, and answers unknown. On Codex's side, normalising a header's
  dotted path no longer eats the spaces inside a quoted profile name
  (`[profiles."a . b"]` no longer loses track of which table `profile = "a .
  b"` selects), a quoted key carrying a backslash escape this scanner does
  not decode is no longer read as a plain, unmatched key, and a multi-line
  array — common as an `[mcp_servers.*]` table's own `args` — is now followed
  to its own closing bracket instead of making an otherwise plain
  configuration unknown.

  When independence still cannot be proven because an earlier card's own
  provider could not be read, the stall names the agent that held that card,
  by number and by its own presentation name where the desk has one. What it
  says next now depends on whether there is anything to fix: an agent with a
  reader that merely could not rule an override out is told to fix that
  configuration; an agent with no provider reader at all is told instead to
  drop `independentOf` for the step or seat that card on an agent whose
  provider can be read.

- **An agreed split of files is enforced.** A flow round of several cards gave
  every card the same `files:` list, and the host seated both even though
  their paths overlapped, so two developers who agreed to stay out of each
  other's files were never held to it. Now the agent that agrees the split
  records it when it finishes, with `complete_claim`'s `split` — one list of
  paths per card — and a rule's `split: <role>` gives each card of the next
  round its own list. A split whose parts overlap is refused as it is
  recorded; a round with no usable split stops before any card opens and says
  why; and the dry run, and so the start, refuses a flat `files:` on a round of
  more than one card (a run already saved with that shape still restores and
  keeps running). Any claim whose paths overlap a live one — including the one
  made for a Seat as it opens, and a person's assignment — is refused with the
  paths and the card holding them, and a Seat the refused round had already
  opened is stopped and let go rather than left holding its card.

- **Two Seats that may commit no longer share one working tree.** A flow
  role that seats more than one card at a time — `count: 2`, or a list of
  Agents or seats — with a grant that lets them commit (`edit`, `publish` or
  `merge`) and without `isolate: true` ran every card in the same checkout,
  where each one's commits and branch changes landed on the other's work. The
  dry run, and so the start, now refuses that shape and names the role and the
  fix: add `isolate: true`, or lower its grant to `read`. Only two or more
  Seats that may commit are refused: a writer beside reviewers that only read
  is fine. And a debate round of an Agent that both writes and reviews is no
  longer taken for a review round, so it is never stopped with "Some findings
  could not be read", and the flow's start screen no longer shows the review
  note for it. When such a round reaches the budget it says "This run reached
  its limit of N rounds"; a review round that stops on an unreadable ledger now
  says it was evidence records that could not be read. A plain round with
  several cards is blind when its role says `blind: true`.

- **A Seat preference naming an effort its model does not have is refused
  before any Seat opens.** `runtime=model/effort` used to pass every plan —
  a flow's own `seat:`, an Agent's `prefer:`, and this Mac's own seating —
  whatever the model, and only fail once a Seat actually opened, with "no
  session option named effort". With no fallback the round stalled with that
  raw wording; with one, the flow quietly seated a different agent instead.
  Every plan now checks a preference's effort against the levels that model
  itself reports — read from its catalogue entry, never a session — and
  refuses it by name, in the runtime's own labels, with the levels it does
  offer. A model whose catalogue names no levels at all is left alone rather
  than guessed at, since some agents report every model's levels as whatever
  the current session happens to be running; so is a model whose reported
  levels are only that same session-wide reading, copied onto every model in
  the catalogue rather than declared for this one — a generic agent's own
  levels are trusted, but a probe's are not vouched for on a model it was
  never actually running; so is `default`, which asks for whatever a model
  already runs at rather than one of its named levels. Where a runtime cannot
  say in advance and only opening the Seat reveals the mismatch — an outright
  refusal, or an effort quietly dropped and read back as something else, the
  way a control with nothing to choose is — that no longer falls back to the
  next candidate in silence: the round stops there, naming the refused
  preference and saying the rest were never tried.

- **An isolated flow runs on any agent.** A competitor in an isolated lane
  was refused on every agent that cannot take the lane's port variables per
  conversation — "cannot pass a lane environment to a session" — so a
  comparison with one of them could not start at all. The Seat now opens in
  its own lane all the same, and its first message gives it the lane's ports
  to pass to its commands itself. And when a Seat of a round cannot open, the
  room now says why beside the header's **Needs you**: what refused it, which
  of the round's other cards were held back with it (a round's cards start
  together), and what to do next.

- **Wrapping a Goal right after stopping its run now waits for the stopped
  Seat's answer to finish saving.** That answer is written to disk a beat
  after the turn ends, and wrapping right away could catch it mid-write: the
  receipt could then say a Seat that had answered "has no recorded answer",
  or the wrap could refuse with "This Goal changed while you reviewed its
  receipt. Review it again." A read now waits for that write first, so the
  receipt always carries what the Seat actually said.

- **The Dashboard shows when the work ran.** A new "When it ran" band draws a
  year as a calendar heatmap — Year or By agent, Tokens or Cost — with the
  active days, the current and best streak, and the busiest day beside it. A
  day before the ledger has scanned that far reads as unknown, not empty.

- **A flow Seat's question waits for you.** On a run you started, a Seat's
  question is no longer cut off after twenty seconds: it waits for your
  answer. In a Goal a trigger opened, it waits as long as **Settings ›
  Permissions › When nobody is here, an agent's question waits** says — five
  minutes by default, from stopping right away to waiting until you are back
  — and then its run stops for you. Answering it after that, on the room's
  question card, now carries on the work: the Seat is handed your answer in a
  turn of its own and the run goes with it, where before the answer went
  nowhere. While a run is stopped like that, its board draws the Seat's card
  in **Needs you**, as the header already said. A Goal started in a project
  opened through a link is no longer listed a second time under **Other
  projects**.
- **A sign-in that wants a pasted code asks for it.** When an agent's browser
  sign-in cannot finish by itself, the page shows a code to paste back into
  the agent's sign-in command — which the desk runs in the background, so the
  sign-in used to wait forever. Sign in now shows a password field for that
  code beside the page and Cancel, and hands the code to the command. The
  code is never logged, kept or repeated in an error.
- **Secondary text is its own level again, and a segmented control shows its
  choice.** Secondary and tertiary ink measured a hair apart — the app read
  as two greys doing the work of three — so secondary moved to the grey
  ramp's own darker step, easier to tell from a count or a timestamp at a
  glance. A segmented control's chosen answer (Settings › Appearance's
  dials, a Dashboard pivot) is lifted on the card again, with a hairline
  shadow and primary ink, instead of blending into the track it sits on.

- **A request-based Cursor plan shows its requests left, first.** An account
  still on Cursor's older, request-quota tier is billed against its own
  request counter whether or not the dashboard's summary resolves a percent —
  that percent measures a different, dollar-denominated pool, so an account
  can be out of requests while the summary still reads as mostly left. The
  card now leads with the Requests lane whenever the counter names the
  current cycle, with the summary's percent beside it as a comparable scale
  and an on-demand budget of its own when the account has one turned on.

- **A signed-out agent's mark looks empty.** The seat's badge and the menu's
  mark for an agent with no one signed in were meant to read as an empty seat
  and never did; they now draw a dashed ring with no plate and a quieter
  glyph, so an agent that cannot start a turn no longer looks like one that
  can.

- **The account menu says less.** Every account is one line — its name and
  what is left — with the address and plan on hover rather than under every
  name. An agent with several accounts shows its mark once, as a heading with
  its accounts under it. Agents still waiting for a sign-in step behind **Add
  an account…** instead of filling the list, the **Local** tag on your profile
  is gone (every profile is local), and **Usage remaining** no longer takes a
  row to say "—" when nothing is metered. The current account is marked by its
  filled row rather than a tick, so every figure ends at the same edge, and
  Dashboard — already in the sidebar's nav — is no longer repeated here.

- **Old DeepSeek bridge removed.** If your `agents.json` runs
  `@harnessdesk/dsh-acp`, change that row to `{ "id": "dsh", "template": "dsh" }`
  — DeepSeek now runs on DSH's own ACP server.

- **DeepSeek seats finish their cards.** A DeepSeek conversation's board
  calls — finishing a card, claiming one — were refused as unattributed,
  because the only way it reached HarnessDesk's tools was one tool server
  shared by every DeepSeek conversation, which cannot say which one is
  calling. DeepSeek is now in the agent catalogue, on DeepSeek Harness's own
  ACP server (`dsh --profile acp`), which takes HarnessDesk's tools per
  conversation, so each seat's calls are its own. Its model picker names each
  model rather than printing its route, a reopened conversation resumes
  instead of failing, and its steps read as sentences — "Read README.md",
  "Updated the plan", the command it ran — with the matching glyph and no raw
  tool name under them. An agent upgraded to take the tools is offered them
  on its next restart, not only after the app restarts.

- **A standing notice stays in its own pane.** The floating banner stack (a
  Library import offer, an account warning) used to span the whole workbench,
  so it could sit squarely over a room's Board row, cut through the top of
  Chat, or spill into a docked browser pane's own toolbar and catch a click
  meant for its reload button — all unclickable until the notice was
  dismissed. A room now leaves room for whatever notice is showing, its rail
  and reading side moving together. The notice itself rides the pane being
  read — a panel zoomed to fill the window, or laid over a narrow one, takes
  it along — never narrower than a card can be read at, and always below
  that pane's toolbars rather than over them.

- **An Agent can be started at a higher ceiling, and its MCP servers load.**
  An Agent whose ceiling is publish or merge was always seated at edit from
  the app, so an MCP server it declared — which needs a Seat that may merge
  — never loaded. Its page now offers **Start at a higher ceiling…**: the
  levels up to its own ceiling, each saying whether the runtime taking the
  seat holds it or can only be asked to, with merge saying it loads the
  Agent's servers. The plain Start still seats at edit. Approving a server whose
  review shows a value only as set now asks you to confirm you know what
  that value is, since a value that changes what the server does can hide
  behind a name that looks like a credential. A Seat that falls back to
  another agent says its content was approved for the first one, a server
  that ignores being asked to stop no longer outlives a quick quit, and a
  Seat the agent still held when it was reopened keeps its servers.

- **Goal boards save whole, and a stuck Goal clears without a restart.** A
  board change that rode along with an assignment could be reported saved
  before its name, messaging and plans were written; they now land in the
  same write. A Goal whose failed assignment could not be set aside
  retries that once the next board save lands, instead of waiting for a
  relaunch. A legacy flow's member roles survive a Goal being read back.

- **A Goal's work survives a relaunch.** Quitting while a Goal's agent was
  working, or waiting for you to approve a command, used to leave the Goal
  reading "Running" after the next launch while nothing ran and the approval
  was gone. Now the desk reopens that agent's conversation and hands it its
  card again, so it picks the work back up and asks again; one that cannot
  be reopened stops the run and says why. A Goal's Findings pane now shows
  the run that is going on, not an older stopped one that shares its Goal.

- **A Goal or room now has one header, and it says what it should.** A Goal's
  page used to stack two headers naming it — its own, then the room's, one
  of them running its full folder path across two lines — and named the
  person as a card's author when a trigger's own run had opened it
  unattended. Now there is one row: the Goal or room's name, its state as a
  chip, the project's short name (its full path a hover away, never the raw
  folder), who is here, and — for a Goal a trigger opened — where it came
  from. Messaging is a plain icon toggle instead of the words "board-only"
  or "messaging on". The sidebar names every Goal by its own sentence
  instead of leaving it bare beside a status chip, gives each "Needs you"
  row a reason so two conversations under the same agent's name no longer
  read as one row twice, and a project reached through a macOS symlink
  (temporary folders behind `/var` → `/private/var`) is one row, not two.
  Every Agent's ceiling chip now reads in the same neutral tone; "asked" is
  the ordinary state for a runtime with no control that holds one, not a
  warning.

- **Starting a team is two clicks, from files you can edit or write yourself** —
  New session gains **Start with a team**, alongside the solo and room
  choices: a catalogue of shapes — Fan out, Review, Compare, Relay,
  Investigate, Align, and a seventh, unordered custom starting point — each an
  ordinary file, none of them a special case in the app itself. Choosing one
  reads its populated dry run before anything opens: every Seat it would
  take, every command verbatim, the rules a round moves through, and whether
  independence from the author is known. Every Seat a front-door run opens
  must actually hold its ceiling — a runtime that can only be asked shows an
  honest refusal and its fix rather than starting under a weaker policy, so a
  fresh install with one ready runtime still gets exactly what it asked for.
  The same door opens from a branch's own menu, a pull request's row, ⌘K, and
  an empty Goal's board, prefilled with what that place already knows. A
  **Review…** of a branch, a pull request or a diff runs three read-only
  specialists at the commit it resolved — each in a checkout of its own cut
  from that commit, whatever you have checked out — and never offers a shape
  that starts by editing.
  **Your own shape…**, the catalogue's last row, is an ordered editor for
  Agents, checks and person steps and the rules between them — no YAML to
  write — with the exact file shown and updated as you go, a graph view of
  the same steps and rules for a shape that branches or loops, and a save to
  the project or to yourself, previewed first; starting needs no save at all.
  **Every time…**, on a shape or on an Agent's own page, composes a disarmed
  trigger — a pull request, an issue or a schedule — and saves it to the
  working tree; it is never itself consent; the existing Triggers preview and
  an explicit Arm, bound to what is actually committed, are what let it run
  unattended.
- **The Agent page is now an editor, and Agents can be made from nothing** —
  a name, description, answers and produces are each edited in place, with
  the exact line the change would write shown before Save; a hand-written
  comment and the rest of the file survive untouched, and a value that spans
  lines refuses with a route to the file rather than being flattened. **New
  Agent** starts from a shipped Agent or from a blank draft — nothing is
  written while typing, and only an explicit Create or Save writes anything.
  An interrupted save is listed with Resume or Discard, never resumed on its
  own.
- **A project can open bounded work on its own, and you decide exactly what that means before it ever runs** —
  a project's own `.harnessdesk/triggers.yml` declares what opens work: a
  pull request, an issue, or a schedule. A project's page now has a Triggers
  section listing each one as a sentence — "When a pull request opens or is
  pushed, open review-pr, at most 4 at once" — with what last happened,
  including a skipped firing and why. Turning one on opens the exact arming
  review before anything is armed: the committed file it reads, every Seat it
  would open and every candidate passed over, each trusted command verbatim
  with its folder and timeout, how firings group into one Goal, what a later
  push does, whether a fork is ever run, the total budget, and the daily
  reservation it would take — closable only by an explicit Arm or Cancel,
  never by a stray click or a held Return. History pages every firing, newest
  first, and always names an exact duplicate rather than a second round.
  An issue trigger that reads comments fires only on the armed account's own
  comments unless it says `from: collaborators` or `from: anyone` (which the
  review warns about), and nothing the desk posts itself ever fires one. A
  runtime that is down or a sign-in that blinks never consumes a firing: it
  waits and starts once it can. Settings › Workspaces adds "Triggers on this
  Mac": pause every trigger on this machine at once — which stops watching
  and holds the work triggers started, and resuming continues it — and a
  daily cap in USD, shown against what is reserved and charged today; zero
  means no new paid work, and an unreadable charge reads as unknown, never
  zero. Permissions › Ceilings adds a second policy,
  answering what a Goal a trigger opened does when a runtime cannot hold a
  ceiling — refuse by default, or an explicit choice to seat it and say so —
  kept apart from the existing choice for a conversation you are watching. A
  Goal a trigger opened now says where it came from ("from PR #12", "from
  issue #7", "from a schedule") in its own header and in the sidebar's room
  row, and every wait on it — a held message or action, a question nobody
  answered, a person's card, a stopped run, an unreadable source — shows
  plainly as Needs you, named and with a working way to resolve it; a Goal's
  receipt keeps that same origin and stop reason once it wraps. macOS
  notifications gain two kinds of their own: unattended work that needs you,
  and a trigger that was skipped, each individually silenceable the same way
  every other kind already is. Nothing about this is a promise of an exact
  invoice — arming and Settings both say so — and nothing runs unattended
  until a person on that machine has explicitly armed it.
- **An Agent can carry skills, MCP servers and its own notes.** Its file
  declares them by name — `skills:`/`mcp:`, editable from the Agent page,
  with an empty list read as "Runtime defaults" rather than "None" — and a
  Seat freezes exactly what loaded at open, never picking up a later edit or
  approval. Agent-local content (a `skills/` folder beside the Agent's file)
  is untrusted until a person reviews the exact bytes and approves them, once
  per repository, Agent, runtime build and effective ceiling; loading an
  unapproved bundle is refused rather than substituting a different runtime
  or silently skipping it. An external MCP server is classified `merge` by
  default and reached only through the desk's own gateway, never a direct
  unmediated connection, and runs only when a Seat that may merge lists or
  calls its tools. The bundled Claude Code bridge, and any ACP peer that
  negotiates the extension, honor a scoped filter; Codex reports it
  unsupported. The host stages exactly what was approved and hands a runtime
  that copy, and a Seat's filter is re-applied when its conversation is
  resumed or its agent restarts (forking such a conversation is refused).
  `NOTES.md` beside an Agent's file is private working context the Agent page
  reads and clears, never system instructions, and is not loaded onto a Seat
  in this release.
- **A Seat's name card and the Library show what actually loaded** — an
  Agent's page, its name card and a project's Library page each show
  declared skills and servers next to what a Seat's runtime build actually
  reported back, with "declared, not loaded" distinguished from "not
  recorded" (an Agent with nothing declared, or a Seat opened before this
  shipped) so neither reads as a fabricated success. The Library's Agent
  filter narrows to what one Agent declares without changing the measured
  reach every other row already showed.
- **A Goal can cite committed project memory that outlives the Goal that
  made it.** A person picks a wrapped source Goal and one of its project's
  committed `.harnessdesk/memory/*.md` files, at an exact revision, and
  confirms "Cite in this Goal" — the exact bytes, the source Goal's receipt
  and the Seats that were there are retained immediately, before the
  citation is saved, so a later reader still sees the original text even
  after the source Goal, its Git history or the whole desk that made it is
  gone. Every honest gap says so: "Source Goal unavailable; retained copy",
  "Original revision unavailable", or, for a citation made before this
  shipped, "The original source was not retained" — never a guess dressed up
  as the real thing. Opening a citation only ever displays it; it starts no
  turn and grants nothing.
- **Backup and restore now carry this history too** — every retained
  citation and every Seat's attachment record round-trip through the same
  backup file, restored as history a person can read, never as a live grant:
  an imported Seat attachment epoch is always marked restored, and an
  imported citation can satisfy only the one dependency edge it created, never
  authorize new work. One damaged entry in an otherwise-good backup is
  refused and counted; it does not stop the rest of that history from coming
  back.
- **A paused or uncertain finding posting is yours to settle, and nothing is
  posted twice** — the Goal's Findings pane lists each closed-round posting
  that needs you with the reason: *Post again* reads the pull request back
  before anything is sent, *Skip* asks why and puts that on the receipt, and
  rounds kept on the desk before a pull request was bound are posted only
  after you preview and confirm them. A wrapped Goal's receipt opens each
  finding's history and carries unresolved ones into another open Goal, and a
  finding's history lets you withdraw it or accept or reject a claimed repair
  yourself, with a reason. Fixed along the way: wrapping could hang while a
  flow seated a card; a decision made while a round was closing could be
  lost; a reviewer in a blind round could read a sibling's verdict or reach it
  through a new card; two submissions of one decision could both apply;
  *Merge anyway* was greyed whenever nothing had been posted; and `review-pr`
  stopped before its referee after one repair.
- **The findings ledger has a home in the Goal rail, and a stopped run asks you directly** —
  Findings joins Board and Chat on a Goal's own rail: filter All, Open or
  Blocking; a row shows a claimed repair honestly ("Repair claimed · awaiting
  review", never "Verified") and whether it is currently blocking or
  advisory; opening one shows its full history — the original claim, every
  later repair and verdict with who recorded it, and where it was actually
  posted — and the raising Agent's own historical record, even if that
  session has since moved on. A run that stopped for you — its round budget
  reached, too many rounds without progress, or a repair rejected twice —
  says so on the Goal, with the choice to authorise one more round, merge
  anyway with the exact unresolved findings on record, or drop it; none of
  these edits a check, review or finding to passing, and merging still goes
  through the existing confirmation. A wrapped Goal's receipt now shows the
  findings it owned when it wrapped and any such override, and you can carry
  an unresolved one into a later open Goal by reference — the same id, the
  same original Agent, the wrapped receipt untouched. Starting a review flow
  now shows its effective round budget up front, and that a review round's
  reviewers cannot message or post anything — not each other, not the pull
  request — until every reviewer has finished and the round closes together.
  A new shipped flow, `review-pr`, is the ordinary example: a fixer, two
  independent reviewers, a mechanical check, and a person referee gated on
  the pull request still being the one that was reviewed.
- **Review findings are recorded once and followed to the end** — a reviewer
  raises each finding as its own record, a repair is a claim until the
  reviewer that raised it confirms it in a later round, and a finding keeps
  its identity when a person carries it into a later Goal. A flow run now
  stops for you after its round budget (three by default), after two rounds
  that brought no new evidence, or when a finding's repair is rejected twice;
  several reviewers judging at once no longer see each other's findings or
  messages until the round closes, and a later review is handed the exact
  change since the last one. When the round closes, its findings and reviews
  are posted to the Goal's pull request together, each saying which Agent
  made the claim and at which revision; a repair lands on its finding's own
  comment or thread. Nothing is posted twice: a comment whose answer was lost
  is read back from the pull request, and one the desk cannot confirm waits
  for you, and is written into the receipt as a gap only when you say so.
  A reviewer can no longer post to the pull request itself while its round
  is blind. Without a bound pull request, or with posting off, rounds stay
  on the desk.
- **A reviewer's finished card no longer goes back to "claimed".** If
  another Seat opened on the same Goal while a reviewer was completing its
  card, the reviewer was told the card was done, but the board kept it
  claimed. The flow then sent the reviewer the same card again, or waited on
  it indefinitely. A completion is now saved. A completion whose card was
  released or reassigned while its review was being checked is now refused.
- **Assigning a card just after adding it no longer leaves the Goal stuck.**
  If the card's save was still queued, the assignment used to be refused and
  stayed half-done, so the Goal then refused every later save. Relaunching
  didn't help, because the desk failed to start while it tried to finish the
  assignment. An assignment or release that can't finish is now set aside:
  the Seat it opened is closed, and the Goal says what happened. A patch
  applied with `git am`, or a cherry-pick committed after a conflict, now
  counts as a step's own work. A wrap receipt lists any card that recovery
  set aside, with the reason. A change refused because its save failed no
  longer leaves its line in the Goal's channel.
- **A project's Flows are visible, previewable and updatable** — a project
  page now lists the flows it can start, layered from the project's own
  files down to the ones that ship, with what a nearer file shadows called
  out rather than hidden. Starting one previews the honest dry run first:
  every round, seat and evidence guard it would open, before anything runs.
  *Update…* converts an old project flow file to the current format as one
  reviewable diff, covering every Agent file it would also write, resumable
  if interrupted partway. Starting a flow from a new session now offers a
  single Goal the same way an ordinary conversation does.
- **`/race` is now an ordinary flow, not a second execution path** — racing
  two seats substitutes them into a shipped flow's own designated role and
  runs it exactly like any other flow, so its progress, checks and evidence
  show up the same way. A run's status is visible on its Goal, including a
  failed check's retry.
- **Evidence guards are satisfied by the facts the desk records** — a check,
  a structured review, an observed diff, CI or pull request now speaks for
  the revision it names wherever in the run's dependency chain it was filed,
  and every new fact re-reads a waiting rule, so a guarded step no longer
  waits forever. A diff counts what a step committed since it began, straight
  onto the default branch included, and a run waiting on evidence says what
  for. The comparison flow's merge card names the exact revision the judge
  picked.
- **An independent step is judged on the vendor an agent really calls** —
  each runtime now reports which vendor's models it reaches, read from the
  agent's own configuration, and says it cannot tell whenever a provider or
  base URL is overridden or the account pays through a gateway. A step that
  must be independent of an earlier one is refused rather than seated on a
  runtime whose vendor is unknown, whatever that runtime is called.
- **A check without an explicit checkout now runs once per predecessor
  subject** — each competitor's own isolated work is checked on its own,
  rather than one command picking a single subject to stand in for all of
  them. Naming a checkout explicitly keeps the old single-command behaviour.
- **The app stays open when the terminal that launched it closes** — refused
  Wraps, Seats and checks are still shown, and the host log records that its
  console went away.
- **Insight can review usage across projects and receipts** — historical
  usage, receipt cost summaries and Agent-seat ordering are available through
  source-qualified, read-only views.

## 0.2.4 — 2026-09-18

- **Projects can now hold finite Goals** — create a Goal without changing the
  ordinary conversation path, seat an Agent or assign a loose conversation,
  track dependency/activity state, and keep wrapped work in a collapsed history
  group.
- **Isolated Seats keep their own lane** — each receives a retained worktree,
  disjoint port block and optional persistent browser profile, with machine-wide
  defaults and explicit port release under Workspaces › Lanes.
- **Wrapping produces a reviewable, immutable receipt** — cards, answers,
  evidence, revisions, citations and retained lanes are captured before the
  final action and survive restart. Backups restore these facts as read-only
  history without reviving agents, ports or browser authority.

Usage now reflects what each agent actually keeps and reports, so balances and
spend no longer disappear behind a generic unsupported state or get described
as public-price estimates when they came from the agent itself.

- **Usage cards now cover five more agents** — Amp's credit balance, Cline's
  account balance and billed session spend, Gemini CLI and Qwen Code's
  transcript-derived spend, and OpenCode's recorded session cost now appear in
  the Dashboard and account surfaces.
- **Usage provenance is visible and honest** — totals distinguish public list
  prices from agent-recorded costs, spent balances explain whether they need a
  top-up or reset, and free models remain visibly free instead of being treated
  as unpriced.
- **Foreign usage databases are read safely** — HarnessDesk reads another
  agent's records without writing beside, locking, or modifying the agent's
  own files, including when a database is using WAL mode.

Conversations now keep more of the history the agents expose, while the desk
gets clearer about which folder and build it is actually using. Alongside it,
the catalogue, usage views and interaction details gained the last pieces
needed for the next agent-focused release.

- **Codex conversations can be read, forked and undone through the desk** —
  history now follows Codex's own conversation model, side-thread reviews no
  longer rely on deprecated detached delivery, and the interface can keep a
  review's held state visible while it runs.
- **Codex conversations can start from one of your CLI profiles** — a profile
  chosen under an agent's new-session defaults contributes its model and
  context settings without changing the base configuration. The context ring
  still waits for Codex to report the window it actually applied.
- **A folder only opens when the desk has its full path** — relative roots and
  folders that are not present are refused explicitly instead of being
  interpreted against the host's working directory or mistaken for an empty
  folder.
- **The desk's update notice follows the build it measured** — an update
  prompt no longer points at a release whose version can change underneath
  the check.
- **Menus and motion behave consistently with keyboard and accessibility
  input** — flyouts stay open while the pointer travels to them, menu focus
  leaves through the real next target, Escape closes row menus, reduced motion
  avoids transitions that were never declared, and the approval surface stays
  above its own backdrop.
- **Usage and catalogue state are more truthful** — Antigravity usage comes
  from its own usage endpoint, spent model groups are skipped, every catalogue
  tab represents a shipped module, and the Codex protocol is refreshed for
  0.155.0.
- **Agents and goals have a documented foundation** — the reusable agent
  definition and seating model establish the next way to configure who can
  work in a room and what each seat is allowed to do.

One canonical UI system replaces the parallel implementations that had begun
to disagree with each other — a shared type scale, a neutral grey ramp, one
row height per column, one measure for a reading page, and a map of the
transcript itself for finding your way back through a long conversation.
Alongside it: the ACP protocol driven properly for signing in and out, a
profile picture that becomes the face HarnessDesk wears in the Dock, and a
pass over usage limits, search and room ordering.

- **HarnessDesk's interface now draws from one design system, not several
  that had drifted apart** — the sidebar, window bars, composer, settings
  pages and every dialog were rebuilt on one set of canonical controls. The
  type scale settles on a handful of named sizes instead of scattered pixel
  values; the neutral ramp that carried a faint blue tint across every grey
  surface reads as grey now; every row in every column — navigation,
  sessions, a settings list — stands the height it should always have; and
  the reading column widens from 736px to 768px (48rem), room enough for a
  line of code that used to wrap. The sidebar's rows line up on one inset,
  the composer is sized to a line of text rather than a paragraph, and the
  window's bars share one padding instead of three different rhythms.
- **A map of the transcript runs down the left edge of a long conversation**
  — each turn's ask and its answer gets a mark on a rail beside the
  scrollbar. Moving along it magnifies the marks near your pointer and shows
  the first words of what's there, and pressing one jumps straight to it —
  turning "the bit about the retries" into a place you can see instead of a
  scroll you have to remember. The rail only appears once a conversation is
  long enough to need it.
- **UI migration regressions repaired** — menus show their contents again,
  Settings rows grow around descriptions, avatar artwork keeps its size, and
  selected, current, running, failed and drop-target states retain their
  cues. The hand-off dialog no longer runs its choices off the edge of the
  screen, and opening a folded tool call no longer paints a grey band over
  content that was already visible underneath it.
- **Antigravity's Sign in and Sign out actually work now** — both were
  driving `agy`, the Antigravity IDE's own CLI, and neither command it
  offered could do the job: Sign out was refused every time, and Sign in
  could report success while touching nothing. The desk now drives the ACP
  protocol the agent's own server supports for both. Auditing every other
  agent with declared account commands found the same class of bug in
  OpenCode — its status read a provider listing as a session state, so a
  conversation could open onto a sign-in wall while OpenCode was signed in
  and running; it now reads OpenCode's own session file instead. The sign-in
  sheet itself, which had been rendering at under half its intended width
  with every method's name and description running off the edge, now opens
  at full size.
- **Your profile picture becomes your Dock icon** — HarnessDesk's icon in
  the Dock and app switcher now follows whichever avatar you've set as your
  profile picture, so the running app matches the seat you're signed in as.
- **The app's own face is one of the faces you can wear** — Settings › You now
  offers the icon in six colourways before the whales: on white, on near-black,
  in silver, on Blueprint blue, blue on white, and the mark with no plate at
  all. Whichever you pick is your seat and your Dock icon, and it arrives at the
  size the Dock draws rather than the size a 44px tile needs, in the same
  rounded container macOS gives every other icon in the row.
- **Clearing your profile picture puts the app's own face back on the Dock** —
  picking a picture changed the Dock icon, but picking the default again left
  that face there: the icon it went back to was in a format the app cannot
  read, so nothing happened at all.
- **Choose which usage window an agent leads with** — an account tracking
  more than one quota (a five-hour window and a weekly one, say) now lets you
  set which one the header, tray, Dashboard, Settings and sidebar show
  first; a window that's actually spent still takes precedence over your
  preference.
- **A room no longer prints an answer twice** — two prompts landing in the
  same conversation within the same second spliced the first one's answer to
  itself end-to-end with no separator. The ACP adapter now refuses a second
  prompt while one is still in flight rather than silently overwriting it
  mid-turn.
- **Opening a search result reveals it in the sidebar** — jumping to a
  session from search now scrolls to and highlights that row, even when its
  project group is collapsed, far down the list, or folded into an overflow
  menu.
- **Rooms and sessions in the sidebar sort by when you last used them**,
  rather than an order that didn't track use — pinned sessions still lead
  the list.
- **Antigravity session names use the opening prompt** — ACP no longer lets the
  agent's `Session <id>` placeholder hide the first ask in the session tree.
- **Cline ACP auto-approval is honored** — Cline's auto-approve setting now
  appears in the permissions control and automatically accepts covered tool
  calls, with its Claude/MCP dependencies refreshed and cross-agent ACP
  regression coverage added. The Claude ACP bridge itself moved onto
  Anthropic's official Claude Agent ACP package, in place of the deprecated
  third-party one it shipped on, carrying over HarnessDesk's own controls and
  compatibility extensions.

## 0.2.0 — 2026-09-14

Flows: a room can be handed its policy instead of you performing it card by
card. Around them, the work a room needs — a worktree you can start a
conversation in and bring back when it is done, pull requests published
through the desk itself, a profile of your own on the seat, and a layout that
holds at a phone's width. Then a long pass over what the desk reads, writes
and hands out.

- **Flows: a room can be handed the policy instead of you performing it** — a
  room is a shared board with a human referee, and somebody has to decide who
  does what, move work between agents, read the results and take the
  irreversible steps. A flow declares that up front: named roles, the seeding
  prompt each one is handed, and the rules that move work between them. Start a
  room, pick a flow, and a loop runs — one agent fixes, three review, a mixed
  round sends it back, a unanimous one hands you the merge — with the steps you
  keep marked `kind: person` and nothing else able to take them. Flows are files
  in the repository they serve (`.harnessdesk/flows/*.yml`), so they are
  versioned with the code they govern and can be proposed in a pull request. Dry
  run first: it spends nothing and prints every seat it would open, every
  command a check would run, and a trace of the loop — and refuses a flow that
  names a role which does not exist or loops with no way out. See
  [docs/flows.md](docs/flows.md).
- **A draft pointed at the main checkout no longer calls it a worktree when that
  checkout is on a detached HEAD** — the word beside the *Work in* glyph read
  which place was chosen, while the badge beside it read whether that place was
  the main checkout. With a branch to name, the two could never be caught
  disagreeing; with none, the word fell through to its worktree fallback, so the
  chip wore the laptop and said "Starts in the main checkout" on hover next to
  the word *Worktree*. It reads *Local* there now — what this same place is
  called under this same glyph when it is the folder that is open.
- **From a worktree, the composer can start the next conversation in the main
  checkout** — *Work in* listed the open folder, a new worktree, and HarnessDesk's
  own worktrees of the project, and the main checkout is none of those: it is not
  a checkout HarnessDesk cut, so the list the menu is drawn from never held it.
  From a worktree that left the one move this control exists to offer — worktree
  to main checkout — as the one it could not make, short of opening the main
  checkout as the project first. It is a row of its own there now, under the same
  laptop the header gives it, and a draft pointed at it says so instead of wearing
  a worktree badge and a branch glyph. A place whose folder the app has proof is
  gone is greyed in that menu with the agent's own words rather than quietly
  dropped, and a send is refused there as it already was for the open folder.
- **A conversation whose folder is gone is a state now, not a toast per open** —
  opening one (every conversation that ran in a worktree that has since been
  deleted) painted its transcript and then threw an error toast, which stayed
  until its × was pressed. Four such conversations were four toasts, three of
  them word-for-word identical because a review room's three members had shared
  one worktree, and the sentence arrived with the agent introduced twice:
  "Cursor could not reopen this conversation: Cursor cannot open this
  conversation: …". Now the refusal is named on the wire, so the app can tell it
  from every other reason a conversation will not reopen: the pane says the
  folder is gone and the transcript is read-only, where the composer would be
  and in the agent's own words; the sidebar row wears a mark, so a folder that
  took several conversations only has to be discovered once; and the way
  forward — **Open a copy in another folder** — carries the conversation over
  as a hand-off packet, the same verb a worktree brought home uses, and starts
  the copy in a folder that still exists. A hand-off carries its source's
  folder by default, which here is the deleted one, so the button had been
  promising *another* folder and handing back the same one. No toast
  for this case at all. Every other reopen failure still toasts as it did.
- **The "Default" chip says the same thing wherever you find it** — the agent
  marked as the one new sessions run as read "needs sign-in" in the agent list
  and green on its own page and its account's page, because the list asked
  whether a turn would start and the two pages only asked whether the agent had
  crashed. A default that is signed out, or whose plan window is spent, now says
  so on all three.
- **A seat in the sidebar menu offers Usage, like the seat below it** — the card
  on the badge at the end of the seat row opened the dashboard scoped to that
  account; the cards on the seats inside the menu, for the same accounts, had no
  such verb. They do now.
- **Back and forward have keys, and commands** — ⌘[ and ⌘] step back and
  forward through what the middle has shown, and `/back` and `/forward` do the
  same from the palette and the composer. The header's two arrows were the only
  way to either, and a header narrower than 520px folds them — which an
  ordinary wide window reaches as soon as a panel is docked and the sidebar is
  away, leaving history two presses and a layout change out of reach. The
  arrows are unchanged; this is a second way in, and it does not depend on how
  much room the header has. While a browser pane is the one you are working in,
  the same two keys step that page's history instead, as its other browser keys
  already do, and in a file editor they outdent and indent as they always have:
  a key the surface you are working in has already answered no longer also
  moves the desk out from under it.
- **A plugin's Access list says what the plugin may actually do** — the list on
  a plugin's page wrote its own sentences rather than the ones the install
  dialog had already shown, and had drifted from them. A plugin allowed to
  reach the whole network was described as "Reach *", which reads as a hostname
  with a typo. Worse, five of the grants a plugin can hold had no sentence on
  that page at all, so the Browser, Android and iOS Simulator plugins — each of
  which declares exactly one of them — said they could do "nothing beyond
  reading what the agent sends it". Both surfaces read from one list now, so
  what you agreed to at install is what the page keeps saying.
- **A conversation docked to a panel no longer takes the screen when the app
  reopens** — a layout saved with one conversation in front and a second docked
  to the side came back with the docked one in the middle as well, over the one
  you had been reading, which was then nowhere on screen. Each conversation is
  brought back where the layout has it: the one in front in front, the docked
  one docked, both of them loaded.
- **Undoing a turn clears it from every window at once** — after "Undo the last
  turn" the conversation kept drawing the turn it had just dropped, in the pane
  that asked and in any other window open on it, until something happened to
  read the conversation again. Every view is told, and drops it together.
- **A name can no longer reorder the text around it or hide inside itself** —
  a profile name carrying a bidirectional override or a zero-width space drew
  one way in the sidebar seat and another in the settings rail, and could hold
  characters nothing on screen accounted for. Those controls come out now
  wherever a name is read. A family emoji and a Persian name spelled with a
  zero-width non-joiner are untouched: those characters are spelling, and a
  name that needs them keeps them.
- **One Escape closes one thing in Settings and in the dashboard** — with a
  menu open inside either window, one Escape closed the menu *and* the window,
  so the thing you were looking at went along with the thing you meant to
  dismiss. The menu closes now and the window stays; a second Escape closes the
  window.
- **A card menu on the board no longer hangs over the window that opened** —
  opening Settings, the dashboard, or the sidebar in a narrow window while a
  card's menu was open left the menu drawn on top of them, holding the keyboard,
  over a surface it could not be clicked through. It closes now with everything
  else that floats.
- **A panel collapsed on its own can be opened again** — a dock holding a single
  view that draws its own header — a file, a terminal, the repository — drew no
  tab strip, so "collapse to the tabs" left an empty band with nothing in it to
  press. A collapsed panel always draws its strip now, and the control that
  brings it back is on it.
- **A second finger on a panel divider no longer stops the window animating** —
  beginning a second resize on a divider before the first had ended left the
  window marked as resizing for the rest of the session: no transitions
  anywhere, the resize cursor stuck, nothing selectable and every embedded page
  inert. A divider ignores a second pointer while it is being dragged, and a
  suppression nothing is holding is given back.
- **A context chip with nothing to say no longer refuses the message** —
  attaching *Last test run* to a brand-new draft stopped the send with an error,
  because a draft has run nothing of its own and the provider treated that as a
  failure. A provider with nothing to add now leaves the chip off the message
  and says which one it left off; a chip whose plugin has gone — switched off,
  uninstalled, or not back yet after a restart — comes off the draft itself,
  instead of refusing every send until somebody notices it. A provider that
  genuinely fails still stops the send, which is what that rule was written for.
- **A plugin's chip, command, panel or row is offered only where it applies** —
  a contribution can be narrowed to one project, one agent or one conversation,
  and the window offered all of them everywhere: the composer's Add context
  list, the slash palette, a contributed panel and a contributed row each asked
  what *kind* a contribution was and never where it applied, so a command that
  the host would then refuse to run was still listed. They ask both now, and the
  extension kernel refuses to resolve a chip from outside its scope even if
  something asks.
- **A worktree that goes names what git ignores in it first** — removing a
  worktree, or bringing one back to the main checkout, deletes the folder and
  everything git ignores inside it: an `.env`, a `.venv`, `node_modules`. Git
  counts none of that as a change, so the checkout read as clean and the
  removal dialog said "only the checkout goes" — then took an `.env` that was
  in no commit and no backup. Both dialogs now list those entries before
  anything moves, and say which kind each one is: a folder that can be built
  again, or a file that is in git nowhere and cannot be got back.
- **An undo that cannot go whole can now go as far as it goes** — a turn that
  deleted several files, one of which the agent recorded no content for, could
  not be undone at all. Refusing is right — writing that file back as an empty
  one is the loss an undo exists to prevent — but the updates and the recorded
  deletions beside it were recoverable and there was no way to ask for them.
  The refusal now offers *Undo the rest*, which puts back everything it can and
  names what it left exactly as it was.
- **A throwaway browser profile goes before the desk does** — when pages are
  set to open in a separate window and the profile is not kept, quitting asked
  Chrome to stop and removed the profile only once Chrome had gone. Nothing
  waited for that, and the desk exits a moment after, so the profile — cookies
  and logins of whatever the agent signed into — could be left on disk. The
  quit now waits for the browser to exit, still bounded so it cannot hang on
  one.
- **A saved PDF's folder does not outlive the desk that made it** — a page
  saved as a PDF goes in a folder under the system temp directory that is
  removed when the plugin stops or the desk quits. A crash or a force quit runs
  neither, and the folder stayed until the operating system got round to it.
  Each folder now carries the process that made it, and a desk starting up
  removes only the folders whose process is gone — never a folder another
  running desk is still using.
- **A plugin's workspace grant stops at the workspace, symlinks included** — a
  link inside the open folder pointing anywhere else was treated as part of the
  folder, so a plugin granted workspace access could read and write through it
  to the rest of the disk. Containment is now decided by where a path really
  leads rather than by how it is spelled, and a path that does not exist yet is
  answered by the nearest folder that does, so creating a file is judged before
  it is created. A link that points back inside the workspace is still inside it.
- **An agent HarnessDesk installed is offered its update again** — when the
  folder HarnessDesk downloads into was configured with a doubled or trailing
  separator, or a `.` in the middle, the copy inside it was not recognised as
  the desk's own. It was listed as an ordinary binary found on PATH, with no
  package name and no update available, and nothing said why.
- **The audit answers with what just happened** — Activity and the Library's
  change history read the audit log, and an entry recorded a moment earlier
  could be missing from the answer: a command a policy rule had just denied,
  or a library write just applied, was absent until something asked again.
  A read now waits for what was recorded before it was asked.
- **Plugin settings are still there tomorrow** — a setting typed into a
  plugin's page in Settings is kept and put back at the next launch. Until
  now the host held them in memory only and wrote none of them down, so the
  Workspace files *Read limit, in bytes* was back at 64,000 every morning,
  and so was every other plugin's setting. Working together's rules were
  written down but read back too early to be applied, which meant a board
  left holding inbound messages came back accepting them; that, and where an
  agent opens a page, are restored now too.
- **A setting that cannot be saved says so** — preferences are applied as
  soon as you change them and written to disk behind you, and when that write
  is refused or the connection drops, the window now tells you the next
  launch will not have it. It used to show the new value and keep the old one
  on disk, with nothing said until a relaunch quietly put it back.
- **`read_file` stops at the byte limit its setting names** — it counted
  characters, so a file of three-byte characters ran to three times the limit.
  Chinese or Japanese text now comes back about a third as long as before; the
  Workspace files plugin's *Read limit, in bytes* setting raises it.
- **Local or a new worktree, said where you type** — a new conversation's
  composer now leads with where it will run: **Local** (the folder as it is),
  a worktree the project already has, or **New worktree**, which is made when
  the first message goes — so a draft abandoned after choosing one leaves no
  branch and no folder behind. A folder that is itself a worktree is never
  called Local, and the header tags any worktree, not only HarnessDesk's own.
  Each place has its own glyph, so a narrow window that folds the words away
  still says which.
- **Bring a worktree back** — a conversation in a HarnessDesk worktree can
  bring its branch back to the main checkout from the header's branch menu.
  The worktree's folder goes, and with it anything git ignores there, such as
  an `.env` file; the dialog says so before anything moves, and it waits while
  a conversation in the worktree is still working. Uncommitted work
  stops it (the dialog lists the files and can ask the agent to commit them); a
  main checkout that will not take the switch says why in git's own words, and
  the worktree is put back from its branch, the message naming what git ignored
  there — or, if git will not allow even that, saying so. The conversation
  carries on in the main checkout through a hand-off.
- **Your name and face on the desk** — the seat at the foot of the sidebar is
  you, and now it can look like you: pick one of twenty-three HarnessDesk
  whales and give yourself a name in Settings → Profile, which heads the
  settings rail and is one press from the seat's menu. The same face marks
  what you say in a room. “HarnessDesk” and the house mark stay the default,
  and Reset to default puts them back. Kept on this Mac; nothing syncs.
- **A phone's width has a layout** — in a window narrower than 720px (a
  browser, or the desktop app zoomed in), the sidebar floats over the
  conversation instead of leaving it 135px. The header's sidebar button, ⌘B
  and the palette open it; Escape, a press on the dimmed conversation or
  choosing somewhere to go puts it away. A panel on the right takes the
  conversation's width while it is open. Headers fold by their own width —
  in a narrow pane of a wide window too — so a title keeps room: about 165px
  at 375px, where it had one. The composer's model control folds its name
  with the other controls' words instead of clipping it, a banner's actions
  move under its words, and an approval's answers wrap rather than running
  off the card. A room's top row now carries the sidebar button and the
  back and forward arrows when the sidebar is away, and a conversation
  docked beside the middle no longer draws a second set; a sidebar that is
  put away can no longer be reached with Tab.
- **Gemini CLI and Antigravity show the context ring** — Gemini CLI counts a
  turn's tokens in its own slot on the prompt response rather than ACP's
  `usage` field, and Antigravity's server puts none on the wire at all but
  records every model call in its own conversation store; the desk now reads
  both. Neither says how big its context window is, so theirs is the dashed
  ring, with the last turn's and the session's tokens beneath it.
- **The account menu says who an agent is signed in as** — Gemini CLI shows
  the Google account it signed in with (or “Gemini API key”), Cline its Cline
  account, each read from the agent's own files. Antigravity shows how it
  signed in, “Google account”: its server keeps the address in the keychain
  and nowhere the desk may read.
- **Google Antigravity is now Antigravity**, wherever the desk names it —
  rows already added under the registry's longer name included.
- **Devin joins the agents the desk installs, runs and signs in** — Cognition's
  Devin CLI speaks ACP directly, so it needs no bridge. It has a row in the
  install table with its own install and update commands, the desk recognises a
  copy it installed under `~/.devin/bin` as its own rather than as some binary
  found on PATH, `devin auth login` opens the browser sign-in from the account
  menu, and that menu reads who it is signed in as from Devin's own credentials
  file.
- **Pull requests are published through the desk** — the Git plugin gains
  `pr_create`, `pr_update`, `pr_review`, `pr_comment`, `pr_view`, `pr_checks`,
  `issue_view` and `issue_comment`, reaching GitHub with your own `gh`. A pull
  request an agent opens or edits with them ends with “🤖 Generated with
  [HarnessDesk](https://harnessdesk.app) (agent model · effort)”, in the
  agent's own labels, and a review opens with “Review by … · via
  HarnessDesk”; both lines are templates under Settings → Plugins → Git, and a
  blank one signs nothing. What was published appears in the conversation as
  a row — the pull request as a chip with its state, a card with GitHub's own
  text behind it — and under the turn's summary. Every agent is told, in one
  sentence through its own instruction layer, to use the tools; nothing is
  added to your messages. This replaces the “Context added” envelope and the
  General → Sign pull requests switch.
- **An agent the desk cannot ask is no longer “Needs sign-in”** — an ACP
  agent with no status command and no stored key (Gemini CLI, Antigravity,
  Cline) read as signed out while it was opening pull requests.
  Its state is now what its own answers showed: a conversation that opened
  reads “Signed in”, a refusal for want of a sign-in offers the agent's
  declared methods in its own words, and until either has happened the desk
  claims nothing.
- **Every open conversation has a row in the sidebar** — one whose agent
  lists no history (Gemini CLI has no `session/list`) had no row anywhere,
  and the active row is now scrolled into view when a long list would have
  hidden it.
- **A registry agent whose download nothing can check says so before you install
  it** — an entry in the ACP registry that ships a binary carries a checksum for
  it, and some publish none. Those wear an **Unverified** badge in Settings →
  Agents and in the sign-in list, saying in as many words that the registry
  publishes no checksum for this build, rather than installing as quietly as the
  ones that can be verified.
- **A diagnostics bundle no longer carries the secrets it was collected to
  explain** — Settings → Diagnostics gathers logs to send somebody, and a
  credential in one of them went along: an `Authorization: Bearer` header, a
  fine-grained or underscore-prefixed GitHub token, a secret spread over several
  lines of a JSON field, the password inside an `scp`-style git remote or a
  package specifier, and the staging folder a plugin's credentialed URL had been
  named after. Each is redacted now, and the folder is named after the package
  rather than the URL that fetched it.
- **The desk's own writes stop where the path leads, not where it points** — the
  ACP registry cache, the agent registry, the shell PATH cache and the library
  manifest each wrote to a file by name, so a symbolic link left in its place
  sent the write somewhere else entirely. Each resolves the real destination
  first and refuses one that leaves the folder it was given. The same question is
  now asked of a skill bundle's files, of an account's home under the managed
  accounts folder, and of a session id on its way into a filename.
- **A file on disk that has gone wrong no longer stops the desk opening** — the
  workspace list, a room's cards, saved credentials, model routes, the permission
  policy, a stored flow run, the library manifest and a conversation transcript
  were each read back trusting their shape. A truncated write or a hand-edit —
  `null` where a list belonged, a record that is not a record — threw where
  nothing was watching. Every one of them is checked as it loads now: what is
  well-formed is kept, what is not is dropped, and the desk starts.
- **Pressing a thing twice does it once** — Commit in the commit dialog, a branch
  in the branch switcher and a session being resumed each started a second copy
  of the work while the first was still running, and a prompt sent to Cursor
  before its previous turn had begun could interleave the two through one shared
  config directory. Each is held until the first finishes, and every Cursor
  session now has a config directory of its own.

## 0.1.0 — 2026-09-07

The first packaged build: signed and notarized for Apple Silicon and Intel,
with a background updater that installs on quit. macOS 13+.

- **Four agents, one window** — Codex natively; Claude Code, Cursor and
  DeepSeek Harness over ACP, through bridges written for this app. Any other
  ACP agent registers from Settings → Agents.
- **Your real history** — sessions started in the agents' own CLIs appear
  with full transcripts, read from each agent's own store.
- **One approval surface, one permission policy, one audit log** — whichever
  agent asked.
- **Parallel conversations** in panes, each optionally in its own git
  worktree, so two agents can edit the same files without seeing each other.
- **Hand-off between agents** — goal, state, files changed, branch and
  commit, carried as a packet no vendor could adopt from another.
- **Plugins** — twelve built in; installed ones run isolated in a supervised
  child process, and a plugin's tools reach every agent.
- **The workbench** — sandboxed terminal, editor with conflict-refusing
  saves, diffs hunk by hunk, previews, a browser with per-agent tools.
- **The Library** — every skill and MCP server on the machine, which agents
  actually load each one, what its catalogue line costs per turn, and whether
  it ever fired.
- **Usage and context** — every plan's limits on one screen; a context ring
  fed by the agent's own numbers, never derived.
- **Local only** — no account, no telemetry; credentials in a broker that
  returns references, never values.

What it does not do yet is part of the README, stated just as plainly.

### Late changes

- **The audit log keeps the last thing that happened before you quit.** Its
  entries are queued and written behind the event stream, so the fan-out never
  waits on a disk — but the quit did not wait for that queue either, and both
  the app and the CLI host exit the moment shutting down returns. The tail of a
  session could therefore be missing from `audit.ndjson`, and from the
  diagnostics bundle built out of it, which is the half either one is collected
  for. Shutting down now drains it.
- **"Add another account" signs the new account in.** It used to make the
  account and stop there: the host answered the moment the row existed, while
  the agent behind it was still starting, and Codex will answer neither
  "how do I sign in" nor "start a sign-in" until its app-server is up. The
  one-click *Add account* in Settings therefore started nothing at all, with
  no error to say so, and the sign-in page — asked the same question at the
  same moment — showed the new account as one that *needs no account here*,
  the only pane in the app with nothing to press. Adding now waits for the
  new account to be able to answer before it hands back the id, a sign-in
  asks the host how rather than reading an empty list, and an account that
  has not answered yet says it is starting instead of claiming it needs
  nothing.
- **The sign-in card was redesigned.** The credential's path sat in a code
  chip inside a paragraph, and any path longer than `~/.codex` ran out of the
  column and was clipped mid-word; it now has a line of its own, wraps where
  paths wrap, and is set as metadata rather than as the loudest thing on the
  card. A connected account no longer prints the same email twice, its two
  actions share one row with the one you came for first, and the way in that
  HarnessDesk cannot drive is set apart instead of shouting in bold.
- **A second sign-in says which account the browser will use — before it
  opens.** The sign-in page uses whichever account the browser is already
  signed in to, so "add another account" repeatedly landed on the account you
  already had, and HarnessDesk would fold the duplicate away afterwards. The
  pane now names the account this agent already holds while the sign-in is
  still in flight, and the notice afterwards says where the choice is made.
- **A room says when a member stops.** An agent whose usage window ran out
  mid-turn used to vanish from the conversation without a word: the answer it
  owed the room was written off in silence, and nothing on screen separated
  "still reading" from "stopped forty minutes ago". The room now carries a row
  about it — the runtime's own sentence, attributed to that member, chipped
  *usage limit*, *signed out* or *stopped*. It is not a message and is not
  gated by "Show answers in the channel", because a member disappearing is not
  an answer. A turn that answered before it failed is still shown as its
  answer, and a turn the runtime is retrying says nothing at all.
- **The library says the truth about what it just did.** Installing a skill
  into an agent's own directory used to leave the cell beside it reading
  *installed where this agent does not look* — about a file written a second
  earlier into the one directory that agent does look at. The state now has
  its own name: the copy is there, and the agent lists what it read when it
  started. The sheet offers the last step rather than describing it — one
  press asks the agent to look again, and it restarts only when idle, so a
  turn in flight is never interrupted.
- **A definition an agent refuses is refused, not "not loaded yet".** From
  disk the two are the same bundle — a `SKILL.md` is there and the agent did
  not name it — and they need opposite responses, because looking again will
  never help the second. Agents are now asked for their *rejections* as well
  as their skills: Codex answers `skills/list` with an errors array beside the
  skills, naming the file and the fault, and the library shows that reason
  verbatim rather than inventing one. The library also says a word before you
  copy a definition one agent has already refused into another.
- **A refresh that did not happen says so.** `refreshCatalog` used to resolve
  whether or not it re-read anything — an agent that refreshes by restarting
  declines, politely, while a turn is in flight — so every caller read the
  call returning as the work being done. It now answers what happened and
  why, the wire carries it, and the library's "have it look again" names the
  agent and its reason instead of reporting a refusal as a success. When an
  agent re-reads and *still* does not list the skill, the page says that too:
  at that point the definition is one the agent will not accept, and "it has
  not looked since" is no longer an explanation.
- **The import direction can be reversed.** Each picker greyed out whatever
  the other held, which locked a two-agent machine into whichever direction
  it opened with. Choosing the agent the other side holds now swaps the pair.
- **Codex reads `~/.agents/skills`.** Measured by asking a real app-server
  rather than by reading its binary for the string, which is what the table
  had been built on. Until now the page could show Codex loading a skill and,
  underneath it, "no agent reads this directory" about the same copy.
- **Counts count what pressing them shows.** With something typed in the
  search box, the chips above the list went on describing the whole library,
  so pressing "2 reach none" could leave an empty page. An empty list also
  now names whichever of the two narrowings actually emptied it, instead of
  always blaming the search.
- **Library craft.** Paths print with the tilde, the way they are written
  everywhere else — in the sheet, in the history, and in the diff's own file
  header; a planned change carries its destination on the row you read before
  confirming, and the preview is wide enough for the diff it exists to show
  and wraps rather than hiding the ends of lines; the matrix has a visible key
  for its marks, above the table rather than under a screenful of rows; a skill is
  *installed* and a server *added*, in every place that offers it; the agent
  pickers in Import and New skill are the app's own switcher — they were bare
  text with a four-percent-black border, invisible until pressed — and the
  lists you pick from use checkboxes rather than switches, because nothing
  there takes effect until the preview is confirmed.
- **Two messages in the same breath.** Sending to an idle conversation now
  counts as busy until the agent has accepted the message, so a second
  message typed in that moment waits behind the first instead of going out
  beside it and being refused by the agent. The wait has a deadline: an agent
  that never accepts stops counting after 30 seconds, so nothing is held
  behind a silence forever.
- **The transcript folds by information, not by count.** A step the agent
  described in its own words — every Claude Code shell call — stands in the
  conversation as that sentence, one line each, never batched, and a turn of
  them reads back open; steps the app could only template still fold to a
  count. The fold's receipt is the sentences, then the tally, and the tally
  now says "ran 3 commands, read 2 files" rather than "called 5 tools".
  Opening a shell step shows the command under a prompt mark, then its
  output; the command is no longer glued to the sentence.
- **Background tasks are a panel.** Summoned from the conversation's ⋯ menu
  or ⌘K, docked beside the conversation like Changes: one card per task with
  the command it ran and, once it ends, what it printed. A chip in the
  conversation header says how many are running, and while anything runs a
  green dot marks every door to the panel — the ⋯ menu item, the panel's
  tab, the conversation's sidebar row. Replaces the strip above the
  composer.
