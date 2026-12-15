/**
 * Segment catalog: each type turns the session facts into template variables,
 * or null while it has nothing to show (the segment is then left out of its row).
 */
import * as path from "node:path";
import type { SegmentOptions } from "./config";

/** What the segments read; gathered by the extension on every refresh. */
export interface Facts {
	model?: { name: string; id: string; provider: string };
	/** Thinking level word (`off`, `low`, `high`, …); undefined when the model has no levels. */
	thinking?: string;
	usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };
	context?: { tokens: number; window: number; percent: number | null };
	/** Output tokens per second of the latest reply. */
	tokenRate?: number;
	cwd: string;
	home: string;
	git?: { branch?: string; staged: number; unstaged: number; untracked: number };
	sessionName?: string;
	sessionId?: string;
	/** Time the agent spent working in this session, since omp started. */
	activeMs: number;
	hostname: string;
	now: number;
}

/** The theme surface the segments use (omp's extension theme). */
export interface SegmentTheme {
	readonly symbols: { symbol(key: string): string; icon(name: string): string };
}

export type Vars = Record<string, string>;

export interface SegmentDef {
	/** Template used when no `format` option is set. */
	readonly format: string;
	/** Theme color token, possibly picked from the facts (context fill, dirty tree). */
	color(facts: Facts, options: SegmentOptions): string;
	/** Icon glyph; "" for none. */
	icon(theme: SegmentTheme, facts: Facts, options: SegmentOptions): string;
	/** Color token of the icon when it differs from the text's. */
	iconColor?(facts: Facts, options: SegmentOptions): string | undefined;
	vars(facts: Facts, options: SegmentOptions): Vars | null;
}

/** `1234` → `1.2k`, `262144` → `262.1k`, `1500000` → `1.5M`. */
export function formatCount(value: number, decimals = 1): string {
	const abs = Math.abs(value);
	if (abs < 1000) return String(Math.round(value));
	if (abs < 1_000_000) return `${(value / 1000).toFixed(decimals)}k`;
	return `${(value / 1_000_000).toFixed(decimals)}M`;
}

/** `252000` → `4m12s`, `3780000` → `1h03m`. */
export function formatDuration(ms: number): string {
	const total = Math.floor(ms / 1000);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const seconds = total % 60;
	if (hours > 0) return `${hours}h${String(minutes).padStart(2, "0")}m`;
	if (minutes > 0) return `${minutes}m${String(seconds).padStart(2, "0")}s`;
	return `${seconds}s`;
}

