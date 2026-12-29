# Developing Agent Crew

For a prebuilt copy, follow the [macOS install guide](../README.md#install-on-macos).

## Build from source

Use a Mac with Xcode Command Line Tools, stable Rust, and Node.js 22.12 or later. The root project uses npm and its committed lockfile.

```sh
git clone https://github.com/ohadbachner/agent-crew.git
cd agent-crew
npm ci
npm run setup
npm run tauri dev
```

To build a local app without generating release signatures, run the following from the project root.

```sh
npm run tauri build -- --bundles app --config '{"bundle":{"createUpdaterArtifacts":false,"macOS":{"signingIdentity":"-"}}}'
```

The app is in `src-tauri/target/release/bundle/macos/` unless you set `CARGO_TARGET_DIR`.

Board, Crew, Fleet, Timeline, and Same code use [affectUI Pro](https://www.affectui.com/pricing) components in official builds. Without a key, setup copies the MIT versions from `src/fallback/`. A maintainer with `AFFECTUI_TOKEN` set can run `npm run setup -- --require-pro` to download the Pro components. Keep those files and the token out of Git. Switch back with `npm run setup -- --fallback`.

## Recover a chat opened before automatic refresh

Current Codex and Claude Code helpers check the installed binary before the next request. An older helper may still be running from a previous bundle. Prefer reloading that connector in the client when available.

For a local recovery build only, `AGENT_CREW_RECOVERY_PINS` can identify individual pre-refresh processes at compile time. Leave it unset for ordinary builds and releases. Never distribute a recovery build or include process or session details in the repository. The app ignores runtime changes to this variable.

Each entry binds the exact helper PID, signed parent PID, process start seconds and microseconds, the macOS code directory hash of the verified previous executable, and the digest of the saved seat. Check the executable against a trusted pre-update backup. The same app identifier alone is insufficient. The seat digest covers the room ID, provider, session ID and project directory in order, separated by NUL bytes. A recovery build rejects a changed identity, an unpaired session and a displaced helper. It cannot recover a deleted room, grant new membership or resume sharing.

Before replacing a recovery build, check whether either original helper is still open. If so, a subsequent local build needs the same verified bindings for those surviving helpers. Once the clients start current helpers, use ordinary builds. Validate the migration with the original chats and the saved history. A new CLI session only tests its own connection.

## Test and debug

```sh
npm test
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

With both native Mac CLIs installed, `npm run test:providers` builds the debug binary and tests approval, rejection and both mission-room directions in temporary profiles against a local model fixture. The tests exercise direct and wrapped Codex calls, a flat Claude transcript with a blank registry folder and a project change, and both inbox and queue receipts through a question, reply and review request. The Rust tests cover assignment permissions, read-only Architect access, invite replacement, cancellation and file handoffs. The headless test host is available only in debug builds. For the installed app, verify **Rooms** on both the dashboard and side panel. Start the executable with `--rooms` to open the conversation and report the most recent visible entry number on standard error. It never prints message text or invitation codes. Check that a file handoff requires the current overlap and that pause disables sending.

Also test the packaged panel with disposable sessions. Check sending during a turn, after at least 45 seconds of inactivity, and after closing each tool. Verify that the intended session receives the message once.

For a masked diagnostic snapshot, run `src-tauri/target/debug/agent-crew --dump 24`. [Review the privacy notes](guide.md#privacy) before sharing the output. To preview the UI with synthetic data, put a snapshot in `dev/mock-crew.json`, run `npm run dev`, and open `http://localhost:1420/?mock` or `http://localhost:1420/?mock&mini`. Only the development server serves the masked snapshot. Production builds exclude `dev/`.

## Product website

The [live website](https://agentcrew.space/) runs on GitHub Pages. The [publishing workflow](../.github/workflows/website.yml) checks and publishes the site from `main`. To retry, run **Publish website** on `main`. To roll back a broken update, revert the website change on `main` and confirm the next deployment succeeds.

Preview the [static site](../website/) with `python3 -m http.server 4173 --bind 127.0.0.1 --directory website` and open [localhost](http://127.0.0.1:4173/). The Pages workflow runs `npm run build:website` and publishes only `website-dist/`.

### Optional analytics

Set the public PostHog project token and ingestion origin in the GitHub Actions repository variables `VITE_POSTHOG_KEY` and `VITE_POSTHOG_HOST`. For local builds use `.env.local` as shown in [.env.example](../.env.example). Never use a personal API key. Missing settings leave both builds functional with analytics disabled. The website only measures visits on the production domain. Set the project to stateless cookieless counting, discard IP addresses and enable replay in the project only for clients with explicit opt-in.

The website measures pageviews, referrer domains, tour and installer selections, download clicks and successful clipboard copies. A click does not confirm installation. The Mac app uses a separate opt-in and sends only the fixed events in [usage.ts](../src/usage.ts) directly to PostHog. Masked replay is a separate opt-in. Load the bundled recorder only after consent, never on approval windows. Test with synthetic data, checking outgoing snapshots and opt-out. Run `npm test` before deploying changes.

Use fictional sessions for all screenshots. The tour uses 1120 × 580 views at 2× resolution. Keep the font licenses beside the self-hosted Space Grotesk and DM Sans files. When the installer changes, update the links and commands in [website/index.html](../website/index.html) and the README together. Run `npm test` and check the Mac downloads, copy buttons and gallery on desktop and mobile.

## Prepare a release

1. Update the version in `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, and both lockfiles. Refresh **What’s new**. Run the tests and verify the merged commit on main.
2. Tag that commit with a matching `v` prefix. The [Release workflow](../.github/workflows/release.yml) builds both Mac targets and prepares a draft on GitHub. It needs the repository secrets `AFFECTUI_TOKEN`, `TAURI_SIGNING_PRIVATE_KEY`, and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Preserve the updater key that existing installations trust.
3. Verify each full app bundle with `codesign --verify --deep --strict`. Check both disk images, the updater archives and signatures, and all Mac entries in `latest.json`. The updater signature, Apple code signing, and notarization are separate checks. Test an upgrade from the previous version before publishing.

The workflow uses Tauri for the app and signed updater archive, then builds the drag-to-install disk image from the verified app bundle. To preview the release layout on macOS, create a temporary Python virtual environment, install `scripts/requirements-dmg.txt` there and run `python scripts/package-dmg.py "/path/to/Agent Crew.app" preview.dmg`. The script mounts the image read-only and checks the signature, Finder layout and Applications shortcut before detaching it.

## Distribute the installer

The [installer](../installer/) is a standalone Node package with no dependencies or lifecycle scripts. It installs the prebuilt app. Its version and checksums refer to a specific release. Keep those pins on the last verified release until the next artifacts are available.

1. Compute SHA-256 checksums of both verified app archives and both disk images. Pin the archive hashes in `installer/install.cjs` and the disk image hashes in `Casks/agent-crew.rb`. Update the installer and cask versions together.
2. Pack only the installer directory. Inspect the four files in the tarball. Run `npm test` and verify each installer in a temporary directory using `--app-dir`. Test the cask in an isolated tap and use Homebrew’s `--appdir` option.
3. Upload the tested tarball to the matching GitHub release. Keep the existing updater assets intact. These commands assume the release already exists and the installer has been tested.

```sh
version=$(node -p "require('./installer/package.json').version")
npm pack ./installer --ignore-scripts
gh release upload "v$version" "agent-crew-mac-$version.tgz"
```

4. Test the public commands, update the [README](../README.md), and confirm that the release links and hashes match. Use a new version for changed packages so cached URLs stay valid.

The application’s root package stays private. The repository ships no paid source code in the installer. The free affectUI components are MIT licensed. Brand logos come from [simple-icons](https://simpleicons.org). Agent app icons are read from the Mac at runtime.
