# Runbook: implementing the self-contained app

Written on 2026-12-06 for the session that implements `docs/plans/self-contained-app.md`. The owner approved the plan on 2026-12-06. This file says who does what, with which model and which skills, in what order, and when to stop and ask the owner. Where this runbook and the plan disagree, the plan wins for what to build and this runbook wins for how to run the work.

## Goal

Replace the Docker sync stack with a Rust sync engine inside the SoulSync desktop app, phase by phase as the plan lays out, until the owner installs one `.dmg` and the app finds, downloads and delivers tracks from the menu bar with no Docker, Python or terminal.

The owner is away for the whole run and wants to come back to a finished project. Decide, log the decision, and keep going. Stop only for the hard stops under "When to stop".

## Read first, in this order

1. `docs/plans/self-contained-app.md`, the whole plan.
2. This runbook.
3. `GLOSSARY.md`, `docs/adr/`, `docs/agents/issue-tracker.md`, `docs/agents/triage-labels.md` and `docs/agents/domain.md`.
4. `docs/research/self-contained-desktop-app.md`.
5. `~/.claude/skills/chief-of-staff/SKILL.md`, the orchestrator's operating mode.
6. The pstack Claude Code adapter: `~/.claude/plugins/cache/cursor-plugins/pstack/0.15.50/docs/harness/claude-code.md`. If that version folder is gone, find the current one with `ls -d ~/.claude/plugins/cache/cursor-plugins/pstack/*/`.

## Roles and models

| Role | Model | Started with | Does |
|---|---|---|---|
| Orchestrator | Claude Fable 5.2, effort high | The session itself | Plans the order of work, writes briefs, dispatches subagents, checks their reports against the plan, merges passing phase PRs, keeps the wiki, runs retros, reports to the owner. Nothing else. |
| Planner, architect, researcher, implementer, debugger, merger, fixer, verifier, docs writer | Gemini 4 Neon, thought level xhigh | `delegate_task` with `target: {providerInstanceId: "antigravity", model: "gemini-4-neon", options: {thought_level: "xhigh"}}` | Every piece of work: specs, tickets, research, spikes, code, tests, docs, merges, fixes, debugging and app verification |
| Reviewer | Claude Opus 5.5, effort high | `delegate_task` with `target: {providerInstanceId: "claudeAgent", model: "claude-opus-5-5", options: {effort: "high"}}` and `role: "review"` | Reviews each phase PR after Neon delivers it. The two sub-agents that the code-review skill starts are part of the review and run on the reviewer's model. |

The orchestrator never writes code, tests, docs, specs, tickets or research notes, and never debugs. It may:

- read files and run read-only `git` and `gh` commands;
- create and push a phase's integration branch, and detach its own worktree at it;
- label, comment on and close issues, and mark ready and merge a PR after a passing review;
- write the wiki and the decision log;
- talk to the owner;
- run retros, because they examine how the work is coordinated. Any change a retro calls for goes to a Neon subagent.

Dispatch rules:

- Every subagent starts with a fresh context and gets only its brief. Briefs point at files, issues and commits. They do not paste the plan.
- Anything that edits files runs with `isolation: "worktree"`. A child worktree starts from the orchestrator's current commit, so before you dispatch, run `git fetch origin` and `git checkout --detach origin/sc/p<N>-<slug>` in your own worktree. Never check out the integration branch by name: git allows a branch in only one worktree at a time, and a named checkout in yours would block every merger, fixer and reviewer.
- At most three Neon implementers run at once. Each Rust build uses every CPU core, and the owner uses this Mac daily.
- One merger runs at a time, so two merges never race on the integration branch. After each merge, run `git fetch origin` and `git checkout --detach origin/sc/p<N>-<slug>` in your worktree before you dispatch the next ticket.
- One agent at a time may run the verify skill. Say in each brief whether that agent may run it.
- A child must not start its own subagents unless its brief says so. Only the reviewer's brief does, for the code-review skill's two sub-agents.
- Do not poll a running delegate. T3 notifies you when it finishes. Follow its `next`.
- Every review round, including a re-check, is a new reviewer `delegate_task`. Never send a follow-up into an old reviewer thread.
- Never put a secret in a brief.

## Machine facts every brief carries

