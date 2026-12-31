import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
	replaceControlCharacters,
	sliceByColumn,
	stripTerminalSequences,
	visibleWidth,
} from "@earendil-works/pi-tui";

export type TurnRole = "user" | "assistant";

export type ToolResultInfo = {
	text: string;
	isError: boolean;
	durationMs?: number;
};

export type TurnBlock =
	| { kind: "text"; text: string }
	| { kind: "thinking"; text: string }
	| { kind: "tool"; id: string; name: string; arguments: unknown; result?: ToolResultInfo };

export type Turn = {
	role: TurnRole;
	/** Concatenated non-empty text blocks (trimmed, joined by "\n\n"). */
	text: string;
	timestamp: number;
	/** Ordered thinking/text/tool blocks (optional for backwards compatibility with hand-built fixtures). */
	blocks?: TurnBlock[];
};

export function sanitizePlainText(text: string): string {
	return replaceControlCharacters(stripTerminalSequences(text))
		.replace(/\s+/g, " ")
		.trim();
}

/** Strip terminal escapes/control chars for Markdown rendering, keeping newlines and expanding tabs to spaces. */
export function sanitizeMarkdownText(text: string): string {
	return stripTerminalSequences(text)
		.replace(/\r\n?/g, "\n")
		.replace(/\t/g, "    ")
		.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}

export function sanitizeThinkingText(raw: string): string {
	return sanitizeMarkdownText(raw)
		.replace(/^\s*Thinking:\s*/i, "")
		.trim();
}

export function extractText(content: unknown): string {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
			const text = (block as { text?: unknown }).text;
			if (typeof text === "string" && text.trim()) parts.push(text.trim());
		}
	}
	return parts.join("\n\n");
}

/** Extract toolResult text while preserving leading indentation/newlines. */
export function extractToolResultText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
			const text = (block as { text?: unknown }).text;
			if (typeof text === "string") parts.push(text);
		}
	}
	return parts.join("\n");
}

type ExtractedMessage = {
	role?: unknown;
	content?: unknown;
	timestamp?: unknown;
	toolCallId?: unknown;
	toolName?: unknown;
	isError?: unknown;
	durationMs?: unknown;
};

function messageFromEntry(entry: unknown): ExtractedMessage | undefined {
	if (!entry || typeof entry !== "object") return undefined;
	const record = entry as {
		type?: unknown;
		message?: unknown;
		timestamp?: unknown;
		toolCallId?: unknown;
		toolName?: unknown;
		isError?: unknown;
		durationMs?: unknown;
	};
	if (record.type !== undefined && record.type !== "message") return undefined;
	const message = record.type === "message" ? record.message : entry;
	if (!message || typeof message !== "object") return undefined;
	const body = message as {
		role?: unknown;
		content?: unknown;
		timestamp?: unknown;
		toolCallId?: unknown;
		toolName?: unknown;
		isError?: unknown;
		durationMs?: unknown;
	};
	return {
		role: body.role,
		content: body.content,
		timestamp: body.timestamp ?? record.timestamp,
		toolCallId: body.toolCallId ?? record.toolCallId,
		toolName: body.toolName ?? record.toolName,
		isError: body.isError ?? record.isError,
		durationMs: body.durationMs ?? record.durationMs,
	};
}

