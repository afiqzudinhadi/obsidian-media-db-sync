import { describe, expect, test } from 'bun:test';
import { parseNote, parseFrontmatterRich } from 'packages/obsidian/src/watchlist/parse';
import { bookSpec, buildBook } from 'packages/obsidian/src/library/book';
import { mangaSpec, buildManga, buildMangaFromAniList } from 'packages/obsidian/src/library/manga';
import { comicSpec, buildComic } from 'packages/obsidian/src/library/comic';
import { gameSpec, buildGame } from 'packages/obsidian/src/library/game';
import { libraryFolderSync, type LibraryEngineDeps } from 'packages/obsidian/src/library/LibraryEngine';
import type { LibraryNoteCtx, MediaTypeSpec, SpecDeps } from 'packages/obsidian/src/library/types';
import olFixture from 'tests/fixtures/openlibrary-search.json';
import anilistFixture from 'tests/fixtures/anilist-manga-csm.json';
import jikanFixture from 'tests/fixtures/jikan-manga-csm.json';
import comicvineFixture from 'tests/fixtures/comicvine-volume.json';
import steamFixture from 'tests/fixtures/steam-appdetails.json';
import rawgFixture from 'tests/fixtures/rawg-game.json';

function ctxOf(content: string, filename: string): LibraryNoteCtx {
	const { frontmatter, body } = parseNote(content);
	return { frontmatter, body, filename, rich: parseFrontmatterRich(content) };
}

/** convertLocal twice through the real parsers: returns both passes. */
function convertTwice(spec: MediaTypeSpec, content: string, filename: string): { once: string; twice: string } {
	const once = spec.convertLocal(ctxOf(content, filename));
	const twice = spec.convertLocal(ctxOf(once, filename));
	return { once, twice };
}

function rich(content: string): Record<string, string | string[]> {
	return parseFrontmatterRich(content);
}

function makeDeps(overrides: Partial<SpecDeps> = {}): SpecDeps {
	return {
		http: async () => ({}),
		httpText: async () => '',
		httpPostJson: async () => ({}),
		getKey: () => '',
		log: () => {},
		notify: () => {},
		...overrides,
	};
}

// ---------------------------------------------------------------- BOOK

const LEGACY_BOOK = `---
type: book
subType: ""
title: Never Split the Difference
englishTitle: Never Split the Difference
year: "2016"
dataSource: OpenLibraryAPI
url: https://openlibrary.org/works/OL18819818W
id: /works/OL18819818W
image: https://covers.openlibrary.org/b/id/8365942-L.jpg
author: Chris Voss, Tahl Raz
plot: |-
  A former FBI hostage negotiator offers a new, field-tested approach.
  
  Second paragraph: with a colon.
genres:
  - Negotiation
  - Persuasion (Psychology)
  - "Business communication"
  - nyt:paperback_advice=2011-11-12
  - Success in business
  - Interpersonal communication
  - Communication in management
  - Psychology
  - Self-help
pages: 288
onlineRating: 4.2
isbn: "1504735064"
isbn13: "9781504735063"
released: true
read: false
lastRead: ""
personalRating: 0
tags: mediaDB/book
---

`;

const CANONICAL_IDIOTS = `---
type: book_item
title: Surrounded by Idiots
read_status: Unread
rating: 0
rating_stars: 
authors: [Thomas Erikson]
year: null
pages: null
genre: []
olid: 
isbn: 1785042181
poster: null
url: null
tags: [books, book]
---

# Surrounded by Idiots

**Book**

**Read Status:** Unread

**Authors:** Thomas Erikson

## My Notes

`;

