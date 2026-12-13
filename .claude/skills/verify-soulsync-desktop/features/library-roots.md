# Library roots on Settings

The Settings page shows the desktop app's explicit dest root and optional share root as read-only path fields, with `Choose Folder...` for each root, `Clear` for the share root, an explicit unset state when unconfigured, and a status badge driven by `dest_available`. The page never offers free-text path entry for library roots and contains no "SSD" labels or `/Volumes/SSD` placeholders.

## Sub-features

- `roots-display` shows `#desktop-dest-root` and `#desktop-share-root` as read-only inputs with `Not set` when unconfigured and `Dest Root Available`, `Dest Root Unavailable`, or `Dest Root Not Set` in the status badge.
- `roots-set-guarded` sets a dest root or share root inside `$VERIFY_DIR` through `drive.mjs set-root`, which calls the same Tauri command behind `Choose Folder...` after the host path guard validates the canonical path.
- `roots-refuse-outside` refuses any path outside `$VERIFY_DIR`, any unresolvable path, any symlink escaping `$VERIFY_DIR`, and any blocked click or fill on root controls while leaving the app's root config unchanged.
- `roots-clear-share` clears the optional share root by clicking `label=Clear share root` on Settings or running `drive.mjs set-root share --clear`.

## How to get to it (user POV)

- Choose `Settings` in the sidebar to open `/settings`.
- Inspect the **SoulSync Mac Desktop App** card at the top of the page.
- Choose `Choose Folder...` beside **Dest Root** or **Share Root (Optional)** to pick a folder through the native macOS dialog, or choose `Clear` beside **Share Root (Optional)** to remove the share root.

## Driving it with drive.mjs

Preconditions:

- Baseline from `README.md`, with `$S/doctor.sh` confirming both `Tauri root guard active in page` and `backend verify root limit active`.
- Create any extra test share folder inside `$VERIFY_DIR` (for example `$VERIFY_DIR/share-test`), never outside it.

- **Inspect Settings.** Run `node $S/drive.mjs click 'css=aside >> text=Settings'`, then `node $S/drive.mjs wait 'css=#desktop-dest-root'`. Confirm `#desktop-dest-root` and `#desktop-share-root` are read-only, no `Apply` buttons appear beside them, the badge reads `Dest Root Available`, and the page text has zero matches for `SSD` or `/Volumes/SSD`. Run `node $S/drive.mjs snap settings-roots-initial`.
- **Confirm blocked controls.** `click 'label=Choose dest root folder'`, `click 'label=Choose share root folder'`, and `fill 'css=#desktop-share-root' '/tmp'` all exit 1 with a guard refusal.
- **Refuse an outside folder.** Attempt `node $S/drive.mjs set-root share <outside-folder>` (use a fresh empty folder under `/Volumes/SSD/dev/soulsync-testdata/`, never a music folder). Expect exit 1 with an error stating the path is outside the verify temp area, and confirm `get_library_root_config` is unchanged.
- **Set a share root inside `$VERIFY_DIR`.** Create `$VERIFY_DIR/share-test` and run `node $S/drive.mjs set-root share "$VERIFY_DIR/share-test"`. Expect exit 0 with `share_root` equal to the canonicalized path of `$VERIFY_DIR/share-test`. Settings refreshes on the `rescan` event so `#desktop-share-root` shows the path and `label=Clear share root` becomes enabled. Run `node $S/drive.mjs snap settings-share-set`.
- **Clear the share root through the UI.** Run `node $S/drive.mjs click 'label=Clear share root'`. Expect `#desktop-share-root` to return to empty (`Not set`), `label=Clear share root` to return to disabled, and `get_library_root_config` to report `share_root: null`. Run `node $S/drive.mjs snap settings-share-cleared`.

## Gotchas

- `Choose Folder...` opens a native macOS folder picker that `drive.mjs` cannot drive and the safety guard blocks. Use `drive.mjs set-root` for paths inside `$VERIFY_DIR`.
- `drive.mjs set-root` and app UI calls pass through `root-guard.mjs` on `server.mjs` as a first layer, pinned to the canonical `$VERIFY_DIR` at startup. `eval` is not guarded in the page because code inside `eval` can reach the real Tauri bridge directly. The debug-only Rust backend limit (`SOULSYNC_VERIFY_ROOT_LIMIT`) pins `$VERIFY_DIR` at startup, stops the test app from taking a library root outside `$VERIFY_DIR` through any app action (including UI controls, commands called through `eval`, and roots already stored in the settings table or `config.json`). Unresolvable paths, symlinks pointing outside `$VERIFY_DIR`, and a moved or swapped `$VERIFY_DIR` fail closed in both layers. It is not a defense against deliberate file system tampering between scans.
- Remove any temporary outside folder you created under `/Volumes/SSD/dev/soulsync-testdata/` after the refusal check.
