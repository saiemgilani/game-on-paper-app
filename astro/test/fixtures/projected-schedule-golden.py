"""Independent Σp for the CFBE-3 golden test (not the TS code): margin = 40.3653*(home-away) + 2.7625 off neutral, p = Phi(m/17.1504)."""
import json, math, sys
from datetime import datetime, timezone
fx = json.load(open(sys.argv[1]))
Phi = lambda x: 0.5 * (1 + math.erf(x / math.sqrt(2)))
def run(season, now_iso, max_week=None):
    now = datetime.fromisoformat(now_iso.replace("Z", "+00:00")).timestamp() * 1000
    d = fx[season]; net = {r["team_id"]: r["net_adj_epa"] for r in d["summaries"] if r["net_adj_epa"] is not None}
    for t, evs in d["events"].items():
        t = int(t); w = l = 0; ps = []; fav = 0
        for g in evs:
            start = datetime.fromisoformat(g["start_date"].replace("Z", "+00:00")).timestamp() * 1000
            final = g["completed"] and g["home_points"] is not None and start <= now
            if final:
                ts, os_ = (g["home_points"], g["away_points"]) if g["home_id"] == t else (g["away_points"], g["home_points"])
                w += ts > os_; l += ts < os_; continue
            if start < now - 86400000: continue
            o = g["away_id"] if g["home_id"] == t else g["home_id"]
            if o not in net: continue
            hm = 40.3653 * ((net[t] if g["home_id"] == t else net[o]) - (net[o] if g["home_id"] == t else net[t])) + (0 if g["neutral_site"] else 2.7625)
            m = hm if g["home_id"] == t else -hm
            ps.append(Phi(m / 17.1504)); fav += m > 0
        print(season, t, f"{w}-{l}", "remaining", len(ps), "sum_p", round(sum(ps), 6), "favourites", fav)
run("2026", "2026-12-01T12:00:00Z")
run("2025", "2025-10-13T12:00:00Z")
