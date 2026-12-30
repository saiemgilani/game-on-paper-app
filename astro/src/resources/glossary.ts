// import logger from '../../utils/logger.js';
import glossaryRaw from '../static/glossary.json' with { type: 'json' };
import basketballRaw from '../static/glossary-basketball.json' with { type: 'json' };
import { METRIC_YEAR } from '../utils/constants';
import { BBALL_PLUS_FLAGS, FLAGS, isPlusLaunched } from '../utils/features';
import { isPlusGatedPage, PLUS_MARK } from '../utils/plus';
import type { League } from '../utils/league';
import { SPORT_LEAGUES, leagueIsPublic, type GlossarySport } from '../utils/glossaryNav';

export { GLOSSARY_SPORTS, glossaryNavHref, glossarySports, sportOf, type GlossarySport } from '../utils/glossaryNav';

// The head-coach boards sit behind the 'coaches' flag and middleware 404s them
// for the public. The glossary follows the public state like the
// sitemap does: until 'coaches'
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

// A link in the copy: <a href='...'>text</a>, as the JSON writes them (single quotes).
const COPY_LINK = /<a href='([^']*)'>[^<]*<\/a>/g;

/** PLUS_MARK after each link in the copy to a page Plus gates once 'gop-plus' is on (utils/plus.ts isPlusGatedPage), read
 *  from the public flag states like 'coaches' above. Off, the entry is unchanged. Runs after
 *  {season} is filled in. `plusOn` and `locals` are for the tests. */
export function withPlusMarks(entry: GlossaryEntry, plusOn = FLAGS['gop-plus'] === 'on',
                              locals?: { flagOverrides?: Record<string, boolean> }): GlossaryEntry {
    if (!plusOn) return entry;
    const definition = entry.definition.replace(COPY_LINK, (link, href: string) => link + (isPlusGatedPage(href, locals) ? PLUS_MARK : ''));
    return definition === entry.definition ? entry : { ...entry, definition };
}

export interface GlossaryEntry {
	term: string;
	definition: string;
	source: string;
	/** a preview flag the entry belongs to: the public glossary leaves it out until that flag is 'on' */
	flag?: string;
	/** its fixed id: the anchor on /glossary/ and the address of its page (utils/glossaryTerms.ts). Unique across both
	 *  files, and never changed once public */
	slug: string;
	/** the sports the term is used in; set by the file it comes from (glossary.json football, glossary-basketball.json
	 *  basketball), or in the entry for a term both use */
	sports?: GlossarySport[];
	/** the leagues whose pages show the term (default: every league of its sports); the public glossary carries
	 *  it once one of them is public, so a term never shows before the pages it explains */
	leagues?: League[];
	/** extra, per league, where a league differs (e.g. where the numbers come from); the definition stands without
	 *  them, since metric help and the JSON-LD show the definition alone */
	leagueNotes?: Partial<Record<League, string>>;
}
type Glossary = Map<string, GlossaryEntry[]>;
const ALPHABET = ["A","B","C","D","E","F","G","H","I","J","K","L","M","N","O","P","Q","R","S","T","U","V","W","X","Y","Z"];

/** the entry, with its sports and leagues spelled out (`sport` is the file it came from) */
const withSport = (sport: GlossarySport) => (r: GlossaryEntry): GlossaryEntry => {
    const sports = r.sports ?? [sport];
    return { ...r, sports, leagues: r.leagues ?? sports.flatMap((s) => SPORT_LEAGUES[s]) };
};
/** public when one of its leagues is (utils/glossaryNav.ts leagueIsPublic) */
export const entryIsPublic = (r: GlossaryEntry) => (r.leagues ?? []).some(leagueIsPublic);

// `withFlagged`: keep every flagged entry whatever its flag's state -- metric help reads them, since it renders
// only beside a column its flag already shows to this viewer. The glossary keeps the public default for every viewer.
// A league's terms work the same way: on the page once one of its leagues is public, always for metric help.
export function generateGlossaryItems(withFlagged = false): Glossary {
    let glossary: Glossary = new Map<string, GlossaryEntry[]>();
    try {
        console.info(`Loading glossary...`)
        // a Plus feature that is 'on' is still withheld from visitors until 'gop-plus' is (features.ts isPlusWithheld)
        const open = (flag: string) => FLAGS[flag] === 'on' && (!BBALL_PLUS_FLAGS.has(flag) || isPlusLaunched(undefined));
        const shown = (r: GlossaryEntry) => (!r.flag || withFlagged || open(r.flag)) && (withFlagged || entryIsPublic(r));
        ALPHABET.forEach(letter => {
            // a basketball term joins once one of its leagues' pages is public; until then the page is football's alone
            const basketball = ((basketballRaw as Record<string, GlossaryEntry[]>)[letter] ?? []).map(withSport('basketball')).filter(shown);
            const football = ((glossaryRaw as Record<string, GlossaryEntry[]>)[letter] ?? []).map(withSport('football')).filter(shown);
            let records = football?.length || basketball.length ? [...(football ?? []), ...basketball] : undefined;
            if (records) {
                // Leaderboard links in the copy are written as /year/{season}/... so
                // the JSON never goes stale; resolve to the latest finished season here.
                const coachesPublic = FLAGS['coaches'] === 'on';
                let copyRec = records
                    .map((r) => (coachesPublic ? r : withoutCoachBoards(r)))
                    .map((r) => ({ ...r, definition: r.definition.replaceAll('{season}', String(METRIC_YEAR)) }))
                    .map((r) => withPlusMarks(r));
                copyRec.sort((a, b) => {
                    return a.term.localeCompare(b.term)
                });
                glossary.set(letter, copyRec);
            }
        });

        console.info(`Loaded glossary for ${glossary.size} letters`)
    } catch (err) {
        console.error(`ERROR while loading glossary: ${err}`)
    }
    return glossary;
}