Paste this block into every brief, implementers and reviewers alike.

```
Machine facts:
- cargo and rustc are not on PATH in non-login shells. Run `source ~/.cargo/env` first, or call ~/.cargo/bin/cargo.
- pytest exists only in the main checkout's venv. Before scripts/check.sh exists, run it as: PYTHONPATH="$PWD/shared" /Volumes/SSD/dev/projects/soul-sync/.venv/bin/python -m pytest. The PYTHONPATH matters: that venv installs soulsync_core in editable mode from the main checkout, so without it pytest tests main's code, not yours.
- A fresh worktree has no webapp/node_modules. Run `npm ci` in webapp once before the typecheck, vitest or the verify skill.
- The boot disk has about 7 GB free, and T3 worktrees live on it under ~/.t3/worktrees. Set CARGO_TARGET_DIR=/Volumes/SSD/dev/cargo-targets/<your-branch-name> for every cargo command and for the verify skill. Never build inside the worktree.
- Run `git fetch origin` before you check out, reset onto or merge any branch.
- Never check out a phase's integration branch, sc/p<N>-<slug>, by name, because git allows a branch in only one worktree at a time. To work on it, run `git checkout --detach origin/sc/p<N>-<slug>`, commit, and push with `git push origin HEAD:refs/heads/sc/p<N>-<slug>`. Your own ticket branch you may check out by name.
- Push with: git -c http.version=HTTP/1.1 -c http.postBuffer=524288000 push
- Never push to main. A pre-push hook in the shared .git/hooks enforces it from the start-up checklist on. Work reaches main only through a merged PR.
- gh is version 2.87.2, older than 2.94. For sub-issues and blocking edges, use the `gh api` fallbacks in docs/agents/issue-tracker.md.
- The verify skill: set S="$PWD/.claude/skills/verify-soulsync-desktop/scripts" so it builds your checkout, not the main one. Run it only when your brief says you may, because two runs at once collide on port 5173.
- The only remote is origin. Never push to the old public fork from before ADR-0002.
- The owner's checkout at /Volumes/SSD/dev/projects/soul-sync stays on main. Never switch its branch or edit files in it. One exception: when Spotify returns a new refresh token, back up data/.spotify_cache and write the new token into it, atomically and with mode 0600.
- Test data lives in /Volumes/SSD/dev/soulsync-testdata/, set through the data folder override from Phase 0 onward. Never write to the owner's ~/Library/Application Support or Caches folders for SoulSync, to /Volumes/SSD/MUSIC, or to data/songs.db.
- The owner's Docker stack (slskd, automator, dashboard) is the live system until Phase 6. Never rebuild it or remove its containers, volumes or images. Stop and start it only through a live window, in the runbook section "Live windows". Other projects' containers also run in Docker Desktop: never touch them, and never quit Docker Desktop.
- The engine uses the owner's own Soulseek account, keys and Spotify sign-in. Copy them from .env and data/.spotify_cache only into the secret file in the test data folder, which stays 0600. Never print them, and never put them in a brief, a commit, an issue, a PR or a log.
```

## Rules for every subagent

Paste this block into every brief too.

```
Rules:
- Build exactly what the ticket and the plan say. No extra features, layers or settings.
- Use GLOSSARY.md names for modules, types and tests. When a term changes, update GLOSSARY.md or the ADRs in the same branch.
- Automated tests use fakes and recorded responses. Live calls from the running app to Anthropic, Spotify, Discogs, YouTube and Soulseek are approved for this run. The owner approved Anthropic title parsing on 2026-12-06, billed against their credit limit. Make no other request billed per use.
- No secrets in files, commits, logs or reports.
- Prose follows ~/.claude/skills/unslop/SKILL.md. Commit messages: `type(scope): subject`.
- When the plan does not cover a choice, take the option closest to the plan and list it under "Decisions" in your report. When the choice would delete or overwrite the owner's music files, data/songs.db or a backup, stop and report instead.
- When a tool you need is missing or refused, stop and report it. Do not work around it.
- Report in at most 15 lines: branch, head SHA, what changed, the scripts/check.sh summary, decisions, and anything left undone.
```

## Skills

