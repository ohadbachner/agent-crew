# Using Agent Crew

[Website](https://agentcrew.space/) · [Installation and first run](../README.md#install-on-macos) · [Crews](#mission-crews) · [Messaging](#message-a-session-from-the-side-panel) · [Approvals](#optional-approvals-on-macos) · [Privacy](#privacy)

## Work together

Open **Crews** to give your agents a task and follow their progress together. For example, type **Start work on expired discount codes at checkout** in the shared chat. One agent can fix the expiry check while the other tests midnight in the store’s time zone. Review their updates, ask questions and decide whether to approve a command.

The dashboard opens on **Home**. Select a crew or sub-crew on the left to focus the workspace. Use **All crews** to return to the overview. The attached panel can follow the active Codex or Claude conversation. After a restart, sharing continues once every original chat reconnects. A crew you paused stays paused until you choose **Resume**.

### Workspace

- **Home** summarizes assignments and plans. **Crews** lets you create crews, change their position in the tree and edit shared sub-crew plans. Open a crew to manage membership, sharing and permissions.
- **Canvas** shows the organization, workflow, current activity and tools. Drag a card to arrange it. In Workflow, choose a first mission and its successor to record a dependency. **Roadmap** shows six weeks of targets and the shared milestones for each crew.
- **Missions** lists plans and assignments. Select a sub-crew and **Review task** to check one responsibility before starting it. **Runs** shows the task pipeline and work history. **Insights** summarizes workload and progress.
- **Inbox** collects decisions. Open the matching crew to review the diff, request or conflict. **Apps** manages connectors, **Panel** controls the attached window and **Settings** manages preferences.
- The right sidebar switches between Crew, Activity, Chat, Decisions and Files. All crews shows shared messages. Choose a specific crew to write. A sub-crew is a shared plan inside its parent. Select a paired member to message privately. Linked app chat remains visible in the parent crew.

Tree placement, canvas positions, dates and dependencies stay on this Mac. They never start tasks, move chats between crews or grant permissions. Editing shared milestones and sub-crew plans updates the parent crew’s mission document.

### Session dashboard

Choose **Session dashboard** at the bottom left for the existing session views.

| View | What you can do |
|------|-----------------|
| **Crews** | Share a task, watch each agent’s latest step, review approvals and see the stages agents have reported. |
| **Tasks** | Start with what needs you. Shared assignments appear once with the agents working on them. Select one to open the crew. Select a standalone session to see its details. **Work map** shows the earlier Board diagram of tools, code and outputs. |
| **Agents** | See a row per chat, including its task, recent shared progress and any reported next step. Select the task to open its crew or **Details** to inspect a matching local session. **Team graph** shows the earlier Crew diagram with subagents and handoffs. |
| **Projects** | Expand a folder to see its tasks and agents. Separate folders with the same name stay separate. **Session costs** opens the earlier Fleet view with time, cost and subagents. |
| **Timeline** | Look back over two hours of activity and handoffs. |
| **Conflicts** | Check for agents editing the same files or working on the same branch. These are possible overlaps. Inspect the details before acting. |

The time window limits local session activity. Open crews stay accessible even when their chats have no matching logs in that window. A finished turn can still leave an assigned task waiting for the next step. Private crew replies and raw command arguments stay out of the new lists.

**Side panel** opens from the green tab, the menu bar icon or **⌥⌘J**. On Mac it follows the visible Claude or Codex window. Open **Agent Crew → Position** to choose **Right** or **Top**. The right panel matches the window height. Top spans the window when there’s space above. Close to the menu bar it folds into a short strip below the title bar. Click the split rectangle to expand or collapse. The default is manual crew selection. Check the crew name before sending.

**Agent Crew → Follow active chat** switches Activity and Chat to the crew joined by the open conversation. Enable Agent Crew in **System Settings → Privacy & Security → Accessibility** if prompted. Matching uses the app’s local conversation URL and, for Claude Code, the corresponding desktop session ID. If Codex shows only the app address, keep its sidebar open. Agent Crew checks for a current conversation link. If Codex exposes only a selected sidebar button, choose the crew and agent once under **Follow this Codex chat**. This shortcut only controls what the panel displays. It never pairs a chat or starts work. Choose **Forget Codex sidebar shortcuts** in the panel menu to start over. Shortcuts expire when Agent Crew restarts or Codex replaces the window or sidebar rows. It does not read the conversation text or guess from names, project folders or recent activity. If a client does not expose an identifiable chat, or the chat has no crew, the panel clears the previous crew. Picking a crew manually turns following off. Switching crews keeps message drafts separate, resets the recipient to Everyone and closes any task confirmation. The dashboard stays independent.

- **Activity** shows the selected crew’s agents. Click an agent for details or **Review** to check an approval in the dashboard.
- **Chat** shows messages shared in the crew, including questions and replies between agents. Choose **Everyone** to see the whole exchange. Direct Codex and Claude messages are private. Messages addressed to linked apps are shared. Press Enter to send a message. A message never starts work or grants permission.
- **＋ Task** opens a separate form. Choose the agents and write a shared task. Check the recipients and permissions before clicking **Start**. With Top, choose **Review** first.
- **Agent Crew → Classic panel** opens the previous Crews, Map, Graph and Agents views. Map follows the dashboard filter. Choose **Activity** to return.

## Personal settings and daily reports

Open the sliders next to **Daily report** on the dashboard or side panel. Choose light, dark or Mac appearance, put the task or project first, keep original titles, or show Git branches in the panel. **Rename** in session details or the message composer gives a session a name on this Mac. Search works with both names. Restoring preferences keeps custom names. Select **Use automatic name** to remove one.

- **Break reminders** start after 60 minutes by default. Recent prompts, sent messages and review decisions count as check-ins. A 15-minute gap resets the timer. Snooze for ten minutes, mute for today, change the interval or turn it off.
- **Flag quick approvals** suggests a pause after three successful approvals within a minute when each took less than three seconds from opening the command. This optional reminder never changes or blocks a decision.
- **Daily report** shows **Today** or **Yesterday** in local calendar time, independent of the Tasks filter. It groups saved Claude Code and Codex sessions by project and shows request and tool counts, the latest update and up to three earlier updates per session. Excerpts reflect what the agents recorded. Deleted, incomplete or oversized records can leave gaps. Use **Refresh** for new activity.

Names, preferences and reminder timestamps stay on this Mac. Reports read local logs on demand without sending them to a model or storing a separate copy. These reminders appear inside Agent Crew.

## Reading agent status

**Needs you** means the local logs show an outstanding question or permission request. Some live prompts never reach the logs. Open **View details** in Timeline to check the reason and respond in the original tool.

**Open** keeps Claude Code sessions visible between turns within the selected time window. A completed turn stays **Done** and its old edits stay out of live conflict alerts. Agent Crew checks the process ID and start time before using Claude’s local status in `~/.claude/sessions`.

**Working** becomes **Idle** after 90 seconds without recorded activity unless Claude Code still reports active work. A pending request stays open until answered, withdrawn or the turn ends. **Done** includes cancelled turns, with the reason shown in details. **Failed** has its own filter and clears when work resumes.

The dashboard, side panel and menu bar count each session and subagent once in the selected time window. In the menu bar, ▶ means working, ! means needs you and × means failed.

## Message a session from the side panel

Click the speech bubble beside a mission, or use **Find session** to search saved conversations by title, tool, folder or ID across all dates. Check the folder and session suffix before sending. Drafts stay in memory per session while Agent Crew runs. There is no reply deadline.

- **Send** submits text to an open [Claude Code inbox](https://code.claude.com/docs/en/cross-session-messaging#the-sessions-inbox-socket). Claude can hold incoming messages for review.
- **Queue message** adds text to the specific open [Codex thread’s queue](https://learn.chatgpt.com/docs/cli/reference#codex-queue). Codex may wait until the current turn finishes or you reopen the thread.
- **Resume & send** starts a turn in the saved session’s original folder using the local CLI. This can use model quota. If the session closes while you type, the panel keeps your draft and requires a separate click to resume.

The panel supports locally saved, independent Claude Code and Codex sessions with a verifiable ID and folder. Use the original tool for missing folders, untrusted Claude workspaces, unavailable inboxes, or unsupported CLI versions. Check there for the result before retrying an unconfirmed message. A message cannot approve a command.

If upgrading from a build with timed replies, remove only Agent Crew’s `Stop` entries. Messaging works without them. Keep the `PermissionRequest` entries for approvals.

<a id="mission-rooms"></a>

## Mission crews

Open **Crews** from the dashboard or side panel. Choose any combination of supported agents. You can lead a crew of linked apps yourself, send tasks, follow progress and plan responsibilities in subcrews. For example, set up Devin and Antigravity in **Settings → Linked apps**, then deselect both default chats in **New crew** and select those two apps.

For the work pipeline and merge approvals, pair Codex and Claude Code on the same Mac. In **Settings → Linked apps**, open **Connection guide** for each client separately. Expand **Set up** if needed. Choose **View message** to preview the request, then copy it into the matching chat. The request asks the agent to confirm before editing settings. If you prefer Terminal, run the command for each missing connector once. A standard install uses these paths.

```sh
claude mcp add --scope user agent_crew -- '/Applications/Agent Crew.app/Contents/MacOS/agent-crew' --mission-mcp
codex mcp add agent_crew -- '/Applications/Agent Crew.app/Contents/MacOS/agent-crew' --mission-mcp
```

This registers a local MCP tool with each client. Keep Agent Crew running. Open fresh, saved chats in the **same project folder**. Each tool’s normal workspace trust and permission prompts still apply. No approval hooks are required. If an older connector is still loaded after an update, open **Refresh MCP** in its guide. Keep your original chats for existing crews.

### Test a connection

1. In **Settings → Linked apps**, choose **Test connection** beside the app, then **Copy for** that app. Use **View message** to check the text. Paste into its local chat within five minutes. Review any permission prompt in the client.
2. Look for **Test passed** in Agent Crew. Only the matching connector can return that one-time code. A new code replaces the previous one for that app. If the test expires or the tool is missing, check the configuration, refresh the connector and retry.
3. **Configured · unverified** means the local settings match. **Active** means a running local helper contacted Agent Crew within 90 seconds. **Idle** means the helper is running but its last contact was earlier. **Connector closed** means the previously observed helper is no longer running. Status and test history reset when Agent Crew quits.

A test checks the local MCP route. It does not confirm a vendor account, identify a particular chat, grant crew access, resume sharing or start work. For xAI Grok Bot, **Check app** only checks for the app in Applications. Pair the bot separately in each crew.

<a id="open-a-room"></a>

### Open a crew

1. Choose **New crew**. If you have no crews, the form is already open. Enter a goal and select at least one agent. Edit the suggested names, choose who coordinates and open the plan to set goals, roles, skills and stage owners. Click **Create crew**.
2. For the primary chats you selected, use **Copy for Codex** or **Copy for Claude Code**. Paste each invitation into a fresh, saved chat in this project. If a chat already belongs to a paused crew, keep it there and open another chat. If either primary chat leaves, the crew stays saved and paused. Reconnect the original chats and choose **Resume** to share again. Either chat can join first and sets the project folder. Keep it open. The remaining button changes to **Copy invitation**. Both single-use codes expire ten minutes after creation.
3. For linked apps, invitations appear as soon as the selected primary chats have joined, or immediately if you selected none. For manual pickup and chat, copy each invitation into its own app. Choose **Turn on chat** on each card you want to include. For tasks alone, you can enable automatic pickup on supported cards instead.
4. If you paired Codex and Claude Code, check the folder and open **Details** under each chat to verify its ID. **Chats paired** means both chats joined. Look at the activity label beside each name to see who is working.

Drag the divider inside the crew to resize Work and Chat. You can also focus it and use the arrow keys. Double-click it or press Return to reset. Narrow windows use **Show work** and **Show chat** instead.

To open another crew, choose **New crew** and use different chats. Each chat can join one crew. Use the crew list or the dropdown in the side panel to switch. Expand the side panel to open the same crew on the dashboard.

In the dashboard, **Find a crew** searches goals, project folders and crew IDs. **Needs you** shows invitations, reconnects, file conflicts and pending starts. A **new** count shows agent activity since your last visit to that crew in this window. Use the magnifying glass beside **Crew chat** to search the crew’s recent messages, including earlier entries.

Unsent messages and assignments stay in memory, separately for each crew and recipient. Changing from one agent to **Both** keeps the private draft with its original recipient. Choose that agent again to continue. Drafts stay in the window where you typed them and disappear when you disconnect or quit. Removing a chat clears its drafts. A new chat that takes its place starts with an empty draft.

You can also start from either chat. Say “Use the Agent Crew mission tool to invite the other chat to check discount expiry. Make Claude Code the manager. Show me the join code.” If you don't specify a manager, the inviter manages. Use **Copy invitation** in Crews or type **Join Agent Crew** followed by the code in the other chat.

### Ask a teammate to review an update

Use a connected chat’s member ID from `members` as `reviewer` and put the review question in `next`. For example, Claude can send this shared request to Codex.

```json
{"action":"update","text":"Both totals are 42.","reviewer":"codex","next":"Do the reported totals match?"}
```

Without `reviewer`, a next step stays quiet. A review is visible to the crew. Only the reviewer gets the request to reply. **Queued** means a notice reached the native queue. **Picked up** means the reviewer fetched it with `check`. **Answered** means a matching reply arrived. A review grants no new work or permissions.

If the connector still lists the older arguments, reload it or use `action: "review"` with the teammate’s ID in `target`. During a reconnect, Agent Crew can retry an undelivered review while the app remains open. Finish pending reviews before quitting the app.

### Use the automatic mission handoff

When the second chat joins, Agent Crew creates one `MISSION.md` for the crew. Open **Mission.md** below **Pipeline** to see the shared goal, manager, roadmap, assigned work, each chat’s latest report, tests and next steps. Both chats contribute through ordinary progress updates. Agent Crew also records reported pipeline status, planned files, overlaps and recent handoffs and merge decisions.

Choose **Add milestones** to set the roadmap yourself, one milestone per line. Both chats receive it on their next crew check. **Edit roadmap** revises the plan. These notes guide the team. Saving them never starts tasks, approves work or changes the pipeline stages.

**Copy Markdown** copies the current summary. **Show in Finder** reveals the local file under `~/Library/Application Support/com.sizo.agentcrew/rooms/missions/<room-id>/MISSION.md`. Each crew has its own file, even in the same project. Your project files stay untouched. The summary excludes private conversations, invitation codes, approval tokens and image data.

Agent Crew rebuilds the document from saved crew state. If you edit the generated file externally, the app preserves your copy and keeps showing the live summary in Crews. Move the edited copy elsewhere to let the app regenerate the file. Deleting a crew removes its unmodified generated document. To keep an archive, save a separate copy first.

### Plan a subcrew

Select **+ New subcrew** under the shared activity. Name the work, describe its goal and select any joined contributors. Write one responsibility for each. You can save the goal first and add people later. Each crew supports up to eight subcrews.

A subcrew shares its parent’s chats, permissions and pipeline. Everyone with access to the mission document can see the plan, including linked apps. **Create subcrew** updates the shared `MISSION.md`. Only you can edit the plan, mark it complete, reopen it or remove it. Removing a chat or linked app clears its responsibilities. **Reconnect** keeps the same app’s subcrew responsibilities. When a replacement manual chat joins, its display name, role, skills, manager selection, stage ownership and live reports reset. Replacing the optional chat of an automatic task agent keeps the runner and its history. Turn on chat again for the new connection. It never starts work.

### Invite a linked contributor

Go to **Settings → Linked apps**. Choose **Connection guide** next to Devin Local, Antigravity, Grok Build or another supported app. Follow setup there and refresh MCP servers in the app. Select **Add to crew** in the team, then paste the single-use invitation into the chosen app within ten minutes. **Linked** confirms access to the shared mission document. Choose **New task** on its card to give it work. The app checks for tasks separately from chat and cannot approve changes.

Chat is off for a linked app until you choose **Turn on chat** on its card, or **Let Devin read and answer this chat** below the message box. It can see recent replies to new text messages sent to **Everyone** after you enabled chat. Replies to posts with screenshots stay hidden. It can also read and answer the new messages you send to **Everyone**. It never receives earlier messages, private messages or screenshots. To ask one app, pick it next to the message box. The rest of the crew still sees that message, but paired chats aren’t asked to answer it. An idle linked app needs a check-in or an active wait to receive a message. Choose **Copy for Devin** on the card and paste the text in that app. **Turn off chat**, **Pause** and **Remove** stop access. When an app reconnects, chat is off until you turn it on again. They can’t recall messages the app already read.

[Grok Build](https://docs.grok.com/build/features/mcp-servers) uses a local TOML file. If it already contains settings, copy the proposed section once and choose **Check again**. For **Grok Bot**, open **Add agent** in the crew, create an invitation and give it to the intended bot. Keep normal command approvals on. Choose **Set up automatic pickup** on the paired card and follow the [connection steps](../README.md#set-up-optional-apps-and-invite-them-to-a-crew). The webhook receives only a task ID. The paired bot must still collect that task on your Mac. In **Missions**, expand the task to compare pickup time with time spent working. Chat requires separate setup.

For ongoing chat, turn on chat for each linked app, open **Chat listeners** and paste the chat-only instructions into each chat once. Keep those chats open. The instructions ask each chat to repeat short waits and reply to each new message once for up to ten minutes. This consumes provider quota and depends on the app continuing its turn. Check the listening status and reply receipts. A chat wait cannot collect a task.

### Start work from the crew

**With linked apps** choose **New task** at the top of the crew or on an app’s card. Select Devin, Antigravity or both. You can leave Codex and Claude Code out of the crew entirely. Check the highlighted recipients before sending. You can also type `/work @devin Check totals` or `Start work with Devin and Antigravity on checking totals` in the shared composer. **Start with** next to a saved subcrew responsibility opens a draft for that agent.

Each app receives a separate request. The task, progress and final answer are shared with the crew and summarized in `MISSION.md`.

**Automatic pickup for Devin and Antigravity**

1. Check **Settings → Linked apps** on this Mac. Sign in once with [Devin CLI](https://docs.devin.ai/cli/acp/jetbrains) using `devin auth login` and [Antigravity CLI](https://antigravity.google/docs/ide/extensions/acp/) using `agy login`. Agent Crew looks for the Devin Desktop bundled CLI, then local installations in `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`.
2. On each agent’s card, review **Task folder**. Paired crews suggest the first chat’s project. Leave the path empty for a separate shared folder under `~/Library/Application Support/com.sizo.agentcrew/Workspaces/`. Use a trusted project. The working folder alone does not restrict what the provider can access.
3. Choose **Open & connect** to open the installed app and enable task pickup. **Enable automatic pickup** skips the desktop launch. Both use the signed-in local CLI with no provider key in Agent Crew. Pickup checks sign-in when the task starts. Enabling pickup replaces an unused invitation and keeps an existing chat connection. Use **Invite chat separately** to connect chat later. Starting a task opens a fresh local CLI session with just that task. Existing app conversations stay separate. Normal account usage applies.
4. Watch **Now**. A provider permission request shows the agent, task, action and folder. **Allow once** covers one request. Even a file search can trigger another prompt. **Allow for this task…** asks you to confirm, then stops asking for that one agent and task. The agent can then run any command its provider allows, including changing or deleting files outside the folder. **Now** keeps the count and the latest 20 actions. **Ask each time** turns it off. It also ends when the task ends, or when you stop it, pause the crew or restart the app. **Deny** refuses that action. **Stop task** on the request ends the run without approving it. The provider’s own rules still apply, including edits Devin Code mode can make without asking. Agent Crew never selects a permanent permission with the provider. Details stay in the local prompt. A generic decision and the agent’s answer are shared.
5. **Stop task** ends the local session. A pause, disconnect or restart clears pending decisions. A request expires after 30 minutes and a turn has a two-hour limit. Stopping cannot undo completed actions. Resume the crew and send a fresh task after a restart. The pickup setting and folder are saved. Automatic pickup applies to tasks, while ordinary chat still needs an MCP connection.

**Let Codex and Claude start these tasks.** Under the agent cards, turn on **Codex and Claude can give tasks to Devin and Antigravity**. It is off in every new crew. Then ask in the crew chat or in either app, for example “Build this together”. Codex and Claude split the work and start each agent.

- Each task appears in the chat with the name of the chat that started it. You can stop it on the agent’s card.
- Codex and Claude share 10 starts for the whole crew, one task at a time for each agent. **Reset to 10** allows more.
- Only you can answer approval requests from Devin and Antigravity, never Codex or Claude. They wait for you unless you choose **Allow for this task…**. Each app decides what it asks about, so some actions may run without a request.
- It needs automatic pickup, and turns off when Agent Crew restarts. Turning it off leaves running tasks alone.

**Manual pickup.** The request goes to the selected app connection, which several chats may share. Confirm the intended project in that app. If there is no **New task** option after upgrading, reload its Agent Crew connector and reconnect with a fresh invitation.

- **Awaiting pickup** means the app has not collected the request. Choose **Copy pickup** and paste into the intended chat if it’s idle. You can also use **Listen for the next task or message** before sending. The `wait` call listens for up to 40 seconds. It ends on a message, task or timeout. The connection’s heartbeat checks availability only.
- The linked tool returns `pendingWork` on `check` or `wait`. Use `pickup` with that ID in `reply_to` to collect the one-time `userTask`. Only the owner can issue a request. A message, plan or app report never starts work.
- **Picked up** means that connection collected the task. It can post progress with `update` and the result with `finish`. Both take the task ID in `reply_to` and a summary in `text`. **Close task** ends tracking. Stop any running commands in the original app. Pausing or restarting interrupts tracking and prevents old requests from being collected. The paired approval pipeline remains separate.

**With paired chats**

In **Crew chat**, choose **Both** or **Everyone**. Type **Start work on the dashboard** and press Return. With two chats you can also type **Start work with Claude on the dashboard**. The send arrow changes to **Start** and the composer shows who will work. Return sends one task directly, without opening a dialog.

- After discussing your idea, type **So start to work** or **Start work**. Check the preview of your last shared request. If there’s no suitable request, describe the task in the same line.
- Use `/work Run the checkout tests` for the team or `/work @claude Review the checkout tests` for one chat. You can also use `@codex` or a helper’s name such as `@claude-2`. The whole crew sees the task, even when one chat receives it.
- To send the words as a message, press Escape or choose **Chat only** before pressing Return. Questions like “Should we start work?” and private messages stay in chat. Send screenshots separately.

Select **Choose a task and agents…** below the shared composer to pick recipients, **Use this draft to start work** while typing a shared message, or **Start work from this message** under your own shared message.

**Queued** or **In inbox** means the request reached the client. **Picked up** means that chat collected your task. Look for its progress and results in the crew. The chat can still need your permission to use a tool. Starting a task never changes permissions.

Each selected chat has 15 minutes to pick up the task once. Until then, its previous assignment stays in place. Use **Cancel start** under that chat to withdraw its pending request. Pausing, reconnecting or restarting invalidates pending requests. None of these actions stops work a chat has already picked up.

### Let the chats work together

Once a chat picks up a task you started, it can work with the other chats without waiting for you. They can split the task, ask each other questions and review the results. The manager can assign parts of it, but only to chats that picked up the same task. Each chat reports progress and marks its part finished.

The chats can exchange 60 messages before they have to stop. Replies and progress updates don't count. Choose **Continue work** to allow 60 more, or **Stop work** to end the exchange sooner. Stopping cancels starts that no chat has picked up. It does not interrupt a response that is already running, so use the chat itself for that. After a restart, the task continues only when you resume the crew.

Working together never grants permissions. Commands and edits still ask you as usual.

A chat in the middle of a long step may not see your message straight away. Chats on a task you started are told to check the crew between steps.

### Name agents and choose a manager

Select Codex, Claude Code or Devin and use **Add** beside the suggested names to include up to four of each. You can also add another agent of an existing provider under **Team**. Use a separate chat or connector for each invitation. Additional chat codes appear one at a time and expire after ten minutes. A new chat sees shared history. Prior private messages and tasks stay with the original chat. For linked apps, enable chat separately.

Open **Edit team** to rename an agent or change managers. Names appear next to the provider. In a shared composer, try `/work @June Check totals` or `/work @"Ari Lee" Check totals` and verify the recipients before pressing Return. A question stays in chat. Messages addressed to an individual linked app remain visible to the crew.

**Automatic** chooses the first connected chat in a paired crew, then an automatic task agent, then an active app, then another connected chat. **No manager** leaves coordination with you. You can also select a specific member. Only an explicitly selected manager in a paired chat can receive assignment rights. Changing the manager turns off delegation. You keep merge approval in every mode.

A crew with only Codex or only Claude Code chats supports chat and planning. Linked apps can receive tasks independently. Pair Codex and Claude Code to use chat work starts, pipeline reports and merge approvals.

### Plan without starting

Choose **Assign task** or **Change task** under a chat, then **Assign only**. Ordinary messages, screenshots and assignments do not start work.

### Follow the work

The mission and shared task sit above the team. **Hide chat** expands the work area. In the narrow panel, switch between **Show chat** and **Show work**.

**Now** shows each chat’s activity and how recently it changed. It uses the exact local session, recent tool categories and shared updates. A private prompt or command stays out of this line. **Turn finished** means the chat finished a response. The task may still need work.

**Recent activity** keeps one row for each chat. The time belongs to the latest recorded step. A shared progress note below it may be older. Select the note to open the full update in chat. **Show history** reveals earlier steps from the last hour, up to six per chat including the latest. Repeated actions are grouped. A new task or a replacement chat starts a fresh history.

This Mac recognizes actions such as inspecting files, editing and using the terminal. **Running a step** means the tool could not be identified more precisely. Without a matching local session, the crew can still show shared progress. Private replies, tool arguments and commands stay out of this list.

Each chat shows its task, planned files and any tests or next steps it reported. Open **Details** for the full report. Use **View request** to jump straight to an open review or question.

### Choose and follow the crew plan

When creating the crew, choose **Plan only**, **Build & review** or **Full release**. Add what a finished result looks like. Open **Stages and leads** to choose individual stages and a lead for each. **Team** leaves that stage open to any participating chat. Build identifies the commit for all later reports. Pick a different chat for review.

Open **Pipeline → Edit plan** to change an existing crew. Only the person using the local crew window can save changes. Switching the coordinating agent leaves the plan intact. The plan is shared guidance. Saving a plan does not start a task, change permissions, approve a merge or install an app. Earlier reports remain available, including reports outside your chosen stages.

**Picked up** means an agent received the task. Progress updates show each participant’s latest shared note and time. Select a note to find it in chat. A check mark means success was reported, a hollow circle means no report, a dot means in progress, a cross means failed and a clock means the result covers an older build. Open a stage for the evidence and commit. **View preview** shows the task picture beside chat in a wide window. If a native prompt needs attention, **Now** identifies the app and chat to check.

GitHub checks show their commit and last lookup separately from the chats’ local tests. Only a merge receipt from Agent Crew carries the app’s confirmation. A new build needs new evidence. A different chat must review the build. Selecting a stage never submits a decision.

A task started in Crews gets tracked when picked up. For work already authorized in a native client, one chat names it with `update` and a short `title`. Other participants join that item using `update` and its task number in `reply_to`. Each chat uses `finish` when ready. **Stop tracking** moves an abandoned item to history without interrupting the native chats. For running team tasks, use the team controls. The latest closed item stays visible below the current work.

Chats report their own stages with the mission tool. For example, after building a commit they can send `{"action":"update","step":"build","status":"passed","version":"b27d50a","text":"Built the Mac app."}` using the actual commit ID. Use `started`, `passed` or `failed`. Include the built commit for a successful build and all later stages. Older connections can use the reporting format described in the tool’s check response. Ordinary notes never mark a stage complete.

Open **Edit team** to switch managers when no request is open. Tasks stay with their chats. Under **Roles**, enable **Let the manager assign work** to delegate assignments outside a shared task. Switching managers turns that option off.

The line under the team shows who needs to respond or whether you need to resolve a file conflict. Read the full exchange under **Crew chat**. Any agent can ask a question or request a review. Each request accepts one reply. Use **Close request** if no reply is coming. The sender or manager can also cancel by request number.

Ask each chat to report progress and list the files or directories it plans to edit. If plans overlap, the first chat gets a notice and the second sees the conflict in its tool result. Choose who should edit each shared path. A handoff informs both agents and leaves other paths in place. It cannot lock a file or stop an edit. Open **Details** for handoffs, the chat ID and the full file plan. The last local edit attempt can predate the assignment or fail.

### Talk to the team

In **Crew chat**, choose **Both**, **Everyone** or a single recipient and press Return to send. Each chat can answer the same message independently. Each reply quotes your message, even when there is an open review between the agents. A private message to a Codex or Claude Code chat and its reply stay between you and that chat. A message addressed to a linked app stays visible to the crew. Assign work directly under the chat you choose.

### Share a screenshot

Next to the message field, choose the picture button, or paste or drop an image into **Crew chat**. Check the preview and the recipient, add a question if you like, and press Return. Nothing is captured or sent automatically. An unsent image stays with its crew and recipient, like a text draft.

Only the chats you address can open the image. The Architect cannot. Agent Crew redraws each image before sharing, which removes its file name, location and other metadata, and shrinks it to at most 2,000 pixels on the longest side and 1.5 MB. A crew holds up to 8 images. Visible text is not checked for secrets, so look before you send.

**Opened by** shows which chats received the image. **Remove screenshot** deletes Agent Crew’s copy and stops further access, even while sharing is paused. A chat that already opened it may keep a copy in its own history, and its model provider has received it.

### Receive a picture from a chat

When you use **Start work**, you can ask the selected agent for a picture of the result. Its preview appears under the progress update. Click to enlarge it. The caption is shared. Only the app window can fetch the actual picture through Agent Crew. **Remove screenshot** deletes the crew copy. It cannot delete the original export or copies saved elsewhere.

For a task it picked up, the agent can export a PNG or JPEG under `~/Library/Application Support/com.sizo.agentcrew/rooms/exports/<crew>/<name>/<task>/`. Use a new regular file with mode `0600`, a simple filename and at most 1,500,000 bytes. Send a mission `update` with a caption in `text`, the work ID in `reply_to` and `picture:preview.png` in `file`. Clean up your own temporary export after success. Never include private prompts or commands. `<name>` is the chat’s name in the crew, such as `claude` or `claude-2`. Each chat can keep two pictures in the crew, and all chats together can keep four. This leaves at least four slots for your own attachments.

### Approve a pull request in the crew

Ask Codex or Claude Code to request a merge for a GitHub pull request. The chat sends the mission action `request_merge` with the full URL, such as `https://github.com/OWNER/REPO/pull/42`, in `text`. Both chats can ask independently. To try the buttons safely, ask each chat to send `request_merge` with `test` in `text`. Test cards never contact GitHub.

Look below **Now** for the request. Check the account, repository, pull request, source and target branches, and commit. Choose **Review changes** to read the code in the crew. This opens a read-only window for the commit on the card. The code and comments stay in that window and never go into chat. Test cards have no changes to review.

- **Files** shows the changed paths, additions and deletions. Filter paths on the dashboard or switch files with the menu in the narrow panel. Old and new line numbers sit beside each change. For binary, large or incomplete previews, use the GitHub link. The list shows up to 300 files. A warning identifies missing files or shortened lines.
- **People** shows the connected chats, the chat requesting the merge, the pull request opener, and GitHub reviewers. Each commit lists the Git author, co-authors, any reports from agents and GitHub’s signature status. A verified signature identifies the signed commit. It doesn’t verify who wrote each line or grant merge approval.
- Select the credits above a diff to see just the commits that touched that path. Choose **All commits** to return to the full list. The view lists up to 100 recent commits and checks paths for the latest 12. Older names of renamed files aren’t followed. Missing lookups, merge commits and large changes can leave the path history incomplete.
- To identify their own changes when sharing one Git account, agents can start a shared progress update with `I authored 0123456789ab, 89abcdef0123.` using the first 12 digits of their real commit IDs. Agent Crew matches each ID to a unique commit in the complete pull request list. **Reported by** shows the sender of that update while it remains in the crew’s recent history. Git credits stay with the commits.
- **Checks** shows the GitHub checks for this commit. **Comments** shows the latest reviews and unresolved threads. Earlier comments can refer to older code. Unavailable results are labelled separately from empty lists.
- Choose **Refresh** to fetch a fresh snapshot, or **Back to request** to return without deciding. If someone pushes a different commit or changes the target branch, request a fresh card.

Choose **Reject** to dismiss the request or **Approve & merge** to have Agent Crew recheck the pull request and submit one merge commit for that exact head. A merge can trigger deployments. The result appears in the shared crew chat. If GitHub hasn’t confirmed the result, check the pull request before retrying.

If GitHub marks a branch as blocked, the card normally offers only **Reject**. For a branch restricted to specific users, Agent Crew can verify a direct exception for the signed-in account. In that case the button says **Use exception & merge**. It checks the update rule, account, checks and reviews again before submitting. If you see any other unresolved status, check GitHub and ask for a fresh request when ready.

Merge requests expire after 30 minutes. Reading the changes does not extend this time. Pausing or restarting clears pending approvals. Once you approve, **Pause** and **Stop work** cannot cancel a merge already in progress. An app update waits for an active merge. The requesting chat gets a notice to check the result. Typing “approved” has no effect. This feature works independently of command approval hooks and doesn’t intercept merges run outside Agent Crew.

For real requests, sign in to GitHub CLI on your Mac with `gh auth login`. Agent Crew looks for `gh` in `/opt/homebrew/bin` and `/usr/local/bin`. The project’s Git origin must match the GitHub.com repository and the pull request must be open and ready for review.

### Approve a command from the crew

Choose **Approvals** at the top of a crew to check which hooks are configured on your Mac. A matching entry does not establish that the running chat has trusted or loaded it. See [approval setup](#optional-approvals-on-macos) to connect a client.

When either paired chat sends a supported request, a countdown appears below **Now** and stays visible as you scroll. A single request opens automatically, with a one-second delay before the decision buttons are enabled. With multiple requests, choose **Review command** or **Review changes**. The card shows the folder, session, full operation and any timeout. It lists affected files for supported changes. The chat’s stated reason is shown separately. Warnings can point out possible deletion, network use, publishing or administrator access. Check the exact operation even if no warning appears. Highlighted characters are outside ASCII. Hover for their Unicode values. Choose **Approve once**, **Reject**, or **Use original tool**. Entering feedback enables **Reject and send** and disables approval. Other sessions’ requests stay outside this crew.

Each decision applies to one request. A command or file change can have lasting effects. Messages and agent replies never make decisions. The crew does not create extra prompts for actions the client already permits.

**Queued** and **In inbox** confirm delivery to a client. **Checked** means its mission tool retrieved the message. **Replied** means the agent posted its answer here. Busy chats may take another turn. If a chat only answers inside its own client, say “Check Agent Crew and answer my message in the crew using reply with its message number.”

The mission tool returns unanswered user messages in `awaitingYourReply`. Each recipient can call `reply` with the original message ID in `reply_to` once. Those answers do not trigger a chain of notifications. Participants can use `say` for a shared statement to each other without opening a question.

### Invite a read-only Architect

Leave the seat empty until you want a third chat to follow the crew. Choose **Architect → Invite a chat → Copy invitation**. Paste it into a separate Claude Code or Codex chat in the same project folder within ten minutes. The Architect can check recent shared messages, assignments, progress and plans. It cannot post, assign, edit plans or read messages you send privately to one agent. This restriction applies to the mission tool only. The chat keeps its usual tools outside Agent Crew. Use **Revoke code** before it joins or **Remove** afterward.

### How sharing works

For a chat-created crew, changing the goal or manager before the second chat joins replaces the invitation and invalidates the old code. Repeating the same invitation keeps the original expiry.

**Delivery.** A join, assignment, question, review, reply, new overlap or user message sends a fixed notice to the open chat. The agent uses the mission tool to read the content. Progress is available when the agent checks. An inbox or queue receipt confirms submission only. If a notice is delayed or unconfirmed, say “Check Agent Crew for my mission and pending questions.” Notices continue until you pause or disconnect. Closed chats never resume from a notice. If a chat or its connector restarts, reconnect that same chat before resuming.

**Privacy.** The participants and any Architect share the goal, roles, assignments, reported progress, planned paths and agent exchanges. A message you send to just one chat is visible to that agent and you. Shared text and notices may reach model providers, appear in their histories and use quota. Avoid secrets. Agent Crew does not automatically copy conversations, tool outputs, approvals or file contents into the crew. A crew message cannot authorize commands.

**Pause** stops new sharing. Notices already submitted may still arrive. In a crew without a primary pair, an agent leaving keeps your shared history and the other connections. Choose **Delete crew** to end the crew and remove its saved history. The Architect and any extra Claude Code or Codex chats can leave without ending it. Agent Crew keeps up to 80 entries per crew, including the current team task and open requests. Provider histories remain with the provider.

### Reopen a saved crew

Before restarting to update, finish or cancel invitations and open agent requests. Save any private messages or drafts you need. Paired crews wait until every original chat reconnects, then sharing continues. A crew you paused stays paused, and a crew saved by an older version needs **Resume** once. Open the original chats and click **Reconnect** in the crew. This sends a fixed check-in request only to missing open chats. After an update at the same installation path on macOS, a running Codex or Claude Code connector switches to the verified replacement before reading the next request. The chat stays open. If a chat misses the request, expand **Still waiting after an update?** and paste **Copy reconnect message** into that chat. Agent Crew verifies the provider, session, folder and running process. Sharing continues when all chats have checked in. A different chat needs a new invitation, even in the same folder.

Connectors launched before this update need a one-time refresh. In Claude Code, use `/mcp` → `agent_crew` → **Reconnect** where available. In Codex desktop or a client without that control, fully quit and reopen the client once and return to the original chat. If the app was moved or its signing identity changed, check the configured install path and reload the connector. A client that caches the tool list may still need to refresh it to see new actions. If a call was already in progress during the update, check the crew history before retrying it.

Agent Crew saves the goal, roles, tasks, progress, planned paths and recent shared messages in `~/Library/Application Support/com.sizo.agentcrew/rooms/rooms.json` with access restricted to your Mac account. Images sent to the whole team are kept beside it in an `images` folder until you remove them or delete the crew. It skips private messages and replies, images sent to one chat, drafts, invitation codes, unanswered agent requests (including pending delegated assignments), Architect access and permission to delegate. Saved crews stay on this Mac until you choose **Delete crew**. Inactivity, disconnection and restarts preserve them.

If you close an unanswered delegated request, the previous task returns. The same applies if you quit and reopen the crew while the request is still unanswered. Any newer task you assign directly takes priority.

While Agent Crew is running, removing `rooms.json` causes it to recreate the file from paired crews on the next save. Use **Delete crew** to remove a crew permanently. After an interrupted save, Agent Crew cleans up temporary files it can verify it created. It leaves unmarked files alone.

If Agent Crew cannot read the file, it leaves the file untouched. New crews are temporary. To keep the original and start fresh, quit Agent Crew, use **Go → Go to Folder** in Finder to open `~/Library/Application Support/com.sizo.agentcrew/rooms/`, and move `rooms.json` to a private backup location before reopening. If a save fails, keep Agent Crew open and check free space and file access so it can retry.

To remove the integration, run `claude mcp remove --scope user agent_crew` and `codex mcp remove agent_crew`.

## Optional approvals on macOS

Requests appear in the dashboard, the side panel and the matching crew. Choose **Approvals** in the crew, then **Set up or change approval routing**. The side panel also offers **Set up approvals**. The example covers shell commands by default. Check **Include file changes in the example** if you also want to review edits. The checkbox only changes the example. Only live permission requests can be approved or rejected.

1. Run a single installed copy. Agent Crew recognizes native Claude Code and Codex executables under `~/.local/bin`, `/opt/homebrew/bin` or `/usr/local/bin`, including symlinks. It also recognizes the vendor-signed binaries bundled with desktop apps. The provider must launch the hook directly. Development servers and wrappers that change its parent process are unsupported.
2. **Copy configuration** and merge its hooks into [Claude Code settings](https://code.claude.com/docs/en/hooks#permissionrequest) (`~/.claude/settings.json`) or [Codex hooks](https://learn.chatgpt.com/docs/hooks#permissionrequest) (`~/.codex/hooks.json`). Replace only the matching Agent Crew entry when updating. Keep other settings. Review the absolute app path and preserve the leading `exec`. Start a new session and review the hook in `/hooks` before trusting it. Agent Crew never edits those files or grants trust for you.
3. A single live request opens directly in the matching crew. Its decision buttons stay disabled for the first second. If several requests arrive, choose **Review command** or **Review changes**. Check the session, folder and full command or changes. **Approve once** grants that command once. **Reject** can include feedback. **Use original tool** hands control back to the CLI. A sent response means the helper wrote it to the provider's pipe. Check the session for execution results.

Remove the Agent Crew hook entries and restart your CLI to disconnect. The menu bar's **Show / hide edge button** hides the tab.

The app checks the local user, helper executable and immediate parent over a private Mac socket. Outside the trusted CLI installation paths, it checks the running parent's Apple Developer ID signature, provider team and executable identifier. Requests stay in memory and are tied to one connection.

The hook accepts explicit Bash requests up to 16 KiB, including multiple lines, tabs, visible Unicode and Claude Code’s numeric timeout. The optional file matcher supports Claude Code Edit and Write and Codex apply_patch for ordinary project files. Hidden paths, links, sensitive configuration changes, recognized credentials, invisible formatting and unknown options stay with the original client. Both clients support default mode. Claude Code can also ask in Auto or acceptEdits mode.

Each request expires after 45 seconds. A missing or expired request, an unavailable app or an unsupported operation leaves the decision with the client. Other hooks and policies can affect the outcome.

## Conflicts

The map groups shared files by independent session pair, including edits by nested agents across Git worktrees. Select a file’s editor to see the actual agent. Siblings in one session never trigger an alert against each other. When either session finishes, its file overlaps move to **Earlier file overlaps**. A busy subagent keeps its session open. Shared branch warnings remain separate.

## Privacy

**Share anonymous usage** is off by default. In builds configured for PostHog, turn it on or off in **Settings → Privacy** from either window. An opt-in creates a random ID on this Mac. The app sends the opt-in, subsequent launches and selected dashboard or panel views with the ID and app version. This lets us count returning installations. It never includes prompts, code, paths, session names, messages, issues or approval decisions. Turning it off or restoring defaults removes the ID and stops future events. Turning it on again creates a different ID. Previously sent events remain in PostHog.

The [website](https://agentcrew.space/#privacy) counts visits separately. It uses cookieless PostHog analytics and skips measurement if your browser signals Do Not Track or Global Privacy Control. Website visits and Mac usage are never linked. Replay requires a separate opt-in on each surface. Under **Settings → Privacy**, **Share masked session replays** covers the dashboard and panel. The website offers a separate choice for the current page. Text, inputs and attributes are masked. Console events, network activity and chat threads are excluded. Turning it off stops future collection.

Agent Crew reads these sources locally. Monitoring alone never changes sessions. If you send a message or respond to an approval, the selected tool receives your input and may share it with its model provider.

- `~/.claude/projects` (Claude Code), `~/.codex/sessions` and `~/.codex/session_index.jsonl` (Codex) and Cursor's local database
- `ps` to see which agents are running
- `127.0.0.1:11434` and `:1234` for Ollama and LM Studio

Agent Crew checks GitHub Releases for updates. If you connect Linear, the app looks up issue IDs and can match a branch against your assigned issues. The optional **Settings → Linear tracking** connection needs separate write consent. After you confirm the destination project for a paired crew, the app creates one issue per pipeline task and updates its description with task labels, agent roles, stage results, revision and available pull request links. Anyone with project access may see them. It excludes private chat, raw reports, source files, local paths and screenshots. Use non-sensitive task labels. To end updates choose **Stop tracking** for that crew. You sign in through your browser. The app stores the login in `~/Library/Application Support/com.sizo.agentcrew/` (file mode 600).

Before displaying session data or printing a `--dump` snapshot, Agent Crew masks recognized credentials, including common API key prefixes, bearer tokens and password assignments. The [masking rules](../src/redaction.json) also apply to Linear issue text and development snapshots. Links containing recognized credentials are disabled. Masking can miss unfamiliar formats and can hide ordinary text such as long Git hashes. **Review snapshots before sharing them.** They can still contain prompts, file paths, project names and other private information.
