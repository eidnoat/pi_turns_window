import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Input, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import {
	extractText,
	formatWhen,
	highlightMatches,
	loadStars,
	matchesQuery,
	moveSelection,
	pickerWindow,
	previewLine,
	roleBadge,
	sanitizePlainText,
	saveStars,
	starsFilePath,
	toggleStar,
	turnId,
	turnsFromEntries,
	visibleSlice,
	waitForStarWrites,
	previewPlainText,
	sanitizeMarkdownText,
	turnIdFromPlain,
	normalizeQuery,
	hasArgs,
	formattedArgs,
	argsSearchText,
	toolSummary,
	sanitizeThinkingText,
	extractToolResultText,
} from "../extensions/turns/core.ts";
import {
	TurnsWindow,
	bodyHeightFor,
	layoutFor,
	listColumns,
	markdownThemeFrom,
} from "../extensions/turns/window.ts";

// --- Fixtures --------------------------------------------------------------

const plainTheme = {
	fg: (_color, text) => text,
	bg: (_color, text) => text,
	bold: (text) => text,
	italic: (text) => text,
	underline: (text) => text,
	strikethrough: (text) => text,
	style: (text) => text,
};

const ansiTheme = {
	fg: (_color, text) => `\x1b[36m${text}\x1b[39m`,
	bg: (_color, text) => `\x1b[44m${text}\x1b[49m`,
	bold: (text) => `\x1b[1m${text}\x1b[22m`,
	italic: (text) => `\x1b[3m${text}\x1b[23m`,
	underline: (text) => `\x1b[4m${text}\x1b[24m`,
	strikethrough: (text) => `\x1b[9m${text}\x1b[29m`,
	style: (text) => text,
};

const colorTheme = {
	fg: (color, text) => `[${color}]${text}[/]`,
	bg: (color, text) => `{${color}}${text}{/}`,
	bold: (text) => text,
	italic: (text) => text,
	underline: (text) => text,
	strikethrough: (text) => text,
	style: (text) => text,
};

const DEFAULT_KEYS = {
	"tui.select.up": ["up"],
	"tui.select.down": ["down"],
	"tui.select.pageUp": ["pageUp"],
	"tui.select.pageDown": ["pageDown"],
	"tui.select.confirm": ["enter"],
	"tui.select.cancel": ["escape", "ctrl+c"],
	"app.message.copy": ["ctrl+x"],
};

const KEY_DATA = {
	up: "\x1b[A",
	down: "\x1b[B",
	pageUp: "\x1b[5~",
	pageDown: "\x1b[6~",
	enter: "\r",
	escape: "\x1b",
	"ctrl+c": "\x03",
	"ctrl+x": "\x18",
};

function makeKeybindings() {
	return {
		matches(data, id) {
			const keys = DEFAULT_KEYS[id] ?? [];
			return keys.some((key) => KEY_DATA[key] === data);
		},
		getKeys(id) {
			return DEFAULT_KEYS[id] ?? [];
		},
	};
}

function makeTurns() {
	const now = Date.now();
	return [
		{ role: "user", text: "First question about alpha", timestamp: now - 4000 },
		{ role: "assistant", text: "First answer with alpha and beta", timestamp: now - 3000 },
		{ role: "user", text: "Second question about beta", timestamp: now - 2000 },
		{ role: "assistant", text: "Second answer with gamma", timestamp: now - 1000 },
	];
}

function makeWindow(overrides = {}) {
	const rows = overrides.rows ?? 30;
	const columns = overrides.columns ?? 100;
	const terminal = { rows, columns };
	const requests = [];
	let doneCount = 0;
	const copied = [];
	let savedStars = [];
	let copyError = overrides.copyError ?? false;
	const win = new TurnsWindow({
		tui: { terminal, requestRender: () => requests.push(1) },
		theme: overrides.theme ?? plainTheme,
		keybindings: overrides.keybindings ?? makeKeybindings(),
		done: () => {
			doneCount++;
		},
		turns: overrides.turns ?? makeTurns(),
		stars: overrides.stars ?? [],
		copyText:
			overrides.copyText ??
			(async (text) => {
				if (copyError) throw new Error("no clipboard");
				copied.push(text);
			}),
		saveStars: (ids) => {
			savedStars = [...ids];
		},
	});
	return {
		win,
		terminal,
		requests,
		copied,
		getDoneCount: () => doneCount,
		getSavedStars: () => savedStars,
		setRows: (value) => {
			terminal.rows = value;
		},
		setColumns: (value) => {
			terminal.columns = value;
		},
		setCopyError: (value) => {
			copyError = value;
		},
	};
}

async function flush() {
	await Promise.resolve();
	await Promise.resolve();
	await new Promise((resolve) => setImmediate(resolve));
}

function plain(text) {
	return stripTerminalSequences(text);
}

function findSelectedLine(lines) {
	const selected = lines.filter((line) => line.includes("\x1b[44m"));
	assert.equal(selected.length, 1, "exactly one selected row");
	return selected[0];
}

// --- core ------------------------------------------------------------------

test("extractText handles strings, blocks and ignores non-text blocks", () => {
	assert.equal(extractText("  hello  "), "hello");
	assert.equal(
		extractText([
			{ type: "text", text: "a" },
			{ type: "thinking", thinking: "no" },
			{ type: "toolCall", name: "bash" },
			{ type: "text", text: "b" },
		]),
		"a\n\nb",
	);
	assert.equal(extractText([{ type: "toolCall", name: "bash" }]), "");
	assert.equal(extractText(undefined), "");
});

test("turnsFromEntries merges assistant fragments and ignores non-message entries", () => {
	const turns = turnsFromEntries([
		{ type: "message", message: { role: "user", content: "first question", timestamp: 1 } },
		{
			type: "message",
			message: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "..." },
					{ type: "toolCall", name: "bash" },
				],
				timestamp: 2,
			},
		},
		{ type: "message", message: { role: "toolResult", content: [{ type: "text", text: "ignored" }], timestamp: 3 } },
		{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "part one" }], timestamp: 4 } },
		{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "part two" }], timestamp: 5 } },
		{ type: "compaction" },
		{ type: "custom", customType: "om" },
		{ role: "user", content: "raw user", timestamp: 6 },
	]);
	assert.deepEqual(
		turns.map((turn) => [turn.role, turn.text, turn.timestamp]),
		[
			["user", "first question", 1],
			["assistant", "part one\n\npart two", 2],
			["user", "raw user", 6],
		],
	);
});

test("turnsFromEntries accepts ISO timestamps and entry.timestamp fallback", () => {
	const turns = turnsFromEntries([
		{ type: "message", timestamp: "2026-01-02T03:04:05.000Z", message: { role: "user", content: "iso entry ts" } },
		{
			type: "message",
			message: { role: "assistant", content: "iso message ts", timestamp: "2026-01-02T03:04:06.000Z" },
		},
		{ type: "message", message: { role: "user", content: "raw fallback", timestamp: "2026-01-02T03:04:07.000Z" } },
		{ type: "message", message: { role: "assistant", content: "bad ts", timestamp: "not-a-date" } },
	]);
	assert.deepEqual(
		turns.map((turn) => [turn.text, turn.timestamp]),
		[
			["iso entry ts", Date.parse("2026-01-02T03:04:05.000Z")],
			["iso message ts", Date.parse("2026-01-02T03:04:06.000Z")],
			["raw fallback", Date.parse("2026-01-02T03:04:07.000Z")],
			["bad ts", 0],
		],
	);
});

test("matchesQuery is case-insensitive and consistent with sanitized text/queries", () => {
	assert.equal(matchesQuery("Hello World", "  world "), true);
	assert.equal(matchesQuery("Hello World", "zzz"), false);
	assert.equal(matchesQuery("Hello World", "   "), true);
	assert.equal(matchesQuery("foo\n\nbar", "foo bar"), true);
	assert.equal(matchesQuery("a\x1b[31mb\x1b[39m", "ab"), true);
	assert.equal(matchesQuery("foo  bar", "foo bar"), true);
});

test("toggleStar returns a new set and toggles membership", () => {
	const base = new Set(["a"]);
	const added = toggleStar(base, "b");
	assert.deepEqual([...added].sort(), ["a", "b"]);
	assert.deepEqual([...base], ["a"]);
	const removed = toggleStar(added, "a");
	assert.deepEqual([...removed], ["b"]);
});

test("formatWhen formats same-day and cross-day timestamps", () => {
	const now = new Date(2026, 0, 15, 18, 30, 0).getTime();
	const sameDay = new Date(2026, 0, 15, 9, 5, 0).getTime();
	const otherDay = new Date(2025, 11, 31, 23, 59, 0).getTime();
	assert.equal(formatWhen(sameDay, now), "09:05");
	assert.equal(formatWhen(otherDay, now), "12-31 23:59");
	assert.equal(formatWhen(0, now), "--:--");
	assert.equal(formatWhen(Number.NaN, now), "--:--");
	assert.equal(formatWhen(Number.POSITIVE_INFINITY, now), "--:--");
	assert.equal(formatWhen(1e20, now), "--:--");
});

test("sanitizePlainText strips ANSI and control characters and collapses whitespace", () => {
	assert.equal(sanitizePlainText("\x1b[31mred\x1b[39m\ttext\nnow"), "red text now");
	assert.equal(sanitizePlainText("  a   b  "), "a b");
});

test("previewLine respects display width for CJK/emoji/ANSI and tiny limits", () => {
	assert.equal(previewLine("short", 10), "short");
	assert.equal(previewLine("\u4e2d\u6587\u6d4b\u8bd5abc", 5), "\u4e2d\u6587…");
	assert.equal(visibleWidth(previewLine("\u4e2d\u6587\u6d4b\u8bd5abc", 5)), 5);
	assert.equal(previewLine("😀😀😀", 5), "😀😀…");
	assert.equal(previewLine("\x1b[31mred\x1b[39m text", 20), "red text");
	assert.equal(previewLine("abc", 0), "");
	assert.equal(previewLine("abc", 1), "…");
	assert.equal(previewLine("abcdef", 3), "ab…");
});

test("highlightMatches splits case-insensitive matches", () => {
	assert.deepEqual(highlightMatches("Alpha beta ALPHA", "alpha"), [
		{ text: "Alpha", match: true },
		{ text: " beta ", match: false },
		{ text: "ALPHA", match: true },
	]);
	assert.deepEqual(highlightMatches("plain", ""), [{ text: "plain", match: false }]);
	assert.deepEqual(highlightMatches("plain", "zzz"), [{ text: "plain", match: false }]);
	assert.deepEqual(highlightMatches("", "x"), []);
	assert.deepEqual(highlightMatches("İSTANBUL", "istanbul"), [{ text: "İSTANBUL", match: false }]);
});

test("selection helpers clamp and window properly", () => {
	assert.equal(moveSelection(0, 0, 1), 0);
	assert.equal(moveSelection(0, 3, -1), 0);
	assert.equal(moveSelection(2, 3, 1), 2);
	assert.equal(moveSelection(1, 3, 1), 2);
	assert.deepEqual(pickerWindow(0, 3, 10), { start: 0, end: 3 });
	assert.deepEqual(pickerWindow(0, 10, 4), { start: 0, end: 4 });
	assert.deepEqual(pickerWindow(5, 10, 4), { start: 3, end: 7 });
	assert.deepEqual(pickerWindow(9, 10, 4), { start: 6, end: 10 });
	assert.deepEqual(pickerWindow(0, 0, 4), { start: 0, end: 0 });
	const slice = visibleSlice(["a", "b", "c", "d"], 10, 2);
	assert.deepEqual(slice.lines, ["c", "d"]);
	assert.equal(slice.scroll, 2);
	assert.equal(slice.maxScroll, 2);
	assert.deepEqual(visibleSlice(["a", "b"], 0, 2).lines, ["a", "b"]);
});