function timestampOf(value: unknown): number {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const parsed = Date.parse(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return 0;
}

function sanitizeToolName(value: unknown): string {
	return sanitizePlainText(typeof value === "string" ? value : "") || "tool";
}

/** One user prompt, then one combined assistant reply (all fragments until the next user). */
export function turnsFromEntries(entries: unknown[]): Turn[] {
	const turns: Turn[] = [];
	let pending: Turn | undefined;
	let pendingTools: Map<string, Extract<TurnBlock, { kind: "tool" }>> | undefined;

	const flush = () => {
		if (pending && (pending.text !== "" || (pending.blocks?.length ?? 0) > 0)) turns.push(pending);
		pending = undefined;
		pendingTools = undefined;
	};

	const ensurePending = (timestamp: number): Turn => {
		if (!pending) {
			pending = { role: "assistant", text: "", timestamp, blocks: [] };
			pendingTools = new Map();
		}
		return pending;
	};
	const pushText = (text: string, timestamp: number) => {
		const turn = ensurePending(timestamp);
		turn.blocks!.push({ kind: "text", text });
		turn.text = turn.text ? `${turn.text}\n\n${text}` : text;
	};

	for (const entry of entries) {
		const message = messageFromEntry(entry);
		if (!message) continue;

		if (message.role === "user") {
			flush();
			const text = extractText(message.content);
			if (text) {
				turns.push({ role: "user", text, timestamp: timestampOf(message.timestamp), blocks: [{ kind: "text", text }] });
			}
			continue;
		}

		if (message.role === "toolResult") {
			if (!pending || !pendingTools) continue;
			const id = typeof message.toolCallId === "string" ? message.toolCallId : "";
			if (!id) continue;
			const tool = pendingTools.get(id);
			if (!tool) continue;
			const durationMs = message.durationMs;
			const result: ToolResultInfo = {
				text: sanitizeMarkdownText(extractToolResultText(message.content)),
				isError: message.isError === true,
			};
			if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0) {
				result.durationMs = durationMs;
			}
			tool.result = result;
			continue;
		}

		if (message.role !== "assistant") continue;
		const timestamp = timestampOf(message.timestamp);
		const content = message.content;

		if (typeof content === "string") {
			const text = content.trim();
			if (text) pushText(text, timestamp);
			continue;
		}
		if (!Array.isArray(content)) continue;

		for (const rawBlock of content) {
			if (!rawBlock || typeof rawBlock !== "object") continue;
			const block = rawBlock as { type?: unknown; text?: unknown; thinking?: unknown; id?: unknown; name?: unknown; arguments?: unknown };
			if (block.type === "thinking") {
				const raw = typeof block.thinking === "string" ? block.thinking : typeof block.text === "string" ? block.text : "";
				const cleaned = sanitizeThinkingText(raw);
				if (cleaned) ensurePending(timestamp).blocks!.push({ kind: "thinking", text: cleaned });
				continue;
			}
			if (block.type === "text") {
				if (typeof block.text !== "string") continue;
				const text = block.text.trim();
				if (!text) continue;
				pushText(text, timestamp);
				continue;
			}
			if (block.type === "toolCall") {
				const turn = ensurePending(timestamp);
				const id = typeof block.id === "string" ? block.id : "";
				const toolBlock: Extract<TurnBlock, { kind: "tool" }> = {
					kind: "tool",
					id,
					name: sanitizeToolName(block.name),
					arguments: block.arguments,
				};
				turn.blocks!.push(toolBlock);
				if (id && pendingTools) pendingTools.set(id, toolBlock);
			}
		}
	}
	flush();
	return turns;
}

export function turnIdFromPlain(turn: Pick<Turn, "role" | "timestamp">, plain: string): string {
	return `${turn.role}:${turn.timestamp}:${plain.slice(0, 80)}`;
}

export function turnId(turn: Turn): string {
	const plain = sanitizePlainText(turn.text);
	if (plain !== "") return turnIdFromPlain(turn, plain);
	let seed = "";
	for (const block of turn.blocks ?? []) {
		const value = block.kind === "tool" ? `${block.name} ${block.id}` : block.text;
		const cleaned = sanitizePlainText(value);
		if (!cleaned) continue;
		seed = seed ? `${seed} ${cleaned}` : cleaned;
		if (seed.length >= 80) break;
	}
	return turnIdFromPlain(turn, seed);
}

export function normalizeQuery(query: string): string {
	return sanitizePlainText(query).toLowerCase();
}

export function matchesQuery(text: string, query: string): boolean {
	const needle = normalizeQuery(query);
	if (!needle) return true;
	return sanitizePlainText(text).toLowerCase().includes(needle);
}

export function toggleStar(ids: ReadonlySet<string>, id: string): Set<string> {
	const next = new Set(ids);
	if (next.has(id)) next.delete(id);
	else next.add(id);
	return next;
}

