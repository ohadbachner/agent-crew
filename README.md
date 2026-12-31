# [Agent Crew](https://agentcrew.space/)

**Your coding agents, working together.** Put them in one crew on your Mac and give them a task. They split the work, talk to each other and check each other’s changes. You see what each one is doing and step in when they need you.

- **Work together.** Write a task once. Each agent picks it up, says which files it plans to edit and shares its progress in the crew.
- **See everything.** Follow each agent’s latest action and the steps they report, from plan to install. Agents outside a crew show up too.
- **Stay in charge.** Commands still need the permissions you set. A message from an agent never counts as your approval.

Build a crew with any combination of the nine supported apps. Devin and Antigravity can pick up tasks automatically and ask for permission in the crew. For the review pipeline and GitHub merge approvals, pair **Codex** and **Claude Code** in the same project. Use up to four agents each from Codex, Claude Code and Devin. Give them distinct names and choose a manager, automatic selection or no manager.

**Designed to stay light on your Mac.** The Rust monitor remembers where it left off in Claude Code and Codex logs and reads new entries as they arrive. Tauri displays the dashboard using macOS’s built-in WebKit.

[agentcrew.space](https://agentcrew.space/) · [How it works](https://agentcrew.space/#together) · [Product tour](https://agentcrew.space/#tour) · [Install options](https://agentcrew.space/#install) · [FAQ](https://agentcrew.space/#faq)

[Download for Apple silicon](https://github.com/ohadbachner/agent-crew/releases/download/v0.4.6/Agent.Crew_0.4.6_aarch64.dmg) · [Download for Intel](https://github.com/ohadbachner/agent-crew/releases/download/v0.4.6/Agent.Crew_0.4.6_x64.dmg) · [Homebrew](#homebrew) · [npm or pnpm](#npm-or-pnpm) · [User guide](docs/guide.md)

Open **Missions** to see who owns each task. Expand a linked assignment to compare pickup and work times for each correction. Select an agent to inspect the evidence. [How the manager splits work](docs/coordinated-missions.md#mission-assignments)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/rooms-dark.png">
  <img src="docs/rooms-light.png" width="1120" alt="Home showing progress and shared updates for two example crews.">
</picture>

Home shows totals across all crews. Pick a crew or sub-crew in the left sidebar to see its tabs. Switching crews keeps the same tab open and updates the right sidebar.

## Install on macOS

Choose **one** method. Each installs [Agent Crew v0.4.6](https://github.com/ohadbachner/agent-crew/releases/tag/v0.4.6) with the Pro views included. You don't need an affectUI account, API key, or Rust toolchain to install it.

> [!IMPORTANT]
> **First launch on macOS** — Apple has not notarized this release. If macOS says **“Agent Crew” Not Opened** because Apple could not verify it, choose **Done**. Only if you trust the source and have verified your copy, use **System Settings → Privacy & Security → Open Anyway**. Stop if macOS reports malware or a damaged app. [Read Apple’s guidance](https://support.apple.com/en-us/102445).

### Download the app

1. Open **Apple menu → About This Mac**. Choose [Apple silicon](https://github.com/ohadbachner/agent-crew/releases/download/v0.4.6/Agent.Crew_0.4.6_aarch64.dmg) for an Apple M-series chip or [Intel](https://github.com/ohadbachner/agent-crew/releases/download/v0.4.6/Agent.Crew_0.4.6_x64.dmg) for an Intel processor.
2. Double-click the downloaded `.dmg`. In the Finder window, drag **Agent Crew** onto the **Applications** folder. Wait for the copy to finish.
3. Eject the disk image. Open **Finder → Applications → Agent Crew** to start the installed copy.

Homebrew and the command-line installers handle the copy for you.

### Homebrew

```sh
brew tap ohadbachner/agent-crew https://github.com/ohadbachner/agent-crew
brew install --cask ohadbachner/agent-crew/agent-crew
```

### npm or pnpm

With Node.js 20 or newer, run one of these commands. The installer selects your Mac’s architecture, checks the download against a SHA-256 checksum, and verifies the app bundle before copying it into `/Applications`.

**npm** (using npx)

```sh
npx --yes https://github.com/ohadbachner/agent-crew/releases/download/v0.4.6/agent-crew-mac-0.4.6.tgz
```

**pnpm**

```sh
pnpm dlx https://github.com/ohadbachner/agent-crew/releases/download/v0.4.6/agent-crew-mac-0.4.6.tgz
```

<details>
<summary>npm exec, Yarn 4, and Bun</summary>

**npm exec**

```sh
npm exec --yes --package=https://github.com/ohadbachner/agent-crew/releases/download/v0.4.6/agent-crew-mac-0.4.6.tgz -- agent-crew-install
```

**Yarn 4**

```sh
yarn dlx -p agent-crew-mac@https://github.com/ohadbachner/agent-crew/releases/download/v0.4.6/agent-crew-mac-0.4.6.tgz agent-crew-install
```

**Bun**

```sh
bunx agent-crew-mac@https://github.com/ohadbachner/agent-crew/releases/download/v0.4.6/agent-crew-mac-0.4.6.tgz
```

</details>

These commands run the [one-time installer](installer/) from GitHub Releases. The `agent-crew` package on the npm registry is unrelated. Append `--user` to install in `~/Applications` without administrator access. An existing app in the destination is left untouched.

## Your first crew

1. In **Settings → Linked apps**, set up any extra apps you plan to invite.
2. Open **Crews → New crew**, write a goal and pick your agents. You can uncheck both defaults and choose just Devin and Antigravity. Click **Create crew**.
3. Connect any selected primary chats first. For Devin and Antigravity, sign in to the local CLIs once and choose **Open & connect** on each card. Choose **Enable automatic pickup** to skip opening the desktop app. Shared chat uses a separate invitation to a trusted chat.
4. Choose **New task** on Devin’s card to start with Devin alone, or select both linked apps in the task picker. You can also type `/work @devin Check the checkout totals` in Crew chat. Automatic sessions start immediately. Review any permission requests above Recent activity.
5. Drag the divider between Work and Chat. The app remembers your split. Double-click the divider to reset it.

The [crew guide](docs/guide.md#mission-crews) covers connecting the tools, adding more chats and sharing screenshots.

### Divide a goal into subcrews

In **Crews**, open the team and select **+ New subcrew**. Give it a name and a goal. Select the people responsible and write a task for each. For example, Codex can check sign-in while Claude Code reviews the errors and Devin checks the handoff.

The whole crew sees the plan in `MISSION.md`. Saving it leaves work, approvals and the main pipeline unchanged. Choose **Start with** beside a linked app’s responsibility to review and send the task. Use **Start work** for paired chats. Mark the plan complete when you’ve checked the result.

### Set up optional apps and invite them to a crew

Go to **Settings → Linked apps**. Open **Connection guide** beside the app. Codex and Claude Code have separate guides. Copy the setup message into the matching chat or expand **Configuration and manual setup**. For optional apps, **Set up** can register the tool in an empty configuration. Keep existing entries and use **Check settings again** after manual edits.

Choose **Test connection** and paste the copied test message into that app. Look for **Test passed** in Agent Crew. A matching configuration alone shows **Configured · unverified**. Testing grants no crew access. [Read about connection status](docs/guide.md#test-a-connection).

Supported local connections include [Antigravity](https://antigravity.google/docs/mcp/), [Devin Local](https://docs.devin.ai/desktop/devin-local/customizations), [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers) with its default home directory, [Claude Desktop](https://modelcontextprotocol.io/docs/develop/connect-local-servers), [Cursor](https://cursor.com/guides/coding-agent-mcp), [Grok Build](https://docs.grok.com/build/features/mcp-servers) and [Gemini CLI](https://geminicli.com/docs/tools/mcp-server/). The Claude Desktop connection is separate from the Claude Code seat.

In **New task → Add agent**, choose an app or use **All apps** for another Codex, Claude Code or Devin. Name the agent and create an invitation. After it joins, select it for the task. A new member never starts just by joining. For another local client that supports stdio MCP, choose **Other agent** and add the copied server entry without replacing your existing settings. Use separate MCP processes for independent agents. Up to four custom connections are available per crew.

**Grok Bot** uses [local command execution](https://docs.grok.com/grok-bot/settings-and-notifications) on your Mac. Choose Grok Bot and **Create invitation**, then **Copy for Grok Bot**. Paste in the intended Bot and review the command. Keep per-command approvals on. Agent Crew stores a separate owner-only credential in the Mac’s cache. Removing the seat invalidates it. If the cache is cleared, create a replacement invitation. The Bot receives no mission document. For chat, explicitly enable new group messages and use **Chat listeners → Copy chat check for Grok Bot**. For automatic work, choose **Set up automatic pickup** on the paired card. Give the copied instructions to that Bot once, then enter the Webhook URL and key from its [routine](https://docs.grok.com/grok-bot/routine-triggers). Agent Crew keeps the key in a private file alongside the local credential, outside crew data and backups. Only the desktop routine host api2.cursor.sh/automations/webhook/ is supported. Each user start targeting that seat sends only the task ID. Acknowledgment leaves the task awaiting pickup until the Bot claims it. Keep Grok Bot open on the Mac and review its approvals. Chat remains manual. If needed use **Manual fallback** within 15 minutes. **Turn off automatic pickup** removes the local key. Pause or delete the routine in Grok Bot to revoke its webhook. Each new crew needs separate pairing and setup. The separate **External draft** only opens an unsent message. Grok Build uses the local `[mcp_servers.agent_crew]` section in `~/.grok/config.toml`.

For manual delivery, select an app in **New crew** or choose **Add to crew** on an available agent’s card and paste the invitation into a trusted chat within ten minutes. Keep the invitation private. Anyone with the code and the matching local connector can use it once. Chats sharing that MCP process can read the shared `MISSION.md` with `mission_link` action `check` and post a short public report with `update`. Include `task` to set the task shown on the card and in Now. An empty task clears it. Reports appear in Recent activity, crew chat and the generated document. These app labels identify the invited connector. They do not verify the author of a report.

Chat is off for each linked app until you choose **Turn on chat** on its card. The app can then read new messages you send to everyone or to that app, and answer each one once with action `reply`. It also sees recent replies to text-only messages sent to **Everyone** since you opted in. An idle chat needs a check-in. Use **Listen for the next task or message** on its card to prepare a single wait. A replacement connection starts with chat off.

**Tasks work independently of chat.** You can select linked apps without Codex or Claude Code. Each start is shared with the crew. Automatic pickup starts a fresh local session in the folder shown on the card. The provider’s normal permission rules apply. Choose **Allow once** or **Deny** on requests the provider sends. For manual pickup, any chat sharing the selected app’s MCP connection can collect that app’s request once. See [task pickup and cancellation](docs/guide.md#start-work-from-the-crew).

The connector has no access to private messages, screenshots or approvals. The shared document includes assignments, planned files, progress and recent decisions. Review it before inviting an app. Choose **Remove** on the card to revoke access. Pausing suspends sharing. Joined agents stay on the team without an idle timer. Closing the connector leaves its card offline. After Agent Crew restarts and the crew resumes, the same running connector can check in again. A replacement process needs **Reconnect** and a fresh invitation. The connector checks in every 30 seconds. After three missed check-ins the card shows Offline. A live connector can return without a new invitation. To remove the tool entirely, remove only the `agent_crew` server from that app’s MCP settings.

## See what every agent is doing

1. Start a session in your coding tool. Agent Crew reads local activity automatically, even without a crew. If it looks empty, select **All** and widen the time window.
2. Drag the green tab up or down the right edge to position it. Click it, press **⌥⌘J**, or click the menu bar icon. It shows who is working and who needs you.
3. Open **Settings** beside **Daily report** to change session names, appearance, break reminders, and rapid-approval reminders. Connect **Linear** from the dashboard to show matching issues.

**Follow the active chat.** In the side panel, turn on **Follow active chat**. Keep the Codex sidebar open and choose the matching crew if asked. This shortcut lasts until Agent Crew restarts or Codex replaces the sidebar row. **Forget Codex sidebar shortcuts** clears those choices without disconnecting your chats.

**Track a review.** An agent can name one reviewer in a shared progress update. The crew sees the request move from **Queued** to **Picked up** to **Answered**. Only the reviewer gets a prompt. A review grants no permission to begin work.

| I want to… | Where to go |
| --- | --- |
| See what’s in progress or blocked | **Tasks** shows the stage each task is at. |
| See what each agent is doing | **Agents** shows its task, latest action and next step. **Timeline** shows recent work. |
| See which projects need you | **Projects** groups the work by project. |
| Check for conflicting edits | **Conflicts** lists shared files and branches, including work across Git worktrees. |
| Start work from the crew | In shared chat, type **Start work on the dashboard** and press Return. Use **Now** to follow progress. [Start work guide](docs/guide.md#start-work-from-the-crew) |
| Message Claude Code or Codex | Click the message icon beside a mission or use **Find session**. **Resume & send** restarts a closed session and can use model quota. [Messaging guide](docs/guide.md#message-a-session-from-the-side-panel) |
| Approve once or reject a command | Open **Settings → Set up approvals**. Only verified live requests have decision buttons. [Connect the optional hooks](docs/guide.md#optional-approvals-on-macos) |
| Review today or yesterday | **Daily report** groups saved Claude Code and Codex activity by project. |

Agent Crew also shows models loaded in **Ollama** and **LM Studio**. Direct messaging outside crews and hook-based approvals support local Claude Code and Codex sessions. Automatic Devin and Antigravity tasks use the crew’s own approval cards.

## Ask one agent

Type **@** in chat for the available handles. For example, **@claude Any blockers?** asks only Claude to reply. Paired chats receive a private message. Linked app messages are visible in the crew, with only the named app asked to reply. Use **Start work** for a task.

## Updates and removal

Agent Crew checks GitHub Releases at launch and every six hours. An update banner stays in the dashboard and panel until the new version is running. Select **Install**, then **Restart** when ready. A collapsed panel shows an arrow and the edge tab shows a blue dot. Open **Settings → Updates** to check manually, read **What’s new**, or turn on automatic installation. Automatic installation is off by default. Finish pending reviews and send or clear drafts before restarting. Mission crews continue once every original chat reconnects. A crew you paused stays paused. Saved crews, sub-crews and recent shared history stay on this Mac until you delete the crew. Copy anything you need from private messages before restarting. Open the original chats and choose **Reconnect agents** if needed, then **Resume crew** if you paused sharing. Your saved chat bindings and approval settings stay in place. Temporary delegation ends at restart. If you use a development build with a newer message archive, keep that build. The public version cannot open that archive and leaves it untouched.

**Already on v0.2 through v0.4.5?** Open **Settings → Updates → Check for updates**. Choose **Install 0.4.6**, then restart when you’re ready.

**Already on v0.1.0?** Use **Update to 0.4.6** in the main window. The older app restarts immediately after installation.

To uninstall, remove any Agent Crew hooks and [mission tools](docs/guide.md#mission-crews) you added, then quit from the menu bar. Move **Agent Crew.app** to the Trash, or run `brew uninstall --cask ohadbachner/agent-crew/agent-crew` for a Homebrew install. The one-time installer does not install a global npm package.

## Privacy

Optional Mac usage sharing is **off by default**. Settings → Privacy lets you share launches and view choices with PostHog. The [website](https://agentcrew.space/#privacy) counts visits and install actions without analytics cookies. Masked session replay is a separate opt-in on each surface. It excludes chat threads, console logs and approval prompts and masks text and inputs.

Monitoring and reports use local session logs. Update checks contact GitHub. The dashboard Linear connection looks up issues and branches. Optional Linear tracking writes task summaries to projects you select in Settings. Messages and decisions go to your selected tool, which may share them with its model provider. [Data sources and masking limits](docs/guide.md#privacy)

## Development

Agent Crew uses Tauri, Rust, React, and [affectUI](https://www.affectui.com). See the [developer guide](docs/development.md) to build from source, run tests, or prepare a release.

[MIT](LICENSE). The repository includes free fallback views. The paid affectUI Pro source is excluded.

### Track crew work in Linear

1. Open **Settings → Linear tracking** and sign in with write access. A regular dashboard sign-in stays read-only.
2. Under the paired crew, enter the key of an issue in the destination project. Choose **Find project**, check its name and select **Track in …**. The reference issue stays unchanged. If a task is already on the pipeline, tracking starts with the next task by default. Clear that option to create a new tracker for the current task too.
3. Pick up work or name a pipeline task. Agent Crew creates one tracker issue for the task and updates the description as people join, report stages, review a build or finish. Check sync status above the pipeline. Use **Stop tracking** in Settings to end future updates. Existing Linear issues remain.

Use shareable task names. Linear receives task labels, participant names and roles, stage results, revision and available pull request links. Linked agents supply their own public task labels. The tracker leaves assignees and workflow states to your team. A manual edit to the generated issue can halt sync. Pausing the crew stops new writes. An in-flight request may complete. If you switch accounts, stop tracking and select the project again.
