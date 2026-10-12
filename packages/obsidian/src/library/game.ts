import type { LibraryNoteCtx, MediaTypeSpec, ResolveCandidate, ResolveOutcome, SpecDeps } from 'packages/obsidian/src/library/types';
import type { RichFrontmatter } from 'packages/obsidian/src/watchlist/parse';
import { stripQuotes, extractMyNotes, extractCustomSections, type CustomSection } from 'packages/obsidian/src/watchlist/parse';
import { yamlList, yamlScalar, quotedOrNull } from 'packages/obsidian/src/watchlist/yaml';
import { deriveRating, richOf, richStr, richList, richNum, listOr, orStr, orStrNull, priorSynopsis } from 'packages/obsidian/src/library/convert';

const STEAM_STORE_BASE = 'https://store.steampowered.com';
const RAWG_BASE = 'https://api.rawg.io/api';

const STEAM_MONTHS: Record<string, string> = {
	jan: '01',
	feb: '02',
	mar: '03',
	apr: '04',
	may: '05',
	jun: '06',
	jul: '07',
	aug: '08',
	sep: '09',
	oct: '10',
	nov: '11',
	dec: '12',
};

/** Steam release_date.date ("2 Mar, 2018") -> ISO "YYYY-MM-DD" via month-name lookup, no Date()/locale. */
export function parseSteamDate(raw: string): string {
	const m = /^(\d{1,2})\s+([A-Za-z]{3,})\s*,\s*(\d{4})$/.exec((raw ?? '').trim());
	if (!m) return '';
	const month = STEAM_MONTHS[m[2].slice(0, 3).toLowerCase()];
	if (!month) return '';
	return `${m[3]}-${month}-${m[1].padStart(2, '0')}`;
}

export interface GameRecord {
	title: string;
	playStatus: string;
	rating: string;
	ratingStars: string;
	developer: string[];
	publisher: string[];
	platforms: string[];
	genre: string[];
	releaseDate: string; // ISO or ''
	metacritic: number | null;
	steamAppid: string;
	rawgId: string;
	poster: string | null;
	url: string;
	description: string;
}

/** Stored release date -> ISO: canonical ISO passes through; stock Media DB `DD/MM/YYYY` and Steam
 * `2 Mar, 2018` are converted; anything unrecognised is kept verbatim (never dropped). */
export function normalizeReleaseDate(raw: string): string {
	const s = raw.trim();
	if (!s) return '';
	if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
	const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
	if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
	return orStr(parseSteamDate(s), s);
}

const SYNOPSIS_FACTS = ['Developer', 'Publisher', 'Platforms'];

/** Every API-derived field the note already carries (canonical key first, stock Media DB key second). */
interface PrevGameMeta {
	title: string;
	developer: string[];
	publisher: string[];
	platforms: string[];
	genre: string[];
	releaseDate: string;
	metacritic: number | null;
	steamAppid: string;
	poster: string | null;
	url: string;
	description: string;
}

function prevGameMeta(rich: RichFrontmatter, body: string): PrevGameMeta {
	// stock Steam notes keep the appid in `id` and the Steam review score in `onlineRating`;
	// both are only meaningful when the note actually came from Steam
	const fromSteam = richStr(rich, 'dataSource') === 'SteamAPI';
	const legacyId = richStr(rich, 'id');
	const legacyScore = fromSteam ? richNum(rich, 'onlineRating') : null;
	return {
		title: richStr(rich, 'title'),
		developer: richList(rich, 'developer', 'developers'),
		publisher: richList(rich, 'publisher', 'publishers'),
		platforms: richList(rich, 'platforms'),
		genre: richList(rich, 'genre', 'genres'),
		releaseDate: normalizeReleaseDate(richStr(rich, 'release_date', 'releaseDate')),
		metacritic: richNum(rich, 'metacritic') ?? (legacyScore === 0 ? null : legacyScore),
		steamAppid: orStr(richStr(rich, 'steam_appid'), fromSteam && /^\d+$/.test(legacyId) ? legacyId : ''),
		poster: orStrNull(richStr(rich, 'poster', 'image')),
		url: richStr(rich, 'url'),
		description: priorSynopsis(rich, body, SYNOPSIS_FACTS),
	};
}

