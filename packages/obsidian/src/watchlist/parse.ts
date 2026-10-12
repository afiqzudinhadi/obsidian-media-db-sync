export interface ParsedNote {
	frontmatter: Record<string, string>;
	body: string;
}

export function parseNote(content: string): ParsedNote {
	const m = /^---\n([\s\S]*?)\n---([\s\S]*)$/.exec(content);
	const frontmatter: Record<string, string> = {};
	let body = content;
	if (m) {
		body = m[2];
		for (const line of m[1].split('\n')) {
			const mm = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
			if (mm) frontmatter[mm[1]] = mm[2].trim();
		}
	}
	return { frontmatter, body };
}

export type RichFrontmatter = Record<string, string | string[]>;

const RICH_KEY_RE = /^([A-Za-z0-9_]+):\s*(.*)$/;
const BLOCK_SCALAR_RE = /^([|>])([+-]?)\d*$/;

/** Single YAML scalar token -> plain string: strips surrounding double quotes (unescaping `\"`/`\\`)
 * or single quotes (unescaping `''`). Anything else is returned trimmed, as-is. */
function unquoteScalar(raw: string): string {
	const s = raw.trim();
	if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
		return s.slice(1, -1).replace(/\\(["\\])/g, '$1');
	}
	if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
		return s.slice(1, -1).replace(/''/g, "'");
	}
	return s;
}

/** Inline flow list `[a, "b, c", 'd']` -> items, splitting on commas outside quotes. */
function splitInlineList(raw: string): string[] {
	const inner = raw.trim().slice(1, -1);
	const items: string[] = [];
	let buf = '';
	let quote: '"' | "'" | null = null;
	for (let i = 0; i < inner.length; i++) {
		const ch = inner[i];
		if (quote) {
			buf += ch;
			if (ch === '\\' && quote === '"' && i + 1 < inner.length) {
				buf += inner[++i];
			} else if (ch === quote) {
				quote = null;
			}
		} else if (ch === '"' || ch === "'") {
			quote = ch;
			buf += ch;
		} else if (ch === ',') {
			items.push(buf);
			buf = '';
		} else {
			buf += ch;
		}
	}
	items.push(buf);
	return items.map(unquoteScalar).filter(s => s !== '');
}

/** One flat frontmatter value (as `parseNote` returns it) -> rich value: inline list -> string[],
 * quoted scalar -> unquoted string. Block-scalar indicators (`|-`, `>`) carry no content on the
 * key line itself, so they map to ''. */
export function parseRichValue(raw: string | undefined): string | string[] {
	const s = (raw ?? '').trim();
	if (!s) return '';
	if (s.startsWith('[') && s.endsWith(']')) return splitInlineList(s);
	if (BLOCK_SCALAR_RE.test(s)) return '';
	return unquoteScalar(s);
}

/**
 * Structure-aware frontmatter parse (no deps): scalars (quotes stripped/unescaped), block lists
 * (`key:` + `- item` lines), inline lists, and block scalars (`|`, `|-`, `>`, `>-`). Unlike the
 * line-based `parseNote`, multi-line values are NOT lost. Nested maps are unsupported -> ''.
 */
export function parseFrontmatterRich(content: string): RichFrontmatter {
	const out: RichFrontmatter = {};
	const m = /^---\n([\s\S]*?)\n---([\s\S]*)$/.exec(content);
	if (!m) return out;
	const lines = m[1].split('\n');
	let i = 0;
	while (i < lines.length) {
		const km = RICH_KEY_RE.exec(lines[i]);
		if (!km) {
			i++;
			continue;
		}
		const key = km[1];
		const rest = km[2].trim();
		i++;
		// continuation lines: indented, blank, or same-indent `- item` (block list at key indent)
		const cont: string[] = [];
		while (i < lines.length && (lines[i].trim() === '' || /^\s/.test(lines[i]) || /^-(\s|$)/.test(lines[i]))) {
			cont.push(lines[i]);
			i++;
		}
		const bs = BLOCK_SCALAR_RE.exec(rest);
		if (bs) {
			const nonEmpty = cont.filter(l => l.trim() !== '');
			const indent = nonEmpty.length ? Math.min(...nonEmpty.map(l => /^\s*/.exec(l)![0].length)) : 0;
			const body = cont.map(l => (l.trim() === '' ? '' : l.slice(indent).replace(/\s+$/, '')));
			while (body.length && body[body.length - 1] === '') body.pop();
			if (bs[1] === '|') {
				out[key] = body.join('\n');
			} else {
				// folded: single newlines -> spaces, blank lines -> paragraph breaks
				const paras: string[] = [];
				let cur: string[] = [];
				for (const l of body) {
					if (l === '') {
						paras.push(cur.join(' '));
						cur = [];
					} else {
						cur.push(l);
					}
				}
				paras.push(cur.join(' '));
				out[key] = paras.join('\n').trim();
			}
			continue;
		}
		if (rest === '') {
			const items = cont.filter(l => l.trim() !== '');
			if (items.length && items.every(l => /^\s*-(\s|$)/.test(l))) {
				out[key] = items.map(l => unquoteScalar(l.replace(/^\s*-\s?/, ''))).filter(s => s !== '');
			} else {
				out[key] = '';
			}
			continue;
		}
		out[key] = parseRichValue(rest);
	}
	return out;
}

/** Content of the `## <heading>` section (up to the next `## ` heading or end), trimmed; '' when absent. */
export function extractSection(body: string, heading: string): string {
	const lines = (body ?? '').split('\n');
	let inside = false;
	const buf: string[] = [];
	for (const line of lines) {
		const m = /^##\s+(.*)$/.exec(line);
		if (m) {
			if (inside) break;
			inside = m[1].trim() === heading;
			continue;
		}
		if (inside) buf.push(line);
	}
	return buf.join('\n').trim();
}

export function extractMyNotes(body: string): string {
	const m = /##\s*My Notes\s*([\s\S]*)$/.exec(body ?? '');
	return m ? m[1].trim() : '';
}

const OWNED_HEADINGS = new Set(['Synopsis', 'Cast', 'Links', 'My Notes']);

export interface CustomSection {
	heading: string;
	content: string;
}

export function extractCustomSections(body: string): CustomSection[] {
	const lines = (body ?? '').split('\n');
	const sections: CustomSection[] = [];
	let heading: string | null = null;
	let buf: string[] = [];
	const flush = (): void => {
		if (heading === null) return;
		const content = buf.join('\n').replace(/(\n\s*)+$/, '');
		if (!OWNED_HEADINGS.has(heading)) sections.push({ heading, content });
	};
	for (const line of lines) {
		const m = /^##\s+(.*)$/.exec(line);
		if (m) {
			flush();
			heading = m[1].trim();
			buf = [];
		} else if (heading !== null) {
			buf.push(line);
		}
	}
	flush();
	return sections;
}

export function stripQuotes(s: string | undefined): string {
	return (s ?? '').trim().replace(/^"|"$/g, '');
}

export function noteTmdbRef(fm: Record<string, string>): { tmdbId: string; isMovie: boolean } | null {
	const tid = stripQuotes(fm['tmdb_id']);
	if (tid) return { tmdbId: tid, isMovie: stripQuotes(fm['media_type']) === 'Movie' };
	const rawId = stripQuotes(fm['id']);
	const ds = (fm['dataSource'] ?? '').trim();
	if (rawId && ds.startsWith('TMDB')) return { tmdbId: rawId, isMovie: ds.includes('Movie') };
	return null;
}