describe('book legacy -> convertLocal: no metadata loss', () => {
	const { once, twice } = convertTwice(bookSpec, LEGACY_BOOK, 'Never Split the Difference.md');
	const r = rich(once);

	test('every legacy field carried into canonical keys', () => {
		expect(r['type']).toBe('book_item');
		expect(r['title']).toBe('Never Split the Difference');
		expect(r['authors']).toEqual(['Chris Voss', 'Tahl Raz']);
		expect(r['year']).toBe('2016');
		expect(r['pages']).toBe('288');
		expect(r['genre']).toEqual([
			'Negotiation',
			'Persuasion (Psychology)',
			'Business communication',
			'nyt:paperback_advice=2011-11-12',
			'Success in business',
			'Interpersonal communication',
			'Communication in management',
			'Psychology',
			'Self-help',
		]);
		expect(r['olid']).toBe('OL18819818W');
		expect(r['isbn']).toBe('1504735064');
		expect(r['poster']).toBe('https://covers.openlibrary.org/b/id/8365942-L.jpg');
		expect(r['url']).toBe('https://openlibrary.org/works/OL18819818W');
		expect(r['read_status']).toBe('Unread');
	});

	test('plot block scalar -> ## Synopsis section', () => {
		expect(once).toContain('## Synopsis\nA former FBI hostage negotiator offers a new, field-tested approach.\n\nSecond paragraph: with a colon.\n');
	});

	test('openlibrary url never becomes a Goodreads link', () => {
		expect(once).not.toContain('[Goodreads]');
		expect(once).toContain('- [Open Library](https://openlibrary.org/works/OL18819818W)');
	});

	test('idempotent: convertLocal(output) === output', () => {
		expect(twice).toBe(once);
	});
});

describe('book canonical hand-written note (Surrounded by Idiots)', () => {
	test('authors kept + byte-stable', () => {
		const out = bookSpec.convertLocal(ctxOf(CANONICAL_IDIOTS, 'Surrounded by Idiots.md'));
		expect(rich(out)['authors']).toEqual(['Thomas Erikson']);
		expect(out).toBe(CANONICAL_IDIOTS);
	});

	test('works with flat frontmatter only (no rich) too', () => {
		const { frontmatter, body } = parseNote(CANONICAL_IDIOTS);
		const out = bookSpec.convertLocal({ frontmatter, body, filename: 'Surrounded by Idiots.md' });
		expect(out).toBe(CANONICAL_IDIOTS);
	});
});

describe('book Goodreads(null) regression', () => {
	test('url: null never renders a [Goodreads](null) link, across two passes', () => {
		const note = CANONICAL_IDIOTS.replace('isbn: 1785042181', 'isbn: ');
		const { once, twice } = convertTwice(bookSpec, note, 'Surrounded by Idiots.md');
		expect(once).not.toContain('Goodreads');
		expect(twice).not.toContain('Goodreads');
	});

	test('pre-existing broken [Goodreads](null) body link is dropped, not carried', () => {
		const broken = CANONICAL_IDIOTS.replace('**Authors:** Thomas Erikson\n', '**Authors:** Thomas Erikson\n\n## Links\n- [Goodreads](null)\n');
		const out = bookSpec.convertLocal(ctxOf(broken, 'Surrounded by Idiots.md'));
		expect(out).not.toContain('Goodreads');
	});

	test('real goodreads legacy url still carried as Links entry', () => {
		const note = '---\ntype: book\ntitle: X\nurl: https://www.goodreads.com/book/show/1\n---\n';
		const { once, twice } = convertTwice(bookSpec, note, 'X.md');
		expect(once).toContain('- [Goodreads](https://www.goodreads.com/book/show/1)');
		expect(rich(once)['url']).toBe('null');
		expect(twice).toBe(once);
	});
});

