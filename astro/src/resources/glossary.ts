// import logger from '../../utils/logger.js';
import glossaryRaw from '../static/glossary.json' with { type: 'json' };
import basketballRaw from '../static/glossary-basketball.json' with { type: 'json' };
import { METRIC_YEAR } from '../utils/constants';
import { FLAGS } from '../utils/features';
import { BASKETBALL_LEAGUES, LEAGUES, type League } from '../utils/league';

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

/** The glossary's two vocabularies: the football leagues (cfb, nfl) share one, the basketball leagues the other. */
export type GlossarySport = 'football' | 'basketball';
export const GLOSSARY_SPORTS: readonly GlossarySport[] = ['football', 'basketball'];
export const sportOf = (league: League): GlossarySport => (LEAGUES[league].sport === 'football' ? 'football' : 'basketball');

export interface GlossaryEntry {
	term: string;
	definition: string;
	source: string;
	/** a preview flag the entry belongs to: the prerendered glossary leaves it out until that flag is 'on' */
	flag?: string;
	/** the sports the term is used in; set by the file it comes from (glossary.json football, glossary-basketball.json
	 *  basketball), or in the entry for a term both use */
	sports?: GlossarySport[];
	/** the leagues whose pages show the term (default: every league of its sports); the prerendered glossary carries
	 *  it once one of them is public, so a term never shows before the pages it explains */
	leagues?: League[];
	/** where the term differs by league, one line each (e.g. a pace per 48 minutes in the NBA, per 40 in college) */
	leagueNotes?: Partial<Record<League, string>>;
}
type Glossary = Map<string, GlossaryEntry[]>;
const ALPHABET = ["A","B","C","D","E","F","G","H","I","J","K","L","M","N","O","P","Q","R","S","T","U","V","W","X","Y","Z"];

const SPORT_LEAGUES: Record<GlossarySport, readonly League[]> = { football: ['cfb', 'nfl'], basketball: BASKETBALL_LEAGUES };
/** the entry, with its sports and leagues spelled out (`sport` is the file it came from) */
const withSport = (sport: GlossarySport) => (r: GlossaryEntry): GlossaryEntry => {
    const sports = r.sports ?? [sport];
    return { ...r, sports, leagues: r.leagues ?? sports.flatMap((s) => SPORT_LEAGUES[s]) };
};
/** public when one of its leagues is: cfb has no flag, every other league is its own flag */
const leaguePublic = (r: GlossaryEntry) => (r.leagues ?? []).some((lg) => lg === 'cfb' || FLAGS[lg] === 'on');

// `withFlagged`: keep every flagged entry whatever its flag's state -- metric help reads them, since it renders
// only beside a column its flag already shows to this viewer. The glossary page prerenders, so it keeps the default.
// A league's terms work the same way: on the page once one of its leagues is public, always for metric help.
export function generateGlossaryItems(withFlagged = false): Glossary {
    let glossary: Glossary = new Map<string, GlossaryEntry[]>();
    try {
        console.info(`Loading glossary...`)
        const shown = (r: GlossaryEntry) => (!r.flag || withFlagged || FLAGS[r.flag] === 'on') && (withFlagged || leaguePublic(r));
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
let sportsMemo: Set<GlossarySport> | undefined;
/** The sports the prerendered glossary carries terms for (a sport's terms join once one of its leagues is public).
 *  Memoized: it follows the build's flag states, which never change at run time, and the Header reads it per request. */
export function glossarySports(): Set<GlossarySport> {
    return (sportsMemo ??= new Set([...generateGlossaryItems().values()].flat().flatMap((e) => e.sports ?? [])));
}

/**
 * The Header's Tools > Glossary link from a league's pages. While the glossary holds one sport it is the plain page;
 * once it holds both, it opens filtered to the league's sport (`#sport=`, read in the browser: the page prerenders,
 * and a fragment keeps one canonical URL and one cache entry). Clearing the filter shows every term.
 */
export function glossaryNavHref(league: League, sports: Set<GlossarySport> = glossarySports()): string {
    return sports.size > 1 ? `/glossary/#sport=${sportOf(league)}` : '/glossary';
}