test("roleBadge returns YOU and PI", () => {
	assert.equal(roleBadge("user"), "YOU");
	assert.equal(roleBadge("assistant"), "PI");
});

// --- stars persistence -----------------------------------------------------

test("stars persistence: load/save, malformed data, atomic write and serialization", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-turns-window-"));
	try {
	const file = starsFilePath(dir);
	assert.equal(file, join(dir, "turns-stars.json"));
	assert.equal((await loadStars(file, "s1")).size, 0);

	await saveStars(file, "s1", new Set(["a", "b"]));
	assert.deepEqual([...(await loadStars(file, "s1"))].sort(), ["a", "b"]);
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { s1: ["a", "b"] });
	assert.deepEqual(readdirSync(dir), ["turns-stars.json"]);

	// Different sessions are kept side by side.
	await saveStars(file, "s2", new Set(["c"]));
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { s1: ["a", "b"], s2: ["c"] });

	// Empty set removes the session key.
	await saveStars(file, "s1", new Set());
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { s2: ["c"] });

	// Malformed JSON: load returns empty, save resets the file.
	writeFileSync(file, "{not json", "utf8");
	assert.equal((await loadStars(file, "s2")).size, 0);
	await saveStars(file, "s2", new Set(["d"]));
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { s2: ["d"] });

	// Root array / non-string values are ignored.
	writeFileSync(file, "[]", "utf8");
	assert.equal((await loadStars(file, "s2")).size, 0);
	await saveStars(file, "s2", new Set(["e"]));
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { s2: ["e"] });
	writeFileSync(file, JSON.stringify({ s2: "not-an-array" }), "utf8");
	assert.equal((await loadStars(file, "s2")).size, 0);

	// Queued writes are serialized and loadStars waits for pending writes.
	const first = saveStars(file, "s3", new Set(["x"]));
	const second = saveStars(file, "s3", new Set(["x", "y"]));
	const loaded = await loadStars(file, "s3");
	assert.deepEqual([...loaded].sort(), ["x", "y"]);
	await Promise.all([first, second]);
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).s3, ["x", "y"]);
	await saveStars(file, "s3", new Set(["z"]));
	assert.deepEqual([...(await loadStars(file, "s3"))], ["z"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, { timeout: 15000 });

test("stars persistence: null root, mixed arrays and prototype-safe keys", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-turns-window-2-"));
	try {
	const file = starsFilePath(dir);
	writeFileSync(file, "null", "utf8");
	assert.equal((await loadStars(file, "s")).size, 0);
	writeFileSync(file, JSON.stringify({ s: ["ok", 123] }), "utf8");
	assert.equal((await loadStars(file, "s")).size, 0);

	await saveStars(file, "__proto__", new Set(["p"]));
	assert.deepEqual([...(await loadStars(file, "__proto__"))], ["p"]);
	const raw = JSON.parse(readFileSync(file, "utf8"));
	assert.equal(Object.hasOwn(raw, "__proto__"), true);
	await saveStars(file, "__proto__", new Set());
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {});

	const first = saveStars(file, "race", new Set(["a"]));
	const second = saveStars(file, "race", new Set(["a", "b"]));
	await waitForStarWrites();
	await Promise.all([first, second]);
	assert.deepEqual([...(await loadStars(file, "race"))].sort(), ["a", "b"]);

	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// --- layout / window -------------------------------------------------------

test("layoutFor and bodyHeightFor follow the unified tiers", () => {
	const tall = layoutFor(100, 30);
	assert.equal(tall.tier, "full");
	assert.equal(tall.borderless, false);
	assert.equal(tall.totalHeight, 24);
	assert.equal(bodyHeightFor(tall, "list"), 16);
	assert.equal(bodyHeightFor(tall, "viewer"), 18);

	const wide = layoutFor(100, 12);
	assert.equal(wide.tier, "wide");
	assert.equal(wide.totalHeight, 9);
	assert.equal(bodyHeightFor(wide, "list"), 3);
	assert.equal(bodyHeightFor(wide, "viewer"), 3);

	const edgeWide = layoutFor(100, 10);
	assert.equal(edgeWide.tier, "wide");
	assert.equal(edgeWide.totalHeight, 8);
	assert.equal(bodyHeightFor(edgeWide, "list"), 2);
	assert.equal(bodyHeightFor(edgeWide, "viewer"), 2);

	const compact = layoutFor(100, 8);
	assert.equal(compact.tier, "compact");
	assert.equal(compact.totalHeight, 6);
	assert.equal(bodyHeightFor(compact, "list"), 3);
	assert.equal(bodyHeightFor(compact, "viewer"), 3);

	const tooShort = layoutFor(100, 4);
	assert.equal(tooShort.tier, "plain");
	assert.equal(tooShort.borderless, true);
	assert.equal(bodyHeightFor(tooShort, "list"), tooShort.totalHeight);

	const tooNarrow = layoutFor(6, 30);
	assert.equal(tooNarrow.tier, "plain");
	assert.equal(tooNarrow.borderless, true);
	assert.equal(tooNarrow.totalHeight, 24);

	const tinyRows = layoutFor(100, 2);
	assert.equal(tinyRows.totalHeight, 1);
	assert.equal(tinyRows.tier, "plain");
});

test("listColumns degrades columns as width shrinks", () => {
	const full = listColumns(80, false);
	assert.deepEqual(full, { selector: true, role: true, time: true, latest: true, star: true, previewW: 80 - 4 - 22 });
	const medium = listColumns(40, false);
	assert.deepEqual(medium, { selector: true, role: true, time: false, latest: true, star: true, previewW: 40 - 4 - 10 });
	const narrow = listColumns(20, false);
	assert.deepEqual(narrow, { selector: true, role: false, time: false, latest: false, star: true, previewW: 20 - 4 - 4 });
	const veryNarrow = listColumns(10, false);
	assert.deepEqual(veryNarrow, { selector: true, role: false, time: false, latest: false, star: false, previewW: 10 - 4 - 2 });
	const borderless = listColumns(6, true);
	assert.equal(borderless.role, false);
	assert.equal(borderless.previewW, 2);
});

test("render keeps exact width and bounded height across sizes, themes and views", () => {
	const widths = [120, 80, 60, 40, 30, 25, 16, 12, 8, 7, 4, 2, 1];
	const rowCounts = [30, 12, 10, 9, 8, 7, 4, 3, 2, 1];
	const turns = Array.from({ length: 8 }, (_, index) => ({
		role: index % 2 === 0 ? "user" : "assistant",
		text: `Turn ${index} \u4e2d\u6587\u5185\u5bb9 with some longer text for wrapping and truncation checks`,
		timestamp: Date.now() - (8 - index) * 1000,
	}));
	for (const theme of [plainTheme, ansiTheme]) {
		for (const rows of rowCounts) {
			const { win } = makeWindow({ rows, turns, theme });
			for (const width of widths) {
				const layout = layoutFor(width, rows);
				const listLines = win.render(width);
				assert.equal(listLines.length, layout.totalHeight, `list height w=${width} rows=${rows}`);
				assert.ok(listLines.length <= Math.max(1, rows - 2), `list bound w=${width} rows=${rows}`);
				for (const line of listLines) {
					assert.equal(visibleWidth(line), width, `list width w=${width} rows=${rows} line=${JSON.stringify(line)}`);
				}
				// Open the viewer (even in narrow/short fallbacks) and check the same invariants.
				win.handleInput("\r");
				const viewerLines = win.render(width);
				assert.equal(viewerLines.length, layout.totalHeight, `viewer height w=${width} rows=${rows}`);
				for (const line of viewerLines) {
					assert.equal(visibleWidth(line), width, `viewer width w=${width} rows=${rows}`);
				}
				win.handleInput("\x1b");
			}
		}
	}
});

test("window keeps constant height between list, viewer, short turns and empty matches", () => {
	const shortTurns = [{ role: "user", text: "hi", timestamp: Date.now() }];
	const { win } = makeWindow({ rows: 20, turns: shortTurns });
	const width = 80;
	const listLines = win.render(width);
	const listHeight = listLines.length;
	win.handleInput("\r");
	const viewerLines = win.render(width);
	assert.equal(viewerLines.length, listHeight);
	win.handleInput("\x1b");
	assert.equal(win.render(width).length, listHeight);

	win.handleInput("/");
	for (const char of "zzzz") win.handleInput(char);
	const emptyLines = win.render(width);
	assert.equal(emptyLines.length, listHeight);
	assert.ok(emptyLines.join("\n").includes("no matches"));
});

test("selection highlight and navigation work in list view", () => {
	const { win } = makeWindow({ rows: 30, theme: ansiTheme, turns: makeTurns() });
	const width = 80;
	let lines = win.render(width);
	assert.ok(findSelectedLine(lines).includes("Second answer with gamma"));

	win.handleInput("\x1b[A"); // up
	lines = win.render(width);
	assert.ok(findSelectedLine(lines).includes("Second question about beta"));

	win.handleInput("g");
	assert.ok(findSelectedLine(win.render(width)).includes("First question about alpha"));
	win.handleInput("G");
	assert.ok(findSelectedLine(win.render(width)).includes("Second answer with gamma"));
	win.handleInput("k");
	assert.ok(findSelectedLine(win.render(width)).includes("Second question about beta"));
	win.handleInput("j");
	assert.ok(findSelectedLine(win.render(width)).includes("Second answer with gamma"));
});

test("search filters live, Enter opens viewer, Esc clears query and remembers input", () => {
	const { win } = makeWindow({ rows: 30 });
	const width = 80;

	win.handleInput("/");
	win.handleInput("a");
	const oneChar = plain(win.render(width).join("\n"));
	assert.ok(oneChar.includes("type to search") === false);
	assert.ok(oneChar.includes("/ a"));
	for (const char of "lpha") win.handleInput(char);
	let lines = plain(win.render(width).join("\n"));
	assert.ok(lines.includes("2 / 4"));
	assert.ok(lines.includes("/ alpha"));

	win.handleInput("\x1b[B"); // select the second match before opening it
	win.handleInput("\r");
	lines = win.render(width).join("\n");
	assert.ok(lines.includes("Turn 2/4"));
	assert.ok(lines.includes("copy"));

	win.handleInput("\x1b"); // back to list, query preserved
	lines = plain(win.render(width).join("\n"));
	assert.ok(lines.includes("2 / 4"));
	assert.ok(lines.includes("/ alpha"));

	win.handleInput("/"); // re-enter search with the existing query prefilled
	lines = plain(win.render(width).join("\n"));
	assert.ok(lines.includes("alpha"));
	win.handleInput("\x1b"); // clear query and leave search
	lines = plain(win.render(width).join("\n"));
	assert.ok(lines.includes("4 / 4"));
	assert.ok(lines.includes("type to search"));

	win.handleInput("/");
	lines = plain(win.render(width).join("\n"));
	assert.ok(lines.includes("type to search"), "stale query must not be restored after clear");
	assert.ok(!lines.includes("/ alpha"));
	win.handleInput("\x1b");
});

test("Enter with no matches stays in the window and does not crash", () => {
	const { win, getDoneCount } = makeWindow({ rows: 30 });
	win.handleInput("/");
	for (const char of "zzzz") win.handleInput(char);
	assert.ok(win.render(80).join("\n").includes("no matches"));
	win.handleInput("\r");
	const lines = win.render(80).join("\n");
	assert.ok(lines.includes("no matches"));
	assert.ok(lines.includes("Turns"));
	assert.equal(getDoneCount(), 0);
});

test("cursor movement in search does not reset selection but value edits do", () => {
	const now = Date.now();
	const turns = [
		{ role: "user", text: "foo one", timestamp: now - 3000 },
		{ role: "user", text: "foo two", timestamp: now - 2000 },
		{ role: "user", text: "foo three", timestamp: now - 1000 },
	];
	const { win } = makeWindow({ rows: 30, theme: ansiTheme, turns });
	const width = 80;
	win.handleInput("/");
	for (const char of "foo") win.handleInput(char);
	win.handleInput("\x1b[A"); // select "foo two"
	assert.ok(plain(findSelectedLine(win.render(width))).includes("foo two"));
	win.handleInput("\x1b[D"); // move input cursor left: value unchanged
	assert.ok(plain(findSelectedLine(win.render(width))).includes("foo two"));
	win.handleInput("x"); // insert at cursor: value changes -> "foxo" (no matches)
	const lines = win.render(width).join("\n");
	assert.ok(lines.includes("no matches"));
});

test("star toggles persist through saveStars and starred filter works", () => {
	const turns = makeTurns();
	const { win, getSavedStars } = makeWindow({ rows: 30, turns });
	const width = 80;
	const lastId = turnId(turns[3]);

	win.handleInput("s");
	assert.deepEqual(getSavedStars(), [lastId]);
	let lines = win.render(width).join("\n");
	assert.ok(lines.includes("★"));
	assert.ok(lines.includes("★ 1"));

	win.handleInput("f");
	lines = win.render(width).join("\n");
	assert.ok(lines.includes("1 / 4"));
	assert.ok(lines.includes("Second answer with gamma"));

	win.handleInput("s"); // unstar while filtering
	assert.deepEqual(getSavedStars(), []);
	lines = win.render(width).join("\n");
	assert.ok(lines.includes("no starred turns"));
	assert.ok(lines.includes("0 / 4"));

	win.handleInput("f"); // back to all
	lines = win.render(width).join("\n");
	assert.ok(lines.includes("4 / 4"));
});

test("viewer copy works via c and app.message.copy, reports errors and clears status on keys", async () => {
	const turns = makeTurns();
	const { win, copied, requests, setCopyError } = makeWindow({ rows: 30, turns });
	const width = 80;
	win.handleInput("\r"); // open viewer for last turn (turns[3])
	win.handleInput("c");
	await flush();
	assert.deepEqual(copied, [turns[3].text]);
	assert.ok(win.render(width).join("\n").includes("✓ copied"));
	assert.ok(requests.length > 0);
	for (const narrow of [120, 80, 30, 12, 7, 2, 1]) {
		const viewerLines = win.render(narrow);
		assert.equal(viewerLines.length, layoutFor(narrow, 30).totalHeight);
		for (const line of viewerLines) assert.equal(visibleWidth(line), narrow);
	}

	// Unhandled keys keep the status, handled keys clear it.
	win.handleInput("z");
	assert.ok(win.render(width).join("\n").includes("✓ copied"));
	win.handleInput("j");
	assert.ok(!win.render(width).join("\n").includes("✓ copied"));

	// app.message.copy (ctrl+x) also copies.
	win.handleInput("\x18");
	await flush();
	assert.equal(copied.length, 2);

	setCopyError(true);
	win.handleInput("c");
	await flush();
	assert.ok(win.render(width).join("\n").includes("copy failed"));
});

test("viewer scrolls with j/k/g/G/page keys and returns to list", () => {
	const longText = Array.from({ length: 40 }, (_, i) => `Line ${i} of the long answer`).join("\n\n");
	const turns = [{ role: "assistant", text: longText, timestamp: Date.now() }];
	const { win } = makeWindow({ rows: 30, turns });
	const width = 80;
	win.handleInput("\r");
	let lines = win.render(width).join("\n");
	assert.ok(lines.includes("1–"));
	win.handleInput("G");
	lines = win.render(width).join("\n");
	assert.ok(lines.includes("/ "));
	win.handleInput("g");
	assert.ok(win.render(width).join("\n").includes("1–"));
	win.handleInput("\x1b[6~"); // pageDown
	assert.ok(!win.render(width).join("\n").includes("1–"));
	win.handleInput("k");
	win.handleInput("\x1b[B"); // down
	win.handleInput("\x1b");
	const listLines = win.render(width);
	assert.ok(listLines.join("\n").includes("Turns"));
});

test("Esc closes the window only when not searching and no query is set", () => {
	const { win, getDoneCount } = makeWindow({ rows: 30 });
	win.handleInput("/");
	win.handleInput("a");
	win.handleInput("\x1b"); // clears query, stays open
	assert.equal(getDoneCount(), 0);
	win.handleInput("\x1b"); // closes
	assert.equal(getDoneCount(), 1);
});

test("injected keybindings are reflected in hints and matched", () => {
	const custom = {
		matches(data, id) {
			if (id === "tui.select.confirm") return data === "\x18"; // custom confirm key
			return makeKeybindings().matches(data, id);
		},
		getKeys(id) {
			if (id === "tui.select.confirm") return ["ctrl+x"];
			return makeKeybindings().getKeys(id);
		},
	};
	const { win } = makeWindow({ rows: 30, keybindings: custom });
	const lines = win.render(120).join("\n");
	assert.ok(lines.includes("ctrl+x"));
	assert.ok(lines.includes("esc/ctrl+c"));
	win.handleInput("\x18"); // custom confirm opens viewer
	assert.ok(win.render(120).join("\n").includes("Turn 4/4"));
});

test("invalidate and dispose are safe and markdown theme is complete", () => {
	const { win } = makeWindow({ rows: 30 });
	const width = 80;
	win.handleInput("\r");
	const before = win.render(width);
	win.invalidate();
	assert.deepEqual(win.render(width), before);
	win.dispose();
	const theme = markdownThemeFrom(plainTheme);
	for (const key of [
		"heading",
		"link",
		"linkUrl",
		"code",
		"codeBlock",
		"codeBlockBorder",
		"quote",
		"quoteBorder",
		"hr",
		"listBullet",
		"bold",
		"italic",
		"underline",
		"strikethrough",
	]) {
		assert.equal(typeof theme[key], "function", `missing markdown theme key ${key}`);
		assert.equal(typeof theme[key]("x"), "string");
	}
});

test("search input placeholder and focused marker keep exact width", () => {
	const plainInput = new Input({ prompt: "", placeholder: "type to search…" });
	plainInput.focused = true;
	const line = plainInput.render(30)[0];
	assert.equal(visibleWidth(line), 30);
	assert.ok(plain(line).includes("type to search"));
});

test("short turn rows at wide widths fit without a spurious ellipsis", () => {
	const turns = [
		{ role: "user", text: "short one", timestamp: Date.now() - 2000 },
		{ role: "assistant", text: "short two", timestamp: Date.now() - 1000 },
	];
	const { win } = makeWindow({ rows: 30, turns, theme: ansiTheme });
	for (const width of [120, 80, 60]) {
		const lines = win.render(width).map(plain);
		for (const text of ["short one", "short two"]) {
			const row = lines.find((line) => line.includes(text));
			assert.ok(row, `row with ${text} at width ${width}`);
			assert.ok(!row.includes("…"), `row must not be truncated at width ${width}: ${JSON.stringify(row)}`);
		}
	}
});

test("identical turn content resolves by object identity", () => {
	const now = Date.now();
	const first = { role: "user", text: "duplicate", timestamp: now };
	const second = { role: "user", text: "duplicate", timestamp: now };
	const { win } = makeWindow({ rows: 30, turns: [first, second] });
	const width = 80;
	// Only the actual last turn gets the latest marker (turnId alone would mark both).
	const listLines = win.render(width).map(plain);
	assert.equal(listLines.filter((line) => line.includes("●")).length, 1);
	// Initial selection is the last turn (index 1).
	win.handleInput("\r");
	assert.ok(win.render(width).join("\n").includes("Turn 2/2"));
});

test("G followed by k before render still moves one line up", () => {
	const longText = Array.from({ length: 40 }, (_, i) => `Line ${i} of the long answer`).join("\n\n");
	const turns = [{ role: "assistant", text: longText, timestamp: Date.now() }];
	const { win } = makeWindow({ rows: 30, turns });
	const width = 80;
	win.handleInput("\r");
	win.render(width);
	win.handleInput("G");
	const bottomProgress = win.render(width).map(plain).find((line) => /\d+–\d+ \/ \d+/.test(line));
	assert.ok(bottomProgress, "bottom progress shown");
	win.handleInput("G");
	win.handleInput("k"); // no render between G and k
	const upProgress = win.render(width).map(plain).find((line) => /\d+–\d+ \/ \d+/.test(line));
	assert.ok(upProgress && upProgress !== bottomProgress, `expected a one-line scroll: ${bottomProgress} vs ${upProgress}`);
});

test("/turns command wiring: non-TUI guard, empty turns, overlay options and factory product", async () => {
	const prevDir = process.env.PI_CODING_AGENT_DIR;
	const agentDir = mkdtempSync(join(tmpdir(), "pi-turns-window-agent-"));
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		const { default: turnsExtension } = await import("../extensions/turns/index.ts");
		let command;
		const pi = {
			registerCommand(name, options) {
				command = { name, ...options };
			},
		};
		turnsExtension(pi);
		assert.equal(command.name, "turns");
		assert.equal(typeof command.handler, "function");

		const notes = [];
		await command.handler("", {
			mode: "print",
			ui: { notify: (message) => notes.push(message) },
			sessionManager: { getBranch: () => [] },
		});
		assert.equal(notes.length, 1);
		assert.match(notes[0], /TUI/);

		notes.length = 0;
		await command.handler("", {
			mode: "tui",
			ui: { notify: (message) => notes.push(message), custom: async () => {} },
			sessionManager: { getBranch: () => [] },
		});
		assert.equal(notes.length, 1);
		assert.match(notes[0], /No user\/assistant/);

		notes.length = 0;
		await command.handler("", {
			mode: "tui",
			hasUI: false,
			ui: { notify: (message) => notes.push(message) },
			sessionManager: { getBranch: () => [] },
		});
		assert.equal(notes.length, 1);
		assert.match(notes[0], /TUI/);

		// Missing ctx.ui must not throw.
		await command.handler("", { mode: "tui", sessionManager: { getBranch: () => [] } });

		let receivedOptions;
		let product;
		await command.handler("", {
			mode: "tui",
			sessionManager: {
				getBranch: () => [{ type: "message", message: { role: "user", content: "hello", timestamp: 1 } }],
				getSessionFile: () => undefined,
				getSessionId: () => "session-1",
			},
			ui: {
				notify: () => {},
				custom: async (factory, options) => {
					receivedOptions = options;
					product = factory(
						{ terminal: { rows: 30, columns: 100 }, requestRender() {} },
						plainTheme,
						makeKeybindings(),
						() => {},
					);
					product.handleInput("s"); // queue a star write inside the overlay lifetime
				},
			},
		});
		assert.equal(receivedOptions.overlay, true);
		assert.deepEqual(receivedOptions.overlayOptions, {
			anchor: "center",
			width: "85%",
			minWidth: 64,
			maxHeight: "100%",
			margin: 1,
		});
		assert.ok(product instanceof TurnsWindow);
		assert.equal(product.render(80).length, layoutFor(80, 30).totalHeight);
		const saved = JSON.parse(readFileSync(join(agentDir, "turns-stars.json"), "utf8"));
		assert.equal(Object.hasOwn(saved, "session-1"), true);
		assert.equal(saved["session-1"].length, 1);
	} finally {
		if (prevDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = prevDir;
		rmSync(agentDir, { recursive: true, force: true });
	}
});

test("previewPlainText, sanitizeMarkdownText, turnIdFromPlain and normalizeQuery", () => {
	assert.equal(previewPlainText("\u4e2d\u6587\u6d4b\u8bd5abc", 5), "\u4e2d\u6587…");
	assert.equal(sanitizeMarkdownText("\x1b[31mred\x1b[39m\r\nline2\ttab\x07end"), "red\nline2    tabend");
	assert.equal(turnIdFromPlain({ role: "user", timestamp: 5 }, "hello world"), "user:5:hello world");
	assert.equal(normalizeQuery("  Foo\tBar "), "foo bar");
});

test("viewer strips terminal escapes for rendering while copy keeps the raw text", async () => {
	const raw = "\x1b[31mred\x1b[39m\x07\x1b]52;c;x\x1b\\\r\nline2\ttabbed\x01end";
	const turns = [{ role: "assistant", text: raw, timestamp: Date.now() }];
	const { win, copied } = makeWindow({ rows: 30, turns });
	const width = 80;
	win.handleInput("\r");
	const out = win.render(width).join("\n");
	assert.ok(!out.includes("\x1b[31m"), "CSI stripped from viewer output");
	assert.ok(!out.includes("\x07"), "BEL stripped");
	assert.ok(!out.includes("\x1b]52"), "OSC stripped");
	assert.ok(plain(out).includes("red"));
	assert.ok(plain(out).includes("line2"));
	win.handleInput("c");
	await flush();
	assert.deepEqual(copied, [raw]);
});

test("TurnsWindow propagates focus to search Input and preserves CURSOR_MARKER", () => {
	const { win } = makeWindow({ rows: 30, turns: makeTurns() });
	const width = 80;
	win.focused = true;
	let out = win.render(width).join("\n");
	assert.ok(!out.includes("\x1b_pi:c\x07"), "no cursor marker while idle");
	win.handleInput("/");
	out = win.render(width).join("\n");
	assert.ok(out.includes("\x1b_pi:c\x07"), "focused search input emits CURSOR_MARKER");
	for (const ch of "\u63d2\u4ef6\u63d2\u4ef6\u63d2\u4ef6\u63d2\u4ef6abc") win.handleInput(ch);
	const lines = win.render(width);
	for (const line of lines) assert.equal(visibleWidth(line), width);
	assert.ok(lines.join("\n").includes("\x1b_pi:c\x07"));
	win.focused = false;
	out = win.render(width).join("\n");
	assert.ok(!out.includes("\x1b_pi:c\x07"), "unfocused input must not emit CURSOR_MARKER");
	win.focused = true;
	out = win.render(width).join("\n");
	assert.ok(out.includes("\x1b_pi:c\x07"));
});

test("search is unavailable in degraded tiers and exits when the terminal shrinks", () => {
	const width = 80;
	const { win, setRows } = makeWindow({ rows: 12, turns: makeTurns() });
	win.handleInput("/");
	win.handleInput("x");
	assert.ok(win.render(width).join("\n").includes("4 / 4"), "typing after / must not filter in wide tier");
	const wideOut = win.render(width).join("\n");
	assert.ok(!wideOut.includes("/ search"));

	setRows(30);
	win.handleInput("/");
	for (const ch of "alpha") win.handleInput(ch);
	assert.ok(win.render(width).join("\n").includes("2 / 4"));

	setRows(12);
	let out = win.render(width).join("\n");
	assert.ok(out.includes("2 / 4"));
	assert.ok(!out.includes("type to filter"));
	win.handleInput("j"); // navigates the list instead of typing into a hidden input
	assert.ok(win.render(width).join("\n").includes("2 / 4"));
	win.handleInput("k");
	win.handleInput("\x1b"); // Esc clears the query
	out = win.render(width).join("\n");
	assert.ok(out.includes("4 / 4"));

	setRows(30);
	out = win.render(width).join("\n");
	assert.ok(out.includes("type to search"));
});

test("searching state stays width/height bounded across terminal sizes", () => {
	const turns = makeTurns();
	for (const rows of [30, 12, 8, 4, 2]) {
		for (const width of [120, 80, 60, 40, 30, 25, 16, 12, 8, 7, 4, 2, 1]) {
			const { win } = makeWindow({ rows, turns });
			win.focused = true;
			win.handleInput("/");
			for (const ch of "\u63d2\u4ef6\u63d2\u4ef6 alpha") win.handleInput(ch);
			const layout = layoutFor(width, rows);
			const lines = win.render(width);
			assert.equal(lines.length, layout.totalHeight);
			for (const line of lines) assert.equal(visibleWidth(line), width);
		}
	}
});

test("header star count only counts current-branch turns; off-branch stars are preserved on save", () => {
	const turns = makeTurns();
	const branchId = turnId(turns[0]);
	const offBranch = "user:1:ghost turn";
	const { win, getSavedStars } = makeWindow({ rows: 30, turns, stars: [branchId, offBranch] });
	const out = win.render(120).join("\n");
	assert.ok(out.includes("★ 1"), "only branch stars counted");
	win.handleInput("f");
	assert.ok(win.render(120).join("\n").includes("1 / 4"));
	win.handleInput("s");
	assert.deepEqual(getSavedStars(), [offBranch]);
	assert.ok(win.render(120).join("\n").includes("no starred turns"));
});

test("unstarring in starred-only mode keeps selection near the removed item", () => {
	const turns = makeTurns();
	const allIds = turns.map((turn) => turnId(turn));
	const { win } = makeWindow({ rows: 30, turns, stars: allIds, theme: ansiTheme });
	const width = 80;
	win.handleInput("f");
	win.handleInput("g");
	win.handleInput("G");
	win.handleInput("s");
	const selectedLine = findSelectedLine(win.render(width));
	assert.ok(plain(selectedLine).includes("Second question about beta"));
});

test("whitespace-only query is treated as empty when leaving search", () => {
	const { win, getDoneCount } = makeWindow({ rows: 30 });
	const width = 80;
	win.handleInput("/");
	for (const ch of "   ") win.handleInput(ch);
	win.handleInput("\r");
	win.render(width);
	win.handleInput("\x1b");
	let out = win.render(width).join("\n");
	assert.ok(out.includes("type to search"), "placeholder shown instead of a blank query");
	win.handleInput("\x1b");
	assert.equal(getDoneCount(), 1);
});

test("async copy results are ignored after returning to list or disposing", async () => {
	let resolveCopy;
	const pending = new Promise((resolve) => {
		resolveCopy = resolve;
	});
	const turns = makeTurns();
	const { win, requests } = makeWindow({ rows: 30, turns, copyText: () => pending });
	const width = 80;
	win.handleInput("\r");
	win.handleInput("c");
	win.handleInput("\x1b"); // closeViewer cancels the pending copy
	const afterClose = requests.length;
	resolveCopy();
	await flush();
	assert.equal(requests.length, afterClose, "no render for cancelled copy");
	assert.ok(!win.render(width).join("\n").includes("✓ copied"));

	let resolveCopy2;
	const pending2 = new Promise((resolve) => {
		resolveCopy2 = resolve;
	});
	const { win: win2, requests: requests2 } = makeWindow({ rows: 30, turns, copyText: () => pending2 });
	win2.handleInput("\r");
	win2.handleInput("c");
	const count2 = requests2.length;
	win2.dispose();
	resolveCopy2();
	await flush();
	assert.equal(requests2.length, count2);
	win2.handleInput("j"); // disposed guard: no crash, no render
	assert.equal(requests2.length, count2);
});

test("terminal resize mid-scroll clamps viewer scroll", () => {
	const longText = Array.from({ length: 40 }, (_, i) => `Line ${i} of the long answer`).join("\n\n");
	const turns = [{ role: "assistant", text: longText, timestamp: Date.now() }];
	const { win, setRows } = makeWindow({ rows: 30, turns });
	const width = 80;
	win.handleInput("\r");
	win.handleInput("G");
	win.render(width);
	setRows(12);
	let lines = win.render(width);
	assert.equal(lines.length, layoutFor(width, 12).totalHeight);
	for (const line of lines) assert.equal(visibleWidth(line), width);
	setRows(30);
	lines = win.render(width);
	assert.equal(lines.length, layoutFor(width, 30).totalHeight);
	win.handleInput("k");
	lines = win.render(width);
	for (const line of lines) assert.equal(visibleWidth(line), width);

	// Grow while scrolled to the bottom of the small layout, then press k before any render.
	setRows(12);
	win.handleInput("G");
	win.render(width);
	setRows(30);
	win.handleInput("k"); // must use the resized limit before decrementing
	const afterGrowK = win.render(width).map(plain).find((line) => /\d+–\d+ \/ \d+/.test(line));
	win.handleInput("G");
	const atBottomLarge = win.render(width).map(plain).find((line) => /\d+–\d+ \/ \d+/.test(line));
	assert.ok(afterGrowK && atBottomLarge && afterGrowK !== atBottomLarge, `expected one line above bottom: ${afterGrowK} vs ${atBottomLarge}`);
});

test("saveStars preserves the stars file on non-ENOENT read errors", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-turns-window-ro-"));
	try {
		const target = join(dir, "turns-stars.json");
		mkdirSync(target);
		await saveStars(target, "s", new Set(["a"]));
		assert.equal(statSync(target).isDirectory(), true);
		assert.deepEqual(readdirSync(dir), ["turns-stars.json"]);

		if (typeof process.getuid === "function" && process.getuid() !== 0) {
			const file = join(dir, "locked.json");
			writeFileSync(file, JSON.stringify({ other: ["x"] }), "utf8");
			chmodSync(file, 0o000);
			try {
				await saveStars(file, "s", new Set(["a"]));
			} finally {
				chmodSync(file, 0o600);
			}
			assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { other: ["x"] });
			assert.deepEqual(readdirSync(dir).sort(), ["locked.json", "turns-stars.json"]);

			// Write failure (read-only parent dir, target missing): no temp file left behind, promise resolves.
			const roDir = join(dir, "readonly");
			mkdirSync(roDir);
			chmodSync(roDir, 0o500);
			try {
				await saveStars(join(roDir, "missing.json"), "s", new Set(["a"]));
				assert.deepEqual(readdirSync(roDir), []);
			} finally {
				chmodSync(roDir, 0o700);
			}
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// --- thinking / tool blocks -----------------------------------------------

function blockTurns() {
	const now = Date.now();
	return [
		{
			role: "user",
			text: "Please inspect",
			timestamp: now - 5000,
			blocks: [{ kind: "text", text: "Please inspect" }],
		},
		{
			role: "assistant",
			text: "Done with the task.",
			timestamp: now - 4000,
			blocks: [
				{ kind: "thinking", text: "I should inspect the file first." },
				{ kind: "text", text: "Done with the task." },
				{
					kind: "tool",
					id: "t1",
					name: "bash",
					arguments: { command: "npm test" },
					result: { text: "ok 3 tests\nall pass", isError: false, durationMs: 1400 },
				},
				{
					kind: "tool",
					id: "t2",
					name: "read",
					arguments: { path: "src/missing.ts" },
					result: { text: "ENOENT", isError: true, durationMs: 20 },
				},
				{ kind: "tool", id: "t3", name: "bash", arguments: { command: "echo pending" } },
			],
		},
	];
}

test("turnsFromEntries builds ordered blocks and attaches tool results", () => {
	const entries = [
		{ type: "message", message: { role: "user", content: "do it", timestamp: 1000 } },
		{
			type: "message",
			message: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "\x1b[35mThinking:\x1b[39m plan Thinking: inner" },
					{ type: "text", text: "  step one  " },
					{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "echo hi" } },
					{ type: "toolCall", id: "c2", name: "read", arguments: { path: "a.ts" } },
				],
				timestamp: 2000,
			},
		},
		{
			type: "message",
			message: {
				role: "toolResult",
				toolCallId: "c1",
				toolName: "bash",
				content: [{ type: "text", text: "  indented\nline2" }],
				isError: false,
				durationMs: 1500,
				timestamp: 2500,
			},
		},
		{ type: "message", message: { role: "toolResult", toolCallId: "c2", content: "raw output", isError: true } },
		{
			type: "message",
			message: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "Thinking: second thought" },
					{ type: "text", text: "final answer" },
					{ type: "toolCall", id: "c3", name: "  \x1b[31m\x1b[39m  ", arguments: {} },
				],
				timestamp: 3000,
			},
		},
		{ type: "message", message: { role: "toolResult", toolCallId: "c3", content: [{ type: "image", data: "xx" }] } },
	];
	const turns = turnsFromEntries(entries);
	assert.equal(turns.length, 2);
	assert.equal(turns[0].text, "do it");
	assert.deepEqual(turns[0].blocks, [{ kind: "text", text: "do it" }]);
	const assistant = turns[1];
	assert.equal(assistant.text, "step one\n\nfinal answer");
	assert.deepEqual(assistant.blocks.map((block) => block.kind), [
		"thinking",
		"text",
		"tool",
		"tool",
		"thinking",
		"text",
		"tool",
	]);
	assert.equal(assistant.blocks[0].text, "plan Thinking: inner");
	assert.equal(assistant.blocks[4].text, "second thought");
	const bashTool = assistant.blocks[2];
	assert.equal(bashTool.id, "c1");
	assert.equal(bashTool.name, "bash");
	assert.deepEqual(bashTool.result, { text: "  indented\nline2", isError: false, durationMs: 1500 });
	const readTool = assistant.blocks[3];
	assert.deepEqual(readTool.result, { text: "raw output", isError: true });
	const fallbackTool = assistant.blocks[6];
	assert.equal(fallbackTool.name, "tool");
	assert.equal(fallbackTool.id, "c3");
	assert.deepEqual(fallbackTool.result, { text: "", isError: false });
	assert.equal(turnId(assistant), `assistant:2000:${"step one final answer"}`);
});