function num(options: SegmentOptions, key: string, fallback: number): number {
	const value = options[key];
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** The leading glyph of a symbol (`thinking.high` is `<glyph> high` in the nerd set). */
function glyph(theme: SegmentTheme, key: string): string {
	return theme.symbols.symbol(key).split(" ")[0] ?? "";
}

function thinkingGlyph(theme: SegmentTheme, level: string): string {
	return level === "off" ? glyph(theme, "status.disabled") : glyph(theme, `thinking.${level}`);
}

function thinkingToken(level: string): string {
	return `thinking${level.charAt(0).toUpperCase()}${level.slice(1)}`;
}

/** Shorten from the start, keeping the tail: `…/Code/omp-extensions`. */
function clampStart(text: string, max: number): string {
	if (max <= 1 || text.length <= max) return text;
	return `…${text.slice(text.length - max + 1)}`;
}

function clampEnd(text: string, max: number): string {
	if (max <= 1 || text.length <= max) return text;
	return `${text.slice(0, max - 1)}…`;
}

const icon =
	(name: string) =>
	(theme: SegmentTheme): string =>
		theme.symbols.icon(name);

const none = (): string => "";

export const SEGMENTS: Record<string, SegmentDef> = {
	model: {
		format: "{name}{thinking}",
		color: () => "statusLineModel",
		// `thinking: "icon"` (default) puts the thinking level's glyph in place of the model icon.
		icon: (theme, facts, options) =>
			options.thinking !== "text" && options.thinking !== "none" && facts.thinking
				? thinkingGlyph(theme, facts.thinking)
				: theme.symbols.icon("model"),
		iconColor: (facts, options) =>
			options.thinking !== "text" && options.thinking !== "none" && facts.thinking
				? thinkingToken(facts.thinking)
				: undefined,
		vars: (facts, options) => {
			const model = facts.model;
			if (!model) return null;
			const raw = model.name.startsWith("Claude ") ? model.name.slice(7) : model.name;
			const max = num(options, "maxLength", 0);
			const name = max > 0 ? clampEnd(raw, max) : raw;
			// `{thinking}` is the ` · high` suffix, filled only with `thinking: "text"`; `{level}` is always the word.
			const thinking = options.thinking === "text" && facts.thinking ? ` · ${facts.thinking}` : "";
			return { name, thinking, id: model.id, provider: model.provider, level: facts.thinking ?? "" };
		},
	},
	thinking: {
		format: "{level}",
		color: facts => (facts.thinking ? thinkingToken(facts.thinking) : "muted"),
		icon: (theme, facts) => (facts.thinking ? thinkingGlyph(theme, facts.thinking) : ""),
		vars: facts => (facts.thinking ? { level: facts.thinking } : null),
	},
	tokens: {
		format: "{in}↑ {out}↓",
		color: () => "statusLineSpend",
		icon: none,
		vars: facts => {
			const u = facts.usage;
			if (!u || u.input + u.output === 0) return null;
			return {
				in: formatCount(u.input),
				out: formatCount(u.output),
				total: formatCount(u.input + u.output + u.cacheWrite),
				cacheRead: formatCount(u.cacheRead),
				cacheWrite: formatCount(u.cacheWrite),
			};
		},
	},
	context: {
		format: "ctx {pct}% of {window}",
		color: (facts, options) => {
			const pct = facts.context?.percent ?? 0;
			if (pct >= num(options, "errorAt", 90)) return "error";
			if (pct >= num(options, "warnAt", 70)) return "warning";
			return "statusLineContext";
		},
		icon: none,
		vars: facts => {
			const c = facts.context;
			if (!c || c.window <= 0) return null;
			const pct = c.percent ?? (c.tokens / c.window) * 100;
			return {
				pct: pct > 0 && pct < 1 ? pct.toFixed(1) : String(Math.round(pct)),
				tokens: formatCount(c.tokens),
				window: formatCount(c.window, 0),
				left: formatCount(Math.max(0, c.window - c.tokens)),
			};
		},
	},
	token_rate: {
		format: "{rate} tok/s",
		color: () => "statusLineOutput",
		icon: none,
		vars: facts => (facts.tokenRate ? { rate: facts.tokenRate.toFixed(1) } : null),
	},
	cost: {
		format: "${cost}",
		color: () => "statusLineCost",
		icon: none,
		vars: facts => (facts.usage?.cost ? { cost: facts.usage.cost.toFixed(2) } : null),
	},
	path: {
		format: "{path}",
		color: () => "statusLinePath",
		icon: icon("folder"),
		vars: (facts, options) => {
			const cwd = facts.cwd.replaceAll("\\", "/");
			const home = facts.home.replaceAll("\\", "/");
			const inHome = cwd.toLowerCase() === home.toLowerCase() || cwd.toLowerCase().startsWith(`${home.toLowerCase()}/`);
			const shown = inHome ? `~${cwd.slice(home.length)}` : cwd;
			return {
				path: clampStart(shown, num(options, "maxLength", 40)),
				dir: path.basename(cwd) || cwd,
				full: cwd,
			};
		},
	},
	git: {
		format: "{branch}{changes}",
		color: facts => {
			const g = facts.git;
			return g && g.staged + g.unstaged + g.untracked > 0 ? "statusLineGitDirty" : "statusLineGitClean";
		},
		icon: icon("branch"),
		vars: facts => {
			const g = facts.git;
			if (!g?.branch) return null;
			const changes = [
				g.unstaged ? `*${g.unstaged}` : "",
				g.staged ? `+${g.staged}` : "",
				g.untracked ? `?${g.untracked}` : "",
			].filter(Boolean);
			return {
				branch: g.branch,
				changes: changes.length ? ` ${changes.join(" ")}` : "",
				staged: String(g.staged),
				unstaged: String(g.unstaged),
				untracked: String(g.untracked),
			};
		},
	},
	session_name: {
		format: "{name}",
		color: () => "accent",
		icon: none,
		vars: facts => (facts.sessionName ? { name: facts.sessionName } : null),
	},
	session_id: {
		format: "{id}",
		color: () => "muted",
		icon: icon("session"),
		// 13 characters cover a UUIDv7's whole timestamp, as omp's own `session` segment shows.
		vars: facts => ({ id: facts.sessionId?.slice(0, 13) || "new" }),
	},
	time_spent: {
		format: "{duration}",
		color: () => "muted",
		icon: none,
		vars: facts => (facts.activeMs >= 1000 ? { duration: formatDuration(facts.activeMs) } : null),
	},
	clock: {
		format: "{time}",
		color: () => "muted",
		icon: icon("time"),
		vars: (facts, options) => {
			const date = new Date(facts.now);
			let hours = date.getHours();
			let suffix = "";
			if (options.hour12 === true) {
				suffix = hours >= 12 ? "pm" : "am";
				hours = hours % 12 || 12;
			}
			let time = `${hours}:${String(date.getMinutes()).padStart(2, "0")}`;
			if (options.seconds === true) time += `:${String(date.getSeconds()).padStart(2, "0")}`;
			return { time: time + suffix };
		},
	},
	hostname: {
		format: "{host}",
		color: () => "muted",
		icon: icon("host"),
		vars: facts => ({ host: facts.hostname }),
	},
	/** Literal text: the `format` option is the text. */
	text: {
		format: "",
		color: () => "muted",
		icon: none,
		vars: (_facts, options) => (typeof options.format === "string" && options.format ? {} : null),
	},
};