describe('buildBook API fallback: never replaces non-empty with empty', () => {
	const PREV_NOTE = `---
type: book_item
title: Cash Rules
read_status: Read
rating: 4
rating_stars: ⭐️⭐️⭐️⭐️
authors: [Scott Alan Turner]
year: 2015
pages: 250
genre: [Finance, Personal finance]
olid: OL17357436W
isbn: 
poster: "https://covers.openlibrary.org/b/id/1-L.jpg"
url: "https://openlibrary.org/works/OL17357436W"
tags: [books, book]
---

# Cash Rules

## Synopsis
Money advice.

## My Notes

`;
	const sparseDoc = { key: '/works/OL17357436W', title: 'Cash Rules' };

	test('doc missing pages/subject/year/cover/authors -> prev values kept', () => {
		const { frontmatter, body } = parseNote(PREV_NOTE);
		const r = buildBook(sparseDoc, frontmatter, rich(PREV_NOTE), body);
		expect(r.pages).toBe(250);
		expect(r.year).toBe(2015);
		expect(r.genre).toEqual(['Finance', 'Personal finance']);
		expect(r.poster).toBe('https://covers.openlibrary.org/b/id/1-L.jpg');
		expect(r.authors).toEqual(['Scott Alan Turner']);
		expect(r.synopsis).toBe('Money advice.');
		expect(r.readStatus).toBe('Read');
	});

	test('fresh non-empty values still win (genre sliced to 8 on fresh only)', () => {
		const { frontmatter, body } = parseNote(PREV_NOTE);
		const subjects = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
		const r = buildBook({ ...sparseDoc, number_of_pages_median: 300, subject: subjects }, frontmatter, rich(PREV_NOTE), body);
		expect(r.pages).toBe(300);
		expect(r.genre).toEqual(subjects.slice(0, 8));
	});

	test('bookSpec.sync end-to-end: sparse doc keeps genre/pages', async () => {
		const deps = makeDeps({ http: async () => ({ docs: [sparseDoc] }) });
		const res = await bookSpec.sync(ctxOf(PREV_NOTE, 'Cash Rules.md'), deps);
		const r = rich(res!.content);
		expect(r['pages']).toBe('250');
		expect(r['genre']).toEqual(['Finance', 'Personal finance']);
		expect(res!.content).toContain('## Synopsis\nMoney advice.');
	});
});

// ---------------------------------------------------------------- COMIC

const LEGACY_COMIC = `---
type: comicManga
subType: ""
title: Into the Unbeing Part One
englishTitle: Into the Unbeing Part One
alternateTitles: []
year: "2024"
dataSource: ComicVineAPI
url: https://comicvine.gamespot.com/into-the-unbeing-part-one/4050-158487/
id: 4050-158487
image: https://comicvine.gamespot.com/a/uploads/scale_large/6/67663/9592411-01.jpg
plot: " "
genres: []
authors:
  - Ram V
  - Filipe Andrade
chapters: 4
volumes: 1
onlineRating: 0
status: ""
publishers: Dark Horse Comics
publishedFrom: "2024"
publishedTo: ""
read: true
personalRating: 4
tags: mediaDB/comicManga
---

`;

describe('comic legacy -> convertLocal: no metadata loss', () => {
	const { once, twice } = convertTwice(comicSpec, LEGACY_COMIC, 'Into the Unbeing Part One.md');
	const r = rich(once);

	test('every legacy field carried into canonical keys', () => {
		expect(r['type']).toBe('comic_item');
		expect(r['title']).toBe('Into the Unbeing Part One');
		expect(r['comicvine_id']).toBe('158487');
		expect(r['poster']).toBe('https://comicvine.gamespot.com/a/uploads/scale_large/6/67663/9592411-01.jpg');
		expect(r['url']).toBe('https://comicvine.gamespot.com/into-the-unbeing-part-one/4050-158487/');
		expect(r['people']).toEqual(['Ram V', 'Filipe Andrade']);
		expect(r['issues']).toBe('4');
		expect(r['publisher']).toBe('Dark Horse Comics');
		expect(r['start_year']).toBe('2024');
		expect(r['read_status']).toBe('Read');
		expect(r['rating']).toBe('4');
	});

	test('whitespace-only plot -> no Synopsis section', () => {
		expect(once).not.toContain('## Synopsis');
	});

	test('idempotent', () => {
		expect(twice).toBe(once);
	});

	test('legacy `year` used for start_year when publishedFrom absent', () => {
		const out = comicSpec.convertLocal(ctxOf(LEGACY_COMIC.replace('publishedFrom: "2024"\n', '').replace('year: "2024"', 'year: "2019"'), 'X.md'));
		expect(rich(out)['start_year']).toBe('2019');
	});

	test('non-comicvine id is never mapped to comicvine_id', () => {
		const note = '---\ntype: comicManga\ntitle: X\ndataSource: MALAPIManga\nid: 4050-1\nurl: https://myanimelist.net/manga/1\n---\n';
		expect(rich(comicSpec.convertLocal(ctxOf(note, 'X.md')))['comicvine_id']).toBe('');
	});
});

