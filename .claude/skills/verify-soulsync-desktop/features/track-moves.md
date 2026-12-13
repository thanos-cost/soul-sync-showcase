# Track moves

The owner drags a track, or every selected track, from a playlist onto a folder in the Finder pane. The file moves on disk into that folder with its bytes, xattrs, Finder tags and dates. The track leaves its old playlist and joins the folder's playlist, and a playing track keeps playing.

## Sub-features

- `move-drag-stream` drags one stream row by its title or cover onto a folder row.
- `move-drag-selection` drags a selected table row, which carries every selected row.
- `move-playing` moves the playing track. The audio element keeps its old URL, which the old track ID still serves.
- `move-collision` refuses a move when the target folder already holds a file with that name, ignoring case, and shows a toast that names the track.

## How to get to it (user POV)

- Open a playlist. Open the Finder pane with the folder button in the media dock.
- Drag a track's title or cover in stream view, or a row in table view, onto a folder in the pane.
- To move several tracks, select them first: Cmd-click rows, or tick the checkbox at the start of a table row. Then drag any selected row.

## Driving it with drive.mjs

Preconditions:

- A playlist is open in stream view and the dock is muted.
- The Finder pane is open: `node $S/drive.mjs click 'label=Toggle Finder pane'`. Folder rows match `css=aside[aria-label="Finder pane"] >> text=<folder name>`.
- Record the file's metadata before the move: `shasum -a 256`, `stat -f '%i %SB %Sm'`, and `xattr -l` on the file in `$SOULSYNC_VERIFY_DIR/library/<playlist>/`.

- **Drag one track.** Run `node $S/drive.mjs drag 'css=main >> text=<title>' 'css=aside[aria-label="Finder pane"] >> text=<folder>'`. Expect `started: true`, `types: ["application/x-soulsync-track-ids"]` and `accepted: true`. Then `rows` no longer lists the track, and the file sits in `$SOULSYNC_VERIFY_DIR/library/<folder>/` with the same hash, inode, birth and modification times, and xattrs.
- **Drag a selection.** Switch to table view. Run `node $S/drive.mjs click 'label=Select <title>'` for each track, then drag one selected row: `node $S/drive.mjs drag 'css=main table >> text=<title>' '<folder row>'`. Every selected file moves.
- **Move the playing track.** Play a track, run `audio`, drag it to another folder, and run `audio` twice about 3 s apart. Expect the same `src`, `paused: false` and a growing `currentTime`. Open the target folder's playlist and click the moved row's waveform to seek. `audio` then shows the new `currentTime` and still plays, which proves the old track ID serves range requests from the new path.
- **Collision.** Put a file with the same name, in any case, into the target folder on disk, then drag. The move reads the folder on disk, so no rescan is needed. Run `snap` right after the drag: it shows the toast `Could not move "<title>" to "<folder>": A file with that name is already in the target folder`. Both files stay.

## Gotchas

- The `drag` op dispatches synthetic DOM drag events. It proves the page's handlers in WKWebView. It cannot prove that a real mouse drag reaches them with `dragDropEnabled: false`, and it cannot drag files in from macOS Finder. Ask the owner to try both by hand.
- `rows` refreshes only after the `library:changed` event refetches the playlist. Run `wait` on the new state, or read twice, before you call a move missing.
- Stream view hides the select checkbox until hover, and `:hover` does not apply to synthetic events. Select rows in table view, where the checkbox is only transparent.
- Toasts sit outside `<main>`, so `read` does not show them, and they close after 4 s. Take the `snap` in the same shell command as the `drag`.
