/**
 * Multi-row status line for omp, drawn as a widget below the editor.
 *
 * omp's own status line is one row; this one lays out any number of rows of
 * segments from `~/.omp/agent/statusline.json` (see README.md). Turn the
 * native bar off (`statusLine.preset: custom` with empty `leftSegments` and
 * `rightSegments`) so the two do not repeat each other.
 *
 * omp has no events for model, thinking-level or rename changes, so a timer
 * re-reads the facts every `refreshMs` and redraws only when the lines differ.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { configMtime, configPath, DEFAULT_CONFIG, type LoadedConfig, loadConfig } from "./config";
import { renderLines, type RenderTheme } from "./render";
import type { Facts } from "./segments";

const WIDGET_KEY = "statusline";
/** Width the change check lays the rows out at: wide enough that nothing wraps. */
const SIGNATURE_WIDTH = 10_000;

interface AssistantLike {
	role: "assistant";
	timestamp?: number;
	duration?: number;
	ttft?: number;
	usage?: { output?: number };
}

function isAssistant(message: unknown): message is AssistantLike {
	return typeof message === "object" && message !== null && (message as { role?: unknown }).role === "assistant";
}

/** Decode speed (output tokens over the time after the first token) when the timing allows, else over the whole request. */
function outputRate(message: AssistantLike, now: number): number | undefined {
	const output = message.usage?.output ?? 0;
	if (output <= 0) return undefined;
	const elapsed = message.duration ?? (message.timestamp !== undefined ? now - message.timestamp : undefined);
	if (elapsed === undefined || elapsed <= 0) return undefined;
	const decode = message.ttft !== undefined && message.ttft < elapsed ? elapsed - message.ttft : elapsed;
	return output / (decode / 1000);
}

type GitFacts = NonNullable<Facts["git"]>;

/** `git status --porcelain=v2 --branch` as branch and change counts; undefined outside a repository. */
function readGit(cwd: string): Promise<GitFacts | undefined> {
	return new Promise(resolve => {
		execFile(
			"git",
			["--no-optional-locks", "status", "--porcelain=v2", "--branch"],
			{ cwd, timeout: 3000, windowsHide: true },
			(error, stdout) => {
				if (error) return resolve(undefined);
				const facts: GitFacts = { staged: 0, unstaged: 0, untracked: 0 };
				for (const line of stdout.split("\n")) {
					if (line.startsWith("# branch.head ")) {
						const head = line.slice(14).trim();
						facts.branch = head === "(detached)" ? "detached" : head;
					} else if (line.startsWith("1 ") || line.startsWith("2 ")) {
						const xy = line.slice(2, 4);
						if (xy[0] !== ".") facts.staged++;
						if (xy[1] !== ".") facts.unstaged++;
					} else if (line.startsWith("u ")) {
						facts.unstaged++;
					} else if (line.startsWith("? ")) {
						facts.untracked++;
					}
				}
				resolve(facts);
			},
		);
	});
}