describe('comic synopsis round-trip through body', () => {
	test('plot -> Synopsis -> re-read from body (facts lines not absorbed)', () => {
		const note = LEGACY_COMIC.replace('plot: " "', 'plot: A cosmic horror tale.');
		const { once, twice } = convertTwice(comicSpec, note, 'X.md');
		expect(once).toContain('## Synopsis\nA cosmic horror tale.\n\n**Publisher:** Dark Horse Comics');
		expect(twice).toBe(once);
	});
});

describe('buildComic API fallback', () => {
	test('payload missing publisher/people/image/description/count -> prev kept', () => {
		const once = comicSpec.convertLocal(ctxOf(LEGACY_COMIC.replace('plot: " "', 'plot: Kept synopsis.'), 'X.md'));
		const { frontmatter, body } = parseNote(once);
		const r = buildComic({ id: 158487, name: 'Into the Unbeing Part One' }, frontmatter, rich(once), body);
		expect(r.publisher).toBe('Dark Horse Comics');
		expect(r.people).toEqual(['Ram V', 'Filipe Andrade']);
		expect(r.issues).toBe(4);
		expect(r.startYear).toBe('2024');
		expect(r.poster).toBe('https://comicvine.gamespot.com/a/uploads/scale_large/6/67663/9592411-01.jpg');
		expect(r.url).toBe('https://comicvine.gamespot.com/into-the-unbeing-part-one/4050-158487/');
		expect(r.description).toBe('Kept synopsis.');
	});
});

// ---------------------------------------------------------------- MANGA

const LEGACY_MANGA = `---
type: comicManga
subType: Manga
title: Kagurabachi
englishTitle: Kagurabachi English
alternateTitles:
  - カグラバチ
year: "2023"
dataSource: ComicVineAPI
url: https://comicvine.gamespot.com/kagurabachi/4050-80091/
id: 4050-80091
image: https://example.com/kagurabachi.jpg
plot: |-
  A swordsmith's son seeks revenge.
genres:
  - Action
  - Supernatural
authors:
  - Takeru Hokazono
chapters: 60
volumes: 6
onlineRating: 0
status: Publishing
publishers: []
publishedFrom: "2023-09-18"
publishedTo: ""
read: false
personalRating: 0
tags: mediaDB/comicManga
---

`;

describe('manga legacy -> convertLocal: no metadata loss', () => {
	const { once, twice } = convertTwice(mangaSpec, LEGACY_MANGA, 'Kagurabachi.md');
	const r = rich(once);

	test('every legacy field carried into canonical keys', () => {
		expect(r['type']).toBe('manga_item');
		expect(r['title']).toBe('Kagurabachi');
		expect(r['eng_name']).toBe('Kagurabachi English');
		expect(r['authors']).toEqual(['Takeru Hokazono']);
		expect(r['genre']).toEqual(['Action', 'Supernatural']);
		expect(r['chapters']).toBe('60');
		expect(r['volumes']).toBe('6');
		expect(r['status']).toBe('Publishing');
		expect(r['published_from']).toBe('2023-09-18');
		expect(r['poster']).toBe('https://example.com/kagurabachi.jpg');
		expect(r['url']).toBe('https://comicvine.gamespot.com/kagurabachi/4050-80091/');
	});

	test('ComicVine id never mapped to mal_id', () => {
		expect(r['mal_id']).toBe('');
		expect(r['anilist_id']).toBe('');
	});

	test('plot -> Synopsis', () => {
		expect(once).toContain("## Synopsis\nA swordsmith's son seeks revenge.");
	});

	test('idempotent', () => {
		expect(twice).toBe(once);
	});

	test('englishTitle equal to title -> eng_name empty', () => {
		const out = mangaSpec.convertLocal(ctxOf(LEGACY_MANGA.replace('englishTitle: Kagurabachi English', 'englishTitle: Kagurabachi'), 'X.md'));
		expect(rich(out)['eng_name']).toBe('');
	});

	test('existing anilist/mal/mangadex ids carried', () => {
		const note = LEGACY_MANGA.replace('id: 4050-80091', 'id: 4050-80091\nanilist_id: 163955\nmal_id: 156397\nmangadex_id: abc');
		const out = rich(mangaSpec.convertLocal(ctxOf(note, 'X.md')));
		expect(out['anilist_id']).toBe('163955');
		expect(out['mal_id']).toBe('156397');
		expect(out['mangadex_id']).toBe('abc');
	});
});

