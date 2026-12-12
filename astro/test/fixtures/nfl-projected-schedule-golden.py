"""Goldens for nflProjectedScheduleSlate.test.ts, apart from the TypeScript under test (ACC-2026-0361).

From projected-schedule-nfl-2026.json and scoreboard-nfl-2026-w13.json.gz, with the NFL fit's constants
(NFL_PREGAME_PREDICTION): the slope by the fewer of the two teams' valid_games, 2.1231 to the home team off a neutral
site, p = Phi(margin / 12.7683). Prints each remaining game, each team's record and sum of p as of 2026-12-12T12:00Z,
and the week-13 slate's order by |margin|. Run: python test/fixtures/nfl-projected-schedule-golden.py (from astro/).
"""
import gzip, json, math
from datetime import datetime, timezone

SLOPES = [(4, 5, 17.9739), (6, 8, 22.5217), (9, 99, 29.541)]
HFA, SD = 2.1231, 12.7683
fx = json.load(open('test/fixtures/projected-schedule-nfl-2026.json', encoding='utf-8'))
R = {str(r['team_id']): r for r in fx['summaries']}


def home_margin(h, a, neutral):
    k = next(s for lo, hi, s in SLOPES if lo <= min(h['valid_games'], a['valid_games']) <= hi)
    return k * (h['net_adj_epa'] - a['net_adj_epa']) + (0 if neutral else HFA)


def ts(s):
    return datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp()


now = datetime(2026, 12, 12, 12, tzinfo=timezone.utc).timestamp()
for t, rows in fx['events'].items():
    w = l = n = 0
    sp = 0.0
    for g in sorted(rows, key=lambda g: ts(g['start_date'])):
        home = str(g['home_id']) == t
        if g['completed'] and g['home_points'] is not None and ts(g['start_date']) <= now:
            us, them = (g['home_points'], g['away_points']) if home else (g['away_points'], g['home_points'])
            w += us > them
            l += us < them
            continue
        if ts(g['start_date']) < now - 86400:
            continue
        m = home_margin(R[str(g['home_id'])], R[str(g['away_id'])], g['neutral_site'])
        m = m if home else -m
        p = 0.5 * (1 + math.erf(m / SD / math.sqrt(2)))
        sp += p
        n += 1
        print(t, 'week', g['week'], 'margin', round(m, 4), 'p', round(p, 6))
    print('team', t, f'{w}-{l}', n, 'to play, sum p', round(sp, 6))

slate = json.loads(gzip.open('test/fixtures/scoreboard-nfl-2026-w13.json.gz').read())
order = []
for e in slate:
    c = e['competitions'][0]
    s = {x['homeAway']: str(x['id']) for x in c['competitors']}
    order.append((str(e['id']), abs(home_margin(R[s['home']], R[s['away']], c.get('neutralSite')))))
print('closest margin first', [i for i, _ in sorted(order, key=lambda t: t[1])])
