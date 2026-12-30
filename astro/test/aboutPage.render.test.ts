import './helpers/basketballPreview';
import { renderLocals } from './helpers/renderLocals';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test } from 'vitest';

// The About page's footer link, behind 'about-page'. No reads: the footer is static.
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create(); });

const footer = async (locals: Record<string, unknown>) => {
    const { default: Footer } = await import('../src/components/Footer.astro');
    return container.renderToString(Footer, { locals: renderLocals(locals) });
};

describe('footer About link', () => {
    for (const league of ['cfb', 'nfl']) {
        const prefix = league === 'nfl' ? '/nfl' : '';
        test(`[${league}] flag off: no link, and the Glossary line runs straight into the standings line`, async () => {
            const html = await footer({ league });
            expect(html).not.toContain('/about');
            // Footer's scoped styles add a data-astro-cid-* attribute to every tag; the NFL links its own copies (ACC-2026-0390)
            expect(html).toMatch(new RegExp(`our <a href="${prefix}/glossary"[^>]*>Glossary</a>\\.</p>\\s*<p[^>]*>See the current`));
        });
        test(`[${league}] preview: one link to /about, after the Glossary line`, async () => {
            const html = await footer({ league, preview: true });
            expect(html.match(new RegExp(`href="${prefix}/about"`, 'g'))).toHaveLength(1);
            expect(html).toMatch(new RegExp(`Glossary</a>\\.</p>\\s*<p[^>]*>Meet the team on our <a href="${prefix}/about"[^>]*>About</a> page\\.</p>`));
        });
    }
});
