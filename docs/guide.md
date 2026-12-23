# Using Agent Crew

[Website](https://agentcrew.space/) · [Installation and first run](../README.md#install-on-macos) · [Rooms](#mission-rooms) · [Messaging](#message-a-session-from-the-side-panel) · [Approvals](#optional-approvals-on-macos) · [Privacy](#privacy)

## Views

| View | What it shows |
|------|---------------|
| **Board** | Your AI tools → the code areas they work in → pull requests, Linear issues and code changes |
| **Crew** | One session as a lead, its sub-agents below, with handoffs running along the connectors |
| **Fleet** | Every session side by side, with cost, time and its sub-agent tree |
| **Timeline** | A lane per agent for the last 2 hours, with handoffs to sub-agents |
| **Same code** | Agents that edited the same files or work on the same branch, ranked by how urgent it is |
| **Side panel** | Drag the green tab up or down the right edge. Agent Crew remembers its position. Click the tab, press **⌥⌘J** or click the menu bar icon to open the panel. Board follows the main filter. Board and Graph include all missions in the time window below the diagram. List jumps straight to the missions. |

## Personal settings and daily reports

Open the sliders next to **Daily report** on the dashboard or side panel. Choose light, dark or Mac appearance, put the task or project first, keep original titles, or show Git branches in the panel. **Rename** in session details or the message composer gives a session a name on this Mac. Search works with both names. Restoring preferences keeps custom names. Select **Use automatic name** to remove one.

- **Break reminders** start after 60 minutes by default. Recent prompts, sent messages and review decisions count as check-ins. A 15-minute gap resets the timer. Snooze for ten minutes, mute for today, change the interval or turn it off.
- **Flag quick approvals** suggests a pause after three successful approvals within a minute when each took less than three seconds from opening the command. This optional reminder never changes or blocks a decision.
- **Daily report** shows **Today** or **Yesterday** in local calendar time, independent of the Board filter. It groups saved Claude Code and Codex sessions by project and shows request and tool counts, the latest update and up to three earlier updates per session. Excerpts reflect what the agents recorded. Deleted, incomplete or oversized records can leave gaps. Use **Refresh** for new activity.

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

## Mission rooms

Pair one Claude Code session and one Codex session on the same Mac. In a build that shows **Rooms**, open it from the dashboard or side panel. Expand **First time? Connect both tools** and run the two commands once. For the standard install they are

```sh
claude mcp add --scope user agent_crew -- '/Applications/Agent Crew.app/Contents/MacOS/agent-crew' --mission-mcp
codex mcp add agent_crew -- '/Applications/Agent Crew.app/Contents/MacOS/agent-crew' --mission-mcp
```

This registers a local MCP tool with each client. Keep Agent Crew running. Open fresh, saved chats in the **same project folder**. Each tool’s normal workspace trust and permission prompts still apply. No approval hooks are required. After replacing the app, reload the tools or open new chats so they use the installed version.

1. In either chat, say “Use the Agent Crew mission tool to invite the other chat to check discount expiry. Make Claude Code the manager. Show me the join code.” Either chat can manage. The inviter manages by default.
2. Check the goal and roles. Choose **Copy invitation** in the waiting room and paste it into the exact other chat you want. You can also type **Join Agent Crew** followed by the one-time code within ten minutes. If several sessions are open, only the one you pick gets the code. You can decline with the code instead. Each chat can be in one room.
3. Open **Rooms → Roles and assignments**. You decide what each chat does. Choose the chat, enter its task and select **Assign**. You can switch managers when no request is open. Tasks stay with their chats. Only enable **Let the manager assign the worker** if you want to delegate. Switching managers turns that option off.
4. Follow the arrows between the two chats and read their messages under **Shared chat**. Either agent can ask a question or request review when unsure. Each request accepts one reply. Use **Close request** if no reply is coming. The sender or manager can also cancel by request number.
5. Ask each chat to report progress and list the files or directories it plans to edit. If plans overlap, the first chat gets a notice and the second sees the conflict in its tool result. Choose who should edit each shared path. A handoff informs both agents and leaves other paths in place. It cannot lock a file or stop an edit. **Last edit** comes from local activity and may differ from the plan.

### Talk to both agents

In **Shared chat**, choose **Both** or a single recipient and press Return to send. Both agents can answer the same message independently. Each reply quotes your message, even when there is an open review between the agents. A direct message and the reply to it stay between you and the selected chat. Use **Roles and assignments** to give out work.

**Queued** and **In inbox** confirm delivery to a client. **Checked** means its mission tool retrieved the message. **Replied** means the agent posted its answer here. Busy chats may take another turn. If a chat only answers inside its own client, say “Check Agent Crew and answer my message in the room using reply with its message number.”

The mission tool returns unanswered user messages in `awaitingYourReply`. Each recipient can call `reply` with the original message ID in `reply_to` once. Those answers do not trigger a chain of notifications. Participants can use `say` for a shared statement to each other without opening a question.

### Invite a read-only Architect

Leave the seat empty until you want a third chat to follow the room. Choose **Architect → Invite a chat → Copy invitation**. Paste it into a separate Claude Code or Codex chat in the same project folder within ten minutes. The Architect can check recent shared messages, assignments, progress and plans. It cannot post, assign, edit plans or read messages you send privately to one agent. This restriction applies to the mission tool only. The chat keeps its usual tools outside Agent Crew. Use **Revoke code** before it joins or **Remove** afterward.

### How sharing works

Changing the goal or manager before the second chat joins replaces the invitation and invalidates the old code. Repeating the same invitation keeps the original expiry.

**Delivery.** A join, assignment, question, review, reply, new overlap or user message sends a fixed notice to the open chat. The agent uses the mission tool to read the content. Progress is available when the agent checks. An inbox or queue receipt confirms submission only. If a notice is delayed or unconfirmed, say “Check Agent Crew for my mission and pending questions.” After eight agent messages that trigger notices, you can allow eight more from the room. The agents can still check manually. Closed chats never resume from a notice. If a chat or its connector restarts, ask that same chat to check Agent Crew, then choose **Resume**.

**Privacy.** The participants and any Architect share the goal, roles, assignments, reported progress, planned paths and agent exchanges. A message you send to just one chat is visible to that agent and you. Shared text and notices may reach model providers, appear in their histories and use quota. Avoid secrets. Agent Crew does not automatically copy conversations, tool outputs, approvals or file contents into the room. A room message cannot authorize commands.

**Pause** stops new sharing. Notices already submitted may still arrive. Choose **Disconnect** or ask the manager or worker to leave to end the room. The Architect can leave without ending the room. Agent Crew keeps up to 80 recent entries per room. Provider histories remain with the provider.

**After a restart.** Rooms come back paused. Ask each original chat to check Agent Crew, then choose **Resume**. Agent Crew verifies the provider, session, folder and running process first. A different chat needs a new invitation, even in the same folder. Agent Crew saves the goal, roles, tasks, progress, planned paths and shared messages in a file only your Mac user account can read (`~/Library/Application Support/com.sizo.agentcrew/rooms/rooms.json`). It does not save private messages, invitation codes, unanswered agent requests, Architect access or the manager’s permission to assign work. Disconnecting deletes the room from this file. Rooms unused for 7 days are deleted too.

To remove the integration, run `claude mcp remove --scope user agent_crew` and `codex mcp remove agent_crew`.

## Optional approvals on macOS

Open the side panel and click the speech bubble with a check mark. **Set up approvals** generates a configuration for your installed copy of Agent Crew. Only live permission requests can be approved or rejected.

1. Run a single installed copy. Agent Crew recognizes native Claude Code and Codex executables under `~/.local/bin`, `/opt/homebrew/bin` or `/usr/local/bin`, including symlinks. It also recognizes the vendor-signed binaries bundled with desktop apps. The provider must launch the hook directly. Development servers and wrappers that change its parent process are unsupported.
2. **Copy configuration** and merge its hooks into [Claude Code settings](https://code.claude.com/docs/en/hooks#permissionrequest) (`~/.claude/settings.json`) or [Codex hooks](https://learn.chatgpt.com/docs/hooks#permissionrequest) (`~/.codex/hooks.json`). Keep existing settings. Review the absolute app path and preserve the leading `exec`. Start a new session and review the hook in `/hooks` before trusting it. Agent Crew never edits those files or grants trust for you.
3. For a live **Review command** request, check the session, folder and entire command. **Approve once** grants that command once. **Reject** can include feedback. **Use original tool** hands control back to the CLI. A sent response means the helper wrote it to the provider's pipe. Check the session for execution results.

Remove the Agent Crew hook entries and restart your CLI to disconnect. The menu bar's **Show / hide edge button** hides the tab.

The app checks the local user, helper executable and immediate parent over a private Mac socket. Outside the trusted CLI installation paths, it checks the running parent's Apple Developer ID signature, provider team and executable identifier. Requests stay in memory and are tied to one connection.

The command hook handles explicit, single-line Bash permission requests with printable ASCII and no recognized credentials or extra permission fields. Both tools support default mode. Claude Code can also ask in Auto mode. Actions the provider handles automatically produce no approval prompt. The 45-second countdown applies only to a pending approval. For unsupported requests, expiry, an unavailable app or cancellation, the CLI retains its usual behavior. Multiple hooks or tool policies can affect the final outcome.

## Same code

The map groups shared files by independent session pair, including edits by nested agents across Git worktrees. Select a file’s editor to see the actual agent. Siblings in one session never trigger an alert against each other. When either session finishes, its file overlaps move to **Earlier file overlaps**. A busy subagent keeps its session open. Shared branch warnings remain separate.

## Privacy

**Share anonymous usage** is off by default. In builds configured for PostHog, turn it on or off in **Settings → Privacy** from either window. An opt-in creates a random ID on this Mac. The app sends the opt-in, subsequent launches and selected dashboard or panel views with the ID and app version. This lets us count returning installations. It never includes prompts, code, paths, session names, messages, issues or approval decisions. Turning it off or restoring defaults removes the ID and stops future events. Turning it on again creates a different ID. Previously sent events remain in PostHog.

The [website](https://agentcrew.space/#privacy) counts visits separately. It uses cookieless PostHog analytics and skips measurement if your browser signals Do Not Track or Global Privacy Control. Website visits and Mac usage are never linked. Neither uses session replay.

Agent Crew reads these sources locally. Monitoring alone never changes sessions. If you send a message or respond to an approval, the selected tool receives your input and may share it with its model provider.

- `~/.claude/projects` (Claude Code), `~/.codex/sessions` and `~/.codex/session_index.jsonl` (Codex) and Cursor's local database
- `ps` to see which agents are running
- `127.0.0.1:11434` and `:1234` for Ollama and LM Studio

Agent Crew checks GitHub Releases for updates. If you connect Linear, the app looks up issue IDs and can match a branch against your assigned issues. You sign in through your browser. The app stores the login in `~/Library/Application Support/com.sizo.agentcrew/` (file mode 600).

Before displaying session data or printing a `--dump` snapshot, Agent Crew masks recognized credentials, including common API key prefixes, bearer tokens and password assignments. The [masking rules](../src/redaction.json) also apply to Linear issue text and development snapshots. Links containing recognized credentials are disabled. Masking can miss unfamiliar formats and can hide ordinary text such as long Git hashes. **Review snapshots before sharing them.** They can still contain prompts, file paths, project names and other private information.
