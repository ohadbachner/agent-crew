# Agent Crew for macOS

This is the one-time installer for the [Agent Crew desktop app](https://agentcrew.space/), where your coding agents work together and you see what each one is doing. Choose a command from the [installation guide](https://agentcrew.space/#install) and run it with Node 20 or newer on a Mac.

The installer selects Apple silicon or Intel, checks the release archive’s SHA-256 digest, verifies the app bundle and installs it in `/Applications`. Pass `--user` for `~/Applications` or `--app-dir <folder>` for a custom location. It leaves existing copies alone. Updating or removing this helper does not update or remove the Mac app.

The app is ad hoc signed and has not been notarized by Apple. Open it from Finder. Use **Settings → Updates** for future versions.
