/**
 * Layout: the configured rows of segments as terminal lines at a given width.
 * Segments with nothing to show drop out; a row too wide for the width
 * continues on the next line, broken between segments (when `wrap` is on).
 */
import type { SegmentOptions, SegmentRef, StatuslineConfig } from "./config";
import { type Facts, SEGMENTS, type SegmentTheme, type Vars } from "./segments";

export interface RenderTheme extends SegmentTheme {
	fg(color: string, text: string): string;
}

const ANSI = /\x1b\[[0-9;]*m/g;

/** Terminal cells of `text`, escapes excluded. */
export function cellWidth(text: string): number {
	const bun = (globalThis as { Bun?: { stringWidth?(text: string): number } }).Bun;
	if (bun?.stringWidth) return bun.stringWidth(text);
	return [...text.replace(ANSI, "")].length;
}

function paint(theme: RenderTheme, color: string | undefined, text: string): string {
	if (!color || !text) return text;
	try {
		return theme.fg(color, text);
	} catch {
		// An unknown color token: plain text rather than no status line.
		return text;
	}
}

function fill(template: string, vars: Vars): string {
	// Unknown placeholders stay as typed, so a misspelled one is visible.
	return template.replace(/\{(\w+)\}/g, (match, name: string) => vars[name] ?? match);
}

/** One segment as styled text, or null when it shows nothing (or its type is unknown). */
export function renderSegment(ref: SegmentRef, config: StatuslineConfig, facts: Facts, theme: RenderTheme): string | null {
	const type = typeof ref === "string" ? ref : ref.type;
	const def = SEGMENTS[type];
	if (!def) return null;
	const inline: SegmentOptions = typeof ref === "string" ? {} : ref;
	const options: SegmentOptions = { ...config.segments[type], ...inline };
	const vars = def.vars(facts, options);
	if (!vars) return null;
	const text = fill(typeof options.format === "string" ? options.format : def.format, vars);
	if (!text.trim()) return null;
	const color = typeof options.color === "string" ? options.color : def.color(facts, options);

	let glyph = "";
	if (config.icons && options.icon !== false) {
		glyph = typeof options.icon === "string" ? options.icon : def.icon(theme, facts, options);
	}
	const body = paint(theme, color, text);
	if (!glyph) return body;
	const iconColor = typeof options.icon === "string" ? color : (def.iconColor?.(facts, options) ?? color);
	return `${paint(theme, iconColor, glyph)} ${body}`;
}

/** The status lines at `width` cells. */
export function renderLines(config: StatuslineConfig, facts: Facts, theme: RenderTheme, width: number): string[] {
	const indent = " ".repeat(config.indent);
	const separator = paint(theme, config.separatorColor, config.separator);
	const sepWidth = cellWidth(config.separator);
	const room = Math.max(1, width - config.indent);
	const lines: string[] = [];
	for (const row of config.rows) {
		const segments = row
			.map(ref => renderSegment(ref, config, facts, theme))
			.filter((text): text is string => text !== null);
		if (segments.length === 0) continue;
		if (!config.wrap) {
			lines.push(indent + segments.join(separator));
			continue;
		}
		let line = "";
		let used = 0;
		for (const segment of segments) {
			const w = cellWidth(segment);
			if (line && used + sepWidth + w > room) {
				lines.push(indent + line);
				line = "";
				used = 0;
			}
			line = line ? line + separator + segment : segment;
			used += (used ? sepWidth : 0) + w;
		}
		if (line) lines.push(indent + line);
	}
	return lines;
}