test("turnsFromEntries supports assistant string content and keeps empty-text turns", () => {
	const turns = turnsFromEntries([
		{ type: "message", message: { role: "assistant", content: "  plain string reply  ", timestamp: 5 } },
		{ type: "message", message: { role: "user", content: "next", timestamp: 6 } },
		{
			type: "message",
			message: { role: "assistant", content: [{ type: "toolCall", id: "t", name: "bash", arguments: { command: "ls" } }], timestamp: 7 },
		},
	]);
	assert.deepEqual(
		turns.map((turn) => [turn.role, turn.text]),
		[
			["assistant", "plain string reply"],
			["user", "next"],
			["assistant", ""],
		],
	);
	assert.deepEqual(turns[0].blocks, [{ kind: "text", text: "plain string reply" }]);
	assert.deepEqual(turns[2].blocks, [{ kind: "tool", id: "t", name: "bash", arguments: { command: "ls" } }]);
	assert.equal(turnId(turns[2]), "assistant:7:bash t");
	assert.equal(sanitizeThinkingText("Thinking: A Thinking: B"), "A Thinking: B");
	assert.equal(extractToolResultText([{ type: "text", text: "  a" }, { type: "image" }, { type: "text", text: "b" }]), "  a\nb");
});

test("toolResult attachment ignores orphans, empty ids and cross-user results; duplicates last win", () => {
	const turns = turnsFromEntries([
		{ type: "message", message: { role: "toolResult", toolCallId: "x", content: "orphan" } },
		{
			type: "message",
			message: {
				role: "assistant",
				content: [
					{ type: "toolCall", id: "", name: "bash", arguments: { command: "a" } },
					{ type: "toolCall", id: "dup", name: "bash", arguments: { command: "b" } },
				],
				timestamp: 1,
			},
		},
		{ type: "message", message: { role: "toolResult", toolCallId: "", content: "no id" } },
		{ type: "message", message: { role: "toolResult", toolCallId: "dup", content: "first" } },
		{ type: "message", message: { role: "toolResult", toolCallId: "dup", content: "second" } },
		{ type: "message", message: { role: "user", content: "break", timestamp: 2 } },
		{ type: "message", message: { role: "toolResult", toolCallId: "dup", content: "late" } },
	]);
	assert.equal(turns.length, 2);
	const assistant = turns[0];
	assert.equal(assistant.blocks[0].result, undefined);
	assert.equal(assistant.blocks[1].result.text, "second");
});