export default function statusline(pi: ExtensionAPI) {
	let loaded: LoadedConfig = loadConfig();
	let reportedError: string | undefined;
	let ctx: ExtensionContext | undefined;
	let requestRender: (() => void) | undefined;
	let facts: Facts | undefined;
	let signature = "";
	let timer: ReturnType<typeof setInterval> | undefined;

	let tokenRate: number | undefined;
	let git: GitFacts | undefined;
	let gitCwd: string | undefined;
	let gitAt = 0;
	let gitRunning = false;
	/** Busy time per session id: finished runs, plus the start of the running one. */
	const active = new Map<string, { total: number; since?: number }>();

	const isMain = (c: ExtensionContext): boolean => c.hasUI && c.mode === "tui" && c.agent.kind === "main";

	const reportError = (): void => {
		const error = loaded.error;
		if (error && error !== reportedError) ctx?.ui.notify(`statusline: ${error} (using defaults)`, "warning");
		reportedError = error;
	};

	const sessionTimer = (): { total: number; since?: number } | undefined => {
		const id = ctx?.sessionManager.getSessionId();
		if (!id) return undefined;
		let entry = active.get(id);
		if (!entry) active.set(id, (entry = { total: 0 }));
		return entry;
	};

	const gather = (c: ExtensionContext): Facts => {
		const now = Date.now();
		const model = c.model;
		const stats = c.sessionManager.getUsageStatistics();
		const usage = c.getContextUsage();
		const timerEntry = sessionTimer();
		return {
			model: model ? { name: model.name || model.id, id: model.id, provider: String(model.provider) } : undefined,
			thinking: pi.getThinkingLevel() ?? undefined,
			usage: {
				input: stats.input,
				output: stats.output,
				cacheRead: stats.cacheRead,
				cacheWrite: stats.cacheWrite,
				cost: stats.cost,
			},
			context: usage
				? { tokens: usage.tokens, window: usage.contextWindow, percent: usage.percent ?? null }
				: model?.contextWindow
					? { tokens: 0, window: model.contextWindow, percent: null }
					: undefined,
			tokenRate,
			cwd: c.cwd,
			home: os.homedir(),
			git: gitCwd === c.cwd ? git : undefined,
			sessionName: c.sessionManager.getSessionName() ?? undefined,
			sessionId: c.sessionManager.getSessionId(),
			activeMs: timerEntry ? timerEntry.total + (timerEntry.since !== undefined ? now - timerEntry.since : 0) : 0,
			hostname: os.hostname(),
			now,
		};
	};

	const theme = (): RenderTheme | undefined => ctx?.ui.theme as RenderTheme | undefined;

	/** Re-read the facts and redraw if the lines changed. */
	const refresh = (): void => {
		if (!ctx) return;
		const t = theme();
		if (!t) return;
		try {
			facts = gather(ctx);
			const next = renderLines(loaded.config, facts, t, SIGNATURE_WIDTH).join("\n");
			if (next !== signature) {
				signature = next;
				requestRender?.();
			}
		} catch (err) {
			pi.logger.debug("statusline: refresh failed", { error: String(err) });
		}
	};

	const refreshGit = (force = false): void => {
		const c = ctx;
		if (!c || gitRunning) return;
		if (!force && Date.now() - gitAt < loaded.config.gitRefreshMs && gitCwd === c.cwd) return;
		gitRunning = true;
		const cwd = c.cwd;
		void readGit(cwd).then(result => {
			gitRunning = false;
			gitAt = Date.now();
			git = result;
			gitCwd = cwd;
			refresh();
		});
	};

	const startTimer = (): void => {
		if (timer) clearInterval(timer);
		timer = setInterval(tick, loaded.config.refreshMs);
		(timer as { unref?(): void }).unref?.();
	};

	const reload = (): void => {
		const refreshMs = loaded.config.refreshMs;
		loaded = loadConfig();
		reportError();
		if (loaded.config.refreshMs !== refreshMs) startTimer();
		signature = "";
		refresh();
	};

	function tick(): void {
		if (configMtime() !== loaded.mtimeMs) reload();
		refreshGit();
		refresh();
	}

	/** (Re)install the widget; its rows are laid out at whatever width omp gives it. */
	const mount = (c: ExtensionContext): void => {
		c.ui.setWidget(
			WIDGET_KEY,
			ui => {
				requestRender = () => ui.requestRender();
				return {
					render: (width: number) => {
						const t = theme();
						if (!facts || !t) return [];
						return renderLines(loaded.config, facts, t, width);
					},
				};
			},
			{ placement: "belowEditor" },
		);
	};

	const attach = (c: ExtensionContext): void => {
		if (!isMain(c)) return;
		ctx = c;
		reportError();
		// The latest reply's rate, so a resumed session shows one before its first new turn.
		tokenRate = undefined;
		const branch = c.sessionManager.getBranch() as unknown as Array<{ type?: string; message?: unknown }>;
		for (let i = branch.length - 1; i >= 0; i--) {
			const message = branch[i]?.message;
			if (branch[i]?.type === "message" && isAssistant(message)) {
				tokenRate = outputRate(message, Date.now());
				break;
			}
		}
		signature = "";
		mount(c);
		refreshGit(true);
		refresh();
		startTimer();
	};

	pi.on("session_start", (_event, c) => attach(c));
	pi.on("session_switch", (_event, c) => attach(c));
	pi.on("session_clear", (_event, c) => attach(c));
	pi.on("session_branch", (_event, c) => attach(c));
	pi.on("session_tree", (_event, c) => attach(c));

	pi.on("agent_start", (_event, c) => {
		if (!isMain(c)) return;
		const entry = sessionTimer();
		if (entry && entry.since === undefined) entry.since = Date.now();
	});

	pi.on("agent_end", (_event, c) => {
		if (!isMain(c)) return;
		const entry = sessionTimer();
		if (entry?.since !== undefined) {
			entry.total += Date.now() - entry.since;
			entry.since = undefined;
		}
		refreshGit(true);
		refresh();
	});

	pi.on("message_update", (event, c) => {
		if (!isMain(c) || !isAssistant(event.message)) return;
		const rate = outputRate(event.message, Date.now());
		if (rate !== undefined) tokenRate = rate;
	});

	pi.on("message_end", (event, c) => {
		if (!isMain(c) || !isAssistant(event.message)) return;
		const rate = outputRate(event.message, Date.now());
		if (rate !== undefined) tokenRate = rate;
		refresh();
	});

	pi.on("tool_execution_end", (_event, c) => {
		if (isMain(c)) refreshGit();
	});

	pi.on("session_shutdown", (_event, c) => {
		if (!isMain(c)) return;
		if (timer) clearInterval(timer);
		timer = undefined;
		ctx = undefined;
		requestRender = undefined;
	});

	pi.registerCommand("statusline", {
		description: "Status line: `reload` the config, `init` a config file with the defaults, or show its path",
		handler: async (args, c) => {
			const file = configPath();
			const action = args.trim();
			if (action === "reload") {
				reload();
				c.ui.notify(loaded.error ? `statusline: ${loaded.error}` : `statusline: reloaded ${file}`, loaded.error ? "warning" : "info");
			} else if (action === "init") {
				if (fs.existsSync(file)) {
					c.ui.notify(`statusline: ${file} already exists`, "warning");
					return;
				}
				fs.writeFileSync(file, `${JSON.stringify(DEFAULT_CONFIG, null, "\t")}\n`);
				c.ui.notify(`statusline: wrote the defaults to ${file}`, "info");
			} else {
				const state = loaded.error ? `invalid, using defaults: ${loaded.error}` : loaded.mtimeMs === undefined ? "not created, using defaults" : "loaded";
				c.ui.notify(`statusline: ${file} (${state}). Subcommands: reload, init`, "info");
			}
		},
	});
}