function derivePlayStatus(prev: Record<string, string>): string {
	const canonical = stripQuotes(prev['play_status']);
	if (canonical) return canonical;
	// skeleton conversion: legacy boolean `played` field
	return stripQuotes(prev['played']) === 'true' ? 'Played' : 'Unplayed';
}

/**
 * Pure mapper: enrich-source payload (Steam appdetails `data` object, or RAWG game-detail
 * object) + prev frontmatter -> canonical GameRecord. User-managed fields (play_status,
 * rating, rating_stars) are preserved from prev (with legacy-skeleton fallback); id fields
 * are preserved once set on either side, never dropped by the other source's enrich pass.
 * Steam never reports a usable platform list here, so Steam-sourced records default to ['PC'].
 */
export function buildGame(source: 'steam' | 'rawg', data: any, prev: Record<string, string>, prevRich?: RichFrontmatter, body = ''): GameRecord {
	const p = prevGameMeta(richOf(prev, prevRich), body);
	const { rating, ratingStars } = deriveRating(prev);
	const playStatus = derivePlayStatus(prev);
	const prevSteamAppid = p.steamAppid;
	const prevRawgId = stripQuotes(prev['rawg_id']);

	if (source === 'steam') {
		const steamAppid = data.steam_appid != null ? String(data.steam_appid) : prevSteamAppid;
		return {
			title: orStr(data.name, p.title),
			playStatus,
			rating,
			ratingStars,
			developer: listOr(data.developers, p.developer),
			publisher: listOr(data.publishers, p.publisher),
			platforms: ['PC'],
			genre: listOr(Array.isArray(data.genres) ? data.genres.map((g: any) => g.description) : [], p.genre),
			releaseDate: orStr(parseSteamDate(data.release_date?.date ?? ''), p.releaseDate),
			metacritic: typeof data.metacritic?.score === 'number' ? data.metacritic.score : p.metacritic,
			steamAppid,
			rawgId: prevRawgId, // enrich-by-steam never touches an existing rawg_id
			poster: orStrNull(data.header_image, p.poster),
			url: `${STEAM_STORE_BASE}/app/${steamAppid}`,
			description: orStr(data.short_description, p.description),
		};
	}

	// rawg
	const rawgId = data.id != null ? String(data.id) : prevRawgId;
	const prevUrl = p.url;
	return {
		title: orStr(data.name, p.title),
		playStatus,
		rating,
		ratingStars,
		developer: listOr(Array.isArray(data.developers) ? data.developers.map((d: any) => d.name) : [], p.developer),
		publisher: listOr(Array.isArray(data.publishers) ? data.publishers.map((x: any) => x.name) : [], p.publisher),
		platforms: listOr(Array.isArray(data.platforms) ? data.platforms.map((x: any) => x.platform?.name) : [], p.platforms),
		genre: listOr(Array.isArray(data.genres) ? data.genres.map((g: any) => g.name) : [], p.genre),
		releaseDate: orStr(typeof data.released === 'string' ? data.released.slice(0, 10) : '', p.releaseDate),
		metacritic: typeof data.metacritic === 'number' ? data.metacritic : p.metacritic,
		steamAppid: prevSteamAppid, // enrich-by-rawg never touches an existing steam_appid
		rawgId,
		poster: orStrNull(data.background_image, p.poster),
		// RAWG's documented detail payload carries no site url/slug we can trust; keep whatever
		// the note already had (usually the Steam store page from the vault skeleton), else fall
		// back to an id-based RAWG link rather than inventing anything.
		url: prevUrl || (rawgId ? `https://rawg.io/games/${rawgId}` : ''),
		description: orStr(data.description_raw, p.description),
	};
}