Matt Pocock's skills (`mattpocock/skills`), tstack's leaving-pr-comments and the owner's unslop live at `~/.claude/skills/<name>/SKILL.md`. pstack skills live at `~/.claude/plugins/cache/cursor-plugins/pstack/0.15.50/skills/<name>/SKILL.md`. The project skill lives at `.claude/skills/verify-soulsync-desktop/SKILL.md`. Most of these set `disable-model-invocation: true`, so the Skill tool refuses them. Read the SKILL.md and follow it. Each brief names the SKILL.md paths its subagent must read.

| # | Skill | Source | Run by | When and how |
|---|---|---|---|---|
| 1 | chief-of-staff | Matt | Orchestrator | The whole run. All work in subagents, briefs as pointers, the wiki, retros, and improving the environment before each phase. Its "large chunks of work" procedure is the loop below. |
| 2 | to-spec | Matt | Neon planner | Once per phase. Turns the plan's phase section into a spec issue labelled `ready-for-agent`. The plan's "Tested through" column and the phase's "Done when" line are the seams the owner already agreed. |
| 3 | to-tickets | Matt | Neon planner | Right after to-spec. Tracer-bullet sub-issues with native blocking edges. The crate split in Phase 0 is a wide refactor and follows the skill's expand and contract sequence. Instead of quizzing the owner, the orchestrator posts the breakdown and carries on unless a ticket departs from the plan. |
| 4 | implement-spec | Matt | Orchestrator | Once per phase. The dispatch loop: an integration branch, one implementer per frontier ticket, a merger per finished ticket, then review. |
| 5 | implement | Matt | Neon implementer | Every ticket. Skip its code-review step. The Opus phase review replaces it. The implementer brief repeats this. |
| 6 | tdd | Matt | Neon implementer | Every ticket, red then green, only at the seams in the spec. |
| 7 | codebase-design | Matt | Neon planner, architect, implementer | Whenever a module's interface, depth or seam is being shaped. It gives everyone the same words: module, interface, seam, adapter, depth, leverage, locality. |
| 8 | architect | pstack | Neon architect | Before implementers start in Phases 1, 3, 4 and 5. It sketches types, signatures and module layout as the phase's first ticket, which every other ticket in the phase is blocked by. Targets: the settings store and secret store port; `SongStore`, `SongLifecycle`, the `Slskd` port and `SearchStrategy`; `Sources` and `TitleParser`; `Pipeline`, `Transfers`, `Delivery` and `Scheduler`. |
| 9 | domain-modeling | Matt | Neon docs writer | ADR-0004 in Phase 2, ADR-0005 in Phase 5, the ADR-0002 update in Phase 6, and glossary entries whenever a phase adds or renames a term. "Sync stack" becomes "Sync engine" at cutover. |
| 10 | technical-writing | pstack | Neon docs writer, merger | ADRs, README sections and PR bodies |
| 11 | pr | Matt | Neon merger | The phase PR body. Its `Closes` lines name that PR's own spec and its tickets. Phase 6 has a spec per PR, 6a and 6b. |
| 12 | research | Matt | Neon researcher | Open facts, with notes saved to `docs/research/`: slskd 0.26.2 config keys and whether codesign accepts its LICENSE file (Phase 2), Spotify's loopback redirect rules (Phase 4), and the SMAppService crate choice (Phase 7) |
| 13 | prototype | Matt | Neon | Throwaway spikes that settle a question before tickets depend on it: the slskd signing layout (Phase 2), the deno spike (Phase 4), and destroying and recreating the window from the tray (Phase 7) |
| 14 | diagnosing-bugs | Matt | Neon debugger | Any failure whose cause is unclear, any check that fails twice on the same ticket, and any bug the reviewer finds without an obvious cause. The debugger also reads the pstack principles fix-root-causes and attack-the-premise. |
| 15 | resolving-merge-conflicts | Matt | Neon merger | When a ticket branch conflicts with the integration branch |
| 16 | code-review | Matt | Opus reviewer | Every phase PR. Fixed point: `origin/main`. Spec: the phase's spec issue plus the plan's phase section. Standards: `CODING_STANDARDS.md` from Phase 0 onward, plus the skill's smell baseline. |
| 17 | blast-radius | pstack | Opus reviewer | Phase 0 for the crate split, Phase 5 for delivery, and Phase 6 for the importer and the deletions. It proves with a run that nothing outside the diff breaks. |
| 18 | leaving-pr-comments | tstack | Opus reviewer | Posting the review on the PR |
| 19 | verify-soulsync-desktop | Project | Neon implementer on UI tickets, Opus reviewer for each phase's "Done when" | Proves behavior in the running debug app on a throwaway library. It blocks `/api`, so engine pages on the Tauri adapter work in it, and the Docker-backed pages show their offline state. When a phase adds engine pages the skill cannot drive, extending the skill is a ticket of that phase. |
| 20 | benchmark-checklist | pstack | Neon verifier, Opus reviewer | The memory and responsiveness criteria in Phases 5 and 7. Also read the principle explain-the-number. |
| 21 | retro | Matt | Orchestrator | About one in five subagent sessions, failed ones first, as chief-of-staff says |
| 22 | show-me-your-work | pstack | Orchestrator | The decision log, kept as `decisions.tsv` in the wiki folder |
| 23 | handoff | Matt | Orchestrator | If the session must end before the work does. Write the handoff into the wiki and tell the owner how to resume. |
| 24 | unslop | Owner's copy, from pstack | Every agent | All prose |

pstack principles, read in full from `principle-<name>/SKILL.md` by the roles that apply them:

| Principle | Read by | Applies to |
|---|---|---|
| outcome-oriented-execution | Orchestrator, planner | Converge on the plan's target. The only sanctioned temporary code is the plan's HTTP adapter and "Built-in engine" switch, removed in Phase 6. |
| sequence-verifiable-units | Planner, implementer | Every ticket ends with `scripts/check.sh` passing |
| migrate-callers-then-delete-legacy-apis | Implementer | `library_db.rs` moves onto `AppDb` in one wave in Phase 0 |
| foundational-thinking, model-the-domain, type-system-discipline | Architect, implementer | `SongLifecycle`'s transition table, `EngineStatus`, typed settings, IDs and paths as their own types |
| boundary-discipline | Implementer | slskd, Spotify, Discogs, YouTube and Anthropic responses are parsed into typed structs at the adapter |
| make-operations-idempotent | Implementer | The importer, delivery, the slskd supervisor and the yt-dlp updater converge after a crash or retry |
| separate-before-serializing-shared-state | Architect | One writer connection, `AppDb.read()`, nothing holds the lock across I/O |
| test-behavior-not-implementation | Implementer, reviewer | Tests at the plan's seams only |
| build-the-lever | Implementer | The golden vector script, `scripts/check.sh`, the importer report |
| prove-it-works | Implementer, verifier, reviewer | Each "Done when" line is shown in the running app, not inferred from compiling |
| fix-root-causes, attack-the-premise | Debugger | Debugging |
| guard-the-context-window, never-block-on-the-human | Orchestrator | Keep raw output in subagents. Proceed on reversible work. The hard stops under "When to stop" are the exceptions. |

Left out on purpose:

- wayfinder, grill-with-docs and improve-codebase-architecture: the plan already settled the decisions and the architecture review.
- poteto-mode as a whole: its `worker.md` sets its own PR rules and review limits, which conflict with this runbook's loop and review gate. This runbook takes its principles instead.
- arena and swarm: several candidates per ticket would multiply the cost of long tickets. implement-spec's frontier already runs tickets in parallel.
- interrogate: the Opus review plus blast-radius covers adversarial checking without a third model setup.
- statechart and formal verification: a table test of `SongLifecycle`'s transitions is enough at this size.
- no-comments: code-review's Standards axis covers comments.
- babysit-pr: there is no hosted CI to watch.
- triage: no outside issues come in.
- pstack's tdd: Matt's tdd covers it.

## Start-up checklist

