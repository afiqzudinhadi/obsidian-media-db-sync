import { describe, expect, test } from 'bun:test';
import { libraryFolderSync, libraryFolderResolve, type LibraryEngineDeps } from 'packages/obsidian/src/library/LibraryEngine';
import { TmdbRateLimitError } from 'packages/obsidian/src/watchlist/SyncEngine';
import { extractMyNotes } from 'packages/obsidian/src/watchlist/parse';
import type { LibraryNoteCtx, MediaTypeSpec, SpecDeps } from 'packages/obsidian/src/library/types';

const FAKE_ITEM_TYPE = 'fake_item';

function renderFake(fm: Record<string, string>, myNotes: string): string {
	return `---\ntype: ${FAKE_ITEM_TYPE}\nfake_id: ${fm['fake_id'] ?? ''}\nstatus: ${fm['status'] ?? ''}\n---\n\n# Fake\n\n## My Notes\n\n${myNotes}\n`;
}

interface FakeSpecOptions {
	hasId?(fm: Record<string, string>): boolean;
	isActive?(fm: Record<string, string>): boolean;
	sync?(ctx: LibraryNoteCtx, deps: SpecDeps): ReturnType<MediaTypeSpec['sync']>;
	resolve?(ctx: LibraryNoteCtx, deps: SpecDeps): ReturnType<MediaTypeSpec['resolve']>;
	convertLocal?(ctx: LibraryNoteCtx): string;
	throttleMs?: number;
}

function makeFakeSpec(opts: FakeSpecOptions = {}) {
	const syncCalls: LibraryNoteCtx[] = [];
	const resolveCalls: LibraryNoteCtx[] = [];
	const convertLocalCalls: LibraryNoteCtx[] = [];
	const spec: MediaTypeSpec = {
		typeName: 'manga',
		itemType: FAKE_ITEM_TYPE,
		folderSettingKey: 'fakeFolder',
		enabledSettingKey: 'fakeEnabled',
		throttleMs: opts.throttleMs ?? 111,
		hasId: opts.hasId ?? (fm => !!fm['fake_id']),
		isActive: opts.isActive ?? (fm => fm['status'] !== 'Done'),
		resolve: async (ctx, deps) => {
			resolveCalls.push(ctx);
			return opts.resolve ? await opts.resolve(ctx, deps) : null;
		},
		sync: async (ctx, deps) => {
			syncCalls.push(ctx);
			if (opts.sync) return await opts.sync(ctx, deps);
			return { content: renderFake(ctx.frontmatter, extractMyNotes(ctx.body)), flipped: false };
		},
		convertLocal: ctx => {
			convertLocalCalls.push(ctx);
			return opts.convertLocal ? opts.convertLocal(ctx) : renderFake(ctx.frontmatter, extractMyNotes(ctx.body));
		},
	};
	return { spec, syncCalls, resolveCalls, convertLocalCalls };
}

const ACTIVE_NOTE = `---
type: fake_item
fake_id: 42
status: Active
---

# Raw Input

## My Notes

keep me
`;

const DONE_NOTE = ACTIVE_NOTE.replace('status: Active', 'status: Done');
const NO_ID_NOTE = ACTIVE_NOTE.replace('fake_id: 42', 'fake_id: ');

function makeDeps(notes: { path: string; content: string }[], specDeps: Partial<SpecDeps> = {}): { deps: LibraryEngineDeps; writes: { path: string; content: string }[]; slept: number[]; contents: Map<string, string> } {
	const contents = new Map(notes.map(n => [n.path, n.content]));
	const writes: { path: string; content: string }[] = [];
	const slept: number[] = [];
	const deps: LibraryEngineDeps = {
		listNotes: async () => notes.map(n => ({ path: n.path })),
		readNote: async path => contents.get(path)!,
		writeNote: async (path, content) => {
			writes.push({ path, content });
		},
		sleep: async ms => {
			slept.push(ms);
		},
		log: () => {},
		specDeps: {
			http: async () => ({}),
			httpText: async () => '',
			httpPostJson: async () => ({}),
			getKey: () => '',
			log: () => {},
			notify: () => {},
			...specDeps,
		},
	};
	return { deps, writes, slept, contents };
}