/**
 * Pure mapper: prev frontmatter only (no API payload) -> canonical GameRecord, for id-less
 * notes that can never be resolved (or haven't been resolved yet) but still need a canonical
 * `game_item` shape so they aren't permanently invisible to type-filtered Bases queries.
 * User-managed fields go through the same derive helpers as buildGame; everything API-derived
 * (developer, publisher, platforms, genre, release date, metacritic, poster, description) is
 * empty/null. `url` carries forward whatever the note already had (e.g. a Steam store link from
 * the vault skeleton) untouched -- no synthetic link is built without a resolved id. `title`
 * falls back to the filename (minus `.md`) when the note has no title field at all.
 */
export function buildGameLocal(prev: Record<string, string>, filename: string, prevRich?: RichFrontmatter, body = ''): GameRecord {
	const p = prevGameMeta(richOf(prev, prevRich), body);
	const title = orStr(p.title, filename.replace(/\.md$/, ''));
	const { rating, ratingStars } = deriveRating(prev);
	const playStatus = derivePlayStatus(prev);
	const rawgId = stripQuotes(prev['rawg_id']);

	return {
		title,
		playStatus,
		rating,
		ratingStars,
		developer: p.developer,
		publisher: p.publisher,
		platforms: p.platforms,
		genre: p.genre,
		releaseDate: p.releaseDate,
		metacritic: p.metacritic,
		steamAppid: p.steamAppid,
		rawgId,
		poster: p.poster,
		url: p.url,
		description: p.description,
	};
}

export function renderGame(r: GameRecord, myNotes: string, customSections: CustomSection[] = []): string {
	const fm = [
		'---',
		'type: game_item',
		`title: ${yamlScalar(r.title)}`,
		`play_status: ${r.playStatus}`,
		`rating: ${r.rating}`,
		`rating_stars: ${r.ratingStars}`,
		`developer: ${yamlList(r.developer)}`,
		`publisher: ${yamlList(r.publisher)}`,
		`platforms: ${yamlList(r.platforms)}`,
		`genre: ${yamlList(r.genre)}`,
		`release_date: ${r.releaseDate ? r.releaseDate : 'null'}`,
		`metacritic: ${r.metacritic ?? 'null'}`,
		`steam_appid: ${r.steamAppid}`,
		`rawg_id: ${r.rawgId}`,
		`poster: ${quotedOrNull(r.poster)}`,
		`url: ${quotedOrNull(r.url)}`,
		'tags: [games, game]',
		'---',
	];

	const b: string[] = ['', `# ${r.title}`, ''];
	if (r.poster) b.push(`![poster|200](${r.poster})`, '');
	const meta = ['**Game**', ...[r.releaseDate, r.metacritic !== null ? `Metacritic ${r.metacritic}` : ''].filter(x => x)];
	b.push(meta.join(' · '), '');
	b.push(`**Play Status:** ${r.playStatus}`);
	if (r.rating !== '0' && r.rating !== '' && r.ratingStars) b.push(`**Rating:** ${r.ratingStars} (${r.rating}/5)`);
	b.push('');
	if (r.description) b.push('## Synopsis', r.description, '');
	const facts: string[] = [];
	if (r.developer.length) facts.push(`**Developer:** ${r.developer.join(', ')}`);
	if (r.publisher.length) facts.push(`**Publisher:** ${r.publisher.join(', ')}`);
	if (r.platforms.length) facts.push(`**Platforms:** ${r.platforms.join(', ')}`);
	if (facts.length) b.push(...facts, '');
	const links: string[] = [];
	if (r.steamAppid) links.push(`- [Steam](${STEAM_STORE_BASE}/app/${r.steamAppid}/)`);
	if (r.rawgId && r.url) links.push(`- [RAWG](${r.url})`);
	if (links.length) b.push('## Links', ...links, '');
	for (const s of customSections) b.push(`## ${s.heading}`, s.content, '');
	b.push('## My Notes', '', myNotes);
	if (myNotes) b.push('');
	return fm.join('\n') + '\n' + b.join('\n');
}

