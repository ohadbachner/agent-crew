# [Agent Crew](https://agentcrew.space/)

See what **Claude Code, Codex, and Cursor** are working on from one Mac dashboard. Press **⌥⌘J** to open the side panel, review a command, send a message, or spot two sessions editing the same file.

**Designed to stay light on your Mac.** The Rust monitor remembers where it left off in Claude Code and Codex logs and reads new entries as they arrive. Tauri displays the dashboard using macOS’s built-in WebKit.

[agentcrew.space](https://agentcrew.space/) · [Product tour](https://agentcrew.space/#tour) · [Install options](https://agentcrew.space/#install) · [FAQ](https://agentcrew.space/#faq)

[Download for Apple silicon](https://github.com/ohadbachner/agent-crew/releases/download/v0.3.0/Agent.Crew_0.3.0_aarch64.dmg) · [Download for Intel](https://github.com/ohadbachner/agent-crew/releases/download/v0.3.0/Agent.Crew_0.3.0_x64.dmg) · [Homebrew](#homebrew) · [npm or pnpm](#npm-or-pnpm) · [User guide](docs/guide.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/board-dark.png">
  <img src="docs/board-light.png" width="1120" alt="Agent Crew Board showing Claude Code, Codex, and Cursor working across four sample projects. Codex is waiting for a migration review.">
</picture>

## Install on macOS

Choose **one** method. Each installs [Agent Crew v0.3.0](https://github.com/ohadbachner/agent-crew/releases/tag/v0.3.0) with the Pro views included. You don't need an affectUI account, API key, or Rust toolchain to install it.

> [!IMPORTANT]
> **First launch on macOS** — Apple has not notarized this release. If macOS says **“Agent Crew” Not Opened** because Apple could not verify it, choose **Done**. Only if you trust the source and have verified your copy, use **System Settings → Privacy & Security → Open Anyway**. Stop if macOS reports malware or a damaged app. [Read Apple’s guidance](https://support.apple.com/en-us/102445).

### Download the app

1. Open **Apple menu → About This Mac**. Choose [Apple silicon](https://github.com/ohadbachner/agent-crew/releases/download/v0.3.0/Agent.Crew_0.3.0_aarch64.dmg) for an Apple M-series chip or [Intel](https://github.com/ohadbachner/agent-crew/releases/download/v0.3.0/Agent.Crew_0.3.0_x64.dmg) for an Intel processor.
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
npx --yes https://github.com/ohadbachner/agent-crew/releases/download/v0.3.0/agent-crew-mac-0.3.0.tgz
```

**pnpm**

```sh
pnpm dlx https://github.com/ohadbachner/agent-crew/releases/download/v0.3.0/agent-crew-mac-0.3.0.tgz
```

<details>
<summary>npm exec, Yarn 4, and Bun</summary>

**npm exec**

```sh
npm exec --yes --package=https://github.com/ohadbachner/agent-crew/releases/download/v0.3.0/agent-crew-mac-0.3.0.tgz -- agent-crew-install
```

**Yarn 4**

```sh
yarn dlx -p agent-crew-mac@https://github.com/ohadbachner/agent-crew/releases/download/v0.3.0/agent-crew-mac-0.3.0.tgz agent-crew-install
```

**Bun**

```sh
bunx agent-crew-mac@https://github.com/ohadbachner/agent-crew/releases/download/v0.3.0/agent-crew-mac-0.3.0.tgz
```

</details>

These commands run the [one-time installer](installer/) from GitHub Releases. The `agent-crew` package on the npm registry is unrelated. Append `--user` to install in `~/Applications` without administrator access. An existing app in the destination is left untouched.

## First run

1. Open **Agent Crew** and start a session in your coding tool. The dashboard reads local activity automatically. If it looks empty, select **All** and widen the time window.
2. Drag the green tab up or down the right edge to position it. Click it, press **⌥⌘J**, or click the menu bar icon. Choose **Board**, **Graph**, or **List** to see your missions.
3. Open **Settings** beside **Daily report** to change session names, appearance, break reminders, and rapid-approval reminders. Connect **Linear** from the dashboard to show matching issues.

| I want to… | Where to go |
| --- | --- |
| See a lead agent and its subagents | **Crew** shows handoffs. **Fleet** compares sessions. **Timeline** shows recent work. |
| Check for conflicting edits | **Same code** lists shared files and branches, including work across Git worktrees. |
| Pair Claude Code and Codex | Open **Rooms → New room**, set the goal and manager, then paste each invitation into its chat in the same project. Switch rooms to see who joined and what needs attention. [Set up a mission room](docs/guide.md#mission-rooms) |
| Start work from the room | Choose **Start work**, select one or both open chats and confirm the task. Check **Now** for activity and the room for progress. [Start work guide](docs/guide.md#start-work-from-the-room) |
| Message Claude Code or Codex | Click the message icon beside a mission or use **Find session**. **Resume & send** restarts a closed session and can use model quota. [Messaging guide](docs/guide.md#message-a-session-from-the-side-panel) |
| Approve once or reject a command | Open **Settings → Set up approvals**. Only verified live requests have decision buttons. [Connect the optional hooks](docs/guide.md#optional-approvals-on-macos) |
| Review today or yesterday | **Daily report** groups saved Claude Code and Codex activity by project. |

Agent Crew also shows models loaded in **Ollama** and **LM Studio**. Messaging and approvals are available for supported local Claude Code and Codex sessions only.

## Updates and removal

Agent Crew checks GitHub Releases at launch and every six hours. A blue dot on the edge tab signals an update. Open **Settings → Updates** to check manually, read **What’s new**, or turn on automatic installation. Automatic installation is off by default. Finish pending reviews and send or clear drafts before restarting. Mission rooms come back paused.

**Already on v0.2.0?** Open **Settings → Updates → Check for updates**. Choose **Install 0.3.0**, then restart when you’re ready.

**Already on v0.1.0?** Use **Update to 0.3.0** in the main window. The older app restarts immediately after installation.

To uninstall, remove any Agent Crew hooks and [mission tools](docs/guide.md#mission-rooms) you added, then quit from the menu bar. Move **Agent Crew.app** to the Trash, or run `brew uninstall --cask ohadbachner/agent-crew/agent-crew` for a Homebrew install. The one-time installer does not install a global npm package.

## Privacy

Optional Mac usage sharing is **off by default**. Settings → Privacy lets you share launches and view choices with PostHog. The [website](https://agentcrew.space/#privacy) counts visits and install actions without analytics cookies. Neither sends your session content to PostHog.

Monitoring and reports use local session logs. Update checks contact GitHub. If you connect Linear, the app looks up issues and branches. Messages and decisions go to your selected tool, which may share them with its model provider. [Data sources and masking limits](docs/guide.md#privacy)

## Development

Agent Crew uses Tauri, Rust, React, and [affectUI](https://www.affectui.com). See the [developer guide](docs/development.md) to build from source, run tests, or prepare a release.

[MIT](LICENSE). The repository includes free fallback views. The paid affectUI Pro source is excluded.
