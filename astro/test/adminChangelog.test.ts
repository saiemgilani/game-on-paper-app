import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { describe, expect, test, vi } from 'vitest';

// scripts/admin-changelog.mjs (deploy time) and /admin/changelog (renders what it wrote).
import { BACKFILL, feedbackHref, feedbackRefs, flagNames, flagsTouched, hasFeedbackTab, newestFirst, splitDiff, summarize, toEntry } from '../scripts/admin-changelog.mjs';

const T1 = '1577315760563429449';
const T2 = '1577317696507355168';

describe('feedbackRefs', () => {
    test('the Feedback: line: thread ids, discord URLs and ACC ids, in order, once each', () => {
        const body = `## Summary\nStuff.\n\nFeedback: ${T1}, ACC-2026-0123, https://discord.com/channels/812826016744603658/${T2}/1577317696507355999\n**Feedback:** ${T1}`;
        expect(feedbackRefs(body)).toEqual([
            { kind: 'thread', id: T2 }, { kind: 'thread', id: T1 }, { kind: 'acc', id: 'ACC-2026-0123' },
        ]);
    });

    test('a bare id right before a URL, with no space after the comma, is kept', () => {
        expect(feedbackRefs(`Feedback: ${T1},https://discord.com/channels/812826016744603658/${T2}`)).toEqual([
            { kind: 'thread', id: T2 }, { kind: 'thread', id: T1 },
        ]);
    });

    test('a URL guild id is never read as a thread', () => {
        expect(feedbackRefs(`Feedback: https://discord.com/channels/812826016744603658/${T1}`)).toEqual([{ kind: 'thread', id: T1 }]);
    });

    test('ACC ids and thread URLs anywhere in the body count; bare long numbers outside the line do not', () => {
        const body = `Roadmap G21 (intake ACC-2026-0124, #gop-inbox). Game 401873094000000000 is not a thread.\nSee discord.com/channels/1/${T2}`;
        expect(feedbackRefs(body)).toEqual([{ kind: 'thread', id: T2 }, { kind: 'acc', id: 'ACC-2026-0124' }]);
    });

    test('the PR template comment, an empty body and "Feedback: none" give nothing', () => {
        expect(feedbackRefs('<!-- Feedback: ACC-2026-0001 -->')).toEqual([]);
        expect(feedbackRefs(null)).toEqual([]);
        expect(feedbackRefs('Feedback: none')).toEqual([]);
    });
});