export function formatWhen(timestamp: number, now = Date.now()): string {
	if (!Number.isFinite(timestamp) || timestamp === 0) return "--:--";
	const date = new Date(timestamp);
	if (Number.isNaN(date.getTime())) return "--:--";
	const current = new Date(now);
	const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
	const sameDay =
		date.getFullYear() === current.getFullYear() &&
		date.getMonth() === current.getMonth() &&
		date.getDate() === current.getDate();
	if (sameDay) return clock;
	return `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${clock}`;
}

/** Truncate already-sanitized plain text to a display width. */
export function previewPlainText(plain: string, maxColumns: number): string {
	if (maxColumns <= 0) return "";
	if (maxColumns === 1) return "…";
	if (visibleWidth(plain) <= maxColumns) return plain;
	return `${sliceByColumn(plain, 0, maxColumns - 1, true)}…`;
}

export function previewLine(text: string, maxColumns: number): string {
	return previewPlainText(sanitizePlainText(text), maxColumns);
}

export type HighlightSegment = { text: string; match: boolean };

/** Split plain (already sanitized single-line) text into case-insensitive match segments. */
export function highlightMatches(plain: string, query: string): HighlightSegment[] {
	if (plain.length === 0) return [];
	const needle = normalizeQuery(query);
	if (!needle) return [{ text: plain, match: false }];
	const lower = plain.toLowerCase();
	// Rare unicode case folds can change string length; skip highlighting to keep offsets valid.
	if (lower.length !== plain.length) return [{ text: plain, match: false }];
	const segments: HighlightSegment[] = [];
	let cursor = 0;
	while (cursor < plain.length) {
		const hit = lower.indexOf(needle, cursor);
		if (hit === -1) {
			segments.push({ text: plain.slice(cursor), match: false });
			break;
		}
		if (hit > cursor) segments.push({ text: plain.slice(cursor, hit), match: false });
		segments.push({ text: plain.slice(hit, hit + needle.length), match: true });
		cursor = hit + needle.length;
	}
	return segments;
}

export function moveSelection(current: number, total: number, delta: number): number {
	if (total <= 0) return 0;
	return Math.max(0, Math.min(total - 1, current + delta));
}

export function pickerWindow(selected: number, total: number, maxVisible: number): { start: number; end: number } {
	if (total <= 0 || maxVisible <= 0) return { start: 0, end: 0 };
	if (total <= maxVisible) return { start: 0, end: total };
	const half = Math.floor(maxVisible / 2);
	let start = selected - half;
	if (start < 0) start = 0;
	if (start + maxVisible > total) start = total - maxVisible;
	return { start, end: start + maxVisible };
}

export function visibleSlice(
	lines: string[],
	scroll: number,
	height: number,
): { lines: string[]; scroll: number; maxScroll: number } {
	const view = Math.max(1, height);
	const maxScroll = Math.max(0, lines.length - view);
	const offset = Math.max(0, Math.min(scroll, maxScroll));
	return { lines: lines.slice(offset, offset + view), scroll: offset, maxScroll };
}

export function roleBadge(role: TurnRole): string {
	return role === "user" ? "YOU" : "PI";
}

// --- Tool arguments formatting ---------------------------------------------

type AnyToolBlock = { kind: "tool"; id?: string; name?: string; arguments?: unknown; result?: ToolResultInfo };

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when the tool call carries non-empty arguments. */
export function hasArgs(block: AnyToolBlock): boolean {
	const args = block.arguments;
	if (args === null || args === undefined) return false;
	if (typeof args === "string") return args.trim() !== "";
	if (Array.isArray(args)) return args.length > 0;
	if (isPlainObject(args)) return Object.keys(args).length > 0;
	return true;
}

function safeStringify(value: unknown, pretty = false): string {
	try {
		const out = pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
		return typeof out === "string" ? out : String(value);
	} catch {
		return String(value);
	}
}

function bashCommand(block: AnyToolBlock): string | undefined {
	if (block.name !== "bash") return undefined;
	const args = block.arguments;
	if (!isPlainObject(args)) return undefined;
	const command = args.command;
	if (typeof command !== "string" || command.trim() === "") return undefined;
	return command;
}

