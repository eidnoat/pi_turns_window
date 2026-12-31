import {
	Input,
	Markdown,
	decodePrintableKey,
	matchesKey,
	sliceByColumn,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
	type Component,
	type Focusable,
	type MarkdownTheme,
} from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	argsSearchText,
	formatWhen,
	formattedArgs,
	hasArgs,
	highlightMatches,
	moveSelection,
	normalizeQuery,
	pickerWindow,
	previewPlainText,
	roleBadge,
	sanitizeMarkdownText,
	sanitizePlainText,
	toggleStar,
	toolSummary,
	turnId,
	visibleSlice,
	type ToolResultInfo,
	type Turn,
	type TurnBlock,
} from "./core.ts";

export type WindowTier = "full" | "wide" | "compact" | "plain";

export type WindowLayout = {
	width: number;
	rows: number;
	totalHeight: number;
	borderless: boolean;
	tier: WindowTier;
};

export function layoutFor(width: number, rows: number): WindowLayout {
	const safeWidth = Number.isFinite(width) && width >= 1 ? Math.floor(width) : 80;
	const safeRows = Number.isFinite(rows) && rows >= 1 ? Math.floor(rows) : 24;
	const availHeight = Math.max(1, safeRows - 2);
	const totalHeight = Math.max(1, Math.min(Math.max(1, Math.floor(safeRows * 0.8)), availHeight));
	const borderless = totalHeight < 4 || safeRows <= 3 || safeWidth < 8;
	const tier: WindowTier = borderless ? "plain" : totalHeight >= 10 ? "full" : totalHeight >= 8 ? "wide" : "compact";
	return { width: safeWidth, rows: safeRows, totalHeight, borderless, tier };
}

export function bodyHeightFor(layout: WindowLayout, view: "list" | "viewer"): number {
	if (layout.tier === "plain") return layout.totalHeight;
	if (layout.tier === "compact") return Math.max(0, layout.totalHeight - 3);
	const chrome = view === "viewer" ? 6 : layout.tier === "full" ? 8 : 6;
	return Math.max(0, layout.totalHeight - chrome);
}

export type ListColumns = {
	selector: boolean;
	role: boolean;
	time: boolean;
	latest: boolean;
	star: boolean;
	previewW: number;
};

export function listColumns(width: number, borderless: boolean): ListColumns {
	if (borderless) {
		if (width < 2) {
			return { selector: false, role: false, time: false, latest: false, star: false, previewW: Math.max(0, width) };
		}
		if (width < 6) {
			return { selector: true, role: false, time: false, latest: false, star: false, previewW: Math.max(0, width - 2) };
		}
		return { selector: true, role: false, time: false, latest: false, star: true, previewW: Math.max(0, width - 4) };
	}
	const contentW = Math.max(0, width - 4);
	if (width >= 60) {
		return { selector: true, role: true, time: true, latest: true, star: true, previewW: Math.max(0, contentW - 22) };
	}
	if (width >= 30) {
		return { selector: true, role: true, time: false, latest: true, star: true, previewW: Math.max(0, contentW - 10) };
	}
	if (width >= 16) {
		return { selector: true, role: false, time: false, latest: false, star: true, previewW: Math.max(0, contentW - 4) };
	}
	return { selector: true, role: false, time: false, latest: false, star: false, previewW: Math.max(0, contentW - 2) };
}

export function markdownThemeFrom(theme: Theme): MarkdownTheme {
	return {
		heading: (value) => theme.bold(theme.fg("mdHeading", value)),
		link: (value) => theme.fg("mdLink", value),
		linkUrl: (value) => theme.fg("mdLinkUrl", value),
		code: (value) => theme.fg("mdCode", value),
		codeBlock: (value) => theme.fg("mdCodeBlock", value),
		codeBlockBorder: (value) => theme.fg("mdCodeBlockBorder", value),
		quote: (value) => theme.fg("mdQuote", value),
		quoteBorder: (value) => theme.fg("mdQuoteBorder", value),
		hr: (value) => theme.fg("mdHr", value),
		listBullet: (value) => theme.fg("mdListBullet", value.replace(/^[-*+]/u, "•")),
		bold: (value) => theme.bold(value),
		italic: (value) => theme.italic(value),
		underline: (value) => theme.underline(value),
		strikethrough: (value) => theme.strikethrough(value),
	};
}

export type KeybindingsLike = {
	matches(data: string, keybinding: string): boolean;
	getKeys(keybinding: string): readonly string[];
};

export type WindowTui = {
	terminal: { rows: number; columns: number };
	requestRender(): void;
};

export type TurnsWindowInit = {
	tui: WindowTui;
	theme: Theme;
	keybindings: KeybindingsLike;
	done: (result: void) => void;
	turns: Turn[];
	stars: Iterable<string>;
	copyText: (text: string) => Promise<void>;
	saveStars: (ids: Set<string>) => void;
};

type Hint = { keys: string; desc: string };

type TurnEntry = {
	index: number;
	turn: Turn;
	id: string;
	plain: string;
	lower: string;
	thinkingCount: number;
	toolCount: number;
};

type ViewTextBlock = { kind: "text"; text: string; rawText: string };
type ViewThinkingBlock = { kind: "thinking"; text: string };
type ViewToolBlock = {
	kind: "tool";
	id: string;
	name: string;
	hasArgs: boolean;
	formattedArgs: string;
	argsSearchText: string;
	summary: string;
	hasResult: boolean;
	resultText: string;
	resultIsEmpty: boolean;
	isError: boolean;
	durationMs?: number;
	durationLabel: string;
};
type ViewBlock = ViewTextBlock | ViewThinkingBlock | ViewToolBlock;

type SearchField = {
	blockIndex: number;
	kind: "thinking" | "tool";
	source: "thinking" | "name" | "summary" | "args" | "result";
	label: string;
	text: string;
	lower: string;
};

type EntryView = {
	blocks: ViewBlock[];
	blockFields: SearchField[];
};

type BodyLine = { line: string; searchText: string | null };
type BodySection = { start: number; end: number };
type ExpandedBody = {
	lines: string[];
	searchTexts: (string | null)[];
	sections: { args?: BodySection; result?: BodySection; thinking?: BodySection };
};

type BlockRange = {
	start: number;
	end: number;
	sections?: { args?: BodySection; result?: BodySection; thinking?: BodySection };
};

type BuiltViewer = {
	lines: string[];
	lineSearch: (string | null)[];
	lineBlocks: number[];
	headerLines: Map<number, number>;
	blockRanges: Map<number, BlockRange>;
};

type ViewerView = {
	headerLines: Map<number, number>;
	lineBlocks: number[];
	blockRanges: Map<number, BlockRange>;
	totalLines: number;
};

type ViewerCache = {
	index: number;
	contentW: number;
	textBlocks: Map<number, { md: Markdown; lines: string[] }>;
	expandedBodies: Map<number, ExpandedBody>;
};

type PendingSearchScroll =
	| { needle: string; kind: "text" }
	| { needle: string; kind: "block"; blockIndex: number; source: SearchField["source"] };

type PendingAnchor =
	| { type: "focus"; blockIndex: number }
	| { type: "block"; blockIndex: number; offset: number };

const MAX_BLOCK_CHARS = 6000;
const MAX_BLOCK_LINES = 120;

const KEY_NAMES: Record<string, string> = {
	up: "↑",
	down: "↓",
	left: "←",
	right: "→",
	escape: "esc",
	return: "enter",
	pageup: "pgup",
	pagedown: "pgdn",
	backspace: "backspace",
	delete: "del",
};

function prettyKeyName(key: string): string {
	return KEY_NAMES[key.toLowerCase()] ?? key;
}

function printableKey(data: string): string | undefined {
	const decoded = decodePrintableKey(data);
	if (decoded !== undefined) return decoded;
	if (data.length === 1 && data.charCodeAt(0) >= 32) return data;
	return undefined;
}