describe('feedbackHref', () => {
    test('the admin Feedback tab once it exists, for both kinds', () => {
        expect(feedbackHref({ kind: 'thread', id: T1 }, true)).toBe(`/admin?tab=feedback#${T1}`);
        expect(feedbackHref({ kind: 'acc', id: 'ACC-2026-0124' }, true)).toBe('/admin?tab=feedback#ACC-2026-0124');
    });
    test('before it: the Discord thread, or the intake register for an ACC id', () => {
        expect(feedbackHref({ kind: 'thread', id: T1 }, false)).toBe(`https://discord.com/channels/1575285163464728751/${T1}`);
        expect(feedbackHref({ kind: 'acc', id: 'ACC-2026-0124' }, false)).toMatch(/ClaudeCowork\/blob\/main\/ledgers\/link-intake\//);
    });
    test('the tab is detected from the admin page source', () => {
        expect(hasFeedbackTab('<button class="nav-link" data-t="feedback">Feedback</button>')).toBe(true);
        expect(hasFeedbackTab('<button class="nav-link" data-t="qa">QA</button>')).toBe(false);
    });
});

describe('flagsTouched', () => {
    const names = ['game-story', 'decision-near-ties', 'pro'];
    test('quoted flag names on changed lines under astro/src, not context lines or tests', () => {
        const files = [
            { filename: 'astro/src/components/X.astro', patch: `@@ -1 +1 @@\n isFeatureEnabled('pro', l)\n-old\n+{isFeatureEnabled("game-story", Astro.locals) && <b/>}` },
            { filename: 'astro/test/x.test.ts', patch: `+flagOverrides: { 'decision-near-ties': true }` },
            { filename: 'python/app.py', patch: `+'decision-near-ties'` },
        ];
        expect(flagsTouched(files, names)).toEqual(['game-story']);
    });
    test('a FLAGS entry added, promoted or deleted in features.ts, even one no longer in FLAGS', () => {
        const patch = `@@\n-    'decision-near-ties': 'preview',\n+    'decision-near-ties': 'on',\n-    'retired-flag': 'off',\n     'pro': 'on',`;
        expect(flagsTouched([{ filename: 'astro/src/utils/features.ts', patch }], names)).toEqual(['decision-near-ties', 'retired-flag']);
    });
    test('a one-word flag counts only on a line that reads a flag (it is also a league slug or a plain string)', () => {
        const files = [{ filename: 'astro/src/a.ts', patch: `+if (lg === 'nfl') tier = 'pro';\n+const on = isFeatureEnabled('nfl', locals);` }];
        expect(flagsTouched(files, ['nfl', 'pro'])).toEqual(['nfl']);
        expect(flagsTouched([{ filename: 'astro/src/a.ts', patch: `+if (lg === 'nfl') tier = 'pro';` }], ['nfl', 'pro'])).toEqual([]);
    });
    test('a merge commit\'s git diff, split by file, hunks only', () => {
        const diff = [
            'diff --git a/astro/src/a.ts b/astro/src/a.ts', 'index 1..2 100644', '--- a/astro/src/a.ts', '+++ b/astro/src/a.ts',
            '@@ -1 +1 @@', "-isFeatureEnabled('game-story', l)", "+isFeatureEnabled('decision-near-ties', l)",
            'diff --git a/astro/src/i.png b/astro/src/i.png', 'Binary files a/astro/src/i.png and b/astro/src/i.png differ', '',
        ].join('\n');
        const files = splitDiff(diff);
        expect(files.map((f: { filename: string }) => f.filename)).toEqual(['astro/src/a.ts', 'astro/src/i.png']);
        expect(files[0].patch.startsWith('@@')).toBe(true);
        expect(files[1].patch).toBe('');
        expect(flagsTouched(files, names)).toEqual(['decision-near-ties', 'game-story']);
    });
    test('a row whose diff could not be read says its flags may be incomplete', () => {
        const pr = { number: 1, title: 't', url: 'u', mergedAt: '2026-12-01T00:00:00Z', body: '' };
        expect(toEntry(pr, null, names, false).flagsPartial).toBe(true);
        expect(toEntry(pr, [], names, false).flagsPartial).toBe(false);
    });
    test('the real FLAGS parse', () => {
        const all = flagNames();
        expect(all.length).toBeGreaterThan(100);
        expect(all).toContain('feedback-inbox');
    });
});

describe('summarize', () => {
    test('the Summary (or What) section\'s first paragraph, as plain text', () => {
        expect(summarize('## Summary\n<!-- hint -->\nPuts the **Box Score** at the [top](https://x) of `col 2`.\n\nMore.\n## Tests\nok')).toBe('Puts the Box Score at the top of col 2.');
        expect(summarize('## What\n\n- A fix to the slate.\n- Second.\n\n## Why\nx')).toBe('A fix to the slate. Second.');
    });
    test('underscores inside identifiers survive; emphasis does not; CRLF bodies work', () => {
        expect(summarize('## Summary\r\nRenames _player_id_ to `athlete_id` in **cfb_wp**.\r\n\r\nMore.')).toBe('Renames player_id to athlete_id in cfb_wp.');
        expect(feedbackRefs('## Summary\r\nx\r\nFeedback: 1577315760563429449\r\n')).toEqual([{ kind: 'thread', id: '1577315760563429449' }]);
    });
    test('no such section: the first paragraph under any heading', () => {
        expect(summarize('## Why\nA cold game makes 70 requests.\n\nMeasured.')).toBe('A cold game makes 70 requests.');
    });
    test('long text is cut at a word with an ellipsis', () => {
        const s = summarize(`## Summary\n${'word '.repeat(200)}`, 50);
        expect(s.length).toBeLessThanOrEqual(51);
        expect(s.endsWith('word…')).toBe(true);
    });
});

describe('newestFirst', () => {
    test('newest merge first, each PR once even if paging returned it twice', () => {
        const pr = (number: number, mergedAt: string) => ({ number, mergedAt });
        expect(newestFirst([pr(1, '2026-11-02T00:00:00Z'), pr(3, '2026-12-01T00:00:00Z'), pr(2, '2026-11-20T00:00:00Z'), pr(3, '2026-12-01T00:00:00Z')])
            .map((p: { number: number }) => p.number)).toEqual([3, 2, 1]);
    });
});

describe('toEntry', () => {
    test('a pre-convention PR gets its back-filled thread after the body refs', () => {
        const e = toEntry({ number: 606, title: 't', url: 'u', mergedAt: '2026-12-03T00:00:00Z', body: 'intake ACC-2026-0124' }, [], [], false);
        expect(BACKFILL[606]).toEqual([T1]);
        expect(e.feedback.map((r: { id: string }) => r.id)).toEqual(['ACC-2026-0124', T1]);
        expect(e.feedback[1].href).toBe(`https://discord.com/channels/1575285163464728751/${T1}`);
    });
});

describe('/admin/changelog', () => {
    const render = async (data: unknown) => {
        vi.resetModules();
        vi.doMock('../src/utils/adminChangelog', () => ({ loadAdminChangelog: () => data }));
        const { default: Page } = await import('../src/pages/admin/changelog.astro');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        return container.renderToString(Page, { request: new Request('https://gameonpaper.com/admin/changelog'), locals: { adminAuthed: true } as any });
    };

    test('without the generated file it says so', async () => {
        expect(await render(null)).toContain('id="cl-missing"');
    });

    test('one row per PR, newest first, with its feedback links and flags', async () => {
        const html = await render({
            generatedAt: '2026-12-03T10:00:00Z', since: '2026-11-01', repo: 'r', feedbackTab: false,
            prs: [
                { number: 606, title: 'feat(game-story): put How they won it below', url: 'https://github.com/r/pull/606', mergedAt: '2026-12-03T05:00:00Z', summary: 'Moves the panel.', flags: ['game-story'],
                  feedback: [{ kind: 'thread', id: T1, href: `https://discord.com/channels/1575285163464728751/${T1}` }] },
                { number: 470, title: 'refactor', url: 'https://github.com/r/pull/470', mergedAt: '2026-11-20T05:00:00Z', summary: '', flags: Array.from({ length: 10 }, (_, i) => `f${i}`), feedback: [] },
            ],
        });
        expect(html).toContain('2 merged PRs since 2026-11-01, 1 answering site feedback');
        expect(html.indexOf('id="pr-606"')).toBeLessThan(html.indexOf('id="pr-470"'));
        expect(html).toMatch(/<li[^>]*data-fb[^>]*id="pr-606"/);
        expect(html).not.toMatch(/<li[^>]*data-fb[^>]*id="pr-470"/);
        expect(html).toContain(`href="https://discord.com/channels/1575285163464728751/${T1}"`);
        expect(html).toContain('#gop-inbox …429449');
        expect(html).toContain('Moves the panel.');
        expect(html).toContain('+2 more flags');
        expect(html).toContain('Dec 3, 2026');
    });
});