1. Check where you run. `git rev-parse --show-toplevel` must not print `/Volumes/SSD/dev/projects/soul-sync`, the owner's checkout. If it does, move this session into a worktree with `t3_worktree_handoff` before anything else, because you will switch branches. Then run `git fetch origin` and confirm that `origin/main` holds `docs/plans/self-contained-app.md`, this runbook and `docs/research/self-contained-desktop-app.md`.
2. Read the files under "Read first". Call `orchestrator_capabilities` once, before the first `delegate_task`.
3. The notes folder is `/Volumes/SSD/dev/projects/soul-sync-notes/`, named here so no first-write question is needed. It sits outside the repo, so every worktree can read it. Create `wiki/index.md` and `wiki/decisions.tsv` there. Exploration notes from implement-spec go in `notes/`.
4. Prove subagent tool access before Phase 0. Send one Neon smoke test and one Opus smoke test, each with `isolation: "worktree"`. Each one:
   - reads `~/.claude/skills/tdd/SKILL.md` and one pstack SKILL.md and quotes their first heading;
   - runs `~/.cargo/bin/cargo --version`, `node --version`, `/Volumes/SSD/dev/projects/soul-sync/.venv/bin/python -m pytest --version` and `gh auth status`;
   - writes a file in the notes folder and reads it back;
   - commits a file on a local branch named `smoke/<model>` and reports the SHA. The branch is never pushed.
   If either smoke test fails, tell the owner what failed and stop. When a later subagent loses tool access mid-ticket, send a fresh Neon subagent to commit and push what that worktree holds.
5. Send a Neon subagent to install the hook at `$(git rev-parse --git-common-dir)/hooks/pre-push`, the shared git folder, so it covers every worktree. `core.hooksPath` is unset in this repo. The hook rejects any push whose remote ref is `refs/heads/main` and prints why. The subagent proves it in a throwaway worktree: it makes one local empty commit with `git commit --allow-empty`, so the dry run has something to push, then runs `git push --dry-run origin HEAD:main` and shows the refusal. It never tests with a real push. The project's Claude Code git guard lives in the ignored `.claude/` folder, so worktree sessions do not load it. This hook is the guard that holds there.
6. Keep the Mac awake for the run: start `nohup caffeinate -ims >/dev/null 2>&1 &` and record its process ID in the wiki. Stop it with `kill` after the final report. It prevents idle sleep and, on power, system sleep. It cannot stop a closed lid on battery.
7. Leave the two older T3 worktrees under `~/.t3/worktrees/soul-sync/` alone. They belong to other work.
8. Start Phase 0.

## The loop for each phase

Phases run in order, 0 to 7. Tickets inside a phase run in parallel along the frontier.

1. Read the wiki index, the plan's phase section and the previous phase's retro. Confirm the previous phase merged and `origin/main` contains it.
2. Ask what in the environment would make this phase go better, as chief-of-staff says: a lint, a check, a script, a verify skill extension. Add any such work as tickets in this phase.
3. Dispatch a Neon planner with to-spec, to-tickets, codebase-design and `docs/agents/issue-tracker.md`. It publishes the spec issue, titled `Self-contained app, phase <N>: <name>`, and its tickets as sub-issues with blocking edges, using the `gh api` fallbacks. Phase 6 gets two specs, 6a for the importer and switch and 6b for the deletions. Every phase gets a last ticket that shows the phase's "Done when" line in the running app.
4. Check the published tickets against the plan. Every bullet of the phase is covered, nothing beyond it is added, and every ticket lists acceptance criteria. Send any fix back to a fresh planner. Then post the breakdown to the owner in a few lines and carry on.
5. In Phases 1, 3, 4 and 5, the architect ticket goes first.
6. Create the integration branch with `git push origin origin/main:refs/heads/sc/p<N>-<slug>`, then fetch and detach your worktree at `origin/sc/p<N>-<slug>`.
7. Dispatch one Neon implementer per frontier ticket, up to three at once, with the implementer brief below. Each works on its own branch, `sc/p<N>-t<issue>-<slug>`, in its own worktree.
8. When an implementer reports done, dispatch a Neon merger, one at a time. It fetches, detaches at `origin/sc/p<N>-<slug>`, merges the ticket branch, runs `scripts/check.sh`, pushes with `HEAD:refs/heads/sc/p<N>-<slug>`, and comments on the ticket. After the first merge, that merger also opens the phase PR as a draft with `gh pr create --draft --base main --head sc/p<N>-<slug>`, because a detached HEAD has no branch for `gh` to infer, and writes its body with the pr skill. Then fetch and detach your worktree at the new tip, and link the PR's URL. When the frontier changes, dispatch the newly unblocked tickets.
9. When every ticket has merged, dispatch a Neon verifier for the "Done when" ticket. It posts its evidence as a PR comment.
10. Dispatch a fresh Opus reviewer with the reviewer brief below.
11. When the review returns changes, dispatch one fresh Neon fixer with every finding, then a new Opus reviewer whose brief adds the previous findings and the fixer's report. After round three, send a Neon debugger with diagnosing-bugs and the attack-the-premise principle before the next fixer. After five failed rounds, stop under "When to stop".
12. When the review passes, mark the PR ready and merge it with a merge commit, as earlier PRs were merged. Confirm the spec and its tickets closed. Delete the phase's worktrees and its folders under `/Volumes/SSD/dev/cargo-targets/`. Update the wiki with dated claims that cite the merge commit. Report to the owner. Run retros on about one in five of the phase's subagent sessions, failed ones first.

