/**
 * Puts every public basketball flag back to 'preview' for one test file, before anything else in it loads. Import it FIRST:
 *
 *     import './helpers/basketballPreview';
 *
 * For a file whose subject is the state before the sections opened: a byte-identity capture taken then, or a feature's own
 * gate ("off: today's page, no read"), which needs a viewer the flag is off for. What a visitor sees once they are open is
 * tested without it. While the flags are in preview it changes nothing. 'wnba-current-impact' stays: it was 'on' before them.
 */
import { basketball } from '../../src/features/flags/states/basketball';
import { FLAGS } from '../../src/features/flags/registry';

for (const flag of Object.keys(basketball)) if (FLAGS[flag] === 'on' && flag !== 'wnba-current-impact') FLAGS[flag] = 'preview';
