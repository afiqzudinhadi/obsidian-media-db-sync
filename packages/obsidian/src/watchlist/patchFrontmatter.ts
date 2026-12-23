/**
 * Insert frontmatter key: value patches into note content, right after the `type:` line
 * when frontmatter exists (or prepended before the rest of the frontmatter when there's
 * no `type:` line). When the note has no frontmatter block at all, a new one is created,
 * optionally seeded with `defaultType`.
 *
 * Shared by watchlist's resolveMissingIds and the library resolve engine.
 */
export function patchFrontmatter(content: string, patches: Record<string, string>, opts: { defaultType?: string } = {}): string {
	const fmMatch = /^---\n([\s\S]*?)\n---/.exec(content);
	if (fmMatch) {
		let inner = fmMatch[1];
		const missing: string[] = [];
		for (const [k, v] of Object.entries(patches)) {
			// replace an existing key in place: a later duplicate (often blank) would win on parse
			const re = new RegExp(`^${k}:.*$`, 'm');
			if (re.test(inner)) inner = inner.replace(re, () => `${k}: ${v}`);
			else missing.push(`${k}: ${v}`);
		}
		const insert = missing.join('\n');
		const typeLine = /^type:.*$/m.exec(inner);
		const newInner = !insert
			? inner
			: typeLine
				? inner.slice(0, typeLine.index + typeLine[0].length) + '\n' + insert + inner.slice(typeLine.index + typeLine[0].length)
				: insert + '\n' + inner;
		return content.slice(0, fmMatch.index) + '---\n' + newInner + '\n---' + content.slice(fmMatch.index + fmMatch[0].length);
	}
	const insert = Object.entries(patches)
		.map(([k, v]) => `${k}: ${v}`)
		.join('\n');
	const typeLine = opts.defaultType ? `type: ${opts.defaultType}\n` : '';
	return `---\n${typeLine}${insert}\n---\n\n` + content;
}
