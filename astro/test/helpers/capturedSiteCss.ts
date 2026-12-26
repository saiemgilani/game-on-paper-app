/**
 * Import this in a test that compares a page with a capture taken before 2026-12-26: the capture links the four (or three)
 * site stylesheets, and 'lean-site-css' puts one in their place. It turns the flag back off for that file. That the page is
 * the same apart from those links is test/leanSiteCss.test.ts's job.
 */
import { FLAGS } from '../../src/utils/features';

(FLAGS as Record<string, string>)['lean-site-css'] = 'off';
