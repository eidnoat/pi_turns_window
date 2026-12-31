# pi-turns-window

A read-only browser for the current [Pi](https://pi.dev) session, shown in a centered overlay window.

It lists every **user** prompt and the full **assistant** reply of the active branch, lets you search across all preserved content, star turns for later, read answers as Markdown, and expand the model's **thinking** and **tool calls / results** (collapsed by default). It never moves the session leaf and never writes session JSONL.

```text
╭──────────────────────────────────────────────────────────────────────────────╮
│ ▎ Turns                                                     2 / 12  ★ 1     │
├──────────────────────────────────────────────────────────────────────────────┤
│ / type to search…                                                            │
├──────────────────────────────────────────────────────────────────────────────┤
│ ▎ PI   12:04  ● ★ Renders thinking / tool / text blocks in order…            │
│   YOU  12:05      expand the second tool output too                           │
│   PI   12:06      sure, here are the expanded args and result…                │
│                                                                           ┃ │
├──────────────────────────────────────────────────────────────────────────────┤
│ ↑/↓ j/k move · enter open · / search · s star · f starred · g/G · esc close  │
╰──────────────────────────────────────────────────────────────────────────────╯
```

Viewer with collapsed thinking / tool blocks:

```text
╭──────────────────────────────────────────────────────────────────────────────╮
│ ▎ PI · 12:04 · Turn 2/12 · thinking 1 · tools 3                     1–18 / 42 │
├──────────────────────────────────────────────────────────────────────────────┤
│  Here is the final answer ... (text block, always visible Markdown)          │
│                                                                              │
│  ▸ Thinking · 1.2k chars                                                     │
│  ▸ ✓ bash · npm test · 1.4s                                                  │
│  ▾ ✓ bash · ls -la · 0.02s                                                   │
│    $ ls -la                                                                  │
│    total 32 ...                                                              │
│    … truncated · 12000 chars total (c copies full text)                      │
│  ▸ ✗ read · missing.ts · 20ms                                                │
├──────────────────────────────────────────────────────────────────────────────┤
│ tab/⇧tab focus · space fold · e all · c copy · ↑/↓ j/k scroll · enter/esc back│
╰──────────────────────────────────────────────────────────────────────────────╯
```

## Features

- **Centered overlay window** — opens above Pi without leaving the editor; fixed height across the list and viewer, rounded borders, scrollbar, selected-row highlight, and full terminal-width safety (CJK, emoji, ANSI).
- **Active-branch turns** — merges consecutive assistant fragments between two user prompts into one turn; shows `YOU` / `PI` badges, timestamps, latest marker `●`, and stars `★`.
- **Collapsed thinking / tool blocks** — preserves the model-side thinking text and ordered tool calls with their arguments and `toolResult` output. All thinking/tool blocks start collapsed inside the viewer and expand on demand.
- **Live full-content search** — `/` filters by user/assistant text, thinking, tool name, arguments, and tool output; text matches take precedence, hidden-block matches auto-expand and scroll to the matching section; hidden-block hits show a matching snippet (`thinking: …` / `tool: …` / `bash: …`) in the list.
- **Markdown viewer** — text blocks render as Markdown with the active theme; thinking/tool bodies render as wrapped plain text (no extra Markdown parsing) with `thinkingText` / `toolOutput` / `error` colors.
- **Copy** — `c` copies the reply text (or the focused block's full content), `C` copies the whole turn as a readable transcript including thinking/tools; `app.message.copy` (`ctrl+x` by default) follows `c`. Copy is never truncated.
- **Stars** — `s` stars/unstars a turn, `f` filters starred-only; stars persist per session in `~/.pi/agent/turns-stars.json` (respects `PI_CODING_AGENT_DIR`), written atomically via temp file + rename with serialized writes.
- **Safe by design** — read-only: no session JSONL writes, no leaf moves, no tool re-runs. Terminal escapes/control characters are stripped before rendering and copying; display truncation caps extreme thinking/tool output (see [Display caps](#display-caps)) while copy keeps full content.

## Requirements

- [Pi](https://pi.dev) with TUI support (verified against `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` 1.12.0).
- Node.js 22+ (for development/tests; Pi supplies the runtime).
- Interactive TUI mode — in non-TUI modes (e.g. print/RPC) `/turns` only reports that the window requires TUI.

## Install

From npm (after publishing):

```bash
pi install npm:pi-turns-window
```

From GitHub / a local clone:

```bash
pi install git:github.com/eidnoat/pi_turns_window
pi install git:github.com/eidnoat/pi_turns_window@v0.0.1
pi install ./pi_turns_window
```

Or load the extension for one invocation without adding it to settings:

```bash
pi -e ./extensions/turns/index.ts
```

Run `/reload` after installing/updating while Pi is open. Then run `/turns`.

## Usage

### List view

| Key | Action |
| --- | --- |
| `↑`/`↓` or `j`/`k` | Move selection |
| `PgUp`/`PgDn` | Move by one page |
| `g` / `G` | First / last turn |
| `Enter` | Open the selected turn in the viewer |
| `/` | Enter live search (available in the full layout; type to filter, `Esc` clears and leaves search) |
| `s` | Star / unstar the selected turn |
| `f` | Toggle starred-only filter (stacks with search) |
| `Esc` | Clear the active query first; otherwise close the window |

While searching: `↑`/`↓`/`PgUp`/`PgDn` still move the selection, `Enter` opens the selected turn, `Esc` clears the query and leaves search. The search input uses Pi's `Input` component (cursor editing, paste, IME cursor marker). Re-entering `/` prefills the current query.

### Viewer

| Key | Action |
| --- | --- |
| `↑`/`↓` or `j`/`k` | Scroll one line |
| `PgUp`/`PgDn` | Scroll one page |
| `g` / `G` | Top / bottom |
| `Tab`, `→`, `]` | Focus next collapsible block (cycle includes an unfocused stop) |
| `Shift+Tab`, `←`, `[` | Focus previous collapsible block |
| `Space` | Expand / collapse the focused block |
| `e` | Expand all collapsible blocks of the current turn, or collapse all if any is expanded |
| `c` | Copy: focused block's full content, otherwise the reply text (falls back to the whole-turn transcript for turns with no text) |
| `C` | Copy the whole turn as a readable transcript |
| `ctrl+x` (`app.message.copy`) | Same as `c` |
| `Enter` / `Esc` | Back to the list (query and expanded state are preserved) |

- Focused headers are highlighted with the list selection style (`▎` + `selectedBg` + accent).
- Changing focus scrolls the focused header into view; `Space`/`e` keep the focused header anchored on the same screen row where possible.
- With zero collapsible blocks (user turns, text-only assistant turns), `Tab`/`Space`/`e` are no-ops, fold hints are omitted, and `C` copies the same text as `c`.

### Collapsed block headers

- Thinking: `▸ Thinking · 1.2k chars` (`n chars` under 1000, otherwise `X.Xk chars`). Expanded body is plain wrapped text styled with `thinkingText`.
- Tool: `▸ <status> <name> · <summary> · <duration>`:
  - status: `✓` (success, `success` color), `✗` (error result, `error` color), `…` (no result yet, `dim`);
  - duration: `<1000ms` as e.g. `20ms`, otherwise e.g. `1.4s`;
  - summary falls back through: `bash` first line of `command`; `read`/`write`/`edit` `path` then `file_path`; other tools compact JSON; empty args → `(no args)`; summary is capped to 2000 chars before sanitizing;
  - header truncation order is summary → duration, preserving `▸/▾`, status glyph, and tool name; focused prefixes count toward the width budget.
- Expanded tool body (no synthetic sub-headers, so search cannot falsely match labels):
  1. arguments: `$ <command>` for valid `bash` commands, otherwise pretty-printed JSON (or `(no args)`);
  2. if the tool has a result: one blank separator line, then output text (`error` color when `isError`, otherwise `toolOutput`), or `(no output)` when the sanitized result is empty.

### Display caps

Expanded bodies cap each section at **6000 characters** and **120 wrapped lines** (whichever is reached first). When truncated, a dim line is appended:

```text
… truncated · 12000 chars total (c copies full text)
```

Copy (`c` on a focused block / `C`) always uses the full uncapped content.

### Search semantics

- Search covers: user/assistant text, thinking text, tool name, tool summary, tool arguments (formatted display text), and tool result text.
- Query and indexed fields are normalized with the same whitespace-collapsing sanitizer; matching is case-insensitive.
- Matching is per field, never across block or field boundaries (a query like `alpha beta` will not match `alpha` in text plus `beta` in thinking).
- Precedence when opening a turn from search:
  1. **Text first**: if the turn's reply text contains the query, the viewer does not auto-expand anything and scrolls to the first matching rendered text line (fallback: that text block's first line).
  2. Otherwise the first matching collapsible block (in block order; fields checked as `name` → `summary` → `args` → `result`, or `thinking`) is auto-expanded and focused, and the viewer scrolls to the matching line inside that section.
  3. If the match lies beyond the display cap (or wraps across lines so no single line contains it), the viewer scrolls to that block's header; the block is still expanded and focused.
- `(no args)`, `(no output)`, blank separator lines, truncation notices, and block headers are never indexed or used for line location.

### Copy formats

- `c` with no focused block: copies the reply text (`turn.text`); for a turn with no text it falls back to the whole-turn transcript.
- `c` with a focused thinking block: copies its cleaned text (ANSI/control chars stripped, leading `Thinking:` label removed only when extracted from session entries).
- `c` with a focused tool block — `toolBlockText`:

```text
<name>: <summary>
<formatted args or (no args)>
--- result[ (error)][ <duration>] ---
<result text or (no output)>
```

  The `--- result ... ---` section is omitted when the tool has no result.
- `C`: whole turn in chronological block order, separated by blank lines:

```text
[Thinking]
...

reply text

[Tool]
bash: npm test
$ npm test
--- result 1.4s ---
ok 3 tests
```

  Turns with only text blocks copy `turn.text` for `C` as well.
- Copy feedback (`✓ copied` / `copy failed`) appears on the right side of the footer; handled keys (`Tab`/`←`/`→`/`[`/`]`, `Space`, `e`, scroll keys, `c`/`C`/`ctrl+x`, back) clear it. Unhandled keys and pending copy operations do not disturb the deferred search scroll or focus anchor.

## Data model & persistence

- **Source**: `ctx.sessionManager.getBranch()` (active branch only) entries of type `message` (or bare message objects). Non-message entries (`compaction`, `custom`, etc.) are ignored.
- **Turn splitting**: a `user` message starts a new turn; consecutive `assistant` messages are merged into the same turn until the next `user`. A `toolResult` message attaches by `toolCallId` to a tool call in the current turn (last duplicate wins; empty/missing ids, unmatched results, and results arriving after a user turn are ignored).
- **Preserved blocks** on assistant turns (`Turn.blocks`):
  - `text` — non-empty trimmed text blocks (also concatenated into `turn.text` with `\n\n` for the list preview/search/turnId compatibility);
  - `thinking` — text from `block.thinking` (provider fallback `block.text`), ANSI/control-stripped, leading `Thinking:` label removed, empty/prefix-only skipped;
  - `tool` — `id`, sanitized `name` (fallback `"tool"`), `arguments`, and optional `result` (`text` sanitized while preserving indentation, `isError`, `durationMs`).
- **Backwards compatibility**: `Turn.blocks` is optional for hand-built fixtures/turns; the window normalizes missing blocks to a single text block. `turnId` for turns with text is byte-identical to previous versions (`role:timestamp:first-80-sentinel-chars`), so existing stars stay valid. Turns with no text derive a deterministic bounded id from their blocks.
- **Stars**: stored in `<agentDir>/turns-stars.json` (default `~/.pi/agent/turns-stars.json`, honors `PI_CODING_AGENT_DIR`), keyed by session file path, session id, or `"ephemeral"`. Format: `{ "<sessionKey>": ["<turnId>", ...] }`. Writes are serialized, validated (plain object + string arrays), and atomic (temp file + rename); only `ENOENT`/corrupt JSON reset the map, other filesystem errors abort without overwriting. Empty sets delete the session key. Stars for turns on other branches are preserved on save but not counted in the window title.
- **Read-only guarantee**: `/turns` never moves the session leaf, never appends to session JSONL, and never mutates transcript state. `/tree` remains the tool for branching.

## Layout

```text
pi_turns_window/
├── package.json                 # pi package manifest (pi.extensions → extensions/turns/index.ts)
├── tsconfig.json
├── extensions/
│   └── turns/
│       ├── index.ts             # /turns command wiring, overlay options
│       ├── core.ts              # extraction, formatting, search helpers, stars persistence
│       └── window.ts            # TurnsWindow overlay component (list/viewer, layout, input)
├── tests/
│   └── turns.test.mjs           # node --test suite (core + stars + window rendering/state)
├── CHANGELOG.md
├── LICENSE
└── README.md
```

## Development

```bash
npm install
npm run typecheck        # tsc --noEmit
npm test                 # node --test tests/turns.test.mjs
```

TypeScript files use erasable syntax only (no enums/parameter properties) so Node 22+ can import them directly with built-in type stripping during tests. The test suite (73 tests) covers block extraction/attachment/sanitization, formatting helpers, turnId compatibility, stars persistence and atomic error handling, layout tiers and exact width/height invariants across terminal sizes, search precedence/auto-expand/caps, copy semantics, focus/fold/scroll anchors, Kitty CSI-u + legacy keys, and defensive sanitization.

Load the extension ad hoc inside Pi:

```bash
pi -e ./extensions/turns/index.ts
```

Then run `/turns`. Use `/reload` after edits when installed as a local/git package.

## Limitations / Non-goals

- No mouse interaction (keyboard only), no cross-session search, no session-tree browser (`/tree` covers branching), no tool re-run or editing, no persisted fold state across window instances.
- Does not display `system` messages or `custom` entries; tool calls/thinking are only those stored in assistant message content.
- Very large sessions build search indexes lazily on first non-empty query; display caps keep expanded rendering bounded while copy remains complete.
- Concurrent Pi processes writing `turns-stars.json` are last-write-wins (atomic rename prevents JSON corruption but does not lock across processes).
- Display width relies on `@earendil-works/pi-tui`'s `visibleWidth`; terminals that treat East Asian ambiguous symbols (`●`, `★`, `▎`, `⇧`) as double width may misalign borders — the same trade-off as other Pi TUI components.

## Credits

Semantics and interaction model are inspired by [FarL1/pi-turns](https://github.com/FarL1/pi-turns) (MIT). This is an independent implementation and restyling using Pi's native overlay, `Input`, `Markdown`, theme tokens, and width utilities, extended with collapsible thinking/tool blocks.

## License

MIT — see [LICENSE](LICENSE).
