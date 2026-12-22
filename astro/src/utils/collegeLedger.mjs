// Compare the same public ledger in the release bridge and the independent
// Data API samples. Do not accept a truncated or duplicated season as rated.
export const ledgerColumns = ['season', 'team_id', 'game_id', 'date', 'opp_team_id', 'opponent', 'is_home',
    'neutral_site', 'off_eff', 'def_eff', 'home_term', 'opp_adj_em', 'game_adj_em', 'games', 'adj_em', 'loo_influence'];

export function wholeLedger(data, season, team) {
    const near = (a, b) => Math.abs(a - b) <= 1e-6;
    return data.length > 0 && data.length < 60 &&
        data.every(row => row?.season === season && String(row.team_id) === String(team) &&
            ledgerColumns.every(key => Object.hasOwn(row, key)) &&
            /^[1-9]\d*$/.test(String(row.game_id)) && /^[1-9]\d*$/.test(String(row.opp_team_id)) &&
            typeof row.date === 'string' && Number.isFinite(Date.parse(row.date)) &&
            typeof row.is_home === 'boolean' && typeof row.neutral_site === 'boolean' &&
            (row.opponent === null || typeof row.opponent === 'string') &&
            (row.loo_influence === null || Number.isFinite(row.loo_influence)) &&
            [row.off_eff, row.def_eff, row.home_term, row.opp_adj_em, row.game_adj_em, row.adj_em].every(Number.isFinite) &&
            row.games === data.length && near(row.adj_em, data[0].adj_em) &&
            near(row.off_eff - row.def_eff + row.opp_adj_em - row.home_term, row.game_adj_em)) &&
        new Set(data.map(row => String(row.game_id))).size === data.length &&
        near(data.reduce((sum, row) => sum + row.game_adj_em, 0) / data.length, data[0].adj_em);
}
