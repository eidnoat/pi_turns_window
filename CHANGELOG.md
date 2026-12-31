# Changelog

## 0.0.3

- Published to npm as `pi-turns-window` (eligible for the Pi package gallery via the `pi-package` keyword).
- Finalized README install instructions (npm install is now the primary path).

## 0.0.2

- Renamed the GitHub repository from `pi_turns` to `pi_turns_window` and updated repository/homepage/bugs URLs plus install instructions.
- No functional changes.

## 0.0.1

- Initial standalone release of `pi-turns-window`, extracted from `private_pi`:
  - `/turns` overlay window listing active-branch user/assistant turns with search, stars, Markdown viewer, and copy.
  - Preserves ordered thinking and tool calls/results per turn; collapsed by default with `Tab`/`→`/`]` next focus, `Shift+Tab`/`←`/`[` previous focus, `Space` fold, `e` fold all.
  - Full-content search (text-first, auto-expand hidden matches with section-scoped locate, header fallback beyond display caps).
  - Context-aware `c` copy (reply text / focused block / whole-turn fallback), `C` whole-turn transcript, `app.message.copy` follows `c`; copy is uncapped.
  - Display caps (6000 chars / 120 lines per expanded section) for responsiveness; atomic stars persistence in `~/.pi/agent/turns-stars.json`.
  - 73 unit tests with `node --test` and strict `tsc --noEmit`.
