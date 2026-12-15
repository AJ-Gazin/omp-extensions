/**
 * Status-line configuration: the shape of `statusline.json`, the built-in
 * defaults, and loading with a fall back to the defaults on any error.
 *
 * The file only overrides what it names: `rows` replaces the default rows as a
 * whole, `segments.<type>` merges over that type's defaults key by key, and the
 * remaining top-level keys replace their defaults one by one.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** Options any segment accepts, in `segments.<type>` or inline in a row. */
export interface SegmentOptions {
	/** Text template; `{name}` placeholders are the segment's variables (see README). */
	format?: string;
	/** Theme color token (`accent`, `muted`, `statusLinePath`, …); unset uses the segment's own. */
	color?: string;
	/** `false` hides the icon, a string replaces it, unset or `true` keeps the segment's own. */
	icon?: string | boolean;
	/** Segment-specific options (`maxLength`, `warnAt`, …). */
	[option: string]: unknown;
}

/** A segment in a row: its type alone, or the type with options that override `segments.<type>`. */
export type SegmentRef = string | ({ type: string } & SegmentOptions);

export interface StatuslineConfig {
	/** Rows top to bottom; each lists its segments left to right. */
	rows: SegmentRef[][];
	/** Text between two segments of a row. */
	separator: string;
	/** Theme color token of the separator. */
	separatorColor: string;
	/** Blank cells before each line. */
	indent: number;
	/** Continue a row that does not fit the width on further lines, breaking between segments. */
	wrap: boolean;
	/** `false` drops every icon. */
	icons: boolean;
	/** Milliseconds between refreshes of the live values (tok/s, timers, model, thinking level). */
	refreshMs: number;
	/** Minimum milliseconds between two `git status` runs. */
	gitRefreshMs: number;
	/** Per-type options, applied to every use of that type. */
	segments: Record<string, SegmentOptions>;
}

export const DEFAULT_CONFIG: StatuslineConfig = {
	rows: [
		["model", "tokens", "context", "token_rate"],
		["path", "git", "session_name", "time_spent"],
	],
	separator: " · ",
	separatorColor: "dim",
	indent: 1,
	wrap: true,
	icons: true,
	refreshMs: 1000,
	gitRefreshMs: 5000,
	segments: {},
};

/** `OMP_STATUSLINE_CONFIG`, else `~/.omp/agent/statusline.json`. */
export function configPath(): string {
	return process.env.OMP_STATUSLINE_CONFIG || path.join(os.homedir(), ".omp", "agent", "statusline.json");
}

export interface LoadedConfig {
	config: StatuslineConfig;
	/** Modification time of the file read; undefined when there was none. */
	mtimeMs: number | undefined;
	/** Why the file was not used; the defaults stand in. */
	error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSegmentRef(value: unknown): value is SegmentRef {
	return typeof value === "string" || (isRecord(value) && typeof value.type === "string");
}

/** The defaults with `raw`'s valid keys applied; throws on a key of the wrong type. */
export function mergeConfig(raw: unknown): StatuslineConfig {
	if (!isRecord(raw)) throw new Error("the file must hold a JSON object");
	const out: StatuslineConfig = { ...DEFAULT_CONFIG, segments: { ...DEFAULT_CONFIG.segments } };
	const fail = (key: string, expected: string): never => {
		throw new Error(`"${key}" must be ${expected}`);
	};
	if (raw.rows !== undefined) {
		if (!Array.isArray(raw.rows) || !raw.rows.every(row => Array.isArray(row) && row.every(isSegmentRef))) {
			fail("rows", "an array of arrays of segment types or { \"type\": … } objects");
		}
		out.rows = raw.rows as SegmentRef[][];
	}
	for (const key of ["separator", "separatorColor"] as const) {
		if (raw[key] === undefined) continue;
		if (typeof raw[key] !== "string") fail(key, "a string");
		out[key] = raw[key] as string;
	}
	for (const key of ["wrap", "icons"] as const) {
		if (raw[key] === undefined) continue;
		if (typeof raw[key] !== "boolean") fail(key, "true or false");
		out[key] = raw[key] as boolean;
	}
	for (const key of ["indent", "refreshMs", "gitRefreshMs"] as const) {
		if (raw[key] === undefined) continue;
		if (typeof raw[key] !== "number" || !Number.isFinite(raw[key]) || (raw[key] as number) < 0) {
			fail(key, "a non-negative number");
		}
		out[key] = raw[key] as number;
	}
	// A refresh faster than this redraws for nothing a person can read.
	out.refreshMs = Math.max(250, out.refreshMs);
	if (raw.segments !== undefined) {
		if (!isRecord(raw.segments) || !Object.values(raw.segments).every(isRecord)) {
			fail("segments", "an object of { \"<type>\": { options } }");
		}
		for (const [type, options] of Object.entries(raw.segments as Record<string, SegmentOptions>)) {
			out.segments[type] = { ...out.segments[type], ...options };
		}
	}
	return out;
}

/** Read the config file; a missing file is the defaults, an unreadable or invalid one the defaults plus `error`. */
export function loadConfig(file = configPath()): LoadedConfig {
	let stat: fs.Stats;
	try {
		stat = fs.statSync(file);
	} catch {
		return { config: DEFAULT_CONFIG, mtimeMs: undefined };
	}
	try {
		const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
		return { config: mergeConfig(raw), mtimeMs: stat.mtimeMs };
	} catch (err) {
		return {
			config: DEFAULT_CONFIG,
			mtimeMs: stat.mtimeMs,
			error: `${file}: ${err instanceof Error ? err.message : String(err)}`,
		};
	}
}

/** Modification time of the config file, or undefined when it does not exist. */
export function configMtime(file = configPath()): number | undefined {
	try {
		return fs.statSync(file).mtimeMs;
	} catch {
		return undefined;
	}
}
