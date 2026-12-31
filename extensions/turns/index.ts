/**
 * Turns window - a pi-turns style browser for this session's user and assistant
 * turns, shown in a floating overlay window (pi in-TUI, read-only).
 */

import {
	copyToClipboard,
	getAgentDir,
	type ExtensionAPI,
	type ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { loadStars, saveStars, starsFilePath, turnsFromEntries, waitForStarWrites } from "./core.ts";
import { TurnsWindow } from "./window.ts";

export default function turnsWindowExtension(pi: ExtensionAPI): void {
	pi.registerCommand("turns", {
		description: "Browse this session's user and assistant turns in a window",
		handler: async (_args: string, ctx: ExtensionCommandContext) => {
			if (ctx.hasUI === false || ctx.mode !== "tui" || typeof ctx.ui?.custom !== "function") {
				ctx.ui?.notify?.("Turns window requires interactive TUI mode", "warning");
				return;
			}
			const turns = turnsFromEntries(ctx.sessionManager?.getBranch?.() ?? []);
			if (turns.length === 0) {
				ctx.ui?.notify?.("No user/assistant messages in this session yet", "info");
				return;
			}
			const sessionKey =
				ctx.sessionManager?.getSessionFile?.() ?? ctx.sessionManager?.getSessionId?.() ?? "ephemeral";
			const file = starsFilePath(getAgentDir());
			const stars = await loadStars(file, sessionKey);
			try {
				await ctx.ui.custom<void>(
					(tui, theme, keybindings, done) =>
						new TurnsWindow({
							tui,
							theme,
							keybindings,
							done,
							turns,
							stars,
							copyText: (text) => copyToClipboard(text),
							saveStars: (ids) => {
								void saveStars(file, sessionKey, ids);
							},
						}),
					{
						overlay: true,
						overlayOptions: { anchor: "center", width: "85%", minWidth: 64, maxHeight: "100%", margin: 1 },
					},
				);
			} finally {
				// Flush any queued star writes before returning (closing /turns then quitting must not drop them).
				await waitForStarWrites();
			}
		},
	});
}
