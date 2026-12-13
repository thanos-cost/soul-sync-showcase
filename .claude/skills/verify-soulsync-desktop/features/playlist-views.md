# Playlist views

A playlist page shows its tracks in a stream view (artwork, waveform, title, artist, format, time) or a compact table view. A filter field and format pills narrow the list. The view resets to stream when the page opens.

## Sub-features

- `view-stream` lists one row per track with a waveform and a play overlay.
- `view-table` shows the columns `#`, `Title`, `Artist`, `Album`, `Format`, `Time` and `Queue`.
- `view-switch` toggles between the two views.
- `view-filter` filters rows by text typed into `Filter tracks in crate...`.
- `view-format` filters rows with the `All`, `FLAC`, `MP3` and `AIFF/Other` pills.

## How to get to it (user POV)

- Open any playlist (see `library-navigation.md`).
- Choose `Stream` or `Table` in the view switch at the top right of the track list.
- Type in the filter field or choose a format pill.

## Driving it with drive.mjs

Preconditions:

- A playlist with at least 2 tracks is open. Run `node $S/drive.mjs wait 'label=Playlist view mode'`.

- **Read stream rows.** Run `node $S/drive.mjs rows`. `view` is `stream`, and each row text reads `<nn> <title> <artist> · <album> <format spec> <m:ss>`. Run `node $S/drive.mjs snap views-stream`.
- **Switch to table.** Run `node $S/drive.mjs click 'css=[aria-label="Playlist view mode"] >> text=Table'`. `rows` shows `view` `table`, `headers` `["#","TITLE","ARTIST","ALBUM","FORMAT","TIME","QUEUE"]`, and one `cells` array per track. Run `node $S/drive.mjs snap views-table`.
- **Filter by text.** Run `node $S/drive.mjs fill 'css=input[placeholder="Filter tracks in crate..."]' '<word from one title>'`. `rows` lists only the matching tracks. Clear it with `fill ... ''` and all rows return.
- **Filter by format.** Run `node $S/drive.mjs click 'text~=MP3 ('`. `rows` lists only MP3 tracks. Return with `click 'text~=All ('`.
- **Switch back.** Run `node $S/drive.mjs click 'css=[aria-label="Playlist view mode"] >> text=Stream'`. `rows` shows `view` `stream`.

## Gotchas

- Table headers are uppercase on screen through CSS, and `rows` returns them as shown.
- Below the `md` breakpoint the Album column hides. `rows` drops hidden cells, so the cell count depends on window width.
- The `Queue` cell is empty text because it holds icon buttons that appear on hover.
- On `/listen`, `rows` returns `view: none`. It reads the open playlist only.
- Opening another playlist resets the view to stream. Nothing persists the choice.