function pickUniqueExact<T>(items: T[], query: string, titleOf: (t: T) => string): T | null {
	if (!items || items.length === 0) return null;
	const q = query.toLowerCase();
	const exacts = items.filter(it => titleOf(it).toLowerCase() === q);
	if (exacts.length === 1) return exacts[0];
	if (exacts.length === 0 && items.length === 1) return items[0];
	return null;
}

/** Top-candidate identifying info for ambiguous-resolve logging. */
function candidateSummary(label: string, id: unknown, name: string, year?: string): string {
	return `${label}=${id ?? ''} «${name}»${year ? ` (${year})` : ''}`;
}

/** Human-readable picker label for a Steam storesearch item -- Steam's search payload carries no
 * year/date, so name is all there is to show (matches what candidateSummary already logs for it). */
function steamCandidateLabel(it: any): string {
	return String(it?.name ?? '');
}

/** Picker second line for a Steam storesearch item -- id is the only reliably-present differentiator
 * beyond name (the storesearch payload carries no release date, same limitation steamCandidateLabel notes). */
function steamCandidateDetail(it: any): string {
	return `Steam appid ${it?.id ?? ''}`;
}

async function fetchSteamSearch(query: string, deps: SpecDeps): Promise<any[]> {
	const qs = new URLSearchParams({ term: query, cc: 'us', l: 'en' });
	const res = await deps.http(`${STEAM_STORE_BASE}/api/storesearch/?${qs.toString()}`, {});
	return Array.isArray(res?.items) ? res.items : [];
}

async function fetchRawgSearch(query: string, key: string, deps: SpecDeps): Promise<any[]> {
	const qs = new URLSearchParams({ key, search: query, page_size: '10' });
	const res = await deps.http(`${RAWG_BASE}/games?${qs.toString()}`, {});
	return Array.isArray(res?.results) ? res.results : [];
}