/** Multi-line display text for tool arguments (already sanitized). "" when no args. */
export function formattedArgs(block: AnyToolBlock): string {
	if (!hasArgs(block)) return "";
	const command = bashCommand(block);
	if (command !== undefined) return sanitizeMarkdownText(`$ ${command}`);
	return sanitizeMarkdownText(safeStringify(block.arguments, true));
}

/** Single-line sanitized args text for search ("" when no args; never placeholder text). */
export function argsSearchText(block: AnyToolBlock): string {
	if (!hasArgs(block)) return "";
	return sanitizePlainText(formattedArgs(block));
}

function validPath(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed === "" ? undefined : trimmed;
}

/** One-line sanitized tool summary (capped at 2000 chars before sanitizing). */
export function toolSummary(block: AnyToolBlock): string {
	if (!hasArgs(block)) return "";
	const command = bashCommand(block);
	if (command !== undefined) {
		const firstLine = command.trim().split(/\r?\n/)[0] ?? "";
		return sanitizePlainText(firstLine.slice(0, 2000));
	}
	if (block.name === "read" || block.name === "write" || block.name === "edit") {
		const args = isPlainObject(block.arguments) ? block.arguments : undefined;
		const path = validPath(args?.path) ?? validPath(args?.file_path);
		if (path !== undefined) return sanitizePlainText(path.slice(0, 2000));
	}
	const raw = safeStringify(block.arguments).slice(0, 2000);
	return sanitizePlainText(raw);
}

// --- Stars persistence -----------------------------------------------------

export function starsFilePath(agentDir: string): string {
	return join(agentDir, "turns-stars.json");
}

type StarsData = Record<string, string[]>;

function toStarsData(value: unknown): StarsData {
	const data: StarsData = Object.create(null) as StarsData;
	if (!isPlainObject(value)) return data;
	for (const [key, entry] of Object.entries(value)) {
		if (Array.isArray(entry) && entry.every((item) => typeof item === "string")) {
			data[key] = entry;
		}
	}
	return data;
}

let starWrite: Promise<void> = Promise.resolve();
let starWriteCounter = 0;

/** Resolve once all queued star writes have settled (never rejects). */
export async function waitForStarWrites(): Promise<void> {
	for (;;) {
		const pending = starWrite;
		await pending.catch(() => {});
		if (starWrite === pending) return;
	}
}

export async function loadStars(file: string, sessionKey: string): Promise<Set<string>> {
	await waitForStarWrites();
	try {
		const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
		const data = toStarsData(parsed);
		const value = Object.hasOwn(data, sessionKey) ? data[sessionKey] : undefined;
		return new Set(value ?? []);
	} catch {
		return new Set();
	}
}

export function saveStars(file: string, sessionKey: string, ids: Iterable<string>): Promise<void> {
	const snapshot = [...ids];
	const run: Promise<void> = starWrite
		.catch(() => {})
		.then(async () => {
			let data: StarsData = Object.create(null) as StarsData;
			try {
				data = toStarsData(JSON.parse(await readFile(file, "utf8")));
			} catch (error) {
				const code = (error as NodeJS.ErrnoException | undefined)?.code;
				const isMissing = code === "ENOENT";
				const isCorrupt = error instanceof SyntaxError;
				// Only a missing or corrupt file is safe to replace. On other FS errors (EACCES, EIO, EISDIR...)
				// abort without overwriting so other sessions' stars are not wiped.
				if (!isMissing && !isCorrupt) throw error;
			}
			if (snapshot.length === 0) delete data[sessionKey];
			else data[sessionKey] = snapshot;
			await mkdir(dirname(file), { recursive: true });
			const tmp = `${file}.tmp-${process.pid}-${++starWriteCounter}`;
			try {
				await writeFile(tmp, `${JSON.stringify(data)}\n`, "utf8");
				await rename(tmp, file);
			} catch (error) {
				await unlink(tmp).catch(() => {});
				throw error;
			}
		})
		.catch(() => {});
	starWrite = run;
	return run;
}
