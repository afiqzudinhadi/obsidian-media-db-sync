import type { LibraryNoteCtx, MediaTypeSpec, ResolveOutcome, SpecDeps } from 'packages/obsidian/src/library/types';
import type { RichFrontmatter } from 'packages/obsidian/src/watchlist/parse';
import { stripQuotes, extractMyNotes, extractCustomSections, type CustomSection } from 'packages/obsidian/src/watchlist/parse';
import { yamlList, yamlScalar, quotedOrNull } from 'packages/obsidian/src/watchlist/yaml';
import { deriveReadStatus, deriveRating, richOf, richStr, richList, richNum, listOr, orStr, orStrNull, priorSynopsis } from 'packages/obsidian/src/library/convert';

const OPENLIBRARY_BASE = 'https://openlibrary.org';

export interface BookRecord {
	title: string;
	readStatus: string;
	rating: string;
	ratingStars: string;
	authors: string[];
	year: number | null;
	pages: number | null;
	genre: string[];
	olid: string;
	isbn: string;
	poster: string | null;
	url: string;
	synopsis: string;
}

const SYNOPSIS_FACTS = ['Authors'];

/** Authors the note already has: canonical `authors` list, else stock `author` (comma-joined string). */
function prevAuthors(rich: RichFrontmatter): string[] {
	const canonical = richList(rich, 'authors');
	if (canonical.length) return canonical;
	const legacy = rich['author'];
	if (Array.isArray(legacy)) return richList(rich, 'author');
	return richStr(rich, 'author')
		.split(/,\s*/)
		.map(a => a.trim())
		.filter(Boolean);
}

/** Open Library work id the note already has: canonical `olid`, else stock `id: /works/OL…W`. */
function prevOlid(rich: RichFrontmatter): string {
	const canonical = richStr(rich, 'olid');
	if (canonical) return canonical;
	const m = /^\/works\/(OL\d+W)$/.exec(richStr(rich, 'id'));
	return m ? m[1] : '';
}

/** Only an Open Library url belongs in `url` -- anything else (stock goodreads link) goes to Links. */
function prevOpenLibraryUrl(rich: RichFrontmatter): string {
	const url = richStr(rich, 'url');
	return url.includes('openlibrary.org') ? url : '';
}

function deriveAuthors(doc: any, rich: RichFrontmatter): string[] {
	const fresh: string[] = Array.isArray(doc.author_name) ? doc.author_name.filter(Boolean) : [];
	// prev fallback (canonical list, else legacy singular `author`) only when Open Library gives none
	return listOr(fresh, prevAuthors(rich));
}

/**
 * Pure mapper: Open Library `search.json` doc + prev frontmatter -> canonical BookRecord.
 * User-managed fields (read_status, rating, rating_stars, isbn) are preserved from prev
 * (with legacy-skeleton fallback for read_status/rating/authors). API-derived fields are
 * fresh from the doc, but an empty fresh value (doc lacks the field) NEVER replaces a
 * non-empty value the note already has -- it falls back to prev instead.
 */
