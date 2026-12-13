# Library navigation

The Listen page shows every playlist folder as a crate card, and the sidebar lists the same playlists with track counts. Choosing a playlist opens its detail page at `/listen/<playlist id>`.

## Sub-features

- `nav-grid` shows one crate card per playlist with track count, duration and size.
- `nav-sidebar` lists every playlist in the sidebar with its track count.
- `nav-open-sidebar` opens a playlist from the sidebar.
- `nav-open-card` opens a playlist from its crate card.
- `nav-back` returns to the grid from a playlist.

## How to get to it (user POV)

- The app opens on `/listen`.
- Choose a playlist name in the sidebar.
- Choose a crate card on the Listen page.
- Choose `All Playlists` in the sidebar to return.

## Driving it with drive.mjs

Preconditions:

- Baseline from `README.md`. The route is `/listen`.

- **Read the grid.** Run `node $S/drive.mjs read`. `heading` is `Crates & Playlists`. `sidebarPlaylists` lists every test playlist, and `main` starts with `LOCAL LIBRARY Crates & Playlists <n> crates · <m> tracks`. Run `node $S/drive.mjs snap nav-grid`.
- **Open from the sidebar.** Run `node $S/drive.mjs click 'css=aside >> text=<playlist>'`, then `node $S/drive.mjs wait 'label=Playlist view mode'`. `read` shows `route` `/listen/<16 hex>` and `heading` `<playlist>`, and that sidebar entry has `active: true`.
- **Back to the grid.** Run `node $S/drive.mjs click 'label=All Playlists'`. `read` shows `route` `/listen`.
- **Open from a card.** Run `node $S/drive.mjs click 'css=main >> label=<playlist>'`, which matches the card title through its `title` attribute. Expect the same detail page as the sidebar path.

## Gotchas

- `text=<playlist>` alone matches both the sidebar entry and the crate card, so the command fails with 2 matches. Scope it with `css=aside >> ` or `css=main >> `.
- Sidebar entries read as `<name> <count>` (for example `Float 3`) because the count badge sits inside the link.
- `Choose Folder` on the Listen page opens a native folder picker. The safety guard blocks it, and the picker could point the app at the music library.
- `Rescan` is allowed. It rescans the test library only.
