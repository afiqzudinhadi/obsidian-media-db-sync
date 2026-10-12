import { describe, expect, test } from 'bun:test';
import { parseFrontmatterRich, parseRichValue, extractSection, parseNote } from 'packages/obsidian/src/watchlist/parse';

const fm = (lines: string): string => `---\n${lines}\n---\n\nbody\n`;

describe('parseFrontmatterRich: scalars', () => {
	test('plain, double-quoted (with \\" escape), single-quoted, empty', () => {
		const r = parseFrontmatterRich(fm(['a: plain value', 'b: "quoted: \\"x\\""', "c: 'it''s'", 'd:', 'e: ""', 'f: null'].join('\n')));
		expect(r).toEqual({ a: 'plain value', b: 'quoted: "x"', c: "it's", d: '', e: '', f: 'null' });
	});

	test('url with # and : survives untouched', () => {
		expect(parseFrontmatterRich(fm('url: https://x.com/a#b:c'))['url']).toBe('https://x.com/a#b:c');
	});

	test('no frontmatter -> {}', () => {
		expect(parseFrontmatterRich('# just body')).toEqual({});
	});
});

describe('parseFrontmatterRich: lists', () => {
	test('block list (indented `- item`), quotes stripped, colon-bearing items kept', () => {
		const r = parseFrontmatterRich(fm(['genres:', '  - Negotiation', '  - "Persuasion, Psychology"', '  - nyt:paperback_advice=2011-11-12', 'pages: 288'].join('\n')));
		expect(r['genres']).toEqual(['Negotiation', 'Persuasion, Psychology', 'nyt:paperback_advice=2011-11-12']);
		expect(r['pages']).toBe('288');
	});

	test('block list at same indent as key', () => {
		const r = parseFrontmatterRich(fm(['authors:', '- A', '- B', 'x: 1'].join('\n')));
		expect(r['authors']).toEqual(['A', 'B']);
		expect(r['x']).toBe('1');
	});

	test('inline list, quote-aware split', () => {
		const r = parseFrontmatterRich(fm('genre: [Action, "Drama, Romance", "Sci \\"Fi\\""]'));
		expect(r['genre']).toEqual(['Action', 'Drama, Romance', 'Sci "Fi"']);
	});

	test('empty inline list -> []', () => {
		expect(parseFrontmatterRich(fm('genre: []'))['genre']).toEqual([]);
	});
});

describe('parseFrontmatterRich: block scalars', () => {
	test('literal |- joins indented lines with newlines', () => {
		const r = parseFrontmatterRich(fm(['plot: |-', '  Line one: with colon', '  - not a list', '', '  Para two', 'pages: 1'].join('\n')));
		expect(r['plot']).toBe('Line one: with colon\n- not a list\n\nPara two');
		expect(r['pages']).toBe('1');
	});

	test('folded > folds lines to spaces', () => {
		const r = parseFrontmatterRich(fm(['plot: >-', '  folded one', '  folded two', 'x: y'].join('\n')));
		expect(r['plot']).toBe('folded one folded two');
	});

	test('literal | (clip) and folded > (clip)', () => {
		expect(parseFrontmatterRich(fm(['a: |', '  l1', '  l2'].join('\n')))['a']).toBe('l1\nl2');
		expect(parseFrontmatterRich(fm(['a: >', '  l1', '  l2'].join('\n')))['a']).toBe('l1 l2');
	});
});

describe('parseRichValue (flat value -> rich)', () => {
	test('inline list / quoted scalar / plain', () => {
		expect(parseRichValue('[a, "b, c"]')).toEqual(['a', 'b, c']);
		expect(parseRichValue('"x"')).toBe('x');
		expect(parseRichValue('plain')).toBe('plain');
		expect(parseRichValue(undefined)).toBe('');
	});
});

describe('parseNote unchanged (back-compat)', () => {
	test('block list key still flat empty string', () => {
		expect(parseNote(fm(['genres:', '  - A'].join('\n'))).frontmatter['genres']).toBe('');
	});
});

describe('extractSection', () => {
	test('returns trimmed content between heading and next ## heading', () => {
		const body = '\n# T\n\n## Synopsis\nLine 1\n\nLine 2\n\n## Links\n- x\n\n## My Notes\n\n';
		expect(extractSection(body, 'Synopsis')).toBe('Line 1\n\nLine 2');
		expect(extractSection(body, 'Links')).toBe('- x');
	});

	test('missing heading -> empty', () => {
		expect(extractSection('## My Notes\n\nx', 'Synopsis')).toBe('');
	});

	test('runs to end when last section', () => {
		expect(extractSection('## Synopsis\nend text\n', 'Synopsis')).toBe('end text');
	});
});
