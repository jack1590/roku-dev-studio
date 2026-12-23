# Changelog

All notable changes to Roku Dev Studio are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.0.0/); versions match the
tags in [Releases](https://github.com/jack1590/roku-dev-studio/releases). This is a fork of
[paramount-engineering/roku-dev-studio](https://github.com/paramount-engineering/roku-dev-studio);
entries up to 1.3.0 are upstream's, and their links point there.

## [Unreleased]

## [1.11.0]

### Added
- **Claude Opus 5.6 and Claude Sonnet 5.6** in the review model pickers for the Claude Code engine.

### Changed
- **Use recommended** picks Sonnet 5.6 for the correctness and Roku reviewers, and Opus 5.6 for the judge and the fix writer. Models already saved in a project do not change. With the Cursor engine, 5.5 stays the pick until Cursor lists 5.6. Opus 5.6 needs 30-day data retention: an account under zero data retention must pick Opus 5.5 by hand.

### Fixed
- **Estimated review prices use current Claude list prices per version.** Every Opus was priced at $15 / $75 per 1M tokens, so Opus estimates came out at least three times too high. Sonnet 5.x and Haiku 5.5 were also too high.

## [1.10.0]

### Added
- **A test-strength and isolation lens.** It runs instead of security when a change touches only tests, and as a fourth lens when it touches some. For each added or changed test case it asks whether deleting or inverting the branch it covers makes the test fail, and it checks pinned bugs without the repo's quarantine tag, state that leaks between cases, unbounded waits, and overlapping suites. On a benchmark of 15 earlier PR commits holding 60 defects another reviewer found and we had missed, a full review now catches 34 of them, against 25 with 1.9.0. Most of the gain is in test files and scripts.
- **Nested rule files.** A review reads the nearest `AGENTS.md` or `CLAUDE.md` above each changed file, such as `tests/AGENTS.md`, and the docs it links to. A rule file is no longer cut at 6,000 characters, so rules near the end of a long root `AGENTS.md` (like "never log tokens") reach the review. Cuts fall on a heading.
- **Commit messages are read.** Reviewers check the claims in the PR description and the commits against the diff, and a claim the code contradicts is a finding.
- **Function length is counted, not estimated.** Long BrightScript functions the change adds or edits are listed for the reviewers, who flag them only when the repo sets a length rule.
- **Every review is kept by commit.** A PR review is also saved per head, and a local review's history is named by head. `review_list` shows `shas`, and `review_get` takes `headSha` to read an earlier one. Local reviews keep the last 30 results per branch.
- **`lastFullSha`** on `review_get`: the head of the newest full review. Code committed after it was only reviewed incrementally.

### Changed
- **Reviewers sweep for contract changes and repeats.** When a change alters what a function returns or which flag a reader checks, they check every caller. When they find a pattern, they look for it elsewhere in the diff. Script and CI changes get their own checklist: signal exits, path containment, prototype keys, local vs `origin/` refs, and shell interpolation.
- **The judge is stricter.** A code comment is intent, not proof. A test-strength finding is dismissed or ruled fixed only when the judge can name the mutation the test now catches. Leaking tests are defects even when today's order passes. "Only a developer runs it" lowers severity instead of dismissing. A device check is asked for only when reading the code cannot settle the question.
- **Incremental reviews say when they are partial.** New commits that touch only tests get a full review. When the new commits touch no PR file, the carried-over result is marked `incremental.partial`. Reviewers also see the open findings of the last review, and code written to satisfy one is reviewed as new code.
- More Roku pitfalls in the platform lens, such as `addFields` ignoring existing fields and per-event `callFunc` rendezvous.

## [1.9.0]

### Added
- **A local review can read a draft PR description.** `review_start` with `path` takes `title` and `description`, or `descriptionFile` (an absolute path to a markdown file). Before a PR exists, the judge was told the PR had no description, so a pre-PR review missed findings the PR review then caught. The draft is read as the PR description and searched for the JIRA key. An open PR's own description still wins. `review_get` says which one the review read in `descriptionSource` (`pr`, `draft` or `none`).
- **Earlier local results are kept.** The last 5 results of each branch are saved under `local/<project>/history/`, beside the latest one, which is unchanged.

### Fixed
- **A local review now knows the branch's test files.** It told the judge the branch had none, the same as a PR without tests.

## [1.8.0]

### Added
- **`review_start` takes `full: true`** to review the whole PR or branch again for that run only, not just the commits since the last review. The open findings are still re-checked, and the project's "Re-review only what changed" setting is left as it is.

### Fixed
- **A local branch review now re-checks what the PR's review left open.** Local reviews and PR reviews keep separate histories, and each round re-checks only its own open findings. So a local review of a branch with an open PR did not re-check findings still open in that PR's review history, including ones a local round had dismissed earlier. When the branch has an open PR on the same base, the local review now re-checks every finding that PR's review still has open (issue, needs-device or noted) and its own history does not. A finding the branch's review dismissed after the PR's review stays dismissed.

## [1.7.2]

### Fixed
- **Local branch reviews now judge the same diff as the PR.** A review started over MCP with `path` read the base from your own refs, so a stale `origin/develop`, or a default of `main` on a repo that integrates into `develop`, reviewed the wrong diff and reported problems in code the branch never touched. The base is now fetched fresh from GitHub into the review's own copy, and your repo is still not changed. If it can't be fetched, the local ref is used and `review_get` says so in `baseNotes`.
- **`base` defaults to the open PR's base**, then to `origin/HEAD`. A base that differs from the PR's gets a `baseNotes` line. `origin-https/develop` now means `develop` on that remote when it is this repo, and `origin/develop` no longer picks up a local branch with that name. A ref on a remote of another repo is used as it is, with a `baseNotes` line.
- **Changing the base starts clean.** Findings from a review of another base are no longer re-checked into the new one. The same goes for a review that had to use a stale copy of its base. Local reviews saved before this version start clean once, since they may have read a stale base.

### Changed
- **A local review of a branch with an open PR reads what a PR review reads:** the description, the discussion, and CI when the commit is pushed. Settled threads stay settled, and the ticket can come from the PR. The device step stays PR-only.
- **`review_get` returns the overall comment (`reviewBody`) and the `ci` checks**, and for a local review `baseNotes` and `pullRequest`.

## [1.7.1]

### Fixed
- **A judge that cannot run now fails the review.** When the judge hits an error a retry cannot fix (a model the installed `claude` CLI does not support, a plan limit, auth), the review shows **Review failed** with the error, for example "Claude Code 2.1.267 does not support this model; version 2.1.280 or newer is required" (run `claude update`). Before, the review finished with every finding demoted to unverified *noted*, which on a quiet PR read as an incomplete but otherwise clean review. A judge failure a retry might fix (a bad reply, a stalled run) still finishes with unverified findings, as before.

## [1.7.0]

### Added
- **Claude Code engine for reviews.** Settings → Projects → AI review has an engine switch: **Cursor** (as before, with the project's Cursor API key) or **Claude Code**, which runs every agent (the three reviewers, the judge, the device-run ruling) through your local `claude` CLI and its Claude plan login. No API key.
  - The agents are locked down the same way: read-only tools (Read, Grep, Glob), no MCP servers, none of your user/project/local settings (so personal hooks and plugins never reach a review), no saved sessions.
  - The settings show whether Claude Code is installed and signed in, with **Check again**; the model pickers list Claude models (full ids: short aliases resolve to older models), and **Use recommended** picks Sonnet 5.5, Haiku 5.5 and Sonnet 5.5 as reviewers with Opus 5.5 as judge.
  - Reviews count against your Claude plan's usage limits (about 2M tokens per review). The cost line shows the list price as "Claude plan usage"; a plan limit or a model the installed CLI does not support fails the review with that message instead of retrying (`claude update` when the CLI is too old for a model).
  - Each review records its engine ("Engine: Claude Code" in What this review was checked against), so the two can be compared on the same PR. Local branch reviews use the project's engine too.

## [1.6.3]

Same app as 1.6.2, which, like 1.6.1, was never published: GitHub never assigned their macOS build a runner. The release build now asks for macOS 15 instead of the moving `macos-latest`.

## [1.6.2]

### Changed
- **Recommended correctness reviewer is now Claude Sonnet 5.5.** In 40 reviews, gpt-5.5 on the correctness lens raised nothing in 25 and 21 findings in total, against over 100 for each other lens. "Use recommended" and new projects pick Sonnet; existing projects keep their choice until changed in Settings → Projects → AI review.
- **Two more generic reviewer checks:**
  - **Late listener:** when a change attaches a listener, observer or subscription later than before (deferred, lazy, after a gate), reviewers check what state the observed object can already be in, so missed early events or transitions are caught.
  - **Default-path test:** when a change alters behaviour on the default path (flag off, or every session), a test must cover that path.

## [1.6.1]

### Changed
- **Reviewers check that a fix's test drives the real entry point.** A test added or changed for a fix has to call the public function, handler or event path a caller uses, not only a helper underneath it; otherwise it would still pass if the entry point regressed. Generic, for any repository.

## [1.6.0]

### Added
- **Code reviews from any AI agent (MCP).** Five new tools in the bundled MCP server let Claude Code, Cursor, openclaw or any MCP client run Dev Studio's review: `review_start`, `review_status`, `review_get`, `review_post`, `review_list`. Needs Dev Studio open.
- **Review a local branch before it is a PR.** `review_start` with `path` reviews the committed work on the checked-out branch against its base (origin/HEAD by default, or `base`, e.g. `develop`). Uncommitted edits are left out, no device step, never posted. Reviewing the branch again re-checks the earlier findings and reviews only the new commits.
- **Post approved comments from an agent.** `review_get` returns each finding's draft comment exactly as it would post; `review_post` posts only the finding ids you approve, and refuses if the PR was re-reviewed since you read it.
- **Posting key** (Settings → MCP Server). `review_post` needs it as `RDS_POST_KEY` in the client's MCP config, so only the clients you choose can post. Without a key, agents can review but not post.

## [1.5.2]

### Added
- **Review filter "Reviewing now"**, with a count: PRs whose review is queued or running.
- **Sort "Recently reviewed"**: newest finished review first; PRs being reviewed or never reviewed follow, by activity.
- **"reviewed 5m ago" on every reviewed row**, next to its chips, so you can see when each review ran without hovering.

## [1.5.1]

### Fixed
- **Device checks failed at the build in the installed app.** Opened from Finder or the Dock, the app has no shell PATH, so the PR test build stopped at "npm: command not found". Device builds now use the login shell's PATH (nvm, Homebrew), read once per app run, the same way the Packager does.

## [1.5.0]

### Added
- **See which reviews are posted, from the list.** Each reviewed PR shows "3 to post", "1 of 3 posted" or "3 comments posted", so you know where comments are still waiting without opening the review. Your own PRs show nothing (comments are never posted there). The chip updates when a posting run ends.
- **GitHub labels on every PR row.** Up to three labels, in their GitHub colour; click one to show only PRs with that label. Search also matches label names.
- **Review filter:** Not reviewed, Issues to fix, Needs a device check, Comments to post, Comments posted, New commits since review, Looks good, each with a count.
- **Label filter**, listing the labels in view with counts.
- **Sort:** Recently updated, Least recently updated, Most issues first, Not reviewed first, Largest or smallest change.
- Filter and sort choices are remembered; **Clear filters** resets them.

## [1.4.9]

### Fixed
- **Long PR descriptions were cut at 4,000 characters**, so sections near the end (often "settled in earlier review rounds" or "remaining items by part") never reached the reviewers or judge, and settled points kept coming back. The limit is now 16,000 characters; a longer description keeps its start and its end and drops the middle.
- **Re-reviews no longer carry findings unchecked.** After new commits, every still-open finding goes back to the judge. Before, a finding whose anchor file was untouched was carried as-is even when what it was about (another file, a doc) had changed.

## [1.4.8]

### Changed
- **Every reviewer runs three extra checks, whatever its lens** (generic, for any repository):
  - **Wiring:** for each new or changed entry point (event, message, command, route, handler, public function, config key), who emits or calls it and under which flags or gates, and whether the flag's own dependency rules guarantee what the new code relies on.
  - **Docs the repo keeps:** contract or API docs, registries, changelogs, READMEs and schema files that describe what the change adds are updated to match.
  - **Comments:** comments the change adds or touches name things that exist and still describe the code.

## [1.4.7]

### Changed
- **The judge checks every order before dismissing.** An "X can only happen after Y" argument now has to hold for the reverse sequence and for any other event, from any feature, that reaches the same state.
- **Side effects on shared resources get every trigger checked.** When a change adds a teardown, stop, cancel or reset of something other code also uses, the judge checks every path that can fire it.
- **Suggested fixes are checked for new side-effect paths.** A comment that proposes a fix (for example "emit a teardown here") must say so, or suggest a narrower fix, when it could fire in cases it was not meant for.
- **Re-reviews look past the touched files.** When new commits change what a handler or reducer does, reviewers and judge also open the other code that reacts to the same events or state.

## [1.4.6]

### Changed
- **Copy fix prompt leaves "Also noted" alone.** When a review has noted items, the fix prompt tells the agent they are observations or questions for later work: report whether each holds, but change no code for them.

## [1.4.5]

### Changed
- **A re-review keeps what the last review found.** On a full re-review (same commit, or incremental review off), the previous review's still-open findings go to the judge to re-check. A real finding the reviewers happen to miss this run is no longer lost; one the judge does not return is carried over and marked so.
- **The overall comment doesn't repeat the inline comments.**
- **Judge reasoning never cites the severity a reviewer suggested** (it showed up in Copy fix prompt as "'Major' overstates it").

## [1.4.4]

### Changed
- **"Needs a device check" only when a device run of this PR can settle it.** When the code that would trigger a finding is not wired up yet (a feature not registered, an event nothing emits, a later part of the work), the judge files it under "Also noted" with a question for the later part, instead of asking for a device check that cannot run.
- **The judge searches before calling something unsettled.** When a finding depends on who sends, emits or calls something, it looks for those senders or callers in the repo first.

## [1.4.3]

### Changed
- **Judge reads around the code it verifies.** A code comment that documents a deliberate choice counts as the author's reasoning: the judge weighs it, and a finding it keeps must answer it. When the same flaw applies to a sibling field or path, it goes in the same finding.
- **Judge reasoning stays about the code.** It no longer mentions reviewers, lenses or merged findings, which showed up in "Copy fix prompt".
- **Exports (Copy fix prompt / report):** say when CI was still running at review time; show a finding's PR-discussion state (resolved, already raised, reply drafted) and label reply drafts "Suggested reply in the thread"; the fix prompt only lists the device and CI steps when a finding needs them.

## [1.4.2]

### Fixed
- **Replies in PR threads were never posted.** Posting dropped any chosen comment whose post id is not a finding id, which is every reply ("<id>-reply-<n>"), so only the new comments went out. Replies are posted now.
- If GitHub refuses a reply in its thread (for example an outdated one), the reply is posted as a PR comment that mentions the author and links the thread, instead of failing.
- Posting stops with a clear message when a chosen comment is no longer on the review, instead of silently skipping it.

## [1.4.1]

### Added
- **PR discussion in reviews** — the judge reads the PR's existing threads (with every reply and resolved state) and general comments. A finding the discussion already settles is dismissed; one already raised is not posted again; when the author's answer is wrong or incomplete, the review drafts a reply in that thread ("Reply to @author in the thread"). Replies post inside the thread. The review card shows the thread's last message, and "checked against" counts the threads.

### Fixed
- A re-review after new commits no longer carries old findings past the judge when someone replied to them on GitHub; they are re-checked against the reply.
- Findings are tied to the thread of the comment posted for them, so the judge does not have to guess.
- A reply draft for a finding whose first comment was already posted can be posted (it has its own post id).

## [1.4.0]

First release of this fork. **Moving from an upstream build is a one-time manual install**: upstream builds check upstream's releases, so download 1.4.0 from this repo's [Releases](https://github.com/jack1590/roku-dev-studio/releases/latest). From 1.4.0 on, in-app updates come from this repo. The app id is now `com.jack1590.roku-dev-studio`.

### Added
- **Projects** — Settings → Projects: one project per company or team, with its own GitHub, JIRA and Figma tokens (encrypted with the OS keychain; the renderer only learns whether a token is set). **Test** checks each token.
- **PR Reviews** — pick repos per project and run a multi-reviewer AI review of each PR against its JIRA ticket, Figma designs, CI results and the repo's standards files. An arbiter merges and verifies findings; findings can be posted back to the PR.
- **Device tests in reviews** — reviews can sideload the PR build to a real Roku from a shared device pool; the UI shows who holds each device.
- **Packager** — generate signed Roku packages with the bundled `roku-pkg-cli` (no install needed): project rail, add/edit drawer with folder detection, live run log, "Rekey and try again" on a key mismatch, and run history with failure reasons. Shares the device pool with PR Reviews.
- `packages/roku-review` — the review pipeline as its own package, outside the Electron code.

### Changed
- Update checks, release notes, "Report issue" and About links point at this repo.
- **macOS builds are ad-hoc signed, not notarized.** Open the app the first time with right-click → **Open** (or run `xattr -cr "/Applications/Roku Dev Studio.app"` if macOS says it is damaged). On macOS the update banner links to the release instead of installing, because Squirrel.Mac only installs updates signed by the same Developer ID. Windows and Linux update in-app as before. The release workflow signs and notarizes again once the five Apple secrets are set.

## [1.3.0]

**Upgrading from 1.2.0 is a one-time manual download on every platform.** macOS 1.2.0 finds 1.3.0 but its download fails with a 404 (its manifest names a file that does not exist on the release, see *Fixed*), and Squirrel.Mac cannot replace the unsigned 1.2.0 with the signed 1.3.0 anyway. Windows and Linux 1.2.0 never see any update (their channel files were never published). Install 1.3.0 from the [release page](https://github.com/paramount-engineering/roku-dev-studio/releases/latest); from 1.3.0 on, in-app updates work on all three platforms.

### Added
- **Roku Cloud Emulator (RCE) support** — **Add Location** gains an **RCE** tab: sign in with a Personal Access Token to list, start (with optional snapshot / firmware / max-runtime) and stop Roku's cloud-hosted virtual devices, then work with them like any other device — remote control, ECP queries, the Console, sideload, screenshots, App Connector and the debugger all run through the emulator's ports bridge. RCE devices are visible to the MCP tools and the Remote Server flows too. Ships as the new `roku-dev-studio-rce` package.
- **Ports Window** — a standalone per-device window (Console header → **Open Ports Window**) with one tab per port: the **8080** SceneGraph console, the **8087** screensaver console, and the **8081** debug protocol with the debugger controls, REPL and a live wire trace, plus a **Custom Port** tab (Cloud Emulator devices tunnel 9999 and 49152–65535). The window holds the socket, so one-shot consumers in the main window (Query tab, Action Scripts, Toggle FPS) reuse it instead of dialing their own. Works for local, lab-server and Cloud Emulator devices.
- **Sideload Relay** — per-device relay controls with a dev-password flow in the device panel; relay and Dev App actions follow the live device state.
- **Device Performance** — a System / Graphics memory mode with live texture and system graphics series, a bitmaps (`r2d2`) modal, chart history with process snapshots, CSV / JSON / image export of any chart, and a per-chart explanatory info modal. Also exposed to agents as the `device_performance_metrics` MCP tool (chart selection, time window, downsampling).
- **Console Monitor** — now tracks Roku launch/performance beacons alongside BrightScript errors, with analytics surfaced in the telnet console.
- **Debugger** — the debugger API scans channel sources for symbols and `stop` statements and feeds them to the debug session controller for richer inspection.
- **MCP** — `network_inspector_find` for full-content search across captured requests and responses; `status` / `statusClass` / `contentType` OR-filters on the list and analyze tools; and a **View MCP Tools** modal in Settings that groups every exposed tool by capability area.
- **Device modal** — a live **Device Info** panel (localized), device photos fetched through the main process so the modal always opens, and a placeholder when no photo resolves.
- An **Open** action on file-related toasts launches the file through the OS.
- New UI strings for all of the above are translated in the ES / PL / PT / RO / UK catalogs.
- Add Location has a "Forget it on App Quit/Close" checkbox (RDS Relay and RCE). Such a location is dropped when the app quits and again at the next startup (crash safety), together with its RCE token and any Sideload Relay targets that pointed at it. RCE relay targets are matched through the in-memory device registry, so they are dropped at quit only. Device tabs opened at such a location are never remembered for auto-connect.

### Changed
- **Network Session Viewer** now matches the live Network tab: ↑/↓ and Home/End keyboard navigation, the **Proxied** (decrypted-only) filter, the Large Body explainer, right-click **Copy Image / Save File** on media previews, Cmd/Ctrl+A scoped to a body pane, Escape closes the copy menu, and the same drag-resizable filter (shared modules, no duplicated glue).
- **Official macOS builds are signed and notarized.** The DMG and zip on GitHub Releases now carry a Developer ID signature and an Apple notarization ticket, so Gatekeeper opens the app directly — the `xattr -cr` step is gone from the install instructions. electron-builder handles signing, `notarytool` submission and stapling natively; the release job fails fast if the signing secrets are missing rather than shipping an unsigned build. Squirrel.Mac requires an update to match the running app's signature, so the unsigned 1.2.0 cannot be replaced in-app (see the upgrade note at the top of this release).
- Live-only device controls are disabled while a device is unreachable, while already-captured content (network events, console scrollback, saved screenshots) stays fully usable.
- Modal open/close animations are unified on a shared origin-aware motion system (dialogs grow from the button that opened them and shrink back into it).
- Fiddle, Dev App, Remote, Log Viewer and Query workflows refined, including device metrics and secret-screen handling; Settings relay controls updated; telnet and system-command IPC consolidated with consistent error handling.
- Release artifacts use one naming scheme across platforms (`Roku-Dev-Studio-<version>-<arch>.<ext>`, with `-Setup-` / `-Portable-` variants for the two Windows builds, which previously would have resolved to the same file name). The release notes' Downloads table is now generated from the uploaded assets, and `npm run verify:artifact-names` guards the naming templates against collisions.
- Dependency housekeeping: esbuild 0.28.2, vite 8.2.2, tsx 4.23.13, concurrently 10.0.5, `@tanstack/virtual-core` 3.17.8, `@types/node` 22.20.3, pinned type definitions, refreshed Node and Dockerfile digests.
- Remote Server: `/device/:ip/sideload` accepts multipart uploads only. The JSON `{ filePath }` variant (a package path on the server host) is removed, together with the matching `relayClient.sideload({ filePath })` mode in roku-dev-studio-api; `file` (Buffer or local path) is now required there.
- Startup: remembered devices now connect the moment discovery reports them — a local device on its first SSDP reply, a lab-server device as soon as its location's list arrives, a Cloud Emulator device as soon as its account's list arrives — instead of waiting for every location to finish scanning. Tabs typically appear within 2–7 seconds of launch rather than 10–12; a final sweep when all scans complete still catches anything discovered late.
- Debugger: the per-device "Sideload with Debugging" checkbox (Dev App tab, Fiddle) is now "Enable Debugger", because it governs more than sideloads: while on, the debugger also attaches automatically whenever the running channel reports it is waiting for one on port 8081 — a launch from the Roku remote, the Apps tab, or an IDE, on local, lab-server and Cloud Emulator devices alike. A stale "waiting" line replayed by Roku when the Console connects is tried and dropped quietly. Existing per-device choices are carried over automatically (the stored setting key changed).
- Sideload Relay: every target's device tab and Console now open at the start of a run, and the console connects before the install, so a target whose install fails is still connected and visible, and the Console is already listening when the channel compiles. Local targets get a transparent console reconnect after install (some firmware unbinds the previous console client on install). The debugger still attaches after install, since its port only opens on a debug launch.
- Remote Server: sideload uploads are forwarded to the device straight from memory instead of being written to and read back from a temp file; the temp directory is now used only for pcap and CA-certificate exports.
- **About dialog** reworked: icon-left header, an **App Details** table with a one-click copy button, **Submit an Issue** (opens a GitHub issue with the app details prefilled), **Check for Updates** and **Close** actions, and a link to the docs site; the window sizes itself to its content, in every locale, with no scrollbar.
- Welcome tiles: **Remote Locations** now describes relay servers and Roku Cloud Emulator; **Console** lists the 8085 console plus the 8080 / 8087 / 8081 ports.
- Documentation: README, FEATURES and the docs site cover the Ports Window, Roku Cloud Emulator, Device Performance and MCP additions; the Remote Server README and OpenAPI spec now document every route (telnet, debugger, bearer auth); the new `roku-dev-studio-rce` package has a README; install and release guides describe the signed, notarized pipeline and its secrets.

### Fixed
- **Auto-updater: every failure is explained in plain language, with the action that helps.**
  - A missing release file, a bad checksum, another HTTP error, being offline, "no published release" and "GitHub isn't responding" (outages, rate limits, proxy or captive-portal pages) each get their own title and copy in all six locales, replacing electron-updater's raw exception text. Actions are consistent across every banner: a copy-icon **Copy Details** button (reason, step and raw error for bug reports), **Retry** (re-runs the step that failed), **Open Release Page** (the browser), and **Download** now means the in-app download only. Actions always fit one row, and a long raw message can no longer overflow the banner.
  - The automatic startup check is quiet when it merely could not reach GitHub or found no stable release: those failures are logged, and only a user-initiated **Check for Updates** shows them. Download failures always show, since the user asked for the download.
  - The "You're up to date" toast names the running build and says when it is ahead of the latest release (dev and pre-release builds).
  - A release without updater metadata combined with an unreachable GitHub API is reported as GitHub trouble instead of "up to date", and a 503 or a proxy page on the manifest URL is no longer mistaken for "the release has no metadata" (it used to produce a "please download manually" banner).
- **Network Inspector:** base64-encoded bodies that are really text (JSON/XML from HAR exporters, or an unfamiliar MIME tagged binary) now render, copy, search and edit as text instead of a "binary — not previewable" note; genuine binary keeps the note.
- **Network Session Viewer:** selecting a request no longer scrolls the list back to the top (the list was rebuilt on every click).
- **Network Inspector Find:** body highlights and ↑/↓ match cycling survive leaving and returning to a matched request (the find bar re-indexes whenever the body re-renders); the Find term is tinted in the Overview URL and headers on both surfaces; the body find bar no longer sits on the Overview/Headers tabs showing "0".
- **The in-app update download from 1.2.0 failed with a 404.** electron-builder's default artifact name contained spaces (`Roku Dev Studio-1.2.0-arm64-mac.zip`); the manifest recorded it with hyphens while GitHub stored the uploaded asset with periods, so `latest-mac.yml` pointed at a file that did not exist. 1.3.0 uses the space-free artifact name (see *Changed*), so manifest and assets always agree, and `npm run verify:artifact-names` guards it. The updater also HEAD-checks the asset before offering **Download** and falls back to the manual-download banner when it is unreachable. A missing bundled `app-update.yml` (1.1.0 builds were made with `publish: null` and have no update metadata at all) is handled as gracefully as a missing `latest-*.yml`.
- **Windows and Linux auto-update** can now find releases: the release workflow only ever attached `latest-mac.yml`, so electron-updater on Windows (`latest.yml`) and Linux (`latest-linux.yml` / `latest-linux-arm64.yml`) always reported the channel file missing and fell back to the manual-download banner. Those files, plus the Windows differential `.exe.blockmap`, now ship with every release, making 1.3.0 the first version those platforms can update *from* automatically.
- Debugger: attaching to a device that already has a healthy session is a no-op instead of a reconnect; continue/step no longer clobber a stop that arrives before the command is acknowledged; session lifecycle hardened against stale sessions and invalid state transitions.
- The file-drop overlay no longer sticks open after an interrupted or cancelled OS drag, and remote-control shortcuts are suppressed while it is visible.
- Chromium's benign `ResizeObserver` warnings no longer trigger the crash-report modal (#66).
- Action Scripts: the Builder, Executor and Import flows can validate scripts that include or resolve a dev password; MCP and remote authoring keep the strict rejection.
- MCP: readiness is reported when the MITM proxy is active even without raw packet capture, and the app name is set before single-instance/userData resolution so settings never land in the wrong folder and the MCP descriptor no longer drifts.
- Console: a Sideload Relay install with debugging enabled could leave the device's console port held by an orphaned socket — the panel showed Disconnected, every Connect failed with "Console connection is already in use.", and only restarting the app recovered. Concurrent connects for one device now share a single socket, a replaced socket's close can no longer tear down its successor, and the Console panel adopts a connection the app opened on its behalf (status and Connect/Disconnect reflect the live socket).
- Console: after a relay run, Disconnect and closing the device tab now actually release the device's console port (the relay no longer holds a lease it never released).
- Debugger: Detach, closing a device tab, the MCP `debugger_detach` tool, and quitting the app no longer exit the running channel on the device — detaching releases a halted thread and closes the debug sockets without sending the protocol's exit-channel command. "Stop & Exit App" remains the explicit way to exit.
- Roku Cloud Emulator: a tunnel closed by the remote end now surfaces as a disconnect (and is re-dialed on the next connect) instead of appearing connected with no output.
- Remote Server: uploads and exports no longer fail with `ENOENT … /tmp/roku-relay-uploads/…` after the host's temp cleaner removes the idle upload directory — it is re-created before every write.
- Debugger: the automatic attach when a channel reports "Waiting for debugger" never fired for local devices (it matched the flag by IP while the flag is stored by serial) and did not exist for lab-server or Cloud Emulator devices. It now works for all three.
- Console: after a debugger session ends, Roku keeps routing that channel run's print output to the (closed) debugger and does not send it back to port 8085 until the channel is relaunched — the Console used to just go silent. It now says so, both when the session ends and when a reconnect replays a run that a debugger had owned, and points at Restart / re-sideload.
- Roku Cloud Emulator: the Console dropped every line of the debugger's output for RCE devices (an origin-filter mismatch), so a debugged RCE channel looked dead even while attached. Debugger output now renders for RCE like it does locally.
- Roku Cloud Emulator: a debug sideload is now Delete + Install (so `remotedebug=1` is honored and the channel really relaunches), and an "Identical to previous version" reply no longer counts as success — it triggers the same clean reinstall.
- Roku Cloud Emulator: device operations resolve the instance URL per call instead of capturing it once, so an instance restart no longer leaves an open tab talking to a stale URL.
- Debugger: a replayed "Waiting for debugger" line that already resolved (a debugger connected, or nobody did) no longer triggers a 20-second attach attempt on every console reconnect.
- Debugger: the attach-failure help no longer claims that "Thread selected" means the socket protocol is inactive (that line also follows a successful attach); it now explains the detached-run case and the real micro-debugger banner.
- Fiddle: the temporary Fiddle channel is now removed from the device on every exit path — closing the Fiddle window, switching the Fiddle's target device, closing that device's tab, and quitting Roku Dev Studio (the quit now waits, briefly, for the delete to reach the device; previously the channel stayed installed). A device that is already off cannot be cleaned and is left as is.
- Fiddle: the terminal went blank whenever a debugger attached to the run — which the per-device "Enable Debugger" flag now does automatically — because Roku routes the channel's print output to the debugger instead of the console port. Debugger output is now fed to the Fiddle terminal as well, for local, lab-server and Cloud Emulator devices.
- Remote Server: when a lab server restarts (for example after a redeploy), Roku Dev Studio now reconnects its debugger and Network Inspector event streams with a capped backoff. Previously every open remote tab's debugger sidebar froze at "Connecting…" until the app was restarted.
- Sideload Relay: a run no longer opens a second tab ("… @ Remote") for a lab-server device that is already open. Relay targets and the remembered auto-connect list store the location's internal id, which changes when a location is removed and re-added; the app now resolves the location by its server URL (or Cloud Emulator account) when that id is stale, and refuses to open a tab for a location it does not know.
- Roku Cloud Emulator: connecting a device while its first connect was still in flight (a startup auto-connect overlapping a Sideload Relay run, a second click on Connect, or an MCP `connect_device` call) opened two identical tabs. Connects are now single-flight per device.
- Startup: the remembered-devices auto-connect no longer skips itself when some tab is already open by the time the startup scans finish (a Sideload Relay run during startup opened its targets first, and the remaining remembered tabs never came back). Entries in the remembered list that resolve to the same device are connected once.
- RCE devices: the Device Info panel and Organization row in the device modal no longer go blank ("Device info unavailable.", "N/A") after the first device-state push, which was nulling the device's account name; the name is now stamped at every normalization site.
- Add Location: adding an RDS Relay location no longer fails with a TypeError once an RCE account exists (the host dedupe skips RCE entries). Adding an RCE account now rejects a PAT that is already stored (no API call) and a different PAT for the same RCE user (compares the `GET /user/me` id, recorded alongside each stored token and backfilled once for older accounts). A rejected PAT now reads "Unauthorized — invalid or missing RCE token." instead of a JSON parse error from the plain-text 401 body.
- **Auto Connect:** closing a device tab while a scan is still running no longer reconnects it. The closed device is forgotten immediately and stays dismissed for the session, and remembered-list writes are serialized, so a just-removed device can no longer be resurrected by a concurrent auto-connect and come back on the next launch.

### Security
- adm-zip updated to 0.6.1 for [CVE-2026-77301](https://github.com/advisories/GHSA-7q85-xj36-vmfc); sharp updated to 0.35.4 (security advisory).

## [1.2.0]

### Added
- **BrightScript Socket Debugger** — attach a live debug session (breakpoints, stepping, variable inspection) to a connected device from the Telnet sidebar; also available via the API/CLI and MCP tools.
- **Static Analysis** — run `sca-cmd`–aligned static analysis on a channel package from within the app, with severity/category filtering and deep-linkable results.
- **Sideload Relay** — point your sideload tool (VS Code + BrightScript extension, Eclipse, or the `roku-deploy` CLI) or a browser at this machine instead of a single Roku; RDS accepts the build once, then installs, launches, and opens console on every enabled target. Sideloads from same machine proceed automatically; Sideload requests from another LAN device needs the Dev Password and an allow prompt.
- **Console Monitor** — automatic BrightScript crash/error detection in the live Console and Log File Viewer, with a findings analytics modal.
- **Network Inspector** — capture, inspect, and replay your device's network traffic, now with multi-keyword find, request replay/edit-resend, rewrite rules, whole-session HAR/native export, and a standalone Network Session Viewer for saved captures. HTTPS decrypts automatically via the built-in MITM proxy — no device-side certificate setup needed.
- **Try Demo App** — a bundled demo channel so users can explore all the features of Roku Dev Studio.
- **Crash Reporting** — uncaught errors now surface as an actionable report (with a prefilled GitHub issue link) instead of failing silently; sensitive IPs/MACs are redacted, and it can be turned off in Settings.
- **Remote Server** — network inspector and debugger streaming now available over the headless remote-server API, not just the desktop app.
- **Language Switching** — the app now ships in 6 languages (English, Español, Українська, Polski, Română, Português).
- **Privacy Mode** — now broadcasts across every open window (Console, Network Inspector, viewers) instead of just the active one.
- Action Scripts saved-script library — save, browse, import, and re-apply scripts from an in-app library.
- TV Inputs panel and keyboard remote control on the Remote tab.
- OS "Open With" support and drag-and-drop for `.log` / `.har` / `.pcap` / native-bundle files, opening directly into the Log Viewer or Network Session Viewer.
- Automatic update checking (electron-updater / GitHub Releases) with a "Check for Updates" menu item, release-notes modal, and a manual-download fallback.
- Device reboot / update-check actions in the hardware modal; instant tooltips for clamped Settings help; Settings deep-links from Help content.

### Changed
- Log File Viewer: switched to a windowed, byte-indexed model instead of loading the whole file, with async indexing, chunked parsing, and a page-load-style loading animation in place of the old spinner — large files now open without freezing the window.
- Broad performance work: main-process file I/O moved off the main thread (async fs, worker pools for parsing and cert signing), fewer per-frame allocations in device metrics, throttled offline/polling checks, paused background animations, and a smaller/minified renderer bundle.
- UI polish across the welcome screen, about dialog, screenshot panel, and modal backdrop-click handling.

### Fixed
- Windows: Network Inspector capture now resolves the correct Npcap device.
- Startup: removed a ~4s stall caused by the first `sessionStorage` touch.
- Console: fixed a freeze when Filter mode ran over a large in-memory buffer with only a few matches.
- RALE frame parsing; in-memory buffer bounds and listener/socket leak fixes; HTTP body reassembly across TCP segments.

### Security
- Hardened external-open handling, sideload HTTP digest auth, and the remote-server API with optional bearer-token auth.
- Dependency security updates: esbuild, ws, form-data, adm-zip, electron.

### Known issues (fixed in 1.3.0)
- **macOS: the in-app update download fails with a 404.** The release's `latest-mac.yml` names `Roku-Dev-Studio-1.2.0-arm64-mac.zip`, but the asset GitHub stored is `Roku.Dev.Studio-1.2.0-arm64-mac.zip`. Update checks succeed; the download cannot. Install 1.3.0 manually once.
- **Windows and Linux: no update is ever detected.** Only `latest-mac.yml` was published with this release, so `latest.yml` / `latest-linux*.yml` are missing and those builds always show the manual-download banner.
- **macOS build is unsigned.** The signed, notarized 1.3.0 cannot be installed over it by the in-app updater; download the 1.3.0 `.dmg` once and auto-update works from there.

## [1.1.0]

### Added
- Floating Remote — a small always-on-top mini remote you can keep visible while working in another app or window.
- Device Performance / process stats panel for live CPU, memory, and graphics metrics on a connected device.
- Remembered device passwords, so reconnecting to a known device no longer requires re-entering its developer password.

### Changed
- Console and Log File Viewer: search/filter and general usability cleanup.
- Windows: fixed zoom/DPI scaling issues in the desktop app window.

## [1.0.0]

### Added
- Initial public release: Remote Control, Device Discovery, Sideload, RALE / App Connector, Network Inspector, Action Scripts, MCP server for AI agents, and the `rds` CLI.

[Unreleased]: https://github.com/jack1590/roku-dev-studio/compare/v1.11.0...HEAD
[1.11.0]: https://github.com/jack1590/roku-dev-studio/compare/v1.10.0...v1.11.0
[1.10.0]: https://github.com/jack1590/roku-dev-studio/compare/v1.9.0...v1.10.0
[1.9.0]: https://github.com/jack1590/roku-dev-studio/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/jack1590/roku-dev-studio/compare/v1.7.2...v1.8.0
[1.7.2]: https://github.com/jack1590/roku-dev-studio/compare/v1.7.1...v1.7.2
[1.7.1]: https://github.com/jack1590/roku-dev-studio/compare/v1.7.0...v1.7.1
[1.7.0]: https://github.com/jack1590/roku-dev-studio/compare/v1.6.3...v1.7.0
[1.6.3]: https://github.com/jack1590/roku-dev-studio/compare/v1.6.2...v1.6.3
[1.6.2]: https://github.com/jack1590/roku-dev-studio/compare/v1.6.1...v1.6.2
[1.6.1]: https://github.com/jack1590/roku-dev-studio/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/jack1590/roku-dev-studio/compare/v1.5.2...v1.6.0
[1.5.2]: https://github.com/jack1590/roku-dev-studio/compare/v1.5.1...v1.5.2
[1.5.1]: https://github.com/jack1590/roku-dev-studio/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/jack1590/roku-dev-studio/compare/v1.4.9...v1.5.0
[1.4.9]: https://github.com/jack1590/roku-dev-studio/compare/v1.4.8...v1.4.9
[1.4.8]: https://github.com/jack1590/roku-dev-studio/compare/v1.4.7...v1.4.8
[1.4.7]: https://github.com/jack1590/roku-dev-studio/compare/v1.4.6...v1.4.7
[1.4.6]: https://github.com/jack1590/roku-dev-studio/compare/v1.4.5...v1.4.6
[1.4.5]: https://github.com/jack1590/roku-dev-studio/compare/v1.4.4...v1.4.5
[1.4.4]: https://github.com/jack1590/roku-dev-studio/compare/v1.4.3...v1.4.4
[1.4.3]: https://github.com/jack1590/roku-dev-studio/compare/v1.4.2...v1.4.3
[1.4.2]: https://github.com/jack1590/roku-dev-studio/compare/v1.4.1...v1.4.2
[1.4.1]: https://github.com/jack1590/roku-dev-studio/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/jack1590/roku-dev-studio/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/paramount-engineering/roku-dev-studio/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/paramount-engineering/roku-dev-studio/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/paramount-engineering/roku-dev-studio/compare/1.0.0...1.1.0
[1.0.0]: https://github.com/paramount-engineering/roku-dev-studio/releases/tag/1.0.0
