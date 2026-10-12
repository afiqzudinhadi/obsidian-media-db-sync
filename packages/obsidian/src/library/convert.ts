import type { RichFrontmatter } from 'packages/obsidian/src/watchlist/parse';
import { stripQuotes, parseRichValue, extractSection } from 'packages/obsidian/src/watchlist/parse';

// Values a canonical render emits for "nothing here" -- never carried over as real data.
const EMPTY_TOKENS = new Set(['', 'null', '[]', '""', "''"]);

function isEmptyToken(s: string): boolean {
	return EMPTY_TOKENS.has(s.trim());
}

/** Engine-provided rich frontmatter, or (tests / legacy callers) one derived from the flat map. */
export function richOf(prev: Record<string, string>, rich?: RichFrontmatter): RichFrontmatter {
	if (rich) return rich;
	const out: RichFrontmatter = {};
	for (const [k, v] of Object.entries(prev)) out[k] = parseRichValue(v);
	return out;
}

/** First non-empty scalar among `keys` (lists joined with ', '); whitespace-only and null sentinels count as empty. */
export function richStr(rich: RichFrontmatter, ...keys: string[]): string {
	for (const k of keys) {
		const v = rich[k];
		if (v === undefined) continue;
		const s = Array.isArray(v)
			? v
					.map(x => x.trim())
					.filter(x => !isEmptyToken(x))
					.join(', ')
			: v.trim();
		if (!isEmptyToken(s)) return s;
	}
	return '';
}

/** First non-empty list among `keys`; a non-empty scalar becomes a one-item list. */
export function richList(rich: RichFrontmatter, ...keys: string[]): string[] {
	for (const k of keys) {
		const v = rich[k];
		if (v === undefined) continue;
		const items = (Array.isArray(v) ? v : [v]).map(x => x.trim()).filter(x => !isEmptyToken(x));
		if (items.length) return items;
	}
	return [];
}

/** First finite number among `keys`, else null. */
export function richNum(rich: RichFrontmatter, ...keys: string[]): number | null {
	for (const k of keys) {
		const s = richStr(rich, k);
		if (!s) continue;
		const n = Number(s);
		if (Number.isFinite(n)) return n;
	}
	return null;
}

/** Fresh API list when non-empty, else whatever the note already had. `fresh` is untyped API data. */
export function listOr(fresh: unknown, prev: string[]): string[] {
	const items = Array.isArray(fresh) ? fresh.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
	return items.length ? items : prev;
}

/** First argument that is a non-empty (non-whitespace) string, else ''. Empty-string-aware
 * fallback chain -- `??` would let a fresh '' wipe a non-empty prev. */
export function orStr(...vals: unknown[]): string {
	for (const v of vals) if (typeof v === 'string' && v.trim() !== '') return v;
	return '';
}

/** As orStr, but null when nothing non-empty. */
export function orStrNull(...vals: unknown[]): string | null {
	const s = orStr(...vals);
	return s === '' ? null : s;
}

/**
 * Prior synopsis text: legacy `plot` frontmatter (whitespace-only ignored), else the body's own
 * `## Synopsis` section minus the trailing `**Label:** ...` fact lines the renderer emits right
 * after it (Synopsis is an owned heading, so it never survives as a custom section).
 */
export function priorSynopsis(rich: RichFrontmatter, body: string, factLabels: string[]): string {
	const plot = richStr(rich, 'plot');
	if (plot) return plot;
	const raw = extractSection(body, 'Synopsis');
	if (!raw) return '';
	const lines = raw.split('\n');
	const fact = new RegExp(`^\\*\\*(${factLabels.join('|')}):\\*\\* `);
	while (lines.length && (lines[lines.length - 1].trim() === '' || fact.test(lines[lines.length - 1]))) lines.pop();
	return lines.join('\n').trim();
}

/** Shared across manga/comic: parse a stored numeric frontmatter field, tolerating 'null'/empty -> null. */
export function parseNumOrNull(raw: string | undefined): number | null {
	const s = stripQuotes(raw);
	if (!s || s === 'null') return null;
	const n = Number(s);
	return Number.isFinite(n) ? n : null;
}

/** Shared across manga/book/comic: canonical read_status, with legacy boolean `read` skeleton fallback. */
export function deriveReadStatus(prev: Record<string, string>): string {
	const canonical = stripQuotes(prev['read_status']);
	if (canonical) return canonical;
	// skeleton conversion: legacy boolean `read` field
	return stripQuotes(prev['read']) === 'true' ? 'Read' : 'Unread';
}

/** Shared across manga/book/game/comic: canonical rating + stars, with legacy numeric `personalRating` skeleton fallback. */
export function deriveRating(prev: Record<string, string>): { rating: string; ratingStars: string } {
	const canonicalRating = stripQuotes(prev['rating']);
	if (canonicalRating) return { rating: canonicalRating, ratingStars: stripQuotes(prev['rating_stars']) };
	// skeleton conversion: legacy numeric `personalRating` field -> N stars
	const legacy = Number(stripQuotes(prev['personalRating']));
	if (Number.isFinite(legacy) && legacy > 0) {
		return { rating: String(legacy), ratingStars: '⭐️'.repeat(legacy) };
	}
	return { rating: '0', ratingStars: '' };
}