## Implementer brief

```
Goal: <the plan's goal sentence>. This ticket: #<issue> <title>, part of spec #<spec>, phase <N> of docs/plans/self-contained-app.md.
Read first, in order: docs/plans/self-contained-app-runbook.md sections "Machine facts every brief carries" and "Rules for every subagent"; ~/.claude/skills/implement/SKILL.md; ~/.claude/skills/tdd/SKILL.md; ~/.claude/skills/codebase-design/SKILL.md; <pstack principle paths for this ticket>; <exploration notes, if any>.
Base: sc/p<N>-<slug>. Run `git fetch origin`, then create your branch at its tip with `git checkout -B sc/p<N>-t<issue>-<slug> origin/sc/p<N>-<slug>`. Run `npm ci` in webapp if node_modules is missing.
Follow implement/SKILL.md except its code-review step: skip that step, because an Opus review of the whole phase replaces it.
Seams to test at: <from the spec>.
Verify skill: <"you may run it" or "do not run it">.
Done when: the ticket's acceptance criteria hold, scripts/check.sh passes (from Phase 0's check script onward), you merged the integration tip into your branch, and you pushed.
<Machine facts block>
<Rules block>
```

## Reviewer brief

```
Goal: <the plan's goal sentence>. Review PR #<pr>, phase <N> of docs/plans/self-contained-app.md, spec #<spec>.
Read first: docs/plans/self-contained-app-runbook.md sections "Machine facts every brief carries", "Rules for every subagent" and "Review gate"; ~/.claude/skills/code-review/SKILL.md; ~/.claude/skills/leaving-pr-comments/SKILL.md; .claude/skills/verify-soulsync-desktop/SKILL.md; <blast-radius SKILL.md path in Phases 0, 5 and 6>.
Run `git fetch origin` and `git checkout --detach origin/<PR branch>` in your worktree. Run `npm ci` in webapp if node_modules is missing. Run scripts/check.sh. Run code-review with fixed point origin/main and spec #<spec> plus the plan's phase section. You may start the code-review skill's two sub-agents, Standards and Spec, on your own model. Start no other subagents. You may run the verify skill. Show the phase's "Done when" line in the running app with the verify skill. <Run blast-radius on: ...>.
Previous rounds: <findings and the fixer's report, or "none">.
Return: PASS or CHANGES, then each finding with file:line, a failure scenario, and must-fix, should-fix or nit. Post the same review as one PR comment.
<Machine facts block>
<Rules block>
```

## Review gate

A phase PR passes only when all of these hold:

- `scripts/check.sh` passes on the PR head, and the review quotes its summary. Phase 0 delivers the script, so its review runs it too. Only Phase 0 ticket merges that land before the script exists run today's suites instead: `cargo test` in `webapp/src-tauri`, `npm run typecheck` and `npx vitest run` in `webapp`, and pytest as the machine facts describe.
- No must-fix finding remains. A must-fix finding is a bug a user would hit, a broken plan rule, a broken `CODING_STANDARDS.md` rule, or a missing part of the phase.
- The phase's "Done when" line is shown to hold in the running app or by the stated command, with the evidence linked.
- Phases 0, 5 and 6: blast-radius proved its safety facts with a run.

Should-fix findings go to the fixer in the same round. Nits are listed and need no new round.

## Live windows

The engine and the Docker stack share the owner's one Soulseek account, so they never log in at the same time. A live window is the only way an agent stops and starts the Docker stack before cutover.

