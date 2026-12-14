# Agent Crew

See every AI coding agent on your Mac, live, in one window and a side panel that stays on top.

Agent Crew reads the local logs of **Claude Code**, **Codex (ChatGPT)** and **Cursor**, finds local models in **Ollama** and **LM Studio**, and shows:
- who is working, who needs you and who is done;
- what each agent is doing, its context window, cost, tools, branch and PR;
- the **Linear** issue each agent works on;
- where **two agents touch the same code**: the same files or the same branch.

It is a native Mac app built with Tauri (Rust) and React, using [affectUI](https://www.affectui.com) components.

## Views

| View | What it shows |
|------|---------------|
| **Board** | Your AI tools → the code areas they work in → pull requests, Linear issues and code changes |
| **Crew** | One session as a lead, its sub-agents below, with handoffs running along the connectors |
| **Fleet** | Every session side by side, with cost, time and its sub-agent tree |
| **Timeline** | A lane per agent for the last 2 hours, with handoffs to sub-agents |
| **Same code** | Agents that edited the same files or work on the same branch, ranked by how urgent it is |
| **Side panel** | Click the green tab on the right edge, press **⌥⌘J** or click the menu bar icon. Board follows the main filter. Board and Graph include all missions in the time window below the diagram. List jumps straight to the missions. |

## Personal settings and daily reports

Open the sliders next to **Daily report** on the dashboard or side panel. Choose light, dark or Mac appearance, put the task or project first, keep original titles, or show Git branches in the panel. **Rename** in session details or the message composer gives a session a name on this Mac. Search works with both names. Restoring preferences keeps custom names. Use **Use automatic name** to remove one.

- **Break reminders** start after 60 minutes by default. Recent prompts, sent messages and review decisions count as check-ins. A 15-minute gap resets the timer. Snooze for ten minutes, mute for today, change the interval or turn it off.
- **Flag quick approvals** suggests a pause after three successful approvals within a minute when each took less than three seconds from opening the command. This optional reminder never changes or blocks a decision.
- **Daily report** shows **Today** or **Yesterday** in local calendar time, independent of the Board filter. It groups saved Claude Code and Codex sessions by project and shows request and tool counts, the latest update and up to three earlier updates per session. Excerpts reflect what the agents recorded. Deleted, incomplete or oversized records can leave gaps. Use **Refresh** for new activity.

Names, preferences and reminder timestamps stay on this Mac. Reports read local logs on demand without sending them to a model or storing a separate copy. These reminders appear inside Agent Crew.

## Reading agent status

**Needs you** means the local logs show an outstanding question or permission request. Some live prompts never reach the logs. Open **View details** in Timeline to check the reason and respond in the original tool.

**Open** keeps Claude Code sessions visible between turns within the selected time window. A completed turn stays **Done** and its old edits stay out of live conflict alerts. Agent Crew checks the process ID and start time before using Claude’s local status in `~/.claude/sessions`.

**Working** becomes **Idle** after 90 seconds without recorded activity unless Claude Code still reports active work. A pending request stays open until answered, withdrawn or the turn ends. **Done** includes cancelled turns, with the reason shown in details. **Failed** has its own filter and clears when work resumes.

The dashboard, side panel and menu bar count each session and subagent once in the selected time window. In the menu bar, ▶ means working, ! means needs you and × means failed.

### Message a session from the side panel

Click the speech bubble beside a mission, or use **Find session** to search saved conversations by title, tool, folder or ID across all dates. Check the folder and session suffix before sending. Drafts stay in memory per session while Agent Crew runs. There is no reply deadline.

- **Send** submits text to an open [Claude Code inbox](https://code.claude.com/docs/en/cross-session-messaging#the-sessions-inbox-socket). Claude can hold incoming messages for review.
- **Queue message** adds text to the specific open [Codex thread’s queue](https://learn.chatgpt.com/docs/cli/reference#codex-queue). Codex may wait until the current turn finishes or you reopen the thread.
- **Resume & send** starts a turn in the saved session’s original folder using the local CLI. This can use model quota. If the session closes while you type, the panel keeps your draft and requires a separate click to resume.

The panel supports locally saved, independent Claude Code and Codex sessions with a verifiable ID and folder. Use the original tool for missing folders, untrusted Claude workspaces, unavailable inboxes, or unsupported CLI versions. Check there for the result before retrying an unconfirmed message. A message cannot approve a command.

If upgrading from a build with timed replies, remove only Agent Crew’s `Stop` entries. Messaging works without them. Keep the `PermissionRequest` entries for approvals.

### Optional approvals on macOS

Open the side panel and click the speech bubble with a check mark. **Set up approvals** generates a configuration for your installed copy of Agent Crew. Only live permission requests can be approved or rejected.

1. Run a single installed copy. Agent Crew recognizes native Claude Code and Codex executables under `~/.local/bin`, `/opt/homebrew/bin` or `/usr/local/bin`, including symlinks. It also recognizes the vendor-signed binaries bundled with desktop apps. The provider must launch the hook directly. Development servers and wrappers that change its parent process are unsupported.
2. **Copy configuration** and merge its hooks into [Claude Code settings](https://code.claude.com/docs/en/hooks#permissionrequest) (`~/.claude/settings.json`) or [Codex hooks](https://learn.chatgpt.com/docs/hooks#permissionrequest) (`~/.codex/hooks.json`). Keep existing settings. Review the absolute app path and preserve the leading `exec`. Start a new session and review the hook in `/hooks` before trusting it. Agent Crew never edits those files or grants trust for you.
3. For a live **Review command** request, check the session, folder and entire command. **Approve once** grants that command once. **Reject** can include feedback. **Use original tool** hands control back to the CLI. A sent response means the helper wrote it to the provider's pipe. Check the session for execution results.

Remove the Agent Crew hook entries and restart your CLI to disconnect. The menu bar's **Show / hide edge button** hides the tab.

The app checks the local user, helper executable and immediate parent over a private Mac socket. Outside the trusted CLI installation paths, it checks the running parent's Apple Developer ID signature, provider team and executable identifier. Requests stay in memory and are tied to one connection.

The command hook handles explicit, single-line Bash permission requests with printable ASCII and no recognized credentials or extra permission fields. Both tools support default mode. Claude Code can also ask in Auto mode. Actions the provider handles automatically produce no approval prompt. The 45-second countdown applies only to a pending approval. For unsupported requests, expiry, an unavailable app or cancellation, the CLI retains its usual behavior. Multiple hooks or tool policies can affect the final outcome.

## Same code

The map groups shared files by independent session pair, including edits by nested agents across Git worktrees. Select a file’s editor to see the actual agent. Siblings in one session never trigger an alert against each other. When either session finishes, its file overlaps move to **Earlier file overlaps**. A busy subagent keeps its session open. Shared branch warnings remain separate.

## Install

Download the latest `.dmg` from [Releases](https://github.com/ohadbachner/agent-crew/releases/latest): `aarch64` is for Apple silicon, `x64` for Intel.

Official downloads include the affectUI Pro views. No affectUI account or key is needed to use the app.

The app is not notarized by Apple yet. The first time, right-click **Agent Crew** in Applications and choose **Open**.

### Updates

Agent Crew checks GitHub Releases at launch and every six hours. A blue dot on the right edge and an update button in the dashboard and side panel announce new versions. Open **Settings → Updates** to check manually or see **What’s new**.

Choose **Install** and then **Restart now** when you’re ready. Finish any pending reviews and send or clear message drafts first. **Install updates automatically** is off by default. Turn it on to install signed updates in the background. The new version takes effect the next time you open the app. Agent Crew never restarts automatically.

Upgrading from v0.1.0? Use the Update button at the top of the main window. That version restarts immediately after installing.

## Privacy

Agent Crew reads these sources locally. Monitoring alone never changes sessions. If you send a message or respond to an approval, the selected tool receives your input and may share it with its model provider.

- `~/.claude/projects` (Claude Code), `~/.codex/sessions` and `~/.codex/session_index.jsonl` (Codex) and Cursor's local database
- `ps` to see which agents are running
- `127.0.0.1:11434` and `:1234` for Ollama and LM Studio

Agent Crew checks GitHub Releases for updates. If you connect Linear, the app looks up issue IDs and can match a branch against your assigned issues. You sign in through your browser. The app stores the login in `~/Library/Application Support/com.sizo.agentcrew/` (file mode 600).

Before displaying session data or printing a `--dump` snapshot, Agent Crew masks recognized credentials, including common API key prefixes, bearer tokens and password assignments. The [masking rules](src/redaction.json) also apply to Linear issue text and development snapshots. Links containing recognized credentials are disabled. Masking can miss unfamiliar formats and can hide ordinary text such as long Git hashes. **Review snapshots before sharing them.** They can still contain prompts, file paths, project names and other private information.

## Build from source

You need Rust and Node 20+. No paid key is needed.

```bash
npm install
npm run setup          # installs the views
npm run tauri dev      # run
npm run tauri build    # build the .app
```

Five views (Crew, Board, Fleet, Timeline, Same code) use [affectUI Pro](https://www.affectui.com/pricing) components in the official releases. Those are paid and not in this repo. Without a key, `npm run setup` puts free MIT versions from `src/fallback/` in their place. They show the same data, only simpler. With a key, `AFFECTUI_TOKEN=aui_… npm run setup` downloads the Pro ones. `npm run setup -- --fallback` switches back to the free ones.

Debug what the app sees: `src-tauri/target/debug/agent-crew --dump 24`.

To preview the UI with synthetic data, put a snapshot in `dev/mock-crew.json` and open `http://localhost:1420/?mock` or `http://localhost:1420/?mock&mini` with `npm run dev` running. Only the development server serves the masked snapshot. Production builds exclude the `dev/` directory.

Run `npm test` for the snapshot and build checks and `cargo test --manifest-path src-tauri/Cargo.toml` for the native checks.

With both command-line tools installed, `npm run test:providers` tests their hook contracts using temporary profiles and a loopback model. It checks a harmless file creation and rejection feedback in each CLI. The tests use a fixture hook. Test the packaged panel separately with disposable sessions. Send during a turn, after at least 45 idle seconds, and after closing each tool. Verify that the same session ID receives the text once in each case.

## Releasing (maintainers)

```bash
# Set the version in package.json, src-tauri/tauri.conf.json and src-tauri/Cargo.toml.
# Update both lockfiles and the What’s new copy. Run the tests before tagging.
git tag v0.2.0 && git push origin v0.2.0
```

The **Release** workflow builds both Mac targets and signs each updater archive. It creates a draft so the existing feed stays available during packaging. Verify both DMGs, the signatures and both Mac entries in `latest.json`, test an upgrade, then publish the draft as the latest release. The workflow needs these repo secrets:
- `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, the updater signing key (`npx tauri signer generate`);
- `AFFECTUI_TOKEN`, an affectUI Pro access key.

## License

[MIT](LICENSE). The affectUI free components in `src/affect/` are MIT-licensed by affectUI. The affectUI Pro components are not part of this repo; `src/fallback/` holds free MIT stand-ins for them. Brand logos come from [simple-icons](https://simpleicons.org) (CC0). Agent app icons are read from the apps installed on your Mac at runtime.
