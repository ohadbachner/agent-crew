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
| **Side panel** | A compact Board that follows the main filter and time window. Switch to Graph or List in the panel. Toggle it with **⌥⌘J** or the menu bar icon |

## Reading agent status

**Needs you** means the local logs show an outstanding question or permission request. Some live prompts never reach the logs. Open **View details** in Timeline to check the reason and respond in the original tool.

**Open** keeps Claude Code sessions visible between turns within the selected time window. A completed turn stays **Done** and its old edits stay out of live conflict alerts. Agent Crew checks the process ID and start time before using Claude’s local status in `~/.claude/sessions`.

**Working** becomes **Idle** after 90 seconds without recorded activity unless Claude Code still reports active work. A pending request stays open until answered, withdrawn or the turn ends. **Done** includes cancelled turns, with the reason shown in details. **Failed** has its own filter and clears when work resumes.

The dashboard, side panel and menu bar count each session and subagent once in the selected time window. In the menu bar, ▶ means working, ! means needs you and × means failed.

## Same code

The map groups shared files by independent session pair, including edits by nested agents across Git worktrees. Select a file’s editor to see the actual agent. Siblings in one session never trigger an alert against each other. When either session finishes, its file overlaps move to **Earlier file overlaps**. A busy subagent keeps its session open. Shared branch warnings remain separate.

## Install

Download the latest `.dmg` from [Releases](https://github.com/ohadbachner/agent-crew/releases/latest): `aarch64` is for Apple silicon, `x64` for Intel.

Official downloads include the affectUI Pro views. No affectUI account or key is needed to use the app.

The app is not notarized by Apple yet. The first time, right-click **Agent Crew** in Applications and choose **Open**.

### Updates

Agent Crew checks this repo's Releases when it starts and every 6 hours. When there is a newer version, an **Update** button appears in the top bar. It installs the signed update and restarts.

## Privacy

Agent Crew reads these sources locally without changing your sessions.

- `~/.claude/projects` (Claude Code), `~/.codex/sessions` (Codex) and Cursor's local database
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

## Releasing (maintainers)

```bash
# bump the version in package.json, src-tauri/tauri.conf.json and src-tauri/Cargo.toml, then:
git tag v0.2.0 && git push origin v0.2.0
```

The **Release** workflow builds both Mac targets, signs the update, and publishes the release with `latest.json`. Installed apps pick it up. The workflow needs these repo secrets:
- `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, the updater signing key (`npx tauri signer generate`);
- `AFFECTUI_TOKEN`, an affectUI Pro access key.

## License

[MIT](LICENSE). The affectUI free components in `src/affect/` are MIT-licensed by affectUI. The affectUI Pro components are not part of this repo; `src/fallback/` holds free MIT stand-ins for them. Brand logos come from [simple-icons](https://simpleicons.org) (CC0). Agent app icons are read from the apps installed on your Mac at runtime.