export const gameSpec: MediaTypeSpec = {
	typeName: 'game',
	itemType: 'game_item',
	folderSettingKey: 'libraryGameFolder',
	enabledSettingKey: 'libraryGameEnabled',
	throttleMs: 250,

	hasId(fm: Record<string, string>): boolean {
		return !!stripQuotes(fm['steam_appid']) || !!stripQuotes(fm['rawg_id']);
	},

	isActive(fm: Record<string, string>): boolean {
		// active until the first real enrich has actually run: both ids empty (never
		// resolved) OR missing play_status (post-resolve skeleton -- canonical render
		// always writes play_status, so its absence means sync() hasn't produced canonical
		// output yet). Static once an id + play_status are present; no chapter/issue-style
		// automation exists for games -- a full sync bypasses this check regardless.
		return (!stripQuotes(fm['steam_appid']) && !stripQuotes(fm['rawg_id'])) || !stripQuotes(fm['play_status']);
	},

	// Steam-primary: RAWG is still tried as a fallback on a Steam ambiguous/miss (unchanged). Only
	// when NEITHER source lands a unique match do Steam's ambiguous results (if any) come back as
	// candidates for the user to pick from, instead of a bare null -- RAWG-only ambiguity (Steam
	// had 0/1 results) still returns null unchanged.
	async resolve(ctx: LibraryNoteCtx, deps: SpecDeps): Promise<ResolveOutcome | null> {
		// fastest, no-network path: 28/31 real game notes already carry a Steam store url
		const url = stripQuotes(ctx.frontmatter['url']);
		const urlMatch = /store\.steampowered\.com\/app\/(\d+)/.exec(url);
		if (urlMatch) return { patches: { steam_appid: urlMatch[1] } };

		const query = stripQuotes(ctx.frontmatter['title']) || ctx.filename.replace(/\.md$/, '');
		if (!query) return null;

		let steamCandidates: ResolveCandidate[] = [];
		try {
			const items = await fetchSteamSearch(query, deps);
			const pick = pickUniqueExact(items, query, (it: any) => String(it.name ?? ''));
			if (pick) return { patches: { steam_appid: String(pick.id) } };
			if (items.length > 0) {
				deps.log(
					`ambiguous "${query}": candidates: ${items
						.slice(0, 3)
						.map((it: any) => candidateSummary('appid', it.id, it.name ?? ''))
						.join('; ')}`,
				);
				steamCandidates = items
					.slice(0, 6)
					.filter((it: any) => it.id != null)
					.map((it: any) => ({ label: steamCandidateLabel(it), detail: steamCandidateDetail(it), patches: { steam_appid: String(it.id) } }));
			}
		} catch (e) {
			deps.log(`game steam storesearch failed for "${query}": ${String(e)}`);
		}

		const key = deps.getKey('rawg');
		if (!key) {
			deps.log(`game resolve: no RAWG key configured, skipping RAWG fallback for "${query}"`);
			return steamCandidates.length ? { candidates: steamCandidates } : null;
		}
		try {
			const results = await fetchRawgSearch(query, key, deps);
			const pick = pickUniqueExact(results, query, (it: any) => String(it.name ?? ''));
			if (pick) return { patches: { rawg_id: String(pick.id) } };
			if (results.length > 0) {
				const year = (it: any) => (typeof it.released === 'string' ? it.released.slice(0, 4) : '');
				deps.log(
					`ambiguous "${query}": candidates: ${results
						.slice(0, 3)
						.map((it: any) => candidateSummary('rawg_id', it.id, it.name ?? '', year(it)))
						.join('; ')}`,
				);
			}
		} catch (e) {
			deps.log(`game rawg search failed for "${query}": ${String(e)}`);
		}
		return steamCandidates.length ? { candidates: steamCandidates } : null;
	},

	async sync(ctx: LibraryNoteCtx, deps: SpecDeps): Promise<{ content: string; flipped: boolean } | null> {
		const fm = ctx.frontmatter;
		const steamAppid = stripQuotes(fm['steam_appid']);
		const rawgId = stripQuotes(fm['rawg_id']);
		if (!steamAppid && !rawgId) return null; // needs resolve() first

		if (steamAppid) {
			let json: any;
			try {
				json = await deps.http(`${STEAM_STORE_BASE}/api/appdetails?appids=${steamAppid}&cc=us&l=en`, {});
			} catch (e) {
				deps.log(`game steam appdetails fetch failed (appid ${steamAppid}): ${String(e)}`);
				return null;
			}
			const entry = json?.[steamAppid];
			if (entry?.success && entry.data) {
				const record = buildGame('steam', entry.data, fm, ctx.rich, ctx.body);
				const content = renderGame(record, extractMyNotes(ctx.body), extractCustomSections(ctx.body));
				return { content, flipped: false };
			}
			// Steam de-listed/invalid appid: identity-guard -- never silently swap to a
			// different game; only fall through to RAWG when we have an id + key, else stop.
			deps.log(`game steam appdetails returned success:false for appid ${steamAppid}`);
			if (!rawgId) return null;
		}

		if (rawgId) {
			const key = deps.getKey('rawg');
			if (!key) {
				deps.log(`game rawg enrich skipped (no key configured) for rawg_id ${rawgId}`);
				return null;
			}
			let data: any;
			try {
				data = await deps.http(`${RAWG_BASE}/games/${rawgId}?key=${key}`, {});
			} catch (e) {
				deps.log(`game rawg detail fetch failed (rawg_id ${rawgId}): ${String(e)}`);
				return null;
			}
			if (!data || !data.name || (data.id != null && String(data.id) !== rawgId)) {
				deps.log(`game rawg detail returned no usable data for rawg_id ${rawgId}`);
				return null;
			}
			const record = buildGame('rawg', data, fm, ctx.rich, ctx.body);
			const content = renderGame(record, extractMyNotes(ctx.body), extractCustomSections(ctx.body));
			return { content, flipped: false };
		}

		return null; // steam_appid set, success:false, no rawg fallback available
	},

	convertLocal(ctx: LibraryNoteCtx): string {
		const record = buildGameLocal(ctx.frontmatter, ctx.filename, ctx.rich, ctx.body);
		return renderGame(record, extractMyNotes(ctx.body), extractCustomSections(ctx.body));
	},
};