test("tool formatting helpers handle bash, read fallbacks, circular args and caps", () => {
	const bash = { kind: "tool", name: "bash", arguments: { command: "echo  \x1b[31mhi\x1b[39m\nline2" } };
	assert.equal(hasArgs(bash), true);
	assert.equal(formattedArgs(bash), "$ echo  hi\nline2");
	assert.equal(argsSearchText(bash), "$ echo hi line2");
	assert.equal(toolSummary(bash), "echo hi");
	assert.equal(hasArgs({ kind: "tool", name: "bash", arguments: {} }), false);
	assert.equal(hasArgs({ kind: "tool", name: "bash", arguments: null }), false);
	assert.equal(hasArgs({ kind: "tool", name: "bash", arguments: "" }), false);
	assert.equal(formattedArgs({ kind: "tool", name: "bash", arguments: {} }), "");
	assert.equal(argsSearchText({ kind: "tool", name: "bash", arguments: {} }), "");
	assert.equal(toolSummary({ kind: "tool", name: "bash", arguments: {} }), "");

	const badBash = { kind: "tool", name: "bash", arguments: { command: 123, foo: "bar" } };
	assert.equal(formattedArgs(badBash), '{\n  "command": 123,\n  "foo": "bar"\n}');
	assert.equal(toolSummary(badBash), '{"command":123,"foo":"bar"}');

	assert.equal(toolSummary({ kind: "tool", name: "read", arguments: { path: "  ", file_path: "src/a.ts" } }), "src/a.ts");
	assert.equal(toolSummary({ kind: "tool", name: "read", arguments: { path: 5, other: true } }), '{"path":5,"other":true}');

	const circular = { kind: "tool", name: "custom", arguments: {} };
	circular.arguments.self = circular.arguments;
	assert.equal(hasArgs(circular), true);
	assert.equal(formattedArgs(circular), "[object Object]");
	assert.equal(toolSummary(circular), "[object Object]");

	const long = { kind: "tool", name: "bash", arguments: { command: "x".repeat(3000) } };
	assert.equal(toolSummary(long).length, 2000);
});

