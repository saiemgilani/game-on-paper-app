// import logger from '../../utils/logger.js';
import glossaryRaw from '../static/glossary.json' with { type: 'json' };
import basketballRaw from '../static/glossary-basketball.json' with { type: 'json' };
import { METRIC_YEAR } from '../utils/constants';
import { FLAGS } from '../utils/features';

// The head-coach boards sit behind the 'coaches' flag and middleware 404s them
// for the public. The glossary PRERENDERS (no preview cookie at build time), so
// it follows the flag's build-time state like the sitemap does: until 'coaches'
// is 'on', drop the "Shown on the ... board." pointer sentences, unwrap any other
// coach-board link to its text, and blank a source that is a coach board.
const COACH_BOARD_POINTER = /\s*Shown on the <a href='\/year\/\{season\}\/coaches\/[^']*'>[^<]*<\/a>[^.]*\./g;
const COACH_BOARD_LINK = /<a href='\/year\/\{season\}\/coaches\/[^']*'>([^<]*)<\/a>/g;
const COACH_BOARD_SOURCE = /^https:\/\/gameonpaper\.com(\/nfl)?(\/year\/[^/]+)?\/coaches(\/|$)/;

export function withoutCoachBoards(entry: GlossaryEntry): GlossaryEntry {
    return {
        ...entry,
        definition: entry.definition.replace(COACH_BOARD_POINTER, '').replace(COACH_BOARD_LINK, '$1'),
        source: COACH_BOARD_SOURCE.test(entry.source) ? '' : entry.source,
    };
}

export interface GlossaryEntry {
	term: string;
	definition: string;
	source: string;
	/** a preview flag the entry belongs to: the prerendered glossary leaves it out until that flag is 'on' */
	flag?: string;
}
type Glossary = Map<string, GlossaryEntry[]>;
const ALPHABET = ["A","B","C","D","E","F","G","H","I","J","K","L","M","N","O","P","Q","R","S","T","U","V","W","X","Y","Z"];

// `withFlagged`: keep every flagged entry whatever its flag's state -- metric help reads them, since it renders
// only beside a column its flag already shows to this viewer. The glossary page prerenders, so it keeps the default.
export function generateGlossaryItems(withFlagged = false): Glossary {
    let glossary: Glossary = new Map<string, GlossaryEntry[]>();
    try {
        console.info(`Loading glossary...`)
        const shown = (r: GlossaryEntry) => !r.flag || withFlagged || FLAGS[r.flag] === 'on';
        ALPHABET.forEach(letter => {
            // basketball terms join once the NBA pages are public; until then the prerendered glossary is football's alone
            const basketball = FLAGS['nba'] === 'on' ? ((basketballRaw as Record<string, GlossaryEntry[]>)[letter] ?? []) : [];
            const football = (glossaryRaw as Record<string, GlossaryEntry[]>)[letter]?.filter(shown);
            let records = football?.length || basketball.length ? [...(football ?? []), ...basketball] : undefined;
            if (records) {
                // Leaderboard links in the copy are written as /year/{season}/... so
                // the JSON never goes stale; resolve to the latest finished season here.
                const coachesPublic = FLAGS['coaches'] === 'on';
                let copyRec = records
                    .map((r) => (coachesPublic ? r : withoutCoachBoards(r)))
                    .map((r) => ({ ...r, definition: r.definition.replaceAll('{season}', String(METRIC_YEAR)) }));
                copyRec.sort((a, b) => {
                    return a.term.localeCompare(b.term)
                });
                glossary.set(letter, copyRec);
            }
        });

        console.info(`Loaded glossary for ${glossary.size} letters`)
        // return glossary;
    } catch (err) {
        console.error(`ERROR while loading glossary: ${err}`)
    } finally {
        return glossary;
    }
    
}