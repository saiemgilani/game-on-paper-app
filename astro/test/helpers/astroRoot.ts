import { fileURLToPath } from 'node:url';

// A Container API render runs in dev mode, so its HTML carries absolute module paths: every island's component-url and a
// hoisted <script src>. Those paths are the checkout's, not the page's (a production build serves /_astro/ URLs). A check
// over the whole page then depends on where the repo sits: `not.toContain('NaN')` or `not.toMatch(/n\/a/)` failed in a
// worktree named `wfrn` (`wfrn/astro` holds "n/a") and passed in CI, whose path matches none of them. Run such a check on
// `withoutRoot(html)`, which drops the astro/ directory (`component-url="/src/components/…"`). It inserts nothing, so
// a later tag-stripping regex or a `[^>]+` attribute match reads the page as before. CI's vitest job checks out into a
// folder named for every token these checks reject (.github/workflows/test.yml), so a new check that reads the path fails there.
export const ASTRO_ROOT = fileURLToPath(new URL('../../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');

export const withoutRoot = (html: string): string => html.replaceAll(ASTRO_ROOT, '');