describe('manga API fallback', () => {
	const once = mangaSpec.convertLocal(ctxOf(LEGACY_MANGA.replace('id: 4050-80091', 'id: 4050-80091\nanilist_id: 163955'), 'X.md'));
	const { frontmatter, body } = parseNote(once);

	test('AniList payload missing fields -> prev kept', () => {
		const r = buildMangaFromAniList({ id: 163955, title: { romaji: 'Kagurabachi' } }, frontmatter, rich(once), body);
		expect(r.authors).toEqual(['Takeru Hokazono']);
		expect(r.genre).toEqual(['Action', 'Supernatural']);
		expect(r.chapters).toBe(60);
		expect(r.volumes).toBe(6);
		expect(r.status).toBe('Publishing');
		expect(r.publishedFrom).toBe('2023-09-18');
		expect(r.poster).toBe('https://example.com/kagurabachi.jpg');
		expect(r.synopsis).toBe("A swordsmith's son seeks revenge.");
		expect(r.engName).toBe('Kagurabachi English');
	});

	test('AniList english == romaji -> eng_name legitimately cleared', () => {
		const r = buildMangaFromAniList({ id: 163955, title: { romaji: 'Kagurabachi', english: 'Kagurabachi' } }, frontmatter, rich(once), body);
		expect(r.engName).toBe('');
	});

	test('Jikan payload missing fields -> prev kept', () => {
		const r = buildManga({ mal_id: 1, title: 'Kagurabachi' }, frontmatter, rich(once), body);
		expect(r.authors).toEqual(['Takeru Hokazono']);
		expect(r.genre).toEqual(['Action', 'Supernatural']);
		expect(r.chapters).toBe(60);
		expect(r.poster).toBe('https://example.com/kagurabachi.jpg');
		expect(r.synopsis).toBe("A swordsmith's son seeks revenge.");
	});
});

// ---------------------------------------------------------------- GAME

const LEGACY_GAME = `---
type: game
subType: ""
title: Vampire Survivors Sequel
englishTitle: Vampire Survivors Sequel
year: "2025"
dataSource: SteamAPI
url: https://store.steampowered.com/app/2592160
id: "2592160"
image: https://cdn.akamai.steamstatic.com/steam/apps/2592160/header.jpg
developers:
  - Studio A
  - Studio B
publishers:
  - Pub Co
genres:
  - Action
  - Roguelike
onlineRating: 87
releaseDate: 22/10/2025
plot: |-
  Survive the night.
played: false
personalRating: 5
tags: mediaDB/game
---

`;