1. Only one live window at a time, and only the agent whose brief names it may open one.
2. Check `sqlite3 -readonly data/songs.db "select value from settings where key='pipeline_stage'"` in the owner's checkout. Wait while it is not empty, because a Docker pipeline run is in progress.
3. Check `next_run_at` in the same table. It is stored in UTC, so compare it with `date -u`. Do not start a window that would overlap it.
4. Run `docker compose stop` from `/Volumes/SSD/dev/projects/soul-sync`. That stops only this project's three containers.
5. Run the live test. Keep the window under an hour.
6. Close the window, even when the test failed: stop the test app with `kill -TERM`, confirm `pgrep -x slskd` prints nothing, run `docker compose start` from the same folder, and confirm with `docker compose ps` that all three containers run again. The automator starts a pipeline run as soon as it starts, so the next window waits for `pipeline_stage` to clear.
7. Log the window's start, end and result in the wiki's `decisions.tsv`.

After every delegate that opened a live window ends, whether it succeeded or failed, the orchestrator checks `docker compose ps` in the owner's checkout. If the stack is down, or the orchestrator finds it stopped outside a window it knows about, it sends a Neon subagent to close the window as step 6 says before anything else.

After cutover, the installed app holds the owner's Soulseek login instead of Docker. A post-cutover live window stops it instead:

1. Wait while `engine.log` shows a pipeline run in progress.
2. Stop the installed app with `kill -TERM` and confirm `pgrep -x slskd` prints nothing.
3. Run the live test. Keep the window under an hour.
4. Stop the test app with `kill -TERM` and confirm `pgrep -x slskd` prints nothing, even when the test failed.
5. Relaunch the installed app from the shell with `nohup /Applications/SoulSync.app/Contents/MacOS/soulsync >/dev/null 2>&1 &`, never with `open`, as the plan's Phase 6 explains. Add `--background` only once the Phase 7 build is installed. The Phase 6 build does not know that flag.
6. After every delegate that opened a post-cutover window ends, whether it succeeded or failed, the orchestrator checks that `/Applications/SoulSync.app/Contents/MacOS/soulsync` is running and that `engine.log` shows a slskd login newer than the window's start. If either fails, it sends a Neon subagent to run steps 2, 4 and 5, so a stuck instance is stopped before the relaunch, and to wait for a fresh login in `engine.log` before it reports.

## When to stop

The owner approved on 2026-12-06 that the run continues without them: their own Soulseek account and playlists, live provider calls, and the cutover run and checked by agents. Do not ask the owner anything. Decide, log the decision in `decisions.tsv` and the wiki, and report it at the end.

Stop the run and report only for these:

1. A step would delete or overwrite the owner's music files, `data/songs.db` or a backup.
2. The cutover failed and its rollback also failed, so neither the Docker stack nor the new app syncs.
3. A phase still fails review after five rounds. After round three, send a Neon debugger with diagnosing-bugs and the attack-the-premise principle before the next fixer.

One case is a fallback, not a stop. When cutover step 5 rolls back because the app got a permission error on `/Volumes/SSD`, confirm that the Docker stack and the old app run again. Do not merge 6b. Finish Phase 7's code and PR, using Docker live windows for its live checks, and skip its install. The final report then gives the owner the exact steps left: cutover steps 1 and 3 to 6 into a fresh backup folder, because the app folder will have changed since the first backup, then 6b and the Phase 7 install. In step 4 the owner opens `/Applications/SoulSync.app` normally, so macOS asks them once for access to `/Volumes/SSD`.

Everything else continues, including a finding that the plan is wrong. Then choose the fix closest to the plan's goal, record the plan change in the plan's review log through a Neon docs writer, and carry on.

## Reporting to the owner

The owner has no software engineering background and is learning as the work goes. Use plain words.

The owner is away and reads the thread on return, so write for that reader.

- After each phase, post a short note in the thread: what got built, with a short real-world comparison, what the owner should know, and what comes next. A few sentences each.
- At the end, post one final report: what the app does now, how to use it, every decision taken without the owner with its reason, anything that failed or was skipped, and the owner's checks left for their return (a fresh macOS user account, a real sleep, the "Open at login" toggle, removing the stopped Docker containers).
- At once, in the thread: a hard stop under "When to stop", or a smoke test failure.
- Not per ticket.

