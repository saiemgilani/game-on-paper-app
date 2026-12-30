// flagOverrides for a basketball test: every 'bball-*' flag, public ones too, forced off except the ones named, which keep their
// state (a preview flag on with `preview: true`, off without it). With the whole basketball stack in, `preview: true` turns on some
// thirty features, each with its own reads; a test that mocks only its own feature's reads names that feature here and
// the rest stay off. Spread a test's own overrides after it: `{ ...bballOnly('bball-game-info'), 'bball-epv': true }`.
// 'image-fallback' (ACC-2026-0153, on) is forced off too unless named: it adds the Footer's script to every page, which the
// byte-identity captures (test/nba/__byte_identity__) predate. 'game-finder' (every league, was 'bball-game-finder') is
// forced off the same way: its Tools-menu link would otherwise land in every preview capture. So is 'pwa' (NM-0385):
// its manifest link and Footer line are on every page, and 'data-error-report' (ACC-2026-0614) and 'legal-pages', a Footer line each. 'wnba-current-impact' (NM-0407; 'on' since NM-0434) is the WNBA's 'bball-current-impact';
// 'wnba-*' preview flags (sections inside a 'bball-*' one, such as 'wnba-play-styles', NM-0406) are forced off the same way.
import { FLAGS } from '../../src/utils/features';

export const bballOnly = (...keep: string[]): Record<string, boolean> =>
    Object.fromEntries(Object.keys(FLAGS).filter((k) => (((k.startsWith('bball-') || k.startsWith('wnba-')) && FLAGS[k] !== 'off') || k === 'image-fallback' || k === 'task-navigation' || k === 'game-finder' || k === 'pwa' || k === 'data-error-report' || k === 'legal-pages' || k === 'plus-gold-logo' || k === 'wnba-current-impact') && !keep.includes(k)).map((k) => [k, false]));