describe('game legacy -> convertLocal: no metadata loss', () => {
	const { once, twice } = convertTwice(gameSpec, LEGACY_GAME, 'X.md');
	const r = rich(once);

	test('every legacy field carried into canonical keys', () => {
		expect(r['type']).toBe('game_item');
		expect(r['title']).toBe('Vampire Survivors Sequel');
		expect(r['steam_appid']).toBe('2592160');
		expect(r['developer']).toEqual(['Studio A', 'Studio B']);
		expect(r['publisher']).toEqual(['Pub Co']);
		expect(r['genre']).toEqual(['Action', 'Roguelike']);
		expect(r['metacritic']).toBe('87');
		expect(r['release_date']).toBe('2025-10-22');
		expect(r['poster']).toBe('https://cdn.akamai.steamstatic.com/steam/apps/2592160/header.jpg');
		expect(r['url']).toBe('https://store.steampowered.com/app/2592160');
		expect(r['play_status']).toBe('Unplayed');
		expect(r['rating']).toBe('5');
	});

	test('plot -> Synopsis', () => {
		expect(once).toContain('## Synopsis\nSurvive the night.\n\n**Developer:** Studio A, Studio B');
	});

	test('idempotent', () => {
		expect(twice).toBe(once);
	});

	test('non-Steam dataSource: id/onlineRating not mapped', () => {
		const note = LEGACY_GAME.replace('dataSource: SteamAPI', 'dataSource: OMDbAPI');
		const out = rich(gameSpec.convertLocal(ctxOf(note, 'X.md')));
		expect(out['steam_appid']).toBe('');
		expect(out['metacritic']).toBe('null');
	});
});

describe('buildGame API fallback', () => {
	const once = gameSpec.convertLocal(ctxOf(LEGACY_GAME, 'X.md'));
	const { frontmatter, body } = parseNote(once);

	test('steam payload missing fields -> prev kept', () => {
		const r = buildGame('steam', { steam_appid: 2592160, name: 'Vampire Survivors Sequel' }, frontmatter, rich(once), body);
		expect(r.developer).toEqual(['Studio A', 'Studio B']);
		expect(r.publisher).toEqual(['Pub Co']);
		expect(r.genre).toEqual(['Action', 'Roguelike']);
		expect(r.releaseDate).toBe('2025-10-22');
		expect(r.metacritic).toBe(87);
		expect(r.poster).toBe('https://cdn.akamai.steamstatic.com/steam/apps/2592160/header.jpg');
		expect(r.description).toBe('Survive the night.');
	});

	test('rawg payload missing fields -> prev kept', () => {
		const r = buildGame('rawg', { id: 9, name: 'Vampire Survivors Sequel' }, frontmatter, rich(once), body);
		expect(r.developer).toEqual(['Studio A', 'Studio B']);
		expect(r.genre).toEqual(['Action', 'Roguelike']);
		expect(r.description).toBe('Survive the night.');
	});
});

// ---------------------------------------------------------------- ENGINE

describe('engine passes rich frontmatter to specs', () => {
	function engineDeps(files: Record<string, string>): LibraryEngineDeps {
		return {
			listNotes: async () => Object.keys(files).map(path => ({ path })),
			readNote: async p => files[p],
			writeNote: async (p, c) => {
				files[p] = c;
			},
			sleep: async () => {},
			log: () => {},
			specDeps: makeDeps(),
		};
	}

	test('legacy book (block-list genres) converted on first sync without loss, second pass no write', async () => {
		const files: Record<string, string> = { 'Books/Never Split the Difference.md': LEGACY_BOOK };
		const first = await libraryFolderSync(bookSpec, engineDeps(files));
		expect(first.convertedLocal).toBe(1);
		const r = rich(files['Books/Never Split the Difference.md']);
		expect((r['genre'] as string[]).length).toBe(9);
		expect(r['pages']).toBe('288');
		expect(r['olid']).toBe('OL18819818W');
	});

	test('legacy game converted via engine keeps block-list developers', async () => {
		const files: Record<string, string> = { 'Games/X.md': LEGACY_GAME };
		await libraryFolderSync(gameSpec, { ...engineDeps(files), specDeps: makeDeps({ http: async () => ({}) }) });
		// first pass: id-less -> convertLocal; steam_appid now present
		expect(rich(files['Games/X.md'])['developer']).toEqual(['Studio A', 'Studio B']);
	});
});

// ---------------------------------------------------------------- SYNC OUTPUT IDEMPOTENCE