test("turnId keeps text format and derives deterministic bounded ids for empty-text turns", () => {
	const withText = { role: "assistant", text: "hello\n\nworld", timestamp: 42, blocks: [] };
	assert.equal(turnId(withText), "assistant:42:hello world");
	assert.equal(turnIdFromPlain(withText, "hello world"), "assistant:42:hello world");
	const empty = {
		role: "assistant",
		text: "",
		timestamp: 0,
		blocks: [
			{ kind: "thinking", text: "  Think \x1b[31mabout\x1b[39m " },
			{ kind: "tool", id: "id1", name: "bash", arguments: { command: "x".repeat(500) } },
			{ kind: "text", text: "" },
		],
	};
	const id = turnId(empty);
	assert.equal(id, turnId(empty));
	assert.ok(id.startsWith("assistant:0:Think about bash id1"));
	assert.ok(id.length <= "assistant:0:".length + 80);
	assert.equal(turnId({ role: "assistant", text: "", timestamp: 0 }), "assistant:0:");
});

test("viewer shows collapsed thinking/tool headers by default with counts in title", () => {
	const turns = blockTurns();
	const { win } = makeWindow({ rows: 30, turns });
	const width = 100;
	win.handleInput("\r");
	const out = win.render(width).map(plain).join("\n");
	assert.ok(out.includes("thinking 1 · tools 3"));
	assert.ok(out.includes("▸ Thinking · 32 chars"));
	assert.ok(out.includes("▸ ✓ bash · npm test · 1.4s"));
	assert.ok(out.includes("▸ ✗ read · src/missing.ts · 20ms"));
	assert.ok(out.includes("▸ … bash · echo pending"));
	assert.ok(!out.includes("I should inspect the file first."));
	assert.ok(!out.includes("ok 3 tests"));
	// User turn has no collapsible blocks and no counts/fold hints.
	win.handleInput("\x1b");
	win.handleInput("g");
	win.handleInput("\r");
	const userOut = win.render(width).map(plain).join("\n");
	assert.ok(!userOut.includes("thinking "));
	assert.ok(!userOut.includes("tools "));
	assert.ok(!userOut.includes("tab/⇧tab"));
	assert.ok(!userOut.includes("space fold"));
	assert.ok(userOut.includes("c copy"));
});

test("Tab cycle includes unfocused stop; Space toggles focused block; e toggles all", () => {
	const turns = blockTurns();
	const { win } = makeWindow({ rows: 30, turns, theme: ansiTheme });
	const width = 100;
	const bgCount = () => win.render(width).filter((line) => line.includes("\x1b[44m")).length;
	const selected = () => findSelectedLine(win.render(width));
	win.handleInput("\r");
	assert.equal(bgCount(), 0);
	win.handleInput("\t"); // focus thinking block (block 0)
	assert.equal(bgCount(), 1);
	assert.ok(plain(selected()).includes("▸ Thinking"));
	win.handleInput(" "); // expand thinking
	assert.ok(win.render(width).map(plain).join("\n").includes("I should inspect the file first."));
	assert.ok(win.render(width).map(plain).join("\n").includes("▾ Thinking"));
	win.handleInput("\t"); // focus tool block 2
	assert.ok(plain(selected()).includes("bash"));
	win.handleInput(" "); // expand tool
	const expanded = win.render(width).map(plain).join("\n");
	assert.ok(expanded.includes("npm test"));
	assert.ok(expanded.includes("$ npm test"));
	assert.ok(expanded.includes("ok 3 tests"));
	assert.ok(expanded.includes("all pass"));
	win.handleInput("\t"); // focus block 3
	win.handleInput("\t"); // focus block 4
	win.handleInput("\t"); // unfocused stop
	assert.equal(bgCount(), 0);
	win.handleInput("\x1b[Z"); // Shift+Tab legacy from unfocused -> last collapsible (block 4)
	assert.equal(bgCount(), 1);
	assert.ok(plain(selected()).includes("echo pending"));
	win.handleInput("e"); // any collapsed -> expand all
	const allExpanded = win.render(width).map(plain).join("\n");
	assert.ok(allExpanded.includes("ok 3 tests"));
	assert.ok(allExpanded.includes("ENOENT"));
	win.handleInput("e"); // collapse all
	const collapsed = win.render(width).map(plain).join("\n");
	assert.ok(!collapsed.includes("ok 3 tests"));
	assert.ok(!collapsed.includes("I should inspect the file first."));
});

test("Kitty CSI-u keys drive focus, fold, copy and expand-all", async () => {
	const turns = blockTurns();
	const { win, copied } = makeWindow({ rows: 30, turns, theme: ansiTheme });
	win.handleInput("\r");
	win.handleInput("\x1b[9u"); // Tab
	assert.equal(win.render(100).filter((line) => line.includes("\x1b[44m")).length, 1);
	win.handleInput("\x1b[32u"); // Space
	assert.ok(win.render(100).map(plain).join("\n").includes("I should inspect the file first."));
	win.handleInput("\x1b[9;2u"); // Shift+Tab -> unfocused
	assert.equal(win.render(100).filter((line) => line.includes("\x1b[44m")).length, 0);
	win.handleInput("\x1b[99u"); // c
	await flush();
	assert.equal(copied.at(-1), "Done with the task.");
	win.handleInput("\x1b[101u"); // e
	const out = win.render(100).map(plain).join("\n");
	assert.ok(out.includes("ok 3 tests"));
	assert.ok(out.includes("ENOENT"));
	assert.ok(out.includes("$ echo pending"));
	win.handleInput("\x1b[101u");
	assert.ok(!win.render(100).map(plain).join("\n").includes("ok 3 tests"));
});

