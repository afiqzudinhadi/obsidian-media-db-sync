import { expect, test } from 'bun:test';
import { APIManager } from 'packages/obsidian/src/api/APIManager';
import { APIModel } from 'packages/obsidian/src/api/APIModel';
import type { MediaTypeModel } from 'packages/obsidian/src/models/MediaTypeModel';
import { MovieModel } from 'packages/obsidian/src/models/MovieModel';
import type { MDBError } from 'packages/obsidian/src/utils/MDBError';
import { MDBErrorKind } from 'packages/obsidian/src/utils/MDBError';
import { MediaType } from 'packages/obsidian/src/utils/MediaType';
import type { Result } from 'packages/obsidian/src/utils/result';
import { ok } from 'packages/obsidian/src/utils/result';
import { withTimeout } from 'packages/obsidian/src/utils/Utils';

class StubAPI extends APIModel {
	types = [MediaType.Movie];
	constructor(
		name: string,
		private readonly search: () => Promise<Result<MediaTypeModel[], MDBError>>,
	) {
		super();
		this.apiName = name;
		this.apiUrl = 'https://example.test';
		this.apiDescription = name;
	}
	searchByTitle(): Promise<Result<MediaTypeModel[], MDBError>> {
		return this.search();
	}
	getById(): Promise<Result<MediaTypeModel, MDBError>> {
		return new Promise(() => {}); // never settles
	}
	getDisabledMediaTypes(): MediaType[] {
		return [];
	}
}

const hang = (): Promise<never> => new Promise(() => {});

test('withTimeout rejects when the promise never settles', async () => {
	await expect(withTimeout(hang(), 20, 'slow thing')).rejects.toThrow('slow thing timed out after 20ms');
});

test('withTimeout passes through a fast result', async () => {
	expect(await withTimeout(Promise.resolve(42), 1000, 'fast')).toBe(42);
});

test('query returns results from healthy APIs when one API hangs', async () => {
	const manager = new APIManager(30);
	manager.registerAPI(new StubAPI('Good', async () => ok([new MovieModel({ title: 'Dune' })])));
	manager.registerAPI(new StubAPI('Dead', hang));

	const started = Date.now();
	const res = await manager.query('dune', ['Good', 'Dead']);
	expect(Date.now() - started).toBeLessThan(1000);

	expect(res.ok).toBe(true);
	if (!res.ok) return;
	expect(res.value.items.map(i => i.title)).toEqual(['Dune']);
	expect(res.value.warnings).toHaveLength(1);
	expect(res.value.warnings[0].kind).toBe(MDBErrorKind.Network);
	expect(res.value.warnings[0].userMessage).toContain('Dead');
});

test('query errors (not hangs) when every API hangs', async () => {
	const manager = new APIManager(30);
	manager.registerAPI(new StubAPI('Dead', hang));
	const res = await manager.query('dune', ['Dead']);
	expect(res.ok).toBe(false);
});

test('queryDetailedInfoById errors (not hangs) when the API hangs', async () => {
	const manager = new APIManager(30);
	manager.registerAPI(new StubAPI('Dead', hang));
	const res = await manager.queryDetailedInfoById('x', 'Dead');
	expect(res.ok).toBe(false);
});