export function buildBook(doc: any, prev: Record<string, string>, prevRich?: RichFrontmatter, body = ''): BookRecord {
	const rich = richOf(prev, prevRich);
	const title = orStr(doc.title, richStr(rich, 'title'));
	const { rating, ratingStars } = deriveRating(prev);
	const readStatus = deriveReadStatus(prev);
	const authors = deriveAuthors(doc, rich);
	const freshGenre: string[] = Array.isArray(doc.subject) ? doc.subject.filter(Boolean).slice(0, 8) : [];
	const olid = orStr(String(doc.key ?? '').replace(/^\/works\//, ''), prevOlid(rich));

	return {
		title,
		readStatus,
		rating,
		ratingStars,
		authors,
		year: typeof doc.first_publish_year === 'number' ? doc.first_publish_year : richNum(rich, 'year'),
		pages: typeof doc.number_of_pages_median === 'number' ? doc.number_of_pages_median : richNum(rich, 'pages'),
		genre: listOr(freshGenre, richList(rich, 'genre', 'genres')),
		olid,
		isbn: richStr(rich, 'isbn', 'isbn13'),
		poster: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg` : orStrNull(richStr(rich, 'poster', 'image')),
		url: doc.key ? `${OPENLIBRARY_BASE}${doc.key}` : orStr(prevOpenLibraryUrl(rich), olid ? `${OPENLIBRARY_BASE}/works/${olid}` : ''),
		synopsis: priorSynopsis(rich, body, SYNOPSIS_FACTS),
	};
}

/**
 * Pure mapper: prev frontmatter only (no API payload) -> canonical BookRecord, for id-less
 * notes (incl. stock Media DB notes on first sync) that still need a canonical `book_item`
 * shape so they aren't permanently invisible to type-filtered Bases queries. Carries over
 * EVERY field the note already has, canonical key first then the stock Media DB key
 * (authors|author, genre|genres, poster|image, olid|id, synopsis from `plot` or the body's
 * `## Synopsis`). `title` falls back to the filename (minus `.md`).
 */
export function buildBookLocal(prev: Record<string, string>, filename: string, prevRich?: RichFrontmatter, body = ''): BookRecord {
	const rich = richOf(prev, prevRich);
	const title = orStr(richStr(rich, 'title'), filename.replace(/\.md$/, ''));
	const { rating, ratingStars } = deriveRating(prev);
	const readStatus = deriveReadStatus(prev);
	const olid = prevOlid(rich);

	return {
		title,
		readStatus,
		rating,
		ratingStars,
		authors: prevAuthors(rich),
		year: richNum(rich, 'year'),
		pages: richNum(rich, 'pages'),
		genre: richList(rich, 'genre', 'genres'),
		olid,
		isbn: richStr(rich, 'isbn', 'isbn13'),
		poster: orStrNull(richStr(rich, 'poster', 'image')),
		url: orStr(prevOpenLibraryUrl(rich), olid ? `${OPENLIBRARY_BASE}/works/${olid}` : ''),
		synopsis: priorSynopsis(rich, body, SYNOPSIS_FACTS),
	};
}

/** Carries the legacy goodreads search link forward as a `## Links` entry across every re-render. */
function resolveGoodreadsLink(prev: Record<string, string>, body: string): string {
	const linksMatch = /##\s*Links\s*\n([\s\S]*?)(?=\n##\s|$)/.exec(body ?? '');
	const fromBody = linksMatch ? /\[Goodreads\]\(([^)]+)\)/.exec(linksMatch[1]) : null;
	// `null` = an earlier buggy render of an empty url; never a real link
	if (fromBody && /^https?:\/\//.test(fromBody[1].trim())) return fromBody[1].trim();
	// first-pass skeleton conversion: legacy plain `url` field IS the goodreads link, before
	// it gets overwritten by the canonical Open Library url. The canonical `url: null`
	// sentinel (and any other non-http value) is never a link.
	const legacyUrl = stripQuotes(prev['url']);
	if (/^https?:\/\//.test(legacyUrl) && !legacyUrl.includes('openlibrary.org')) return legacyUrl;
	return '';
}

export function renderBook(r: BookRecord, myNotes: string, customSections: CustomSection[] = [], goodreadsUrl = ''): string {
	const fm = [
		'---',
		'type: book_item',
		`title: ${yamlScalar(r.title)}`,
		`read_status: ${r.readStatus}`,
		`rating: ${r.rating}`,
		`rating_stars: ${r.ratingStars}`,
		`authors: ${yamlList(r.authors)}`,
		`year: ${r.year ?? 'null'}`,
		`pages: ${r.pages ?? 'null'}`,
		`genre: ${yamlList(r.genre)}`,
		`olid: ${r.olid}`,
		`isbn: ${r.isbn}`,
		`poster: ${quotedOrNull(r.poster)}`,
		`url: ${quotedOrNull(r.url)}`,
		'tags: [books, book]',
		'---',
	];

	const b: string[] = ['', `# ${r.title}`, ''];
	if (r.poster) b.push(`![poster|200](${r.poster})`, '');
	const meta = ['**Book**', ...[r.year !== null ? String(r.year) : '', r.pages !== null ? `${r.pages} p.` : ''].filter(x => x)];
	b.push(meta.join(' · '), '');
	b.push(`**Read Status:** ${r.readStatus}`);
	if (r.rating !== '0' && r.rating !== '' && r.ratingStars) b.push(`**Rating:** ${r.ratingStars} (${r.rating}/5)`);
	b.push('');
	if (r.synopsis) b.push('## Synopsis', r.synopsis, '');
	if (r.authors.length) b.push(`**Authors:** ${r.authors.join(', ')}`, '');
	const links: string[] = [];
	if (r.url) links.push(`- [Open Library](${r.url})`);
	if (goodreadsUrl) links.push(`- [Goodreads](${goodreadsUrl})`);
	if (links.length) b.push('## Links', ...links, '');
	for (const s of customSections) b.push(`## ${s.heading}`, s.content, '');
	b.push('## My Notes', '', myNotes);
	if (myNotes) b.push('');
	return fm.join('\n') + '\n' + b.join('\n');
}

async function fetchDocs(query: string, deps: SpecDeps): Promise<any[]> {
	const qs = new URLSearchParams({ q: query, limit: '10' });
	const res = await deps.http(`${OPENLIBRARY_BASE}/search.json?${qs.toString()}`, {});
	return res?.docs ?? [];
}

/** Skeleton/legacy `author` (singular, stock) or canonical `authors` (bracketed list) frontmatter
 * field -> first author name, used as a query hint to disambiguate common book titles against
 * Open Library's `search.json`. Match rule is unaffected -- still checked against the OL doc's
 * `title` field only. */
function authorHint(fm: Record<string, string>): string {
	const stock = stripQuotes(fm['author']);
	const canonical = (fm['authors'] ?? '').trim().replace(/^\[|\]$/g, '');
	const raw = stock || canonical;
	if (!raw) return '';
	return stripQuotes(raw.split(',')[0].trim());
}

/** Top-candidate identifying info for ambiguous-resolve logging. */
function candidateSummary(d: any): string {
	const olid = String(d.key ?? '').replace(/^\/works\//, '');
	const year = d.first_publish_year != null ? String(d.first_publish_year) : '';
	const author = Array.isArray(d.author_name) ? d.author_name.filter(Boolean).join(', ') : '';
	return `olid=${olid} «${d.title ?? ''}»${year ? ` (${year})` : ''}${author ? ` ${author}` : ''}`;
}

/** Human-readable picker label -- same title/year/author info as candidateSummary, minus the olid prefix. */
function candidateLabel(d: any): string {
	const year = d.first_publish_year != null ? String(d.first_publish_year) : '';
	const author = Array.isArray(d.author_name) ? d.author_name.filter(Boolean).join(', ') : '';
	const meta = [author, year].filter(Boolean).join(', ');
	return meta ? `${d.title ?? ''} (${meta})` : (d.title ?? '');
}

/** Picker second line: first author · first-publish year · page count · olid -- whichever pieces the doc actually has. */
function candidateDetail(d: any): string | undefined {
	const author = Array.isArray(d.author_name) && d.author_name.length ? String(d.author_name[0]) : '';
	const year = d.first_publish_year != null ? String(d.first_publish_year) : '';
	const pages = typeof d.number_of_pages_median === 'number' ? `${d.number_of_pages_median}p` : '';
	const olid = String(d.key ?? '').replace(/^\/works\//, '');
	const parts = [author, year, pages, olid].filter(Boolean);
	return parts.length ? parts.join(' · ') : undefined;
}

export const bookSpec: MediaTypeSpec = {
	typeName: 'book',
	itemType: 'book_item',
	folderSettingKey: 'libraryBookFolder',
	enabledSettingKey: 'libraryBookEnabled',
	throttleMs: 250,

	hasId(fm: Record<string, string>): boolean {
		return !!stripQuotes(fm['olid']);
	},

	isActive(fm: Record<string, string>): boolean {
		// active until the first real enrich has actually run: missing olid (never
		// resolved) OR missing read_status (post-resolve skeleton -- canonical render
		// always writes read_status, so its absence means sync() hasn't produced
		// canonical output yet). Static once both are present; no chapter/issue sources,
		// no flips -- a full sync bypasses this check regardless.
		return !stripQuotes(fm['olid']) || !stripQuotes(fm['read_status']);
	},

	async resolve(ctx: LibraryNoteCtx, deps: SpecDeps): Promise<ResolveOutcome | null> {
		const title = stripQuotes(ctx.frontmatter['title']) || ctx.filename.replace(/\.md$/, '');
		if (!title) return null;
		const hint = authorHint(ctx.frontmatter);
		const searchQuery = hint ? `${title} ${hint}` : title;
		try {
			const docs = await fetchDocs(searchQuery, deps);
			if (docs.length === 0) return null;
			const q = title.toLowerCase();
			const exacts = docs.filter(d => String(d.title ?? '').toLowerCase() === q);
			const pick = exacts.length === 1 ? exacts[0] : exacts.length === 0 && docs.length === 1 ? docs[0] : null;
			if (!pick) {
				deps.log(`ambiguous "${searchQuery}": candidates: ${docs.slice(0, 3).map(candidateSummary).join('; ')}`);
				const candidates = docs
					.slice(0, 6)
					.map(d => ({ label: candidateLabel(d), detail: candidateDetail(d), patches: { olid: String(d.key ?? '').replace(/^\/works\//, '') } }))
					.filter(c => c.patches.olid);
				return candidates.length ? { candidates } : null;
			}
			const olid = String(pick.key ?? '').replace(/^\/works\//, '');
			return olid ? { patches: { olid } } : null;
		} catch (e) {
			deps.log(`book resolve failed for "${searchQuery}": ${String(e)}`);
			return null;
		}
	},

	async sync(ctx: LibraryNoteCtx, deps: SpecDeps): Promise<{ content: string; flipped: boolean } | null> {
		const fm = ctx.frontmatter;
		const olid = stripQuotes(fm['olid']);
		if (!olid) return null; // needs resolve() first

		const query = stripQuotes(fm['title']) || ctx.filename.replace(/\.md$/, '');
		let docs: any[];
		try {
			docs = await fetchDocs(query, deps);
		} catch (e) {
			deps.log(`book open library fetch failed (olid ${olid}): ${String(e)}`);
			return null;
		}
		if (docs.length === 0) return null;
		const doc = docs.find(d => String(d.key ?? '') === `/works/${olid}`);
		if (!doc) {
			// stored olid no longer in the search results -- never silently swap to a
			// different work's data; leave the note untouched (id fields preserved)
			deps.log(`book open library search returned no doc matching olid ${olid} (title "${query}")`);
			return null;
		}

		const record = buildBook(doc, fm, ctx.rich, ctx.body);
		const goodreadsUrl = resolveGoodreadsLink(fm, ctx.body);
		const content = renderBook(record, extractMyNotes(ctx.body), extractCustomSections(ctx.body), goodreadsUrl);
		return { content, flipped: false }; // static spec -- no automation, never flips
	},

	convertLocal(ctx: LibraryNoteCtx): string {
		const record = buildBookLocal(ctx.frontmatter, ctx.filename, ctx.rich, ctx.body);
		const goodreadsUrl = resolveGoodreadsLink(ctx.frontmatter, ctx.body);
		return renderBook(record, extractMyNotes(ctx.body), extractCustomSections(ctx.body), goodreadsUrl);
	},
};