describe('libraryFolderSync: tiering', () => {
	test('hasId false -> skippedNoId, sync not called', async () => {
		const { spec, syncCalls } = makeFakeSpec();
		const { deps } = makeDeps([{ path: 'A.md', content: NO_ID_NOTE }]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(report.skippedNoId).toBe(1);
		expect(syncCalls.length).toBe(0);
	});

	test('inactive + no full -> skippedStatic, sync not called', async () => {
		const { spec, syncCalls } = makeFakeSpec();
		const { deps } = makeDeps([{ path: 'A.md', content: DONE_NOTE }]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(report.skippedStatic).toBe(1);
		expect(syncCalls.length).toBe(0);
	});

	test('full:true overrides inactive tiering -> sync called', async () => {
		const { spec, syncCalls } = makeFakeSpec();
		const { deps } = makeDeps([{ path: 'A.md', content: DONE_NOTE }]);
		const report = await libraryFolderSync(spec, deps, { full: true });
		expect(report.skippedStatic).toBe(0);
		expect(syncCalls.length).toBe(1);
	});

	test('stock skeleton type (comicManga) with id + inactive status, non-full -> isActive check bypassed, sync called', async () => {
		const { spec, syncCalls } = makeFakeSpec({ isActive: () => false });
		const stockNote = DONE_NOTE.replace('type: fake_item', 'type: comicManga').replace('status: Done', 'status: Ongoing');
		const { deps } = makeDeps([{ path: 'A.md', content: stockNote }]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(report.skippedStatic).toBe(0);
		expect(syncCalls.length).toBe(1);
	});

	test('canonical fake_item (not stock) with inactive status, non-full -> still skipped (no regression)', async () => {
		const { spec, syncCalls } = makeFakeSpec({ isActive: () => false });
		const { deps } = makeDeps([{ path: 'A.md', content: DONE_NOTE }]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(report.skippedStatic).toBe(1);
		expect(syncCalls.length).toBe(0);
	});
});

describe('libraryFolderSync: local conversion (no-id notes)', () => {
	test('unflagged no-id note: convertLocal differs from content -> written once, convertedLocal++, skippedNoId still counted, sync() never called', async () => {
		const { spec, syncCalls } = makeFakeSpec({ convertLocal: () => 'CONVERTED' });
		const { deps, writes } = makeDeps([{ path: 'A.md', content: NO_ID_NOTE }]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(report.convertedLocal).toBe(1);
		expect(report.skippedNoId).toBe(1);
		expect(writes.length).toBe(1);
		expect(writes[0].content).toBe('CONVERTED');
		expect(syncCalls.length).toBe(0);
	});

	test('idempotence: second pass over already-converted content writes nothing, convertedLocal stays 0', async () => {
		const { spec } = makeFakeSpec({ convertLocal: () => 'CONVERTED' });
		const { deps, writes } = makeDeps([{ path: 'A.md', content: NO_ID_NOTE }]);
		const first = await libraryFolderSync(spec, deps, {});
		expect(first.convertedLocal).toBe(1);
		expect(writes.length).toBe(1);

		const second = makeDeps([{ path: 'A.md', content: writes[0].content }]);
		const report2 = await libraryFolderSync(spec, second.deps, {});
		expect(second.writes.length).toBe(0);
		expect(report2.convertedLocal).toBe(0);
	});

	test('convertLocal output identical to existing content -> no write, convertedLocal stays 0', async () => {
		const { spec } = makeFakeSpec({ convertLocal: () => NO_ID_NOTE });
		const { deps, writes } = makeDeps([{ path: 'A.md', content: NO_ID_NOTE }]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(report.convertedLocal).toBe(0);
		expect(writes.length).toBe(0);
	});

	test('no_resolve-flagged no-id note: still converted+written, but excluded from skippedNoId (no_resolve log line stays)', async () => {
		const { spec } = makeFakeSpec({ convertLocal: () => 'CONVERTED' });
		const flagged = NO_ID_NOTE.replace('fake_id: ', 'fake_id: \nno_resolve: true');
		const logs: string[] = [];
		const { deps, writes } = makeDeps([{ path: 'A.md', content: flagged }]);
		deps.log = (m: string) => logs.push(m);
		const report = await libraryFolderSync(spec, deps, {});
		expect(report.convertedLocal).toBe(1);
		expect(report.skippedNoId).toBe(0);
		expect(writes.length).toBe(1);
		expect(logs.some(l => l.includes('no_resolve flag set, skipping sync: A.md'))).toBe(true);
	});

	test('no_resolve flag survives local conversion (spec render drops it) and second pass is a no-op', async () => {
		const { spec } = makeFakeSpec();
		const flagged = NO_ID_NOTE.replace('fake_id: ', 'fake_id: \nno_resolve: true');
		const { deps, writes } = makeDeps([{ path: 'A.md', content: flagged }]);
		await libraryFolderSync(spec, deps, {});
		expect(writes.length).toBe(1);
		expect(writes[0].content).toContain('no_resolve: true');
		const { deps: deps2, writes: writes2 } = makeDeps([{ path: 'A.md', content: writes[0].content }]);
		const report2 = await libraryFolderSync(spec, deps2, {});
		expect(report2.convertedLocal).toBe(0);
		expect(writes2.length).toBe(0);
	});

	test('dryRun: convertedLocal counted but no writeNote call', async () => {
		const { spec } = makeFakeSpec({ convertLocal: () => 'CONVERTED' });
		const { deps, writes } = makeDeps([{ path: 'A.md', content: NO_ID_NOTE }]);
		const report = await libraryFolderSync(spec, deps, { dryRun: true });
		expect(report.convertedLocal).toBe(1);
		expect(writes.length).toBe(0);
	});

	test('no-id note does not sleep spec.throttleMs (no network involved)', async () => {
		const { spec } = makeFakeSpec({ convertLocal: () => 'CONVERTED', throttleMs: 777 });
		const { deps, slept } = makeDeps([{ path: 'A.md', content: NO_ID_NOTE }]);
		await libraryFolderSync(spec, deps, {});
		expect(slept).not.toContain(777);
	});
});

describe('libraryFolderSync: diff-on-write + dryRun', () => {
	test('diff-on-write: second pass on rendered output writes nothing', async () => {
		const { spec } = makeFakeSpec();
		const { deps, writes } = makeDeps([{ path: 'A.md', content: ACTIVE_NOTE }]);
		await libraryFolderSync(spec, deps, {});
		expect(writes.length).toBe(1);
		const rendered = writes[0].content;

		const second = makeDeps([{ path: 'A.md', content: rendered }]);
		const report2 = await libraryFolderSync(spec, second.deps, {});
		expect(second.writes.length).toBe(0);
		expect(report2.written).toBe(0);
	});

	test('dryRun: no writeNote call, but written count reflects what would change', async () => {
		const { spec } = makeFakeSpec();
		const { deps, writes } = makeDeps([{ path: 'A.md', content: ACTIVE_NOTE }]);
		const report = await libraryFolderSync(spec, deps, { dryRun: true });
		expect(writes.length).toBe(0);
		expect(report.written).toBe(1);
	});

	test('My Notes preserved through rewrite', async () => {
		const { spec } = makeFakeSpec();
		const { deps, writes } = makeDeps([{ path: 'A.md', content: ACTIVE_NOTE }]);
		await libraryFolderSync(spec, deps, {});
		expect(writes[0].content).toContain('keep me');
	});
});

describe('libraryFolderSync: flip bookkeeping', () => {
	test('spec.sync flipped:true -> report.flipped includes path', async () => {
		const { spec } = makeFakeSpec({
			sync: async ctx => ({ content: renderFake(ctx.frontmatter, extractMyNotes(ctx.body)), flipped: true }),
		});
		const { deps } = makeDeps([{ path: 'A.md', content: ACTIVE_NOTE }]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(report.flipped).toEqual(['A.md']);
	});

	test('spec.sync flipped:false -> report.flipped stays empty', async () => {
		const { spec } = makeFakeSpec();
		const { deps } = makeDeps([{ path: 'A.md', content: ACTIVE_NOTE }]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(report.flipped).toEqual([]);
	});
});

describe('libraryFolderSync: skippedNoData (null sync result)', () => {
	test('spec.sync returns null -> skippedNoData++, no write, no throw', async () => {
		const { spec } = makeFakeSpec({ sync: async () => null });
		const { deps, writes } = makeDeps([{ path: 'A.md', content: ACTIVE_NOTE }]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(report.skippedNoData).toBe(1);
		expect(report.synced).toBe(0);
		expect(writes.length).toBe(0);
		expect(report.errors.length).toBe(0);
	});
});

describe('libraryFolderSync: 429 retry', () => {
	test('spec.sync throws TmdbRateLimitError once -> sleep(retryAfterMs) then retry succeeds', async () => {
		let calls = 0;
		const { spec } = makeFakeSpec({
			sync: async ctx => {
				calls++;
				if (calls === 1) {
					const e = new TmdbRateLimitError('429');
					e.retryAfterMs = 1500;
					throw e;
				}
				return { content: renderFake(ctx.frontmatter, extractMyNotes(ctx.body)), flipped: false };
			},
		});
		const { deps, slept } = makeDeps([{ path: 'A.md', content: ACTIVE_NOTE }]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(calls).toBe(2);
		expect(slept).toContain(1500);
		expect(report.errors.length).toBe(0);
	});
});

describe('libraryFolderSync: error isolation', () => {
	test('one note errors, others still processed and counted', async () => {
		let n = 0;
		const { spec } = makeFakeSpec({
			sync: async ctx => {
				n++;
				if (n === 1) throw new Error('boom');
				return { content: renderFake(ctx.frontmatter, extractMyNotes(ctx.body)), flipped: false };
			},
		});
		const { deps } = makeDeps([
			{ path: 'Bad.md', content: ACTIVE_NOTE },
			{ path: 'Good.md', content: ACTIVE_NOTE },
		]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(report.errors.length).toBe(1);
		expect(report.errors[0].path).toBe('Bad.md');
		expect(report.synced).toBe(1);
		expect(report.scanned).toBe(2);
	});
});

describe('libraryFolderSync: fresh-read mid-sync', () => {
	test('content edited mid-sync is re-read fresh, not clobbered by early snapshot', async () => {
		const { spec } = makeFakeSpec();
		const { deps, writes, contents } = makeDeps([
			{ path: 'A.md', content: ACTIVE_NOTE },
			{ path: 'B.md', content: ACTIVE_NOTE },
		]);
		let calls = 0;
		const originalRead = deps.readNote;
		deps.readNote = async path => {
			calls++;
			if (calls === 1) {
				contents.set('B.md', ACTIVE_NOTE.replace('keep me', 'edited during sync'));
			}
			return originalRead(path);
		};
		await libraryFolderSync(spec, deps, {});
		const bWrite = writes.find(w => w.path === 'B.md');
		expect(bWrite?.content).toContain('edited during sync');
		expect(bWrite?.content).not.toContain('keep me');
	});
});

describe('libraryFolderSync: skip rules (underscore / non-entry / stock skeleton)', () => {
	test('`_`-prefixed note skipped entirely, no counters bumped besides scanned', async () => {
		const { spec, syncCalls } = makeFakeSpec();
		const { deps } = makeDeps([{ path: '_Dashboard.md', content: '# dash' }]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(report.scanned).toBe(1);
		expect(report.skippedNoId).toBe(0);
		expect(report.skippedStatic).toBe(0);
		expect(report.skippedNoData).toBe(0);
		expect(report.errors.length).toBe(0);
		expect(syncCalls.length).toBe(0);
	});

	test('type: folder_index (non-entry, non-stock) skipped entirely', async () => {
		const { spec, syncCalls } = makeFakeSpec();
		const note = `---\ntype: folder_index\n---\n\n# Index\n`;
		const { deps } = makeDeps([{ path: 'Index.md', content: note }]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(report.scanned).toBe(1);
		expect(report.skippedNoId).toBe(0);
		expect(report.skippedStatic).toBe(0);
		expect(syncCalls.length).toBe(0);
	});

	test('stock skeleton type (e.g. `type: book`) NOT skipped -> reaches hasId/sync gate', async () => {
		const { spec, syncCalls } = makeFakeSpec();
		const note = `---\ntype: book\nfake_id: 42\nstatus: Active\n---\n\nbody\n`;
		const { deps } = makeDeps([{ path: 'Skeleton.md', content: note }]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(syncCalls.length).toBe(1);
		expect(report.synced).toBe(1);
	});

	test('stock skeleton without id yet still reaches hasId gate (skippedNoId, not silent skip)', async () => {
		const { spec, syncCalls } = makeFakeSpec();
		const note = `---\ntype: game\nstatus: Active\n---\n\nbody\n`;
		const { deps } = makeDeps([{ path: 'Skeleton.md', content: note }]);
		const report = await libraryFolderSync(spec, deps, {});
		expect(syncCalls.length).toBe(0);
		expect(report.skippedNoId).toBe(1);
	});
});

describe('libraryFolderSync: throttle-after-success', () => {
	test('sleeps spec.throttleMs after a processed note', async () => {
		const { spec } = makeFakeSpec({ throttleMs: 777 });
		const { deps, slept } = makeDeps([{ path: 'A.md', content: ACTIVE_NOTE }]);
		await libraryFolderSync(spec, deps, {});
		expect(slept).toContain(777);
	});

	test('does not sleep for skippedStatic notes', async () => {
		const { spec } = makeFakeSpec({ throttleMs: 777 });
		const { deps, slept } = makeDeps([{ path: 'A.md', content: DONE_NOTE }]);
		await libraryFolderSync(spec, deps, {});
		expect(slept).not.toContain(777);
	});

	test('does not sleep for `_`-prefixed skipped notes', async () => {
		const { spec } = makeFakeSpec({ throttleMs: 777 });
		const { deps, slept } = makeDeps([{ path: '_Dashboard.md', content: '# dash' }]);
		await libraryFolderSync(spec, deps, {});
		expect(slept).not.toContain(777);
	});
});

describe('libraryFolderResolve', () => {
	test('missing id -> spec.resolve patches written via patchFrontmatter', async () => {
		const { spec } = makeFakeSpec({ resolve: async () => ({ patches: { fake_id: '99' } }) });
		const { deps, writes } = makeDeps([{ path: 'A.md', content: NO_ID_NOTE }]);
		const report = await libraryFolderResolve(spec, deps, {});
		expect(report.resolved).toEqual(['A.md']);
		expect(report.ambiguous).toEqual([]);
		expect(writes.length).toBe(1);
		expect(writes[0].content).toContain('fake_id: 99');
		expect(writes[0].content).toContain('type: fake_item');
	});

	test('ambiguous: spec.resolve returns null -> report.ambiguous, no write', async () => {
		const { spec } = makeFakeSpec({ resolve: async () => null });
		const { deps, writes } = makeDeps([{ path: 'A.md', content: NO_ID_NOTE }]);
		const report = await libraryFolderResolve(spec, deps, {});
		expect(report.ambiguous).toEqual(['A.md']);
		expect(report.resolved).toEqual([]);
		expect(writes.length).toBe(0);
	});

	test('hasId already true -> resolve() not called, note excluded from both lists', async () => {
		const { spec, resolveCalls } = makeFakeSpec({ resolve: async () => ({ patches: { fake_id: '99' } }) });
		const { deps } = makeDeps([{ path: 'A.md', content: ACTIVE_NOTE }]);
		const report = await libraryFolderResolve(spec, deps, {});
		expect(resolveCalls.length).toBe(0);
		expect(report.resolved).toEqual([]);
		expect(report.ambiguous).toEqual([]);
	});

	test('dryRun: resolved counted but no writeNote call', async () => {
		const { spec } = makeFakeSpec({ resolve: async () => ({ patches: { fake_id: '99' } }) });
		const { deps, writes } = makeDeps([{ path: 'A.md', content: NO_ID_NOTE }]);
		const report = await libraryFolderResolve(spec, deps, { dryRun: true });
		expect(report.resolved).toEqual(['A.md']);
		expect(writes.length).toBe(0);
	});

	test('error isolation: one note throws, other still resolved', async () => {
		let n = 0;
		const { spec } = makeFakeSpec({
			resolve: async () => {
				n++;
				if (n === 1) throw new Error('boom');
				return { patches: { fake_id: '99' } };
			},
		});
		const { deps } = makeDeps([
			{ path: 'Bad.md', content: NO_ID_NOTE },
			{ path: 'Good.md', content: NO_ID_NOTE },
		]);
		const report = await libraryFolderResolve(spec, deps, {});
		expect(report.errors.length).toBe(1);
		expect(report.errors[0].path).toBe('Bad.md');
		expect(report.resolved).toEqual(['Good.md']);
	});

	test('`_`-prefixed / non-entry notes excluded from resolve pass', async () => {
		const { spec, resolveCalls } = makeFakeSpec({ resolve: async () => ({ patches: { fake_id: '99' } }) });
		const note = `---\ntype: folder_index\n---\n\n# Index\n`;
		const { deps } = makeDeps([{ path: 'Index.md', content: note }]);
		const report = await libraryFolderResolve(spec, deps, {});
		expect(resolveCalls.length).toBe(0);
		expect(report.resolved).toEqual([]);
		expect(report.ambiguous).toEqual([]);
	});

	test('429 retry: spec.resolve throws TmdbRateLimitError once then succeeds', async () => {
		let calls = 0;
		const { spec } = makeFakeSpec({
			resolve: async () => {
				calls++;
				if (calls === 1) {
					const e = new TmdbRateLimitError('429');
					e.retryAfterMs = 1200;
					throw e;
				}
				return { patches: { fake_id: '99' } };
			},
		});
		const { deps, slept } = makeDeps([{ path: 'A.md', content: NO_ID_NOTE }]);
		const report = await libraryFolderResolve(spec, deps, {});
		expect(calls).toBe(2);
		expect(slept).toContain(1200);
		expect(report.resolved).toEqual(['A.md']);
	});
});

describe('libraryFolderResolve: needsChoice (candidates outcome)', () => {
	const CANDIDATES = [
		{ label: 'Foo (2020)', patches: { fake_id: '1' } },
		{ label: 'Bar (2021)', patches: { fake_id: '2' } },
	];

	test('spec.resolve returns candidates -> collected into report.needsChoice, no write, not counted resolved/ambiguous', async () => {
		const { spec } = makeFakeSpec({ resolve: async () => ({ candidates: CANDIDATES }) });
		const { deps, writes } = makeDeps([{ path: 'A.md', content: NO_ID_NOTE }]);
		const report = await libraryFolderResolve(spec, deps, {});
		expect(report.needsChoice).toEqual([{ path: 'A.md', filename: 'A.md', candidates: CANDIDATES }]);
		expect(report.resolved).toEqual([]);
		expect(report.ambiguous).toEqual([]);
		expect(writes.length).toBe(0);
	});

	test('dryRun -> candidates still collected (collect too, no write either way)', async () => {
		const { spec } = makeFakeSpec({ resolve: async () => ({ candidates: CANDIDATES }) });
		const { deps, writes } = makeDeps([{ path: 'A.md', content: NO_ID_NOTE }]);
		const report = await libraryFolderResolve(spec, deps, { dryRun: true });
		expect(report.needsChoice.length).toBe(1);
		expect(writes.length).toBe(0);
	});
});

describe('libraryFolderResolve: no_resolve flag', () => {
	test('no_resolve: true -> note skipped entirely, counted skippedNoResolve, resolve() never called', async () => {
		const { spec, resolveCalls } = makeFakeSpec({ resolve: async () => ({ patches: { fake_id: '99' } }) });
		const note = NO_ID_NOTE.replace('fake_id: ', 'fake_id: \nno_resolve: true');
		const { deps, writes } = makeDeps([{ path: 'A.md', content: note }]);
		const report = await libraryFolderResolve(spec, deps, {});
		expect(resolveCalls.length).toBe(0);
		expect(report.skippedNoResolve).toBe(1);
		expect(report.resolved).toEqual([]);
		expect(report.ambiguous).toEqual([]);
		expect(report.needsChoice).toEqual([]);
		expect(writes.length).toBe(0);
	});

	test('no_resolve absent/false -> resolve() runs normally', async () => {
		const { spec, resolveCalls } = makeFakeSpec({ resolve: async () => ({ patches: { fake_id: '99' } }) });
		const { deps } = makeDeps([{ path: 'A.md', content: NO_ID_NOTE }]);
		const report = await libraryFolderResolve(spec, deps, {});
		expect(resolveCalls.length).toBe(1);
		expect(report.skippedNoResolve).toBe(0);
		expect(report.resolved).toEqual(['A.md']);
	});

	test('SYNC: no_resolve id-less note excluded from skippedNoId (silent log skip); plain id-less note still counted', async () => {
		const { spec } = makeFakeSpec({});
		const flagged = NO_ID_NOTE.replace('fake_id: ', 'fake_id: \nno_resolve: true');
		const logs: string[] = [];
		const { deps } = makeDeps([
			{ path: 'Flagged.md', content: flagged },
			{ path: 'Plain.md', content: NO_ID_NOTE },
		]);
		deps.log = (m: string) => logs.push(m);
		const report = await libraryFolderSync(spec, deps, { full: true });
		expect(report.skippedNoId).toBe(1);
		expect(logs.some(l => l.includes('no_resolve flag set, skipping sync: Flagged.md'))).toBe(true);
	});
});