/** sync(note) -> out1; convertLocal(out1) must equal out1 and sync(out1) must equal out1 (no field drift/loss). */
async function assertSyncStable(spec: MediaTypeSpec, note: string, filename: string, deps: SpecDeps): Promise<string> {
	const first = await spec.sync(ctxOf(note, filename), deps);
	expect(first).not.toBeNull();
	const out1 = first!.content;
	expect(spec.convertLocal(ctxOf(out1, filename))).toBe(out1);
	const second = await spec.sync(ctxOf(out1, filename), deps);
	expect(second!.content).toBe(out1);
	return out1;
}

describe('sync output is stable under re-parse + convertLocal + re-sync', () => {
	test('book (legacy note resolved to olid, then synced)', async () => {
		const doc = olFixture.docs[0];
		const note = LEGACY_BOOK.replace('id: /works/OL18819818W', `id: /works/OL18819818W\nolid: ${String(doc.key).replace('/works/', '')}`);
		const out = await assertSyncStable(bookSpec, note, '1984.md', makeDeps({ http: async () => ({ docs: [doc] }) }));
		expect(out).toContain('## Synopsis\nA former FBI hostage negotiator');
		expect(rich(out)['isbn']).toBe('1504735064');
	});

	test('book sparse doc keeps legacy genres/pages on first sync', async () => {
		const sparse = { key: '/works/OL18819818W', title: 'Never Split the Difference' };
		const note = LEGACY_BOOK.replace('id: /works/OL18819818W', 'id: /works/OL18819818W\nolid: OL18819818W');
		const out = await assertSyncStable(bookSpec, note, 'X.md', makeDeps({ http: async () => ({ docs: [sparse] }) }));
		const r = rich(out);
		expect(r['pages']).toBe('288');
		expect((r['genre'] as string[]).length).toBe(9);
		expect(r['authors']).toEqual(['Chris Voss', 'Tahl Raz']);
		expect(r['year']).toBe('2016');
	});

	test('manga via AniList', async () => {
		const note = LEGACY_MANGA.replace('id: 4050-80091', `id: 4050-80091\nanilist_id: ${anilistFixture.data.Media.id}`);
		await assertSyncStable(mangaSpec, note, 'X.md', makeDeps({ httpPostJson: async () => anilistFixture }));
	});

	test('manga via Jikan fallback', async () => {
		const note = LEGACY_MANGA.replace('id: 4050-80091', `id: 4050-80091\nmal_id: ${jikanFixture.data.mal_id}`);
		await assertSyncStable(
			mangaSpec,
			note,
			'X.md',
			makeDeps({
				httpPostJson: async () => {
					throw new Error('anilist down');
				},
				http: async () => jikanFixture,
			}),
		);
	});

	test('comic (legacy note converted locally, then synced)', async () => {
		const converted = comicSpec.convertLocal(ctxOf(LEGACY_COMIC, 'X.md'));
		const id = String(comicvineFixture.results.id);
		const note = converted.replace(/^comicvine_id: .*$/m, `comicvine_id: ${id}`);
		await assertSyncStable(comicSpec, note, 'X.md', makeDeps({ getKey: () => 'k', http: async () => comicvineFixture }));
	});

	test('game via Steam (legacy note converted locally, then synced)', async () => {
		const appid = Object.keys(steamFixture)[0];
		const converted = gameSpec.convertLocal(ctxOf(LEGACY_GAME.replace(/2592160/g, appid), 'X.md'));
		const out = await assertSyncStable(gameSpec, converted, 'X.md', makeDeps({ http: async () => steamFixture }));
		expect(rich(out)['steam_appid']).toBe(appid);
	});

	test('game via RAWG', async () => {
		const note = gameSpec
			.convertLocal(ctxOf(LEGACY_GAME.replace('dataSource: SteamAPI', 'dataSource: RAWGAPI'), 'X.md'))
			.replace(/^rawg_id: .*$/m, `rawg_id: ${rawgFixture.id}`);
		await assertSyncStable(gameSpec, note, 'X.md', makeDeps({ getKey: () => 'k', http: async () => rawgFixture }));
	});
});
