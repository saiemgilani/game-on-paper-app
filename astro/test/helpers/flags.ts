// flagOverrides for a basketball test: every 'bball-*' flag that is not 'off' (preview, or promoted to 'on') forced off
// except the ones named, which keep their state (an 'on' flag on for everyone; a 'preview' flag on with `preview: true`,
// off without it). With the whole basketball stack in, `preview: true` (or a promotion) turns on some thirty features, each
// with its own reads; a test that mocks only its own feature's reads names that feature here and the rest stay off. So
// promoting a flag the test does not name changes nothing for it. A flag it names keeps its own state, so promoting that
// one can (a test of its off state then needs an explicit `false`). Spread a test's own overrides after it:
// `{ ...bballOnly('bball-game-info'), 'bball-epv': true }`.
// 'image-fallback' (ACC-2026-0153) is forced off too unless named: it adds the Footer's script to every page, which the
// byte-identity captures (test/nba/__byte_identity__) predate.
import { FLAGS } from '../../src/utils/features';

export const bballOnly = (...keep: string[]): Record<string, boolean> =>
    Object.fromEntries(Object.keys(FLAGS).filter((k) => (k.startsWith('bball-') || k === 'image-fallback') && FLAGS[k] !== 'off' && !keep.includes(k)).map((k) => [k, false]));