test("copy semantics: c text/focused block, C whole turn, ctrl+x follows c, empty-text fallback", async () => {
	const turns = blockTurns();
	const { win, copied } = makeWindow({ rows: 30, turns });
	win.handleInput("\r");
	win.handleInput("c");
	await flush();
	assert.equal(copied.at(-1), "Done with the task.");
	win.handleInput("\t"); // thinking
	win.handleInput("c");
	await flush();
	assert.equal(copied.at(-1), "I should inspect the file first.");
	win.handleInput("\t"); // tool npm test
	win.handleInput("c");
	await flush();
	assert.equal(copied.at(-1), "bash: npm test\n$ npm test\n--- result 1.4s ---\nok 3 tests\nall pass");
	win.handleInput("\x18"); // app.message.copy follows c
	await flush();
	assert.equal(copied.at(-1), "bash: npm test\n$ npm test\n--- result 1.4s ---\nok 3 tests\nall pass");
	win.handleInput("\x1b[67u"); // C via CSI-u
	await flush();
	const whole = copied.at(-1);
	assert.ok(whole.startsWith("[Thinking]\nI should inspect the file first.\n\nDone with the task.\n\n[Tool]"));
	assert.ok(whole.includes("npm test"));
	assert.ok(whole.includes("ENOENT"));
	assert.ok(whole.includes("echo pending"));
	win.handleInput("\t"); // read tool (error)
	win.handleInput("c");
	await flush();
	assert.equal(
		copied.at(-1),
		'read: src/missing.ts\n{\n  "path": "src/missing.ts"\n}\n--- result (error) 20ms ---\nENOENT',
	);
	win.handleInput("\t"); // pending bash tool
	win.handleInput("c");
	await flush();
	assert.equal(copied.at(-1), "bash: echo pending\n$ echo pending");
});

test("copy on empty-text turns and pure-text turns; list fallback labels", async () => {
	const turns = [
		{
			role: "assistant",
			text: "",
			timestamp: 1,
			blocks: [
				{ kind: "thinking", text: "only thinking" },
				{ kind: "tool", id: "t", name: "bash", arguments: { command: "ls" }, result: { text: "file.txt", isError: false } },
			],
		},
		{ role: "assistant", text: "plain reply", timestamp: 2 },
	];
	const { win, copied } = makeWindow({ rows: 30, turns });
	win.handleInput("\r"); // last turn: plain text
	win.handleInput("C");
	await flush();
	assert.equal(copied.at(-1), "plain reply");
	win.handleInput("c");
	await flush();
	assert.equal(copied.at(-1), "plain reply");
	win.handleInput("\x1b");
	win.handleInput("k"); // select empty-text turn
	win.handleInput("\r");
	win.handleInput("c");
	await flush();
	const transcript = copied.at(-1);
	assert.ok(transcript.includes("[Thinking]\nonly thinking"));
	assert.ok(transcript.includes("[Tool]\n"));
	assert.ok(transcript.includes("file.txt"));
	assert.ok(win.render(100).map(plain).join("\n").includes("thinking 1 · tools 1"));
	win.handleInput("\x1b");
	const listOut = win.render(100).map(plain).join("\n");
	assert.ok(listOut.includes("(no text · thinking 1 · tools 1)"));

	const emptyTurns = [{ role: "assistant", text: "", timestamp: 3 }];
	const { win: emptyWin } = makeWindow({ rows: 30, turns: emptyTurns });
	assert.ok(emptyWin.render(100).map(plain).join("\n").includes("(no text)"));
});

test("viewer footer prunes hints by priority and omits fold hints without collapsible blocks", () => {
	const turns = blockTurns();
	const { win } = makeWindow({ rows: 30, turns });
	win.handleInput("\r");
	let out = win.render(64).map(plain).join("\n");
	assert.ok(out.includes("esc/ctrl+c back"));
	assert.ok(out.includes("c copy"));
	out = win.render(44).map(plain).join("\n");
	assert.ok(out.includes("esc/ctrl+c back"));
	assert.ok(out.includes("c copy"));
	assert.ok(!out.includes("tab/⇧tab"));
	win.handleInput("\x1b");
	win.handleInput("g");
	win.handleInput("\r");
	const userOut = win.render(64).map(plain).join("\n");
	assert.ok(!userOut.includes("tab/⇧tab"));
	assert.ok(!userOut.includes("space fold"));
	assert.ok(!userOut.includes("e all"));
	assert.ok(!userOut.includes("C turn"));
	assert.ok(userOut.includes("c copy"));
	assert.ok(userOut.includes("esc/ctrl+c back"));
});

test("copy status width is reserved before pruning hints", async () => {
	const turns = blockTurns();
	const { win } = makeWindow({ rows: 30, turns });
	win.handleInput("\r");
	win.handleInput("c");
	await flush();
	for (const width of [80, 64, 44, 30, 16, 8]) {
		for (const line of win.render(width)) assert.equal(visibleWidth(line), width);
	}
	const out = win.render(64).map(plain).join("\n");
	assert.ok(out.includes("✓ copied"));
	assert.ok(out.includes("back"));
});

test("search prefers text matches and does not auto-expand hidden blocks", () => {
	const turns = [
		{
			role: "assistant",
			text: "needle in text",
			timestamp: 1,
			blocks: [
				{ kind: "text", text: "needle in text" },
				{ kind: "thinking", text: "needle in thinking" },
			],
		},
	];
	const { win } = makeWindow({ rows: 30, turns, theme: ansiTheme });
	win.handleInput("/");
	for (const ch of "needle") win.handleInput(ch);
	const listOut = win.render(100).map(plain).join("\n");
	assert.ok(listOut.includes("needle in text"));
	assert.ok(!listOut.includes("thinking:"));
	win.handleInput("\r");
	const viewerOut = win.render(100).map(plain).join("\n");
	assert.ok(!viewerOut.includes("needle in thinking"));
	assert.ok(viewerOut.includes("needle in text"));
	assert.equal(win.render(100).filter((line) => line.includes("\x1b[44m")).length, 0);
});

test("search auto-expands and focuses hidden thinking/tool matches with field labels", () => {
	const turns = [
		{ role: "user", text: "alpha first", timestamp: 1 },
		{
			role: "assistant",
			text: "intro",
			timestamp: 2,
			blocks: [
				{ kind: "text", text: "intro" },
				{ kind: "thinking", text: "hidden reasoning with beta keyword inside" },
				{
					kind: "tool",
					id: "t",
					name: "bash",
					arguments: { command: "echo gamma-arg" },
					result: { text: "delta-result", isError: false },
				},
			],
		},
	];
	const { win } = makeWindow({ rows: 30, turns, theme: ansiTheme });
	const width = 100;
	win.handleInput("/");
	for (const ch of "beta") win.handleInput(ch);
	let out = win.render(width).map(plain).join("\n");
	assert.ok(out.includes("1 / 2"));
	assert.ok(out.includes("thinking:"));
	assert.ok(out.includes("beta"));
	win.handleInput("\r");
	let lines = win.render(width);
	out = lines.map(plain).join("\n");
	assert.ok(out.includes("▾ Thinking"));
	assert.ok(out.includes("hidden reasoning with beta keyword inside"));
	assert.equal(lines.filter((line) => line.includes("\x1b[44m")).length, 1);

	for (const [query, expectList, expectViewer] of [
		["bash", "tool: bash", "$ echo gamma-arg"],
		["gamma-arg", "bash:", "$ echo gamma-arg"],
		["delta-result", "bash:", "delta-result"],
	]) {
		const { win: w } = makeWindow({ rows: 30, turns, theme: ansiTheme });
		w.handleInput("/");
		for (const ch of query) w.handleInput(ch);
		const listOut = w.render(width).map(plain).join("\n");
		assert.ok(listOut.includes(expectList), `list snippet for ${query}: ${listOut}`);
		w.handleInput("\r");
		const viewerOut = w.render(width).map(plain).join("\n");
		assert.ok(viewerOut.includes("▾ ✓ bash"), `expanded tool for ${query}`);
		assert.ok(viewerOut.includes(expectViewer), `expected ${expectViewer} for ${query}`);
		assert.equal(w.render(width).filter((line) => line.includes("\x1b[44m")).length, 1);
	}
});

test("search does not match across block boundaries and placeholders are not indexed", () => {
	const crossTurns = [
		{
			role: "assistant",
			text: "alpha",
			timestamp: 1,
			blocks: [
				{ kind: "text", text: "alpha" },
				{ kind: "thinking", text: "beta" },
			],
		},
	];
	const { win: crossWin } = makeWindow({ rows: 30, turns: crossTurns });
	crossWin.handleInput("/");
	for (const ch of "alpha beta") crossWin.handleInput(ch);
	assert.ok(crossWin.render(100).map(plain).join("\n").includes("0 / 1"));

	const placeholderTurns = [
		{
			role: "assistant",
			text: "plain",
			timestamp: 1,
			blocks: [
				{ kind: "text", text: "plain" },
				{ kind: "tool", id: "t", name: "bash", arguments: {}, result: { text: "   ", isError: false } },
			],
		},
	];
	for (const query of ["no args", "no output"]) {
		const { win } = makeWindow({ rows: 30, turns: placeholderTurns });
		win.handleInput("/");
		for (const ch of query) win.handleInput(ch);
		assert.ok(win.render(100).map(plain).join("\n").includes("0 / 1"), `placeholder query "${query}" must not match`);
	}
	const { win } = makeWindow({ rows: 30, turns: placeholderTurns });
	win.handleInput("\r");
	win.handleInput("\t");
	win.handleInput(" ");
	const viewerOut = win.render(100).map(plain).join("\n");
	assert.ok(viewerOut.includes("(no args)"));
	assert.ok(viewerOut.includes("(no output)"));
});

test("search locates matches inside args/result and falls back to block header beyond the display cap", () => {
	const bigArg = "echo " + "a".repeat(7000) + " needle-cap-arg";
	const bigThinking = "x".repeat(7000) + " needle-cap-think";
	const longText = Array.from({ length: 100 }, (_, i) => `text line ${i}`).join("\n\n");
	const turns = [
		{
			role: "assistant",
			text: longText,
			timestamp: 1,
			blocks: [
				{ kind: "text", text: longText },
				{ kind: "thinking", text: bigThinking },
				{
					kind: "tool",
					id: "t",
					name: "bash",
					arguments: { command: bigArg },
					result: { text: "z".repeat(7000) + " needle-cap-result", isError: false },
				},
			],
		},
	];
	for (const query of ["needle-cap-think", "needle-cap-arg", "needle-cap-result"]) {
		const { win } = makeWindow({ rows: 30, turns });
		win.handleInput("/");
		for (const ch of query) win.handleInput(ch);
		assert.ok(win.render(100).map(plain).join("\n").includes("1 / 1"));
		win.handleInput("\r");
		const viewerOut = win.render(100).map(plain).join("\n");
		assert.ok(!viewerOut.includes(query), `${query} beyond cap should not be rendered`);
		assert.ok(
			viewerOut.includes("Thinking") || viewerOut.includes("bash"),
			`block header should be visible for ${query}`,
		);
		assert.ok(!viewerOut.includes("text line 0"), "should have scrolled away from the top");
	}
});