## Notes by phase

- **Phase 0.** The crate split is a wide refactor. Sequence it as expand and contract, and run blast-radius on it. Write `CODING_STANDARDS.md` and `scripts/check.sh` early, because later tickets use them. Fix the verify skill's checkout and target paths in an early ticket, because the final ticket needs it. Generate the golden vectors with a script, never by hand.
- **Phase 1.** The secret store uses the 0600 file adapter in every mode, so rebuilds never raise Keychain prompts. Test the settings migration's three cases only with Rust tests on synthetic temp fixtures. The owner has no `config.json`: the app has always used its default root, `/Volumes/SSD/MUSIC/SoulseekSync`. Never open the app with that root or a copy of the owner's app data. The verify skill's own test library already sits on the boot volume, under `$TMPDIR`, so it covers the boot-volume temp folder rule.
- **Phase 2.** Research and prototype the slskd layout before the supervisor tickets. Set `signingIdentity` to `"-"`. Add the single-instance socket guard keyed by the data folder, the Docker slskd detection with `docker ps`, the SIGTERM handler and the other-slskd refusal. Live login tests run in a live window. Write ADR-0004.
- **Phase 3.** The architect skeleton comes first. Extend the verify skill so it can drive engine pages on the Tauri adapter. The engine's own tokio runtime and its utility-class threads start here.
- **Phase 4.** Run the deno spike before the source tickets. Copy one of the owner's real sources of each type from `data/songs.db`, opened read-only, into the test data folder. The title parser runs live against Anthropic. If Spotify returns a new refresh token, back up `data/.spotify_cache` and write the new token into it.
- **Phase 5.** The architect skeleton comes first. Write ADR-0005. Port F1 to F4 as Rust tests. Sleep and wake are tested through the debug command that simulates them. Measure the UI's responsiveness during a full run with benchmark-checklist. Live runs use only a three-track text file source in the test data folder, in a live window.
- **Phase 6.** Two PRs with a spec each. 6a includes the verify skill's new isolation check in `down.sh`. After 6a merges, one Neon subagent runs the plan's cutover steps 1 to 6 in order, including the rollback when needed, and reports each step's evidence. Then the orchestrator checks `docker compose ps` and `engine.log` itself. Run blast-radius on both PRs. 6b merges only after the switched app has completed a full pipeline run with no errors. 6b also removes the verify skill's Docker guard. If step 5 rolls back on a `/Volumes/SSD` permission error, follow the fallback under "When to stop".
- **Phase 7.** Prototype the window that frees its memory before building it, including the playback state report from the frontend to Rust. Measure memory with benchmark-checklist on the release build launched with `--background` on the test data folder, inside a post-cutover live window. Install the `.dmg` build over `/Applications/SoulSync.app` only after the Phase 7 PR merges, with the plan's backup and rollback steps. Skip the fresh macOS user account and the real sleep: the owner tests them on return.

## Kickoff prompt

The owner starts the implementing session with this message. Start the session in a T3 worktree from `origin/main`, with Claude Fable 5.2 at effort high.

```
You are the orchestrator for building the self-contained SoulSync app: the Rust sync engine that replaces the Docker stack, as docs/plans/self-contained-app.md lays out. I approved that plan on 2026-12-06.

Read docs/plans/self-contained-app-runbook.md in full before anything else, and follow it for the whole run. It names your role, the models, the skills for each step, the loop for each phase, the review gate, and the few hard stops.

Your job is coordination only. Every piece of work, including code, tests, docs, specs, tickets, research, spikes, merges, fixes and debugging, goes to a Gemini 4 Neon subagent at thought level xhigh through delegate_task. A fresh Claude Opus 5.5 subagent at effort high reviews each phase's pull request after Neon delivers it, and a phase merges only when that review passes.

Run the runbook's start-up checklist first, including the two smoke tests, then start Phase 0 and keep going phase by phase until Phase 7 is done. I'm away for the whole run and want to come back to a finished project, so don't ask me anything: decide, log the decision, and keep going. Stop only for the runbook's hard stops under "When to stop". Post a short note at the end of each phase and one final report, in plain language: I'm not a software engineer and I'm learning as we build.
```
