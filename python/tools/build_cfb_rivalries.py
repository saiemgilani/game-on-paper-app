"""Build the rivalry list behind /rivalries (astro/src/static/cfb-rivalries.json).

Names, trophies and first meetings come from Wikipedia's "List of NCAA college football rivalry games" (CC BY-SA 4.0, credited on the page).
Only rivalries between two FBS teams that have a name of their own or a trophy are kept. Every result comes from the public `cfb_schedules`
release (2001 on), through `--through`; the page reads later seasons itself.

    curl -o rivalries.txt 'https://en.wikipedia.org/w/index.php?title=List_of_NCAA_college_football_rivalry_games&action=raw'
    uv run python tools/build_cfb_rivalries.py rivalries.txt <schedules dir> <cfb_team_info parquet> --through 2025 \
        --out ../astro/src/static/cfb-rivalries.json
"""

import argparse
import json
import re
from pathlib import Path

import polars as pl

SECTION = "==NCAA Division I Football Bowl Subdivision=="
#: Wikipedia's article name for a team, where it is not our table's `school`
ALIASES = {
    "Appalachian State": "App State",
    "Hawaii": "Hawai'i",
    "San José State": "San José State",
    "Miami (FL)": "Miami",
    "UMass": "Massachusetts",
    "Louisiana–Monroe": "UL Monroe",
    "Louisiana-Monroe": "UL Monroe",
    "FIU": "Florida International",
    "Southern Mississippi": "Southern Miss",
}


def plain(text: str) -> str:
    """Wikitext without links, references, templates, notes and italics."""
    text = re.sub(r"<ref[^>]*/>|<ref.*?</ref>|<!--.*?-->|\{\{[^{}]*\}\}", "", text)
    text = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", text)
    text = re.sub(r"<br ?/?>", " / ", text)
    return re.sub(r"<[^>]+>|''+", "", text).strip()


def split_fields(line: str) -> list[str]:
    """A `{{Trophy game|...}}` line's fields: pipes inside links and templates do not count."""
    body, out, depth = line.strip()[len("{{Trophy game|") : -2], [""], 0
    i = 0
    while i < len(body):
        two = body[i : i + 2]
        if two in ("[[", "{{", "]]", "}}"):
            depth += 1 if two in ("[[", "{{") else -1
            out[-1] += two
            i += 2
            continue
        if body[i] == "|" and depth == 0:
            out.append("")
        else:
            out[-1] += body[i]
        i += 1
    return out


def read_list(text: str) -> list[dict]:
    """The FBS section's rivalries, in its order."""
    part = text.split(SECTION, 1)[1].split("\n==", 1)[0]
    rows = []
    for line in part.splitlines():
        if not line.startswith("{{Trophy game|"):
            continue
        name, trophy, a, b, first = (plain(f) for f in split_fields(line)[:5])
        year = re.search(r"\d{4}", first)
        rows.append({"name": name, "trophy": trophy or None, "a": a, "b": b, "first": int(year[0]) if year else None})
    return rows


def main() -> None:
    """Write the list."""
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("wikitext", type=Path)
    parser.add_argument("schedules", type=Path)
    parser.add_argument("teams", type=Path)
    parser.add_argument("--through", type=int, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    c = pl.col
    info = pl.read_parquet(args.teams).filter(c("classification") == "fbs")
    ids = dict(zip(info["school"].to_list(), info["team_id"].to_list(), strict=True))
    files = [f for f in sorted(args.schedules.glob("cfb_schedules_*.parquet")) if int(f.stem[-4:]) <= args.through]
    columns = ["game_id", "season", "start_date", "completed", "home_id", "away_id", "home_points", "away_points"]
    games = (
        pl.concat([pl.read_parquet(f).select(columns) for f in files], how="vertical_relaxed")
        .filter(c("completed") & (c("home_points") + c("away_points") > 0))
        .unique("game_id")
        .sort("start_date")
    )
    out, unknown = [], []
    for row in read_list(args.wikitext.read_text()):
        # "Alabama–Georgia" is no name of its own
        named = re.sub(r" \([A-Z]+\)", "", row["name"]) != re.sub(r" \([A-Z]+\)", "", f"{row['a']}–{row['b']}")
        a, b = (ids.get(ALIASES.get(t, t)) for t in (row["a"], row["b"]))
        if a is None or b is None:
            unknown.append(f"{row['a']} / {row['b']}")
            continue
        if not named and not row["trophy"]:
            continue
        meetings, last_day = [], None
        pair = games.filter(c("home_id").is_in([a, b]) & c("away_id").is_in([a, b]))
        for g in pair.iter_rows(named=True):
            day = pl.Series([g["start_date"][:10]]).str.to_date()[0]
            # a few games are in the table under two ids, a day apart at most
            if last_day is not None and (day - last_day).days <= 1:
                continue
            last_day = day
            mine, theirs = (g["home_points"], g["away_points"]) if g["home_id"] == a else (g["away_points"], g["home_points"])
            meetings.append([g["season"], mine, theirs, g["game_id"]])
        out.append({"name": row["name"] if named else None, "trophy": row["trophy"], "a": a, "b": b, "first": row["first"], "games": meetings})
    text = ",\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in out)
    args.out.write_text(f'{{"through":{args.through},"rivalries":[\n{text}\n]}}\n')
    print(f"{len(out)} rivalries, {sum(len(r['games']) for r in out)} games, {args.out.stat().st_size} bytes; not matched: {unknown}")


if __name__ == "__main__":
    main()