test("search handles multi-word queries across wrapped lines by landing on the block header", () => {
	const turns = [
		{
			role: "assistant",
			text: "",
			timestamp: 1,
			blocks: [{ kind: "thinking", text: "line one\nline two" }],
		},
	];
	const { win } = makeWindow({ rows: 30, turns });
	win.handleInput("/");
	for (const ch of "one line") win.handleInput(ch);
	assert.ok(win.render(100).map(plain).join("\n").includes("1 / 1"));
	win.handleInput("\r");
	const out = win.render(100).map(plain).join("\n");
	assert.ok(out.includes("▾ Thinking"));
	assert.ok(out.includes("line one"));
});

test("search focuses an already-expanded matching block without collapsing it", () => {
	const turns = [
		{
			role: "assistant",
			text: "",
			timestamp: 1,
			blocks: [
				{ kind: "thinking", text: "hidden needle thought" },
				{ kind: "tool", id: "t", name: "bash", arguments: { command: "echo needle" }, result: { text: "ok", isError: false } },
			],
		},
	];
	const { win } = makeWindow({ rows: 30, turns, theme: ansiTheme });
	win.handleInput("\r");
	win.handleInput("e");
	win.handleInput("\x1b");
	win.handleInput("/");
	for (const ch of "needle") win.handleInput(ch);
	win.handleInput("\r");
	const lines = win.render(100);
	const out = lines.map(plain).join("\n");
	assert.ok(out.includes("▾ Thinking"));
	assert.ok(out.includes("hidden needle thought"));
	assert.equal(lines.filter((line) => line.includes("\x1b[44m")).length, 1);
});

test("hidden-block list snippets stay within exact width across sizes", () => {
	const longName = "very-long-tool-name-1234567890";
	const turns = [
		{
			role: "assistant",
			text: "visible",
			timestamp: 1,
			blocks: [
				{ kind: "text", text: "visible" },
				{ kind: "thinking", text: "some hidden needle content with lots of surrounding words to window around" },
				{ kind: "tool", id: "t", name: longName, arguments: { command: "echo needle" } },
			],
		},
	];
	for (const width of [120, 80, 60, 40, 30, 20, 16, 12, 8, 7, 4, 2, 1]) {
		const { win } = makeWindow({ rows: 30, turns });
		win.handleInput("/");
		for (const ch of "needle") win.handleInput(ch);
		const lines = win.render(width);
		for (const line of lines) assert.equal(visibleWidth(line), width);
		if (width >= 30) assert.ok(lines.map(plain).join("\n").includes("1 / 1"));
	}
	const { win } = makeWindow({ rows: 30, turns });
	win.handleInput("/");
	for (const ch of "needle") win.handleInput(ch);
	assert.ok(win.render(120).map(plain).join("\n").includes("thinking:"));
	const { win: nameWin } = makeWindow({ rows: 30, turns });
	nameWin.handleInput("/");
	for (const ch of "very-long") nameWin.handleInput(ch);
	const nameOut = nameWin.render(120).map(plain).join("\n");
	assert.ok(nameOut.includes("tool: very-long"));
});

test("expanded body display caps at 6000 chars and 120 lines while copy stays complete", async () => {
	const bigThinking = "a".repeat(7000);
	const manyLines = Array.from({ length: 200 }, (_, i) => `L${i}`).join("\n");

	const charTurns = [
		{ role: "assistant", text: "", timestamp: 1, blocks: [{ kind: "thinking", text: bigThinking }] },
	];
	const { win, copied } = makeWindow({ rows: 30, turns: charTurns });
	win.handleInput("\r");
	win.handleInput("e");
	win.handleInput("G");
	const out = win.render(100).map(plain).join("\n");
	assert.ok(out.includes("truncated · 7000 chars total"));
	assert.ok(out.includes("a".repeat(20)));
	win.handleInput("C");
	await flush();
	assert.equal(copied.at(-1), `[Thinking]\n${bigThinking}`);

	const lineTurns = [
		{ role: "assistant", text: "", timestamp: 1, blocks: [{ kind: "thinking", text: manyLines }] },
	];
	const { win: linesWin, copied: linesCopied } = makeWindow({ rows: 30, turns: lineTurns });
	linesWin.handleInput("\r");
	linesWin.handleInput("e");
	linesWin.handleInput("G");
	const linesOut = linesWin.render(100).map(plain).join("\n");
	assert.ok(linesOut.includes("truncated ·"));
	assert.ok(!linesOut.includes("L199"), "line beyond cap must not be displayed");
	linesWin.handleInput("C");
	await flush();
	assert.equal(linesCopied.at(-1), `[Thinking]\n${manyLines}`);
});

test("scroll anchors: Space collapses/clamps; e from inside an expanded block lands on its header", () => {
	const longLines = Array.from({ length: 60 }, (_, i) => `Answer line ${i}`).join("\n\n");
	const longThinking = Array.from({ length: 80 }, (_, i) => `Thinking line ${i}`).join("\n");
	const tailLines = Array.from({ length: 30 }, (_, i) => `Tail line ${i}`).join("\n\n");
	const turns = [
		{
			role: "assistant",
			text: `${longLines}\n\n${tailLines}`,
			timestamp: 1,
			blocks: [
				{ kind: "text", text: longLines },
				{ kind: "thinking", text: longThinking },
				{ kind: "text", text: tailLines },
			],
		},
	];
	const { win } = makeWindow({ rows: 30, turns });
	const width = 100;
	win.handleInput("\r");
	win.handleInput("\t"); // focus thinking
	win.handleInput(" "); // expand
	win.handleInput("G"); // bottom (tail text)
	let out = win.render(width).map(plain).join("\n");
	assert.ok(out.includes("Tail line 29"));
	win.handleInput(" "); // collapse while at bottom -> clamps
	const afterCollapse = win.render(width);
	for (const line of afterCollapse) assert.equal(visibleWidth(line), width);
	win.handleInput("\t"); // unfocused stop
	win.handleInput("e"); // expand all
	win.render(width);
	win.handleInput("G");
	win.render(width);
	for (let i = 0; i < 4; i++) win.handleInput("\x1b[5~"); // pageUp into the expanded thinking body
	const before = win.render(width).map(plain);
	assert.ok(before.slice(3, -3).some((line) => line.includes("Thinking line")));
	win.handleInput("e"); // collapse all with no focus; old scroll inside thinking -> land on header
	const after = win.render(width).map(plain);
	assert.ok(after[3].includes("▸ Thinking"), `expected thinking header at top of body, got: ${after[3]}`);
});

test("window defensively sanitizes direct Turn block fixtures and preserves literal thinking text", async () => {
	const evil = "\x1b[31mevil\x1b[39m\x07";
	const turns = [
		{
			role: "assistant",
			text: "text only",
			timestamp: 1,
			blocks: [
				{ kind: "text", text: "text only" },
				{ kind: "thinking", text: "Thinking: literal inner" },
				{
					kind: "tool",
					id: "t",
					name: evil,
					arguments: { command: `echo ${evil}` },
					result: { text: `\x1b]52;c;x\x07out\nline2`, isError: false },
				},
			],
		},
	];
	const { win, copied } = makeWindow({ rows: 30, turns });
	win.handleInput("\r");
	win.handleInput("e");
	const rawOut = win.render(100).join("\n");
	assert.ok(!rawOut.includes("\x1b[31m"), "no CSI in viewer output");
	assert.ok(!rawOut.includes("\x07"), "no BEL in viewer output");
	assert.ok(!rawOut.includes("\x1b]52"), "no OSC in viewer output");
	const plainOut = plain(rawOut);
	assert.ok(plainOut.includes("evil"));
	assert.ok(plainOut.includes("Thinking: literal inner"));
	assert.ok(plainOut.includes("out"));
	win.handleInput("C");
	await flush();
	const transcript = copied.at(-1);
	assert.ok(!transcript.includes("\x1b[31m"));
	assert.ok(!transcript.includes("\x1b]52"));
	assert.ok(transcript.includes("evil"));
});

test("expanded block states stay width/height bounded across sizes and invalidate cleanly", () => {
	const turns = blockTurns();
	for (const rows of [30, 12, 8, 4, 2]) {
		for (const width of [120, 80, 60, 40, 30, 16, 12, 8, 7, 4, 2, 1]) {
			const { win } = makeWindow({ rows, turns });
			win.handleInput("\r");
			win.handleInput("e");
			const layout = layoutFor(width, rows);
			const lines = win.render(width);
			assert.equal(lines.length, layout.totalHeight);
			for (const line of lines) assert.equal(visibleWidth(line), width);
		}
	}
	const { win } = makeWindow({ rows: 30, turns });
	win.handleInput("\r");
	win.handleInput("e");
	const before = win.render(100);
	win.invalidate();
	assert.deepEqual(win.render(100), before);
});

test("tool header truncates summary before duration and omits empty summary separators", () => {
	const longCmd = "echo " + "x".repeat(120);
	const turns = [
		{
			role: "assistant",
			text: "ok",
			timestamp: 1,
			blocks: [
				{ kind: "text", text: "ok" },
				{
					kind: "tool",
					id: "t1",
					name: "bash",
					arguments: { command: longCmd },
					result: { text: "done", isError: false, durationMs: 1400 },
				},
			],
		},
	];
	const { win } = makeWindow({ rows: 30, turns });
	win.handleInput("\r");
	const findHeader = (width) => win.render(width).map(plain).find((line) => line.includes("✓ bash"));
	let header = findHeader(100);
	assert.ok(header.includes("…"), "summary truncated at width 100");
	assert.ok(header.includes("1.4s"), "duration retained alongside truncated summary");
	assert.ok(!header.includes("·  ·"));
	header = findHeader(40);
	assert.ok(header.includes("…") && header.includes("1.4s"));
	header = findHeader(20);
	assert.ok(header.includes("1.4s"));
	assert.ok(!header.includes("· ·"));
	for (const width of [100, 60, 40, 30, 20, 12, 10]) {
		for (const line of win.render(width)) assert.equal(visibleWidth(line), width);
	}

	const emptyTurns = [
		{
			role: "assistant",
			text: "x",
			timestamp: 1,
			blocks: [
				{ kind: "tool", id: "a", name: "bash", arguments: {}, result: { text: "ok", isError: false, durationMs: 500 } },
				{ kind: "tool", id: "b", name: "bash", arguments: {}, result: { text: "ok", isError: false } },
			],
		},
	];
	const { win: emptyWin } = makeWindow({ rows: 30, turns: emptyTurns });
	emptyWin.handleInput("\r");
	const out = emptyWin.render(100).map(plain).join("\n");
	assert.ok(out.includes("▸ ✓ bash · 500ms"));
	const noDuration = out.split("\n").find((line) => line.includes("▸ ✓ bash") && !line.includes("500ms"));
	assert.ok(noDuration && !noDuration.trimEnd().endsWith("·"));

	// Focused truncated tool header must not inject SGR resets into selectedBg.
	const { win: focusedWin } = makeWindow({ rows: 30, turns, theme: ansiTheme });
	focusedWin.handleInput("\r");
	focusedWin.handleInput("\t"); // focus the tool block (only collapsible block)
	const focusedRaw = focusedWin.render(100).join("\n");
	assert.ok(!focusedRaw.includes("\x1b[0m"), "no mid-line SGR reset in focused tool header");
	const focusedLine = findSelectedLine(focusedWin.render(100));
	assert.ok(focusedLine.includes("…"));
	assert.ok(focusedLine.includes("1.4s"));

	// CJK summary at summaryBudget === 2 must not render a bare "· … ·".
	const cjkTurns = [
		{
			role: "assistant",
			text: "ok",
			timestamp: 1,
			blocks: [
				{ kind: "text", text: "ok" },
				{
					kind: "tool",
					id: "c1",
					name: "bash",
					arguments: { command: "\u4e2d\u6587\u6d4b\u8bd5\u5185\u5bb9\u5f88\u957f\u5f88\u957f" },
					result: { text: "done", isError: false, durationMs: 1400 },
				},
			],
		},
	];
	const { win: cjkWin } = makeWindow({ rows: 30, turns: cjkTurns });
	cjkWin.handleInput("\r");
	const cjkHeader = cjkWin.render(24).map(plain).find((line) => line.includes("✓ bash"));
	assert.ok(cjkHeader, "cjk header visible");
	assert.ok(cjkHeader.includes("1.4s"));
	assert.ok(!cjkHeader.includes("…"), `no bare ellipsis for CJK at summaryBudget=2: ${cjkHeader}`);
	for (const line of cjkWin.render(24)) assert.equal(visibleWidth(line), 24);
});