function charsLabel(count: number): string {
	return count < 1000 ? `${count} chars` : `${(count / 1000).toFixed(1)}k chars`;
}

function formatDurationMs(ms: number): string {
	return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function padToWidth(text: string, width: number): string {
	if (width <= 0) return "";
	const current = visibleWidth(text);
	if (current === width) return text;
	if (current < width) return text + " ".repeat(width - current);
	return truncateToWidth(text, width, "…", true);
}

function leftRight(left: string, right: string, width: number): string {
	if (width <= 0) return "";
	if (!right) return padToWidth(left, width);
	const rightWidth = visibleWidth(right);
	if (rightWidth >= width) return padToWidth(right, width);
	const availableLeft = width - rightWidth - 1;
	const fittedLeft = availableLeft > 0 ? truncateToWidth(left, availableLeft, "…", false) : "";
	const gap = Math.max(1, width - visibleWidth(fittedLeft) - rightWidth);
	return fittedLeft + " ".repeat(gap) + right;
}

function clampIndex(value: number, total: number): number {
	if (total <= 0) return 0;
	return Math.max(0, Math.min(total - 1, value));
}

function scrollbarThumb(total: number, viewport: number, offset: number): [number, number] | undefined {
	if (total <= viewport || viewport <= 0) return undefined;
	const thumbSize = Math.max(1, Math.min(viewport, Math.floor((viewport * viewport) / total)));
	const maxOffset = Math.max(1, total - viewport);
	const clamped = Math.max(0, Math.min(offset, maxOffset));
	const maxStart = viewport - thumbSize;
	const start = Math.max(0, Math.min(maxStart, Math.round((clamped * maxStart) / maxOffset)));
	return [start, start + thumbSize];
}

function windowAround(text: string, idx: number, needleLen: number, maxCols: number): string {
	if (maxCols <= 0) return "";
	const total = visibleWidth(text);
	if (total <= maxCols) return text;
	if (maxCols === 1) return "…";
	const hitCol = visibleWidth(text.slice(0, idx));
	if (maxCols === 2) {
		if (hitCol > 0) return `…${sliceByColumn(text, hitCol, 1, true)}`;
		return `${sliceByColumn(text, 0, 1, true)}…`;
	}
	const hitWidth = Math.max(1, Math.min(maxCols, visibleWidth(text.slice(idx, idx + Math.max(1, needleLen)))));
	let start = Math.max(0, hitCol - Math.floor(Math.max(0, maxCols - hitWidth) / 2));
	start = Math.min(start, Math.max(0, total - maxCols));
	for (let pass = 0; pass < 3; pass++) {
		const lead = start > 0;
		const availBase = maxCols - (lead ? 1 : 0);
		const trail = start + availBase < total;
		const avail = Math.max(1, availBase - (trail ? 1 : 0));
		if (hitCol < start) start = hitCol;
		else if (hitCol + hitWidth > start + avail) start = Math.max(0, hitCol + hitWidth - avail);
		start = Math.max(0, Math.min(start, Math.max(0, total - avail)));
	}
	const lead = start > 0;
	let avail = maxCols - (lead ? 1 : 0);
	const trail = start + avail < total;
	if (trail) avail -= 1;
	avail = Math.max(0, avail);
	const slice = avail > 0 ? sliceByColumn(text, start, avail, true) : "";
	if (visibleWidth(slice) === 0) {
		const fallback = sliceByColumn(
			text,
			Math.max(0, Math.min(start, Math.max(0, total - 1))),
			Math.max(1, maxCols - 1),
			true,
		);
		return visibleWidth(fallback) > 0 ? `…${fallback}` : "…";
	}
	const result = `${lead ? "…" : ""}${slice}${trail ? "…" : ""}`;
	return visibleWidth(result) > maxCols ? truncateToWidth(result, maxCols, "…", false) : result;
}

function lineSearchText(line: string): string {
	return sanitizePlainText(stripTerminalSequences(line));
}

export class TurnsWindow implements Component, Focusable {
	private readonly tui: WindowTui;
	private readonly theme: Theme;
	private readonly keybindings: KeybindingsLike;
	private readonly done: (result: void) => void;
	private readonly entries: TurnEntry[];
	private readonly copyText: (text: string) => Promise<void>;
	private readonly saveStars: (ids: Set<string>) => void;
	private stars: Set<string>;

	private view: "list" | "viewer" = "list";
	private selected = 0;
	private query = "";
	private searching = false;
	private starredOnly = false;
	private viewerIndex = 0;
	private viewerScroll = 0;
	private status = "";
	private statusLevel: "" | "success" | "error" = "";
	private focusedState = false;
	private disposed = false;
	private copyToken = 0;
	private lastWidth = 80;

	private focusedBlock: number | null = null;
	private readonly expanded = new Set<string>();
	private readonly entryViews = new Map<number, EntryView>();
	private viewerCache: ViewerCache | undefined;
	private lastView: ViewerView | undefined;
	private pendingSearchScroll: PendingSearchScroll | null = null;
	private pendingAnchor: PendingAnchor | null = null;

	private readonly searchInput: Input;

	constructor(init: TurnsWindowInit) {
		this.tui = init.tui;
		this.theme = init.theme;
		this.keybindings = init.keybindings;
		this.done = init.done;
		this.entries = init.turns.map((turn, index) => {
			const plain = sanitizePlainText(turn.text);
			let thinkingCount = 0;
			let toolCount = 0;
			for (const block of turn.blocks ?? []) {
				if (block.kind === "thinking") thinkingCount++;
				else if (block.kind === "tool") toolCount++;
			}
			return {
				index,
				turn,
				id: turnId(turn),
				plain,
				lower: plain.toLowerCase(),
				thinkingCount,
				toolCount,
			};
		});
		this.stars = new Set(init.stars);
		this.copyText = init.copyText;
		this.saveStars = init.saveStars;
		// Escape/cancel is handled in handleListInput against the injected keybindings.
		// Leave onEscape unset so Input's global keybindings cannot bypass a custom cancel binding.
		this.searchInput = new Input({
			prompt: "",
			placeholder: "type to search…",
			placeholderStyle: (text) => this.theme.fg("dim", text),
		});
		this.selected = Math.max(0, this.entries.length - 1);
	}

	get focused(): boolean {
		return this.focusedState;
	}

	set focused(value: boolean) {
		this.focusedState = value;
		this.syncInputFocus();
	}

	invalidate(): void {
		this.clearViewerCache();
		this.searchInput.invalidate();
	}

	dispose(): void {
		this.invalidate();
		this.disposed = true;
		this.copyToken++;
	}

	private clearViewerCache(): void {
		if (this.viewerCache) {
			for (const entry of this.viewerCache.textBlocks.values()) entry.md.invalidate();
		}
		this.viewerCache = undefined;
	}

	private ensureViewerCache(index: number, contentW: number): ViewerCache {
		if (this.viewerCache && this.viewerCache.index === index && this.viewerCache.contentW === contentW) {
			return this.viewerCache;
		}
		this.clearViewerCache();
		this.viewerCache = { index, contentW, textBlocks: new Map(), expandedBodies: new Map() };
		return this.viewerCache;
	}

	private syncInputFocus(): void {
		this.searchInput.focused = this.focusedState && this.searching;
	}

	private terminalRows(): number {
		const rows = this.tui.terminal?.rows;
		return Number.isFinite(rows) && rows > 0 ? Math.floor(rows) : 24;
	}

	private layout(): WindowLayout {
		return layoutFor(this.lastWidth, this.terminalRows());
	}

	private queryIsEmpty(): boolean {
		return normalizeQuery(this.query) === "";
	}

	private entryView(index: number): EntryView {
		const cached = this.entryViews.get(index);
		if (cached) return cached;
		const entry = this.entries[index]!;
		const rawBlocks: TurnBlock[] =
			entry.turn.blocks && entry.turn.blocks.length > 0
				? entry.turn.blocks
				: entry.turn.text
					? [{ kind: "text", text: entry.turn.text }]
					: [];
		const blocks: ViewBlock[] = [];
		const blockFields: SearchField[] = [];

		rawBlocks.forEach((raw, blockIndex) => {
			if (raw.kind === "text") {
				const rawText = typeof raw.text === "string" ? raw.text : "";
				blocks.push({ kind: "text", text: sanitizeMarkdownText(rawText), rawText });
				return;
			}
			if (raw.kind === "thinking") {
				// Core already stripped ANSI/"Thinking:"; apply only idempotent sanitization here.
				const text = sanitizeMarkdownText(typeof raw.text === "string" ? raw.text : "");
				blocks.push({ kind: "thinking", text });
				const fieldText = sanitizePlainText(text);
				if (fieldText) {
					blockFields.push({
						blockIndex,
						kind: "thinking",
						source: "thinking",
						label: "thinking",
						text: fieldText,
						lower: fieldText.toLowerCase(),
					});
				}
				return;
			}
			const name = sanitizePlainText(typeof raw.name === "string" ? raw.name : "") || "tool";
			const helperBlock = { kind: "tool" as const, name, arguments: raw.arguments, result: raw.result };
			const result: ToolResultInfo | undefined =
				raw.result && typeof raw.result === "object" ? raw.result : undefined;
			const hasResult = result !== undefined;
			const resultText = hasResult
				? sanitizeMarkdownText(typeof result!.text === "string" ? result!.text : "")
				: "";
			const resultIsEmpty = !hasResult || resultText.trim() === "";
			const durationMs =
				hasResult && typeof result!.durationMs === "number" && Number.isFinite(result!.durationMs) && result!.durationMs >= 0
					? result!.durationMs
					: undefined;
			const viewBlock: ViewToolBlock = {
				kind: "tool",
				id: typeof raw.id === "string" ? raw.id : "",
				name,
				hasArgs: hasArgs(helperBlock),
				formattedArgs: formattedArgs(helperBlock),
				argsSearchText: argsSearchText(helperBlock),
				summary: toolSummary(helperBlock),
				hasResult,
				resultText,
				resultIsEmpty,
				isError: hasResult && result!.isError === true,
				durationMs,
				durationLabel: durationMs !== undefined ? formatDurationMs(durationMs) : "",
			};
			blocks.push(viewBlock);
			const candidates: Array<{ source: SearchField["source"]; label: string; text: string; raw: string }> = [
				{ source: "name", label: "tool", text: sanitizePlainText(name), raw: name },
				{ source: "summary", label: name, text: sanitizePlainText(viewBlock.summary), raw: viewBlock.summary },
				{ source: "args", label: name, text: viewBlock.argsSearchText, raw: viewBlock.argsSearchText },
				{ source: "result", label: name, text: hasResult ? sanitizePlainText(resultText) : "", raw: resultText },
			];
			for (const candidate of candidates) {
				if (!candidate.text) continue;
				blockFields.push({
					blockIndex,
					kind: "tool",
					source: candidate.source,
					label: candidate.label,
					text: candidate.text,
					lower: candidate.text.toLowerCase(),
				});
			}
		});

		const view: EntryView = { blocks, blockFields };
		this.entryViews.set(index, view);
		return view;
	}

	private filteredEntries(): TurnEntry[] {
		const needle = normalizeQuery(this.query);
		return this.entries.filter((entry) => {
			if (this.starredOnly && !this.stars.has(entry.id)) return false;
			if (needle === "") return true;
			if (entry.lower.includes(needle)) return true;
			return this.entryView(entry.index).blockFields.some((field) => field.lower.includes(needle));
		});
	}

	private selectEntryIndex(entry: TurnEntry | undefined, list: TurnEntry[]): number {
		if (!entry || list.length === 0) return 0;
		const direct = list.indexOf(entry);
		if (direct >= 0) return direct;
		const index = list.findIndex((item) => item.id === entry.id);
		return index >= 0 ? index : 0;
	}

	private clearSearch(): void {
		const before = this.filteredEntries();
		const current = before[this.selected];
		this.query = "";
		this.searching = false;
		this.searchInput.setValue("");
		this.syncInputFocus();
		const next = this.filteredEntries();
		this.selected = this.selectEntryIndex(current, next);
	}

	private ensureSearchAvailable(layout: WindowLayout): void {
		if (layout.tier !== "full" && this.searching) {
			this.searching = false;
			if (this.queryIsEmpty()) {
				this.query = "";
				this.searchInput.setValue("");
			}
			this.syncInputFocus();
		}
	}

	private locateSearchInView(entryIndex: number, needle: string): void {
		const entry = this.entries[entryIndex]!;
		if (entry.lower.includes(needle)) {
			this.pendingSearchScroll = { needle, kind: "text" };
			return;
		}
		const view = this.entryView(entryIndex);
		const field = view.blockFields.find((candidate) => candidate.lower.includes(needle));
		if (!field) {
			this.pendingSearchScroll = null;
			return;
		}
		this.expanded.add(`${entryIndex}:${field.blockIndex}`);
		this.focusedBlock = field.blockIndex;
		this.pendingSearchScroll = { needle, kind: "block", blockIndex: field.blockIndex, source: field.source };
	}

	private openViewer(entry: TurnEntry): void {
		this.viewerIndex = entry.index;
		this.viewerScroll = 0;
		this.status = "";
		this.statusLevel = "";
		this.searching = false;
		this.focusedBlock = null;
		this.pendingAnchor = null;
		this.pendingSearchScroll = null;
		this.lastView = undefined;
		const needle = normalizeQuery(this.query);
		if (needle !== "") this.locateSearchInView(entry.index, needle);
		if (this.queryIsEmpty()) {
			this.query = "";
			this.searchInput.setValue("");
		}
		this.syncInputFocus();
		this.view = "viewer";
	}

	private closeViewer(): void {
		this.view = "list";
		this.status = "";
		this.statusLevel = "";
		this.focusedBlock = null;
		this.pendingAnchor = null;
		this.pendingSearchScroll = null;
		this.lastView = undefined;
		this.copyToken++;
	}

	handleInput(data: string): void {
		if (this.disposed) return;
		this.syncInputFocus();
		const layout = this.layout();
		this.ensureSearchAvailable(layout);
		if (this.view === "viewer") {
			this.handleViewerInput(data);
			return;
		}
		this.handleListInput(data, layout);
	}

	private handleListInput(data: string, layout: WindowLayout): void {
		const list = this.filteredEntries();
		this.selected = clampIndex(this.selected, list.length);

		if (this.searching) {
			if (this.keybindings.matches(data, "tui.select.cancel")) {
				this.clearSearch();
				this.tui.requestRender();
				return;
			}
			if (this.keybindings.matches(data, "tui.select.up")) {
				this.selected = moveSelection(this.selected, list.length, -1);
				this.tui.requestRender();
				return;
			}
			if (this.keybindings.matches(data, "tui.select.down")) {
				this.selected = moveSelection(this.selected, list.length, 1);
				this.tui.requestRender();
				return;
			}
			const page = this.listPageSize();
			if (this.keybindings.matches(data, "tui.select.pageUp")) {
				this.selected = moveSelection(this.selected, list.length, -page);
				this.tui.requestRender();
				return;
			}
			if (this.keybindings.matches(data, "tui.select.pageDown")) {
				this.selected = moveSelection(this.selected, list.length, page);
				this.tui.requestRender();
				return;
			}
			if (this.keybindings.matches(data, "tui.select.confirm") || data === "\n") {
				const entry = list[this.selected];
				if (!entry) return;
				this.openViewer(entry);
				this.tui.requestRender();
				return;
			}
			const previousValue = this.searchInput.getValue();
			const current = list[this.selected];
			this.searchInput.handleInput(data);
			if (this.searchInput.getValue() !== previousValue) {
				this.query = this.searchInput.getValue();
				const next = this.filteredEntries();
				this.selected = this.selectEntryIndex(current, next);
			}
			this.tui.requestRender();
			return;
		}

		if (this.keybindings.matches(data, "tui.select.cancel")) {
			if (!this.queryIsEmpty()) {
				this.clearSearch();
				this.tui.requestRender();
				return;
			}
			this.done(undefined);
			return;
		}
		const key = printableKey(data);
		if (key === "/") {
			if (layout.tier !== "full") return;
			this.searching = true;
			this.searchInput.setValue(this.query);
			this.syncInputFocus();
			this.tui.requestRender();
			return;
		}
		const current = list[this.selected];
		if (key === "s" || key === "S") {
			if (!current) return;
			this.stars = toggleStar(this.stars, current.id);
			this.saveStars(this.stars);
			const next = this.filteredEntries();
			this.selected = this.starredOnly ? clampIndex(this.selected, next.length) : this.selectEntryIndex(current, next);
			this.tui.requestRender();
			return;
		}
		if (key === "f" || key === "F") {
			this.starredOnly = !this.starredOnly;
			const next = this.filteredEntries();
			this.selected = this.selectEntryIndex(current, next);
			this.tui.requestRender();
			return;
		}
		if (key === "g") {
			this.selected = 0;
			this.tui.requestRender();
			return;
		}
		if (key === "G") {
			this.selected = Math.max(0, list.length - 1);
			this.tui.requestRender();
			return;
		}
		const page = this.listPageSize();
		if (this.keybindings.matches(data, "tui.select.up") || key === "k") {
			this.selected = moveSelection(this.selected, list.length, -1);
		} else if (this.keybindings.matches(data, "tui.select.down") || key === "j") {
			this.selected = moveSelection(this.selected, list.length, 1);
		} else if (this.keybindings.matches(data, "tui.select.pageUp")) {
			this.selected = moveSelection(this.selected, list.length, -page);
		} else if (this.keybindings.matches(data, "tui.select.pageDown")) {
			this.selected = moveSelection(this.selected, list.length, page);
		} else if (this.keybindings.matches(data, "tui.select.confirm") || data === "\n") {
			if (!current) return;
			this.openViewer(current);
			this.tui.requestRender();
			return;
		} else {
			return;
		}
		this.tui.requestRender();
	}

	private contextCopyText(entry: TurnEntry, view: EntryView): string {
		if (this.focusedBlock !== null) {
			const block = view.blocks[this.focusedBlock];
			if (block?.kind === "thinking") return block.text;
			if (block?.kind === "tool") return this.toolBlockText(block);
		}
		if (entry.turn.text !== "") return entry.turn.text;
		return this.wholeTurnTranscript(entry, view);
	}

	private toolBlockText(block: ViewToolBlock): string {
		const header = block.summary ? `${block.name}: ${block.summary}` : block.name;
		const args = block.hasArgs && block.formattedArgs ? block.formattedArgs : "(no args)";
		let out = `${header}\n${args}`;
		if (block.hasResult) {
			const duration = block.durationLabel ? ` ${block.durationLabel}` : "";
			const error = block.isError ? " (error)" : "";
			out += `\n--- result${error}${duration} ---\n${block.resultIsEmpty ? "(no output)" : block.resultText}`;
		}
		return out;
	}

	private wholeTurnTranscript(entry: TurnEntry, view: EntryView): string {
		const hasHidden = view.blocks.some((block) => block.kind !== "text");
		if (!hasHidden) return entry.turn.text;
		return view.blocks
			.map((block) => {
				if (block.kind === "text") return block.rawText;
				if (block.kind === "thinking") return `[Thinking]\n${block.text}`;
				return `[Tool]\n${this.toolBlockText(block)}`;
			})
			.join("\n\n");
	}

	private copyWithStatus(text: string): void {
		this.status = "";
		this.statusLevel = "";
		const token = ++this.copyToken;
		void (async () => {
			let ok = false;
			try {
				await this.copyText(text);
				ok = true;
			} catch {
				ok = false;
			}
			if (this.disposed || token !== this.copyToken) return;
			this.status = ok ? "✓ copied" : "copy failed";
			this.statusLevel = ok ? "success" : "error";
			this.tui.requestRender();
		})();
		this.tui.requestRender();
	}

	private collapsibleIndices(view: EntryView): number[] {
		const indices: number[] = [];
		view.blocks.forEach((block, index) => {
			if (block.kind !== "text") indices.push(index);
		});
		return indices;
	}

	private handleViewerInput(data: string): void {
		const entry = this.entries[this.viewerIndex];
		if (!entry) {
			this.closeViewer();
			this.tui.requestRender();
			return;
		}
		const view = this.entryView(entry.index);
		const key = printableKey(data);

		if (key === "C") {
			this.copyWithStatus(this.wholeTurnTranscript(entry, view));
			return;
		}
		if (key === "c" || this.keybindings.matches(data, "app.message.copy")) {
			this.copyWithStatus(this.contextCopyText(entry, view));
			return;
		}
		if (
			this.keybindings.matches(data, "tui.select.confirm") ||
			data === "\n" ||
			this.keybindings.matches(data, "tui.select.cancel")
		) {
			this.closeViewer();
			this.tui.requestRender();
			return;
		}

		const collapsible = this.collapsibleIndices(view);
		const focusNext = matchesKey(data, "tab") || matchesKey(data, "right") || key === "]";
		const focusPrev = matchesKey(data, "shift+tab") || matchesKey(data, "left") || key === "[";
		if (focusNext || focusPrev) {
			if (collapsible.length === 0) return;
			const delta = focusPrev ? -1 : 1;
			const positions: (number | null)[] = [null, ...collapsible];
			const currentPos = this.focusedBlock === null ? 0 : collapsible.indexOf(this.focusedBlock) + 1;
			const nextPos = (((currentPos + delta) % positions.length) + positions.length) % positions.length;
			this.focusedBlock = positions[nextPos] ?? null;
			this.pendingSearchScroll = null;
			this.pendingAnchor =
				this.focusedBlock !== null ? { type: "focus", blockIndex: this.focusedBlock } : null;
			this.status = "";
			this.statusLevel = "";
			this.tui.requestRender();
			return;
		}
		if (matchesKey(data, "space")) {
			if (this.focusedBlock === null) return;
			const block = view.blocks[this.focusedBlock];
			if (!block || block.kind === "text") return;
			const expandedKey = `${entry.index}:${this.focusedBlock}`;
			if (this.expanded.has(expandedKey)) this.expanded.delete(expandedKey);
			else this.expanded.add(expandedKey);
			this.pendingSearchScroll = null;
			this.pendingAnchor = { type: "focus", blockIndex: this.focusedBlock };
			this.status = "";
			this.statusLevel = "";
			this.tui.requestRender();
			return;
		}
		if (key === "e") {
			if (collapsible.length === 0) return;
			const anyCollapsed = collapsible.some((index) => !this.expanded.has(`${entry.index}:${index}`));
			if (this.focusedBlock !== null) {
				this.pendingAnchor = { type: "focus", blockIndex: this.focusedBlock };
			} else if (this.lastView) {
				const owner = this.lastView.lineBlocks[this.viewerScroll];
				if (owner !== undefined) {
					const start = this.lastView.blockRanges.get(owner)?.start ?? 0;
					this.pendingAnchor = { type: "block", blockIndex: owner, offset: Math.max(0, this.viewerScroll - start) };
				} else {
					this.pendingAnchor = null;
				}
			}
			for (const index of collapsible) {
				const expandedKey = `${entry.index}:${index}`;
				if (anyCollapsed) this.expanded.add(expandedKey);
				else this.expanded.delete(expandedKey);
			}
			this.pendingSearchScroll = null;
			this.status = "";
			this.statusLevel = "";
			this.tui.requestRender();
			return;
		}

		// Scroll keys: compute metrics only when a scroll key actually matches.
		const isTop = key === "g";
		const isBottom = key === "G";
		const isUp = this.keybindings.matches(data, "tui.select.up") || key === "k";
		const isDown = this.keybindings.matches(data, "tui.select.down") || key === "j";
		const isPageUp = this.keybindings.matches(data, "tui.select.pageUp");
		const isPageDown = this.keybindings.matches(data, "tui.select.pageDown");
		if (!isTop && !isBottom && !isUp && !isDown && !isPageUp && !isPageDown) return;
		const metrics = this.viewerMetrics(entry.index);
		const base = Math.min(metrics.limit, Math.max(0, this.viewerScroll));
		if (isTop) this.viewerScroll = 0;
		else if (isBottom) this.viewerScroll = metrics.limit;
		else if (isUp) this.viewerScroll = Math.max(0, base - 1);
		else if (isDown) this.viewerScroll = Math.min(metrics.limit, base + 1);
		else if (isPageUp) this.viewerScroll = Math.max(0, base - metrics.bodyHeight);
		else if (isPageDown) this.viewerScroll = Math.min(metrics.limit, base + metrics.bodyHeight);
		this.pendingAnchor = null;
		this.pendingSearchScroll = null;
		this.status = "";
		this.statusLevel = "";
		this.tui.requestRender();
	}

	private listPageSize(): number {
		return Math.max(1, bodyHeightFor(this.layout(), "list"));
	}

	private viewerMetrics(entryIndex: number): { bodyHeight: number; totalLines: number; limit: number } {
		const layout = this.layout();
		const contentW = layout.borderless ? Math.max(1, layout.width) : Math.max(1, layout.width - 4);
		const bodyHeight = Math.max(1, bodyHeightFor(layout, "viewer"));
		const built = this.buildViewerLines(entryIndex, contentW);
		return { bodyHeight, totalLines: built.lines.length, limit: Math.max(0, built.lines.length - bodyHeight) };
	}

	private textBlockLines(
		cache: ViewerCache,
		blockIndex: number,
		text: string,
		contentW: number,
	): string[] {
		const cached = cache.textBlocks.get(blockIndex);
		if (cached) return cached.lines;
		const md = new Markdown(text, 0, 0, markdownThemeFrom(this.theme));
		const lines = [...md.render(Math.max(1, contentW))];
		cache.textBlocks.set(blockIndex, { md, lines });
		return lines;
	}

	private buildWrappedBody(
		text: string,
		contentW: number,
		style: (line: string) => string,
	): { lines: string[]; searchTexts: (string | null)[] } {
		const indentW = contentW < 6 ? 0 : 2;
		const innerW = Math.max(1, contentW - indentW);
		const indent = " ".repeat(indentW);
		const sliced = text.slice(0, MAX_BLOCK_CHARS);
		const wrapped = wrapTextWithAnsi(sliced, innerW);
		const truncatedByLines = wrapped.length > MAX_BLOCK_LINES;
		const shown = truncatedByLines ? wrapped.slice(0, MAX_BLOCK_LINES) : wrapped;
		const truncated = sliced.length < text.length || truncatedByLines;
		const lines: string[] = [];
		const searchTexts: (string | null)[] = [];
		for (const wrappedLine of shown) {
			const fitted = truncateToWidth(wrappedLine, innerW, "…", false);
			lines.push(style(indent + fitted));
			searchTexts.push(sanitizePlainText(stripTerminalSequences(wrappedLine)));
		}
		if (truncated) {
			const notice = `… truncated · ${text.length} chars total (c copies full text)`;
			lines.push(this.theme.fg("dim", truncateToWidth(indent + notice, Math.max(1, contentW), "…", true)));
			searchTexts.push(null);
		}
		return { lines, searchTexts };
	}

	private placeholderLine(text: string, contentW: number): string {
		const indentW = contentW < 6 ? 0 : 2;
		const raw = " ".repeat(indentW) + text;
		return this.theme.fg("dim", truncateToWidth(raw, Math.max(1, contentW), "…", false));
	}

	private expandedBody(
		cache: ViewerCache,
		blockIndex: number,
		block: ViewThinkingBlock | ViewToolBlock,
		contentW: number,
	): ExpandedBody {
		const cached = cache.expandedBodies.get(blockIndex);
		if (cached) return cached;
		const lines: string[] = [];
		const searchTexts: (string | null)[] = [];
		const sections: ExpandedBody["sections"] = {};
		const push = (line: string, searchText: string | null) => {
			lines.push(line);
			searchTexts.push(searchText);
		};

		if (block.kind === "thinking") {
			const built = this.buildWrappedBody(block.text, contentW, (line) => this.theme.fg("thinkingText", line));
			for (let i = 0; i < built.lines.length; i++) push(built.lines[i]!, built.searchTexts[i] ?? null);
			sections.thinking = { start: 0, end: lines.length };
		} else {
			const argsStart = lines.length;
			if (!block.hasArgs) {
				push(this.placeholderLine("(no args)", contentW), null);
			} else {
				const built = this.buildWrappedBody(block.formattedArgs, contentW, (line) => this.theme.fg("muted", line));
				for (let i = 0; i < built.lines.length; i++) push(built.lines[i]!, built.searchTexts[i] ?? null);
			}
			sections.args = { start: argsStart, end: lines.length };
			if (block.hasResult) {
				push("", null);
				const resultStart = lines.length;
				if (block.resultIsEmpty) {
					push(this.placeholderLine("(no output)", contentW), null);
				} else {
					const style = block.isError
						? (line: string) => this.theme.fg("error", line)
						: (line: string) => this.theme.fg("toolOutput", line);
					const built = this.buildWrappedBody(block.resultText, contentW, style);
					for (let i = 0; i < built.lines.length; i++) push(built.lines[i]!, built.searchTexts[i] ?? null);
				}
				sections.result = { start: resultStart, end: lines.length };
			}
		}
		const body: ExpandedBody = { lines, searchTexts, sections };
		cache.expandedBodies.set(blockIndex, body);
		return body;
	}

	private thinkingHeader(block: ViewThinkingBlock, focused: boolean, expanded: boolean, contentW: number): string {
		const chevron = expanded ? "▾" : "▸";
		const prefix = focused ? `${this.theme.fg("accent", "▎")} ` : "";
		const title = `${this.theme.fg("accent", chevron)} ${this.theme.bold(this.theme.fg("accent", "Thinking"))}`;
		const label = this.theme.fg("dim", ` · ${charsLabel(block.text.length)}`);
		let line = `${prefix}${title}${label}`;
		if (visibleWidth(line) > contentW) line = truncateToWidth(line, Math.max(1, contentW), "…", false);
		return line;
	}

	private toolHeader(block: ViewToolBlock, focused: boolean, expanded: boolean, contentW: number): string {
		const chevron = expanded ? "▾" : "▸";
		const glyph = block.hasResult ? (block.isError ? "✗" : "✓") : "…";
		const glyphStyled = block.hasResult
			? block.isError
				? this.theme.fg("error", "✗")
				: this.theme.fg("success", "✓")
			: this.theme.fg("dim", "…");
		const prefix = focused ? `${this.theme.fg("accent", "▎")} ` : "";
		const prefixPlain = focused ? "▎ " : "";
		const fixedStyled = `${this.theme.fg("accent", chevron)} ${glyphStyled} ${this.theme.bold(this.theme.fg("accent", block.name))}`;
		const fixedPlain = `${chevron} ${glyph} ${block.name}`;
		let line = `${prefix}${fixedStyled}`;
		const remaining = contentW - visibleWidth(prefixPlain) - visibleWidth(fixedPlain);
		const sep = () => this.theme.fg("muted", " · ");
		const sepW = 3;
		if (remaining > 0) {
			const summary = block.summary;
			const duration = block.durationLabel;
			const displayDuration = duration && remaining >= sepW + visibleWidth(duration) ? duration : "";
			const durationReserve = displayDuration ? sepW + visibleWidth(displayDuration) : 0;
			const summaryBudget = remaining - durationReserve - sepW;
			let fittedSummary = "";
			if (summary && summaryBudget >= 1) {
				if (visibleWidth(summary) <= summaryBudget) {
					fittedSummary = summary;
				} else if (summaryBudget >= 2) {
					const part = sliceByColumn(summary, 0, summaryBudget - 1, true);
					if (visibleWidth(part) > 0) fittedSummary = `${part}…`;
				}
			}
			if (fittedSummary && visibleWidth(fittedSummary) > 0) {
				line += `${sep()}${this.theme.fg("muted", fittedSummary)}`;
				if (displayDuration) line += `${sep()}${this.theme.fg("dim", displayDuration)}`;
			} else if (displayDuration) {
				line += `${sep()}${this.theme.fg("dim", displayDuration)}`;
			}
		}
		if (visibleWidth(line) > contentW) line = truncateToWidth(line, Math.max(1, contentW), "…", false);
		return line;
	}

	private buildViewerLines(entryIndex: number, contentW: number): BuiltViewer {
		const cache = this.ensureViewerCache(entryIndex, contentW);
		const view = this.entryView(entryIndex);
		const built: BuiltViewer = {
			lines: [],
			lineSearch: [],
			lineBlocks: [],
			headerLines: new Map(),
			blockRanges: new Map(),
		};
		const push = (line: string, searchText: string | null, blockIndex: number) => {
			built.lines.push(line);
			built.lineSearch.push(searchText);
			built.lineBlocks.push(blockIndex);
		};

		view.blocks.forEach((block, blockIndex) => {
			const start = built.lines.length;
			const expanded = block.kind !== "text" && this.expanded.has(`${entryIndex}:${blockIndex}`);
			const range: BlockRange = { start, end: start };

			if (block.kind === "text") {
				if (block.text !== "") {
					const mdLines = this.textBlockLines(cache, blockIndex, block.text, contentW);
					for (const line of mdLines) push(line, lineSearchText(line), blockIndex);
				}
			} else if (block.kind === "thinking") {
				built.headerLines.set(blockIndex, built.lines.length);
				push(this.thinkingHeader(block, blockIndex === this.focusedBlock, expanded, contentW), null, blockIndex);
				if (expanded) {
					const body = this.expandedBody(cache, blockIndex, block, contentW);
					const bodyStart = built.lines.length;
					for (let i = 0; i < body.lines.length; i++) {
						push(body.lines[i]!, body.searchTexts[i] ?? null, blockIndex);
					}
					range.sections = { thinking: { start: bodyStart, end: built.lines.length } };
				}
			} else {
				built.headerLines.set(blockIndex, built.lines.length);
				push(this.toolHeader(block, blockIndex === this.focusedBlock, expanded, contentW), null, blockIndex);
				if (expanded) {
					const body = this.expandedBody(cache, blockIndex, block, contentW);
					const bodyStart = built.lines.length;
					for (let i = 0; i < body.lines.length; i++) {
						push(body.lines[i]!, body.searchTexts[i] ?? null, blockIndex);
					}
					const sections: NonNullable<BlockRange["sections"]> = {};
					if (body.sections.args) {
						sections.args = { start: bodyStart + body.sections.args.start, end: bodyStart + body.sections.args.end };
					}
					if (body.sections.result) {
						sections.result = {
							start: bodyStart + body.sections.result.start,
							end: bodyStart + body.sections.result.end,
						};
					}
					range.sections = sections;
				}
			}
			range.end = built.lines.length;
			built.blockRanges.set(blockIndex, range);
		});
		return built;
	}

	private resolveSearchTarget(
		entryIndex: number,
		view: EntryView,
		built: BuiltViewer,
		pending: PendingSearchScroll,
	): number {
		const needle = pending.needle;
		if (pending.kind === "text") {
			for (let i = 0; i < built.lines.length; i++) {
				const blockIndex = built.lineBlocks[i];
				if (blockIndex === undefined) continue;
				if (view.blocks[blockIndex]?.kind !== "text") continue;
				const searchText = built.lineSearch[i];
				if (searchText && searchText.toLowerCase().includes(needle)) return i;
			}
			for (const [blockIndex, range] of built.blockRanges) {
				const block = view.blocks[blockIndex];
				if (block?.kind === "text" && sanitizePlainText(block.text).toLowerCase().includes(needle)) {
					return range.start;
				}
			}
			for (const [blockIndex, range] of built.blockRanges) {
				if (view.blocks[blockIndex]?.kind === "text") return range.start;
			}
			return 0;
		}
		const header = built.headerLines.get(pending.blockIndex) ?? 0;
		if (pending.source === "name" || pending.source === "summary") return header;
		const sectionKey =
			pending.source === "args" ? "args" : pending.source === "result" ? "result" : "thinking";
		const section = built.blockRanges.get(pending.blockIndex)?.sections?.[sectionKey];
		if (section) {
			for (let i = section.start; i < section.end; i++) {
				const searchText = built.lineSearch[i];
				if (searchText && searchText.toLowerCase().includes(needle)) return i;
			}
		}
		return header;
	}

	private revealLine(line: number, bodyHeight: number): void {
		const margin = Math.min(1, Math.max(0, bodyHeight - 2));
		if (line < this.viewerScroll) this.viewerScroll = Math.max(0, line - margin);
		else if (line >= this.viewerScroll + bodyHeight) {
			this.viewerScroll = Math.max(0, line - bodyHeight + 1 + margin);
		}
	}

	private applyAnchor(anchor: PendingAnchor, built: BuiltViewer, bodyHeight: number): void {
		const old = this.lastView;
		if (anchor.type === "focus") {
			const newHeader = built.headerLines.get(anchor.blockIndex);
			if (newHeader === undefined) return;
			const oldHeader = old?.headerLines.get(anchor.blockIndex);
			if (oldHeader !== undefined) {
				const oldRow = oldHeader - this.viewerScroll;
				if (oldRow >= 0 && oldRow < bodyHeight) {
					this.viewerScroll = Math.max(0, newHeader - oldRow);
					return;
				}
			}
			this.revealLine(newHeader, bodyHeight);
			return;
		}
		const range = built.blockRanges.get(anchor.blockIndex);
		if (!range) return;
		this.viewerScroll = range.end > range.start ? Math.min(range.start + anchor.offset, range.end - 1) : range.start;
	}

	render(width: number): string[] {
		const safeWidth = Math.max(1, Number.isFinite(width) ? Math.floor(width) : 80);
		this.lastWidth = safeWidth;
		const layout = layoutFor(safeWidth, this.terminalRows());
		this.ensureSearchAvailable(layout);
		this.syncInputFocus();
		const rendered = this.view === "viewer" ? this.renderViewer(safeWidth, layout) : this.renderList(safeWidth, layout);
		const lines = rendered.slice(0, layout.totalHeight).map((line) => padToWidth(line, safeWidth));
		while (lines.length < layout.totalHeight) lines.push(" ".repeat(safeWidth));
		return lines;
	}

	private renderList(width: number, layout: WindowLayout): string[] {
		const borderless = layout.borderless;
		const bodyHeight = bodyHeightFor(layout, "list");
		const entries = this.filteredEntries();
		const body = this.listBodyRows(entries, width, borderless, bodyHeight);
		const bodyLines = body.lines.map((content, index) => {
			const thumb = body.thumb !== undefined && index >= body.thumb[0] && index < body.thumb[1];
			return this.boxRow(content, width, borderless, { bg: index === body.selectedRow, thumb });
		});
		if (borderless) return bodyLines;

		const contentW = Math.max(0, width - 4);
		const top = this.borderLine(width, "╭", "╮");
		const bottom = this.borderLine(width, "╰", "╯");
		const title = this.boxRow(this.listTitle(entries, contentW), width, false);
		if (layout.tier === "compact") return [top, title, ...bodyLines, bottom];

		const separator = this.separatorLine(width);
		const footer = this.boxRow(this.listFooter(contentW, layout), width, false);
		if (layout.tier === "wide") return [top, title, separator, ...bodyLines, separator, footer, bottom];

		const search = this.boxRow(this.searchRow(contentW), width, false);
		return [top, title, separator, search, separator, ...bodyLines, separator, footer, bottom];
	}

	private renderViewer(width: number, layout: WindowLayout): string[] {
		const borderless = layout.borderless;
		const bodyHeight = bodyHeightFor(layout, "viewer");
		const entry = this.entries[this.viewerIndex];
		const top = borderless ? "" : this.borderLine(width, "╭", "╮");
		const bottom = borderless ? "" : this.borderLine(width, "╰", "╯");

		if (!entry) {
			const rows = Array.from({ length: bodyHeight }, () => this.boxRow("", width, borderless));
			if (borderless) return rows;
			const title = this.boxRow(padToWidth("", Math.max(0, width - 4)), width, false);
			if (layout.tier === "compact") return [top, title, ...rows, bottom];
			const separator = this.separatorLine(width);
			const footer = this.boxRow(padToWidth("", Math.max(0, width - 4)), width, false);
			return [top, title, separator, ...rows, separator, footer, bottom];
		}

		const contentW = borderless ? Math.max(1, width) : Math.max(1, width - 4);
		const view = this.entryView(entry.index);
		const built = this.buildViewerLines(entry.index, contentW);
		const bodyH = Math.max(1, bodyHeight);

		const pendingSearch = this.pendingSearchScroll;
		this.pendingSearchScroll = null;
		const pendingAnchor = this.pendingAnchor;
		this.pendingAnchor = null;
		if (pendingSearch) {
			const target = this.resolveSearchTarget(entry.index, view, built, pendingSearch);
			this.viewerScroll = Math.max(0, target - Math.floor(bodyH / 2));
		} else if (pendingAnchor) {
			this.applyAnchor(pendingAnchor, built, bodyH);
		}

		const slice = visibleSlice(built.lines, this.viewerScroll, bodyH);
		this.viewerScroll = slice.scroll;
		const total = built.lines.length;
		const shown = slice.lines.length;
		const progress =
			total === 0
				? ""
				: shown < total
					? `${slice.scroll + 1}–${slice.scroll + shown} / ${total}`
					: `${total} line${total === 1 ? "" : "s"}`;

		const focusedLine = this.focusedBlock !== null ? built.headerLines.get(this.focusedBlock) : undefined;
		let focusedRow = -1;
		if (focusedLine !== undefined) {
			const rel = focusedLine - slice.scroll;
			if (rel >= 0 && rel < shown) focusedRow = rel;
		}

		const rowContent = slice.lines.slice(0, bodyHeight);
		while (rowContent.length < bodyHeight) rowContent.push("");
		const thumb = scrollbarThumb(total, bodyHeight, slice.scroll);
		const bodyLines = rowContent.map((content, index) => {
			const thumbRow = thumb !== undefined && index >= thumb[0] && index < thumb[1];
			return this.boxRow(content, width, borderless, { bg: index === focusedRow, thumb: thumbRow });
		});
		this.lastView = {
			headerLines: built.headerLines,
			lineBlocks: built.lineBlocks,
			blockRanges: built.blockRanges,
			totalLines: total,
		};
		if (borderless) return bodyLines;

		const title = this.boxRow(this.viewerTitle(entry, contentW, progress), width, false);
		if (layout.tier === "compact") return [top, title, ...bodyLines, bottom];
		const separator = this.separatorLine(width);
		const footer = this.boxRow(this.viewerFooter(contentW, view), width, false);
		return [top, title, separator, ...bodyLines, separator, footer, bottom];
	}

	private listBodyRows(entries: TurnEntry[], width: number, borderless: boolean, bodyHeight: number): {
		lines: string[];
		selectedRow: number;
		thumb?: [number, number];
	} {
		const columns = listColumns(width, borderless);
		this.selected = clampIndex(this.selected, entries.length);
		if (entries.length === 0) {
			const message = !this.queryIsEmpty()
				? "no matches"
				: this.starredOnly
					? "no starred turns"
					: "no turns";
			const lines: string[] = bodyHeight > 0 ? [this.theme.fg("dim", message)] : [];
			while (lines.length < bodyHeight) lines.push("");
			return { lines, selectedRow: -1 };
		}
		const { start, end } = pickerWindow(this.selected, entries.length, bodyHeight);
		const latestEntry = this.entries[this.entries.length - 1];
		const lines: string[] = [];
		let selectedRow = -1;
		for (let index = start; index < end; index++) {
			const entry = entries[index]!;
			const active = index === this.selected;
			if (active) selectedRow = index - start;
			lines.push(this.listRowContent(entry, columns, active, entry === latestEntry));
		}
		while (lines.length < bodyHeight) lines.push("");
		const thumb = scrollbarThumb(entries.length, bodyHeight, start);
		return { lines, selectedRow, thumb };
	}

	private listRowContent(entry: TurnEntry, columns: ListColumns, active: boolean, isLatest: boolean): string {
		const turn = entry.turn;
		const parts: string[] = [];
		if (columns.selector) parts.push(active ? this.theme.fg("accent", "▎") : " ");
		if (columns.role) {
			const badge = roleBadge(turn.role).padEnd(3);
			const styled =
				turn.role === "user"
					? this.theme.fg("userMessageText", this.theme.bold(badge))
					: this.theme.fg("accent", this.theme.bold(badge));
			parts.push(styled);
		}
		if (columns.time) parts.push(this.theme.fg("dim", formatWhen(turn.timestamp).padEnd(11)));
		if (columns.latest) parts.push(isLatest ? this.theme.fg("accent", "●") : " ");
		if (columns.star) parts.push(this.stars.has(entry.id) ? this.theme.fg("warning", "★") : " ");
		if (columns.previewW > 0) parts.push(this.previewCell(entry, columns.previewW, active));
		return parts.join(" ");
	}

	private previewCell(entry: TurnEntry, previewW: number, active: boolean): string {
		const needle = normalizeQuery(this.query);
		if (needle !== "" && !entry.lower.includes(needle)) {
			const field = this.entryView(entry.index).blockFields.find((candidate) => candidate.lower.includes(needle));
			if (field) return this.renderSnippet(field, needle, previewW, active);
		}
		return this.renderPlainPreview(entry, previewW, active);
	}

	private renderPlainPreview(entry: TurnEntry, previewW: number, active: boolean): string {
		if (entry.plain === "") {
			const parts: string[] = [];
			if (entry.thinkingCount > 0) parts.push(`thinking ${entry.thinkingCount}`);
			if (entry.toolCount > 0) parts.push(`tools ${entry.toolCount}`);
			const text = parts.length > 0 ? `(no text · ${parts.join(" · ")})` : "(no text)";
			return padToWidth(this.theme.fg("dim", previewPlainText(text, previewW)), previewW);
		}
		const plain = previewPlainText(entry.plain, previewW);
		return padToWidth(this.stylePreview(plain, active), previewW);
	}

	private renderSnippet(field: SearchField, needle: string, previewW: number, active: boolean): string {
		let prefixLabel = `${field.label}: `;
		let prefixW = visibleWidth(prefixLabel);
		if (previewW - prefixW < 4) {
			prefixLabel = "";
			prefixW = 0;
		}
		const snippetW = Math.max(0, previewW - prefixW);
		if (snippetW <= 0) return padToWidth(this.theme.fg("dim", prefixLabel), previewW);
		const text = field.text;
		const idx = field.lower.indexOf(needle);
		let windowText: string;
		if (idx >= 0 && text.toLowerCase().length === text.length) {
			windowText = windowAround(text, idx, needle.length, snippetW);
		} else {
			windowText = previewPlainText(text, snippetW);
		}
		const base = (value: string) => (active ? this.theme.fg("text", value) : this.theme.fg("muted", value));
		const styledWindow =
			needle !== ""
				? highlightMatches(windowText, this.query)
						.map((segment) =>
							segment.match ? this.theme.bold(this.theme.fg("accent", segment.text)) : base(segment.text),
						)
						.join("")
				: base(windowText);
		const prefix = prefixLabel ? this.theme.fg("dim", prefixLabel) : "";
		return padToWidth(prefix + styledWindow, previewW);
	}

	private stylePreview(plain: string, active: boolean): string {
		const base = (text: string) => (active ? this.theme.fg("text", text) : this.theme.fg("muted", text));
		if (this.queryIsEmpty()) return base(plain);
		const segments = highlightMatches(plain, this.query);
		return segments
			.map((segment) =>
				segment.match ? this.theme.bold(this.theme.fg("accent", segment.text)) : base(segment.text),
			)
			.join("");
	}

	private listTitle(entries: TurnEntry[], contentW: number): string {
		const left = `${this.theme.fg("accent", "▎")} ${this.theme.bold(this.theme.fg("accent", "Turns"))}`;
		let right = this.theme.fg("dim", `${entries.length} / ${this.entries.length}`);
		const starCount = this.entries.reduce((count, entry) => count + (this.stars.has(entry.id) ? 1 : 0), 0);
		if (starCount > 0) right += this.theme.fg("warning", ` ★ ${starCount}`);
		return leftRight(left, right, contentW);
	}

	private searchRow(contentW: number): string {
		if (contentW <= 0) return "";
		if (this.searching) {
			const prompt = this.theme.fg("accent", "/ ");
			const inputWidth = Math.max(0, contentW - 2);
			const inputLine = inputWidth > 0 ? (this.searchInput.render(inputWidth)[0] ?? "") : "";
			const combined = prompt + inputLine;
			if (visibleWidth(combined) <= contentW) return padToWidth(combined, contentW);
			return truncateToWidth(combined, contentW, "…", true);
		}
		if (this.queryIsEmpty()) {
			return padToWidth(`${this.theme.fg("accent", "/")} ${this.theme.fg("dim", "type to search…")}`, contentW);
		}
		const queryText = truncateToWidth(sanitizePlainText(this.query), Math.max(0, contentW - 2), "…", false);
		return padToWidth(`${this.theme.fg("accent", "/")} ${this.theme.fg("text", queryText)}`, contentW);
	}

	private listFooter(contentW: number, layout: WindowLayout): string {
		return padToWidth(this.hintLine(this.listHints(layout)), contentW);
	}

	private viewerTitle(entry: TurnEntry, contentW: number, progress: string): string {
		const turn = entry.turn;
		const badge = roleBadge(turn.role);
		const roleStyled =
			turn.role === "user"
				? this.theme.fg("userMessageText", this.theme.bold(badge))
				: this.theme.fg("accent", this.theme.bold(badge));
		let meta = ` · ${formatWhen(turn.timestamp)} · Turn ${entry.index + 1}/${this.entries.length}`;
		if (entry.thinkingCount > 0) meta += ` · thinking ${entry.thinkingCount}`;
		if (entry.toolCount > 0) meta += ` · tools ${entry.toolCount}`;
		const left = `${this.theme.fg("accent", "▎")} ${roleStyled}${this.theme.fg("dim", meta)}`;
		return leftRight(left, this.theme.fg("dim", progress), contentW);
	}

	private viewerFooter(contentW: number, view: EntryView): string {
		const status =
			this.status === ""
				? ""
				: this.statusLevel === "error"
					? this.theme.fg("error", this.status)
					: this.theme.fg("success", this.status);
		const statusWidth = status ? visibleWidth(status) + 1 : 0;
		const budget = contentW - statusWidth;
		const hasHidden = view.blocks.some((block) => block.kind !== "text");
		type Item = Hint & { priority: number };
		const items: Item[] = [];
		if (hasHidden) {
			items.push({ keys: "tab/⇧tab", desc: "focus", priority: 6 });
			items.push({ keys: "space", desc: "fold", priority: 5 });
			items.push({ keys: "e", desc: "all", priority: 4 });
		}
		items.push({ keys: "c", desc: "copy", priority: 7 });
		if (hasHidden) items.push({ keys: "C", desc: "turn", priority: 1 });
		items.push({
			keys: `${this.keyName("tui.select.up", "↑")}/${this.keyName("tui.select.down", "↓")} j/k`,
			desc: "scroll",
			priority: 3,
		});
		items.push({ keys: "g/G", desc: "top/bottom", priority: 2 });
		items.push({
			keys: `${this.keyName("tui.select.confirm", "enter")}/${this.keyName("tui.select.cancel", "esc")}`,
			desc: "back",
			priority: 8,
		});
		if (budget <= 0) {
			if (!status) return padToWidth("", contentW);
			return leftRight("", status, contentW);
		}
		while (items.length > 1 && visibleWidth(this.hintLine(items)) > budget) {
			let lowest = 0;
			for (let i = 1; i < items.length; i++) {
				if (items[i]!.priority < items[lowest]!.priority) lowest = i;
			}
			items.splice(lowest, 1);
		}
		let hints = this.hintLine(items);
		if (visibleWidth(hints) > budget) hints = truncateToWidth(hints, budget, "…", false);
		if (!status) return padToWidth(hints, contentW);
		return leftRight(hints, status, contentW);
	}

	private boxRow(content: string, width: number, borderless: boolean, options?: { bg?: boolean; thumb?: boolean }): string {
		if (borderless) {
			const padded = padToWidth(content, width);
			return options?.bg ? this.theme.bg("selectedBg", padded) : padded;
		}
		const contentW = Math.max(0, width - 4);
		const inner = padToWidth(content, contentW);
		let middle = ` ${inner} `;
		if (options?.bg) middle = this.theme.bg("selectedBg", middle);
		const left = this.theme.fg("border", "│");
		const right = options?.thumb ? this.theme.fg("scrollbarThumb", "┃") : this.theme.fg("border", "│");
		return `${left}${middle}${right}`;
	}

	private borderLine(width: number, left: string, right: string): string {
		return this.theme.fg("border", `${left}${"─".repeat(Math.max(0, width - 2))}${right}`);
	}

	private separatorLine(width: number): string {
		return this.theme.fg("borderMuted", `├${"─".repeat(Math.max(0, width - 2))}┤`);
	}

	private keyName(keybinding: string, fallback: string): string {
		try {
			const keys = this.keybindings.getKeys(keybinding);
			if (keys && keys.length > 0) return keys.map(prettyKeyName).join("/");
		} catch {
			// Fall back to a static label if the injected manager has no such keybinding.
		}
		return fallback;
	}

	private listHints(layout: WindowLayout): Hint[] {
		if (this.searching) {
			return [
				{ keys: "type", desc: "to filter" },
				{ keys: `${this.keyName("tui.select.up", "↑")}/${this.keyName("tui.select.down", "↓")}`, desc: "move" },
				{ keys: this.keyName("tui.select.confirm", "enter"), desc: "open" },
				{ keys: this.keyName("tui.select.cancel", "esc"), desc: "clear" },
			];
		}
		const hints: Hint[] = [
			{
				keys: `${this.keyName("tui.select.up", "↑")}/${this.keyName("tui.select.down", "↓")} j/k`,
				desc: "move",
			},
			{ keys: this.keyName("tui.select.confirm", "enter"), desc: "open" },
		];
		if (layout.tier === "full") hints.push({ keys: "/", desc: "search" });
		hints.push(
			{ keys: "s", desc: "star" },
			{ keys: "f", desc: "starred" },
			{ keys: "g/G", desc: "top/bottom" },
			{ keys: this.keyName("tui.select.cancel", "esc"), desc: "close" },
		);
		return hints;
	}

	private hintLine(hints: Hint[]): string {
		return hints
			.map((hint) => `${this.theme.fg("dim", hint.keys)}${this.theme.fg("muted", ` ${hint.desc}`)}`)
			.join(this.theme.fg("muted", " · "));
	}
}
