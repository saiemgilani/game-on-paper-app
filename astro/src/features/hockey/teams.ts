/** The NHL's teams by the three-letter code our release files carry, each with its ESPN logo file. Moved clubs keep the code and name of the season. */
export interface NhlTeam { code: string; name: string; logo: string }

const TEAMS: Record<string, { name: string; logo: string }> = {
    ANA: { name: 'Anaheim Ducks', logo: 'ana' },
    ARI: { name: 'Arizona Coyotes', logo: 'ari' },
    ATL: { name: 'Atlanta Thrashers', logo: 'atl' },
    BOS: { name: 'Boston Bruins', logo: 'bos' },
    BUF: { name: 'Buffalo Sabres', logo: 'buf' },
    CAR: { name: 'Carolina Hurricanes', logo: 'car' },
    CBJ: { name: 'Columbus Blue Jackets', logo: 'cbj' },
    CGY: { name: 'Calgary Flames', logo: 'cgy' },
    CHI: { name: 'Chicago Blackhawks', logo: 'chi' },
    COL: { name: 'Colorado Avalanche', logo: 'col' },
    DAL: { name: 'Dallas Stars', logo: 'dal' },
    DET: { name: 'Detroit Red Wings', logo: 'det' },
    EDM: { name: 'Edmonton Oilers', logo: 'edm' },
    FLA: { name: 'Florida Panthers', logo: 'fla' },
    LAK: { name: 'Los Angeles Kings', logo: 'la' },
    MIN: { name: 'Minnesota Wild', logo: 'min' },
    MTL: { name: 'Montreal Canadiens', logo: 'mtl' },
    NJD: { name: 'New Jersey Devils', logo: 'nj' },
    NSH: { name: 'Nashville Predators', logo: 'nsh' },
    NYI: { name: 'New York Islanders', logo: 'nyi' },
    NYR: { name: 'New York Rangers', logo: 'nyr' },
    OTT: { name: 'Ottawa Senators', logo: 'ott' },
    PHI: { name: 'Philadelphia Flyers', logo: 'phi' },
    PHX: { name: 'Phoenix Coyotes', logo: 'phx' },
    PIT: { name: 'Pittsburgh Penguins', logo: 'pit' },
    SEA: { name: 'Seattle Kraken', logo: 'sea' },
    SJS: { name: 'San Jose Sharks', logo: 'sj' },
    STL: { name: 'St. Louis Blues', logo: 'stl' },
    TBL: { name: 'Tampa Bay Lightning', logo: 'tb' },
    TOR: { name: 'Toronto Maple Leafs', logo: 'tor' },
    UTA: { name: 'Utah Mammoth', logo: 'utah' },
    VAN: { name: 'Vancouver Canucks', logo: 'van' },
    VGK: { name: 'Vegas Golden Knights', logo: 'vgk' },
    WPG: { name: 'Winnipeg Jets', logo: 'wpg' },
    WSH: { name: 'Washington Capitals', logo: 'wsh' },
};

/** The club played its first season in Utah, 2024-25, without a nickname. */
const UTAH_FIRST_SEASON = 2025;

export function nhlTeam(code: string, season?: number): NhlTeam {
    const t = TEAMS[code];
    if (!t) return { code, name: code, logo: '' };
    return { code, name: code === 'UTA' && season === UTAH_FIRST_SEASON ? 'Utah Hockey Club' : t.name, logo: t.logo };
}

export const isNhlTeam = (code: string) => Object.hasOwn(TEAMS, code);