test("Tab/Space/e clear copy status; unhandled keys and copy preserve deferred search scroll", async () => {
	const turns = blockTurns();
	const { win } = makeWindow({ rows: 30, turns });
	win.handleInput("\r");
	win.handleInput("c");
	await flush();
	assert.ok(win.render(100).map(plain).join("\n").includes("✓ copied"));
	win.handleInput("\t");
	assert.ok(!win.render(100).map(plain).join("\n").includes("✓ copied"));
	win.handleInput("c");
	await flush();
	assert.ok(win.render(100).map(plain).join("\n").includes("✓ copied"));
	win.handleInput(" ");
	assert.ok(!win.render(100).map(plain).join("\n").includes("✓ copied"));
	win.handleInput("c");
	await flush();
	assert.ok(win.render(100).map(plain).join("\n").includes("✓ copied"));
	win.handleInput("e");
	assert.ok(!win.render(100).map(plain).join("\n").includes("✓ copied"));

	const longText = Array.from({ length: 100 }, (_, i) => `text line ${i}`).join("\n\n");
	const searchTurns = [
		{
			role: "assistant",
			text: `${longText}\n\nneedle-deep`,
			timestamp: 1,
			blocks: [
				{ kind: "text", text: `${longText}\n\nneedle-deep` },
				{ kind: "thinking", text: "hidden needle-think match" },
			],
		},
	];
	{
		const { win: w, copied } = makeWindow({ rows: 30, turns: searchTurns });
		w.handleInput("/");
		for (const ch of "needle-think") w.handleInput(ch);
		w.handleInput("\r"); // open viewer sets pendingSearchScroll
		w.handleInput("z"); // unhandled: must preserve pending scroll
		w.handleInput("c"); // copy focused block: preserves pending scroll
		await flush();
		assert.equal(copied.at(-1), "hidden needle-think match");
		const out = w.render(100).map(plain).join("\n");
		assert.ok(out.includes("hidden needle-think match"));
		assert.ok(out.includes("▾ Thinking"));
	}
	{
		const { win: w } = makeWindow({ rows: 30, turns: searchTurns });
		w.handleInput("/");
		for (const ch of "needle-deep") w.handleInput(ch);
		w.handleInput("\r");
		const out = w.render(100).map(plain).join("\n");
		assert.ok(out.includes("needle-deep"));
		assert.ok(!out.includes("text line 0"), "text search should scroll to the deep matching line");
		assert.ok(!out.includes("▾ Thinking"), "text-first search must not auto-expand");
	}
});

test("viewer footer keeps truncated back hint and drops space fold before tab focus", async () => {
	const turns = blockTurns();
	const { win } = makeWindow({ rows: 30, turns });
	win.handleInput("\r");
	let out = win.render(54).map(plain).join("\n");
	assert.ok(out.includes("tab/⇧tab focus"), out);
	assert.ok(!out.includes("space fold"), out);
	assert.ok(out.includes("c copy"));
	assert.ok(out.includes("esc/ctrl+c back"));
	win.handleInput("c");
	await flush();
	out = win.render(30).map(plain).join("\n");
	assert.ok(out.includes("✓ copied"));
	assert.ok(out.includes("enter"), `expected truncated back hint, got: ${out}`);
	for (const line of win.render(30)) assert.equal(visibleWidth(line), 30);
});

test("snippet windowing stays bounded at tiny widths and with CJK", () => {
	const cjkTurns = [
		{
			role: "assistant",
			text: "prefix",
			timestamp: 1,
			blocks: [
				{ kind: "text", text: "prefix" },
				{ kind: "thinking", text: "\u4e2d\u6587\u6d4b\u8bd5\u5185\u5bb9\u5f88\u591a\u5f88\u591a\u5f88\u591a" },
			],
		},
	];
	for (const width of [30, 20, 16, 12, 8, 7, 4, 2, 1]) {
		const { win } = makeWindow({ rows: 30, turns: cjkTurns });
		win.handleInput("/");
		for (const ch of "\u6d4b\u8bd5") win.handleInput(ch);
		const lines = win.render(width);
		for (const line of lines) assert.equal(visibleWidth(line), width);
		const out = lines.map(plain).join("\n");
		assert.ok(!out.includes("……"), `no double ellipsis at width ${width}: ${out}`);
	}
});

test("core: leading empty assistant fragment, thinking fallback, duplicate ids, Symbol args, bounded turnId", () => {
	const turns = turnsFromEntries([
		{ type: "message", message: { role: "assistant", content: [], timestamp: 1 } },
		{ type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "   " }], timestamp: 2 } },
		{
			type: "message",
			message: { role: "assistant", content: [{ type: "thinking", text: "fallback via text" }], timestamp: 5 },
		},
		{ type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "Thinking:   " }], timestamp: 6 } },
		{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "real reply" }], timestamp: 7 } },
	]);
	assert.equal(turns.length, 1);
	assert.equal(turns[0].timestamp, 5);
	assert.equal(turns[0].blocks[0].text, "fallback via text");
	assert.equal(turns[0].blocks[1].text, "real reply");
	assert.equal(turns[0].text, "real reply");
	assert.equal(turnId(turns[0]), "assistant:5:real reply");

	const dup = turnsFromEntries([
		{
			type: "message",
			message: {
				role: "assistant",
				content: [
					{ type: "toolCall", id: "same", name: "bash", arguments: { command: "first" } },
					{ type: "toolCall", id: "same", name: "bash", arguments: { command: "second" } },
				],
				timestamp: 1,
			},
		},
		{ type: "message", message: { role: "toolResult", toolCallId: "same", content: "res" } },
	]);
	assert.equal(dup[0].blocks[0].result, undefined);
	assert.equal(dup[0].blocks[1].result.text, "res");

	const symbolArgs = { kind: "tool", name: "bash", arguments: Symbol("x") };
	assert.equal(hasArgs(symbolArgs), true);
	assert.equal(formattedArgs(symbolArgs), "Symbol(x)");
	assert.equal(toolSummary(symbolArgs), "Symbol(x)");
	const fnArgs = { kind: "tool", name: "bash", arguments: () => {} };
	assert.equal(hasArgs(fnArgs), true);
	assert.ok(formattedArgs(fnArgs).length > 0);
	assert.ok(toolSummary(fnArgs).length > 0);

	const longSeed = {
		role: "assistant",
		text: "",
		timestamp: 3,
		blocks: [{ kind: "thinking", text: "y".repeat(300) }],
	};
	assert.equal(turnId(longSeed).length, "assistant:3:".length + 80);
});

test("theme tokens distinguish thinking, error, success and tool output colors", () => {
	const turns = blockTurns();
	const { win } = makeWindow({ rows: 30, turns, theme: colorTheme });
	win.handleInput("\r");
	win.handleInput("e");
	const out = win.render(120).join("\n");
	assert.ok(out.includes("[thinkingText]"), "thinking body uses thinkingText");
	assert.ok(out.includes("[error]") && out.includes("ENOENT"), "error result uses error color");
	assert.ok(out.includes("[success]✓"), "success glyph uses success color");
	assert.ok(out.includes("[toolOutput]") && out.includes("ok 3 tests"), "tool output uses toolOutput color");
	assert.ok(out.includes("[muted]"), "summary/args use muted color");
});

test("focused e anchors, tiny body heights, and openViewer resets focus while keeping expanded", () => {
	const longText = Array.from({ length: 40 }, (_, i) => `Paragraph ${i}`).join("\n\n");
	const turns = [
		{
			role: "assistant",
			text: longText,
			timestamp: 1,
			blocks: [
				{ kind: "text", text: longText },
				{ kind: "thinking", text: "Think line\nalpha" },
				{ kind: "text", text: "tail\ntail2" },
			],
		},
	];
	const { win } = makeWindow({ rows: 30, turns, theme: ansiTheme });
	win.handleInput("\r");
	win.handleInput("\t");
	const rowOf = (lines) => lines.findIndex((line) => line.includes("\x1b[44m"));
	let lines = win.render(100);
	const beforeRow = rowOf(lines);
	assert.ok(beforeRow >= 0);
	win.handleInput("e");
	lines = win.render(100);
	assert.equal(rowOf(lines), beforeRow);
	win.handleInput("e");
	lines = win.render(100);
	assert.equal(rowOf(lines), beforeRow);

	const { win: tiny } = makeWindow({ rows: 6, turns, theme: ansiTheme });
	tiny.handleInput("\r");
	tiny.handleInput("\t");
	tiny.handleInput(" ");
	tiny.handleInput("e");
	tiny.handleInput("e");
	tiny.handleInput("\x1b[5~");
	for (const line of tiny.render(80)) assert.equal(visibleWidth(line), 80);
	assert.equal(tiny.render(80).length, layoutFor(80, 6).totalHeight);

	// Alternate focus keys: right/[ move forward, left/] move backward.
	const { win: altWin } = makeWindow({ rows: 30, turns: blockTurns(), theme: ansiTheme });
	const focusedRow = () => {
		const lines = altWin.render(100);
		const row = lines.findIndex((line) => line.includes("\x1b[44m"));
		return row >= 0 ? plain(lines[row] ?? "") : "";
	};
	altWin.handleInput("\r");
	altWin.handleInput("\x1b[C"); // right -> next focus (thinking)
	assert.ok(focusedRow().includes("Thinking"));
	altWin.handleInput("\x1b[C"); // right -> next focus (bash npm test)
	assert.ok(focusedRow().includes("bash"));
	altWin.handleInput("\x1b[D"); // left -> previous focus (thinking)
	assert.ok(focusedRow().includes("Thinking"));
	altWin.handleInput("]"); // next -> bash
	assert.ok(focusedRow().includes("bash"));
	altWin.handleInput("["); // previous -> thinking
	assert.ok(focusedRow().includes("Thinking"));
	altWin.handleInput("\x1b[D"); // left from first -> unfocused stop
	assert.equal(altWin.render(100).filter((line) => line.includes("\x1b[44m")).length, 0);

	const { win: reopenWin } = makeWindow({ rows: 30, turns: blockTurns(), theme: ansiTheme });
	reopenWin.handleInput("\r");
	reopenWin.handleInput("e");
	reopenWin.handleInput("\t");
	assert.equal(reopenWin.render(100).filter((line) => line.includes("\x1b[44m")).length, 1);
	reopenWin.handleInput("\x1b");
	reopenWin.handleInput("\r");
	const reopened = reopenWin.render(100);
	assert.equal(reopened.filter((line) => line.includes("\x1b[44m")).length, 0, "focus reset on openViewer");
	assert.ok(reopened.map(plain).join("\n").includes("ok 3 tests"), "expanded state persists across reopen");
});
