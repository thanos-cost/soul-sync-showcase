# Onboarding on a fresh install

A fresh install walks the user through a first-run window inside the main window: the Soulseek account, the library folders, the optional keys, a port forwarding note and a Finish step. It shows while the settings hold no dest root and no recorded completion, so the owner's installed app, which has a dest root, never shows it. Written from spec #136 and tickets #147 and #148, and proven on the #147 code on 2026-12-12 (steps 1 to 3 and Finish). The port forwarding step comes from #148, which was not merged into this branch when this note was written: #151 reads this note against the merged code.

## Sub-features

- `onboarding-soulseek` saves the account and turns the built-in engine on.
- `onboarding-folders` shows the library folder, the share folder and the downloads folder.
- `onboarding-keys` shows the Anthropic, Discogs and Spotify fields, all skippable.
- `onboarding-port` shows the listen port and the forwarding note (#148).
- `onboarding-finish` records completion and opens `/listen`.

## How to get to it (user POV)

- Install SoulSync on a Mac that has no SoulSync data folder, and open it. The window opens on "Welcome to SoulSync" with the step counter, for example "STEP 1 OF 5".
- Each step has Continue. The keys step also has Skip. Every choice can be changed later in Settings.

## Driving it with drive.mjs

Preconditions: use a new folder under `$CARGO_TARGET_DIR` for the data folder, never `/Volumes/SSD/dev/soulsync-testdata/`, and the stub slskd, so the fake account meets no Soulseek server. Never type the owner's Soulseek username or password, here or anywhere in a verify run.

```bash
export SOULSYNC_VERIFY_DIR="$CARGO_TARGET_DIR/verify-scratch"
$S/up.sh --test-data --data-dir "$CARGO_TARGET_DIR/verify-onboarding-data" --fresh-install --stub-slskd
```

`up.sh` refuses `--fresh-install` without `--test-data --data-dir`, on the shared test data folder, and on a folder that holds files. `doctor.sh` passes with `app dest_root is unset (fresh install: onboarding sets it)` and `slskd is the stub`. `read` shows `STEP 1 OF 5 Welcome to SoulSync Soulseek account`.

1. **Soulseek account.**
   - `fill 'label=Soulseek username' soulsync-verify-fake-<n>` and `fill 'label=Soulseek password' not-a-real-password`. Both fills answer `[REDACTED]`.
   - `click 'text=Save and log in'`. The page shows an engine status block. With the stub slskd, and on a Mac where the owner's own slskd runs, it reads `Refused ... Another slskd process is already running on this Mac`. That refusal means no login can happen. The block appears only while the built-in engine is on, which saving turned on.
   - Continue is enabled once the password is saved: `click 'text=Continue'`. The step does not wait for the login.
2. **Library folders.** The folder buttons (`label=Choose library folder` and the other two) open a native folder dialog, and `click` refuses them. Set the dest root before you enter the step, while step 1 is still showing: `node $S/drive.mjs set-root dest "$SOULSYNC_VERIFY_DIR/library"`. The step reads the dest root when it opens, so `outline` then shows `label=Library folder` with that path, `label=Share folder` empty and `label=Downloads folder` with `<data folder>/slskd/downloads`, and Continue is enabled. A dest root set while the step is already showing is not read again.
3. **Optional keys.** `outline` lists `label=Anthropic API key`, `label=Discogs personal access token`, `label=Spotify Client ID`, `label=Spotify Client Secret`, their Save and Clear buttons, `text=Connect Spotify`, `text=Skip` and `text=Continue`. Never click Connect Spotify, and never type a real key. `click 'text=Skip'` saves nothing.
4. **Port forwarding (#148).** `read` shows the note, that SoulSync works without a forwarded port, and, with the data folder override that every `--test-data` run has, `The port appears once SoulSync is logged in to Soulseek` while slskd is not logged in. Without the override it would show `Soulseek listen port: 50300`. slskd 0.26.2 reports no reachability, so the step shows none (#137 verdict). `click 'text=Continue'`.
5. **Finish.** `read` shows `SoulSync is set up`. `click 'text=Finish'`. The page opens `/listen` with the shell and `eval 'return await window.__TAURI_INTERNALS__.invoke("get_onboarding_due")'` answers `false`. `snap onboarding-finished`.

After each step run `read`, take a `snap onboarding-<step>`, and save `status`. Then run `doctor.sh`: with the dest root set it passes with `app dest_root is <test library>`. End with `down.sh`.

## Gotchas

- Without `--fresh-install`, `up.sh` sets the dest root after the page connects, and the page, which read "onboarding due" on load, would still show onboarding. `up.sh` reloads the page after it sets the root, so a normal run shows the shell. A `--background` launch on an unconfigured folder shows onboarding at `tray open` for the same reason.
- `set-root` is the only way to choose a folder: the native dialog behind `Choose Folder...` is out of reach, and `click` refuses those buttons with a safety guard message.
- The password field is cleared on every submit, and the page shows no password again. The step's help text says the password goes to the app's private secret store.
- The engine switch is on after step 1 on its own: "Saving turns on the built-in engine". With the stub slskd it never logs in, and `tray run-now` queues a run that never starts. `down.sh` ends it.
- The step counter reads `OF 5`: Soulseek account, folders, keys, port forwarding and finish.
- Not shown by this skill: a real Soulseek login, a username that a Soulseek server registers on first login, the router's port forwarding, and onboarding in a fresh macOS user account (left for the owner).
