"""Build the list behind /honors (astro/src/static/cfb-honors.json).

Everything through the book's last season comes from the NCAA's official record book, "Award Winners and All-Americans" (public PDF). Its
consensus All-Americans are printed twice, by year and by school: the by-school list is read, every selection is looked up in the by-year
list, and the two are made to agree through the corrections below. The winners of the season after the book are typed in from news reports.

    curl -o awards.pdf https://s3.amazonaws.com/fs.ncaa.org/Docs/stats/football_records/Awards.pdf
    pdftotext -raw awards.pdf awards.txt
    uv run python tools/build_cfb_honors.py awards.txt <cfb_team_info parquet> --out ../astro/src/static/cfb-honors.json
"""

import argparse
import json
import re
from pathlib import Path

import polars as pl

#: the first season the NCAA marks unanimous selections
UNANIMOUS_FROM = 1924
#: (key, the page's name, what it is for, the first line of the book's table, the position it is limited to)
AWARDS = [
    ("heisman", "Heisman Trophy", "Outstanding player", "1935 *Jay Berwanger, Chicago, HB 84", None),
    ("maxwell", "Maxwell Award", "Outstanding player", "1937 Clint Frank, Yale, HB", None),
    ("camp", "Walter Camp Award", "Outstanding player", "1967 O.J. Simpson, Southern California, RB", None),
    ("ap", "AP Player of the Year", "Outstanding player", "1998 Ricky Williams, Texas, RB", None),
    ("obrien", "Davey O'Brien Award", "Quarterback, since 1981", "1977 Earl Campbell, Texas, RB", None),
    ("unitas", "Johnny Unitas Golden Arm Award", "Upperclass quarterback", "1987 Don McPherson, Syracuse", "QB"),
    ("walker", "Doak Walker Award", "Running back", "1990 Greg Lewis, Washington", "RB"),
    ("biletnikoff", "Biletnikoff Award", "Receiver", "1994 Bobby Engram, Penn St.", None),
    ("mackey", "John Mackey Award", "Tight end", "2000 Tim Stratton, Purdue", "TE"),
    ("outland", "Outland Trophy", "Interior lineman", "1946 George Connor, Notre Dame, T", None),
    ("lombardi", "Lombardi Award", "Lineman or linebacker", "1970 Jim Stillwagon, Ohio St., MG", None),
    ("rimington", "Rimington Trophy", "Center", "2000 Dominic Raiola, Nebraska", "C"),
    ("bednarik", "Bednarik Award", "Defensive player", "1995 Pat Fitzgerald, Northwestern", None),
    ("nagurski", "Nagurski Trophy", "Defensive player", "1993 Rob Waldrop, Arizona, DL", None),
    ("butkus", "Butkus Award", "Linebacker", "1985 Brian Bosworth, Oklahoma", "LB"),
    ("thorpe", "Jim Thorpe Award", "Defensive back", "1986 Thomas Everett, Baylor", "DB"),
    ("groza", "Lou Groza Award", "Kicker", "1992 Joe Allison, Memphis", "K"),
    ("guy", "Ray Guy Award", "Punter", "2000 Kevin Stemke, Wisconsin", "P"),
]
#: a line of the Biletnikoff table that the book repeats inside the Bednarik one (told by its first winner)
MISPLACED = (("Pat Fitzgerald", "Northwestern"), "2013 Brandin Cooks, Oregon St.")
#: one spelling for a player the book spells two ways
NAMES = {
    "Adoree Jackson": "Adoree' Jackson",
    "Bill Brooks": "Bud Brooks",
    "Brad Van Pelt": "Brad VanPelt",
    "Christopher Dunn": "Chris Dunn",
    "John Lujack": "Johnny Lujack",
    "Kenneth Walker": "Kenneth Walker III",
    "Ollie Gordon": "Ollie Gordon II",
    "Rich Lucas": "Richie Lucas",
    "Taylor Matakevich": "Tyler Matakevich",
    "Tommy Frazier": "Tommie Frazier",
    "Will Andreson Jr.": "Will Anderson Jr.",
}
#: the winners the book prints under another of the same season
TIES = {"Rickey Dixon": 1987, "Ben Wilkerson": 2004}
#: the book prints its last Heisman vote as a table of its own ("1. *Fernando Mendoze, Indiana, QB 643 ...")
BOOK_HEISMAN = (2025, "Fernando Mendoza", "Indiana", "QB")
#: the season after the book. Each is in the AP's list of Dec 11, 2026 (wtop.com, thescore.com) or, for the Heisman, AP, Unitas and
#: Lombardi, in the award's own announcement (heisman.com, AP, on3.com, texaslonghorns.com)
LATEST = 2026
LATEST_WINNERS = {
    "heisman": ("Jeremiah Smith", "Ohio State", "WR"),
    "maxwell": ("Jeremiah Smith", "Ohio State", "WR"),
    "camp": ("Jeremiah Smith", "Ohio State", "WR"),
    "ap": ("Jeremiah Smith", "Ohio State", "WR"),
    "obrien": ("Devon Dampier", "Utah", "QB"),
    "unitas": ("CJ Carr", "Notre Dame", "QB"),
    "walker": ("Aiden Flora", "Iowa State", "RB"),
    "biletnikoff": ("Jeremiah Smith", "Ohio State", "WR"),
    "mackey": ("Luke Reynolds", "Virginia Tech", "TE"),
    "outland": ("Xavier Gilliam", "Tennessee", "DL"),
    "lombardi": ("Colin Simmons", "Texas", "DE"),
    "rimington": ("Anthony Boswell", "Houston", "C"),
    "bednarik": ("Chris Cole", "Georgia", "LB"),
    "nagurski": ("Colin Simmons", "Texas", "DE"),
    "butkus": ("Chris Cole", "Georgia", "LB"),
    "thorpe": ("Jelani McDonald", "Texas", "DB"),
    "groza": ("Nolan Hauser", "Clemson", "K"),
    "guy": ("Tyler White", "Texas A&M", "P"),
}
#: the book's school name (lower case, "St." spelled out) where it is not our table's `school`
SCHOOLS = {
    "army west point": "Army",
    "fla. atlantic": "Florida Atlantic",
    "hawaii": "Hawai'i",
    "masachusetts": "Massachusetts",
    "miami (fl)": "Miami",
    "miami (fla.)": "Miami",
    "niu": "Northern Illinois",
    "northern ill.": "Northern Illinois",
    "penn": "Pennsylvania",
    "san jose state": "San José State",
    "south fla.": "South Florida",
    "southern california": "USC",
    "southern cal": "USC",
    "uchicago": "Chicago",
    "wash. & jeff.": "Washington & Jefferson",
    "western ky.": "Western Kentucky",
    "western mich.": "Western Michigan",
}
#: schools ESPN has no team for
NO_TEAM = {"carlisle": "Carlisle", "marquette": "Marquette", "nyu": "NYU", "santa clara": "Santa Clara", "st. mary's (ca)": "Saint Mary's"}
#: by-school rows the by-year list (and, for the unanimous marks, a second published list) shows to be misprints:
#: (school, year, name) -> what changes
FIXES = {
    ("ALABAMA", 2016, "Cam Robinson"): {"pos": "OL"},
    ("ALABAMA", 2020, "Parrick Surtain II"): {"name": "Patrick Surtain II"},
    ("ARIZONA ST.", 1996, "Juan Rogue"): {"name": "Juan Roque"},
    ("CALIFORNIA", 2014, "Vic Beasley"): {"drop": True},
    ("FLORIDA", 2015, "Vernon Hargreaves, III"): {"name": "Vernon Hargreaves III"},
    ("LSU", 1959, "Billy Cannon"): {"unanimous": True},
    ("MICHIGAN", 1969, "Jim Mandich"): {"unanimous": False},
    ("MICHIGAN ST.", 1965, "George Webster"): {"unanimous": False},
    ("MICHIGAN ST.", 1988, "Tony Mandarich"): {"unanimous": True},
    ("NEBRASKA", 2009, "Ndamukong Suh"): {"unanimous": True},
    ("NOTRE DAME", 2017, "Mike McGlinchy"): {"name": "Mike McGlinchey"},
    ("OLE MISS", 1959, "Charlie Flowers"): {"unanimous": True},
    ("PENN ST.", 2017, "Saquon Barkley"): {"unanimous": False},
    ("STANFORD", 2013, "Ty Montgomery,KR/AP"): {"name": "Ty Montgomery", "pos": "KR/AP"},
    ("TEXAS A&M", 2016, "Myles Garrett"): {"unanimous": True},
    ("UCLA", 1995, "Bjorn Merten"): {"year": 1993},
    ("UCLA", 1995, "Jamir Miller"): {"year": 1993},
    ("YALE", 1897, "Burr Chamberlin"): {"name": "Burr Chamberlain"},
    ("YALE", 1898, "Burr Chamberlin"): {"name": "Burr Chamberlain"},
    ("YALE", 1936, "Larry Kelley"): {"unanimous": True},
}
#: in the by-year list and missing from the by-school one
MISSING = [("HARVARD", 1914, "Stanley Pennock", "G")]
#: rows the by-year list spells another way (the by-school spelling is the right one, or a page break splits the name)
YEAR_SPELLINGS = {
    "Antoine Cason", "Louis Merillat", "Spencer Drango", "Byron White", "Roberto Aguayo", "David Jaynes", "Rob Lytle", "Tripp Welborne",
    "Napoleon McCallum", "Jim White", "Elmer Willhoite", "Paul Dawson", "Quentin Jammer", "John David Crow",
}  # fmt: skip


def player_name(text: str) -> str:
    """A player's name in one spelling."""
    name = text.replace("’", "'").lstrip("- ")
    return NAMES.get(name, name)


def letters(text: str) -> str:
    """Lower case letters only: the PDF breaks words over lines."""
    return re.sub(r"[^a-z]", "", text.lower())


def read_years(lines: list[str]) -> dict[int, str]:
    """The by-year list: each season's text."""
    end = lines.index("AIR FORCE (5)")
    out: dict[int, str] = {}
    year = None
    for line in lines[lines.index("indicated by (*).") : end]:
        if re.fullmatch(r"(18|19|20)\d\d", line):
            year = int(line)
        elif year is not None:
            out[year] = out.get(year, "") + line
    return out


def read_schools(lines: list[str]) -> list[dict]:
    """The by-school list, as printed: {school, year, unanimous, name, pos}."""
    out: list[dict] = []
    school, left, year = "", 0, None
    for line in lines[lines.index("AIR FORCE (5)") :]:
        head = re.fullmatch(r"([A-Z][A-Z &.'()’\-]+?) \((\d+)\)", line)
        if head:
            school, left, year = head[1], int(head[2]), None
            continue
        if school == "YALE" and left == 0:
            break
        if not line or "Consensus All-Americans by School" in line or re.match(r"\d+ Consensus", line):
            continue
        row = re.fullmatch(r"(?:(\d{4}) )?(\*? ?)(.+?)(?:, ([A-Z/\-a-z]+))?", line)
        if row is None:
            raise ValueError(f"cannot read {school}: {line}")
        year = int(row[1]) if row[1] else year
        out.append({"school": school, "year": year, "unanimous": "*" in row[2], "name": row[3].strip(" *-"), "pos": row[4]})
        left -= 1
    return out


def corrected(rows: list[dict], years: dict[int, str]) -> list[dict]:
    """The by-school rows after FIXES and MISSING, each one found in its season of the by-year list."""
    unused = set(FIXES)
    for row in rows:
        key = (row["school"], row["year"], row["name"])
        if key in FIXES:
            unused.discard(key)
            row.update(FIXES[key])
    if unused:
        raise ValueError(f"corrections for rows the book no longer has: {sorted(unused)}")
    rows = [r for r in rows if not r.get("drop")]
    rows += [{"school": s, "year": y, "unanimous": False, "name": n, "pos": p} for s, y, n, p in MISSING]
    lost = [r for r in rows if letters(r["name"]) not in letters(years[r["year"]]) and r["name"] not in YEAR_SPELLINGS]
    if lost:
        raise ValueError(f"not in the by-year list: {lost}")
    if early := [r for r in rows if r["unanimous"] and r["year"] < UNANIMOUS_FROM]:
        raise ValueError(f"unanimous before {UNANIMOUS_FROM}: {early}")
    return rows


def read_award(lines: list[str], first: str) -> list[tuple[int, str, str, str | None]]:
    """One award's winners: (year, player, school, position). A line without a year is that season's second winner."""
    out: list[tuple[int, str, str, str | None]] = []
    start = next(i for i, line in enumerate(lines) if line == first and lines[i - 1].startswith("Year Player"))
    for line in lines[start:]:
        if line.startswith("Year Player") or (out and out[0][1:3] == MISPLACED[0] and line == MISPLACED[1]) or re.search(r"National Award Winners", line):
            continue
        row = re.fullmatch(r"(?:(\d{4}) )?[*†#^ ]*([^,]+(?:, (?:Jr\.|III))?), ([^,]+?)\.{0,2}(?:, ([A-Z/\-]+))?(?: [\d,]+)?", line)
        if out and (row is None or (row[1] and int(row[1]) <= out[-1][0])):
            if first.startswith("1935 ") and not re.match(r"\d{4} ", line):
                continue
            break
        if row is None:
            raise ValueError(f"cannot read {line}")
        if row[1] is None and first.startswith("1935 "):
            continue
        # a season's second winner sits on a line without a year; prose under the table does not start a name
        if row[1] is None and out[-1][0] != TIES.get(row[2]):
            break
        out.append((int(row[1] or out[-1][0]), row[2], row[3], row[4]))
    return out


def main() -> None:
    """Write the list."""
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("book", type=Path)
    parser.add_argument("teams", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    lines = [line.strip() for line in args.book.read_text().replace("\f", "").splitlines()]
    info = pl.read_parquet(args.teams).select("school", "team_id", "classification")
    teams = {school.lower(): (school, team_id, level) for school, team_id, level in info.iter_rows()}
    schools: dict[str, list] = {}

    def school_of(name: str) -> str:
        key = re.sub(r"\bst\.?$", "state", name.lower().replace("’", "'").strip())
        if key in NO_TEAM:
            schools.setdefault(NO_TEAM[key], [None, False])
            return NO_TEAM[key]
        school, team_id, level = teams[SCHOOLS.get(key, key).lower()]
        schools.setdefault(school, [team_id, level == "fbs"])
        return school

    years = read_years(lines)
    picks = corrected(read_schools(lines), years)
    through = max(years)
    all_americans = sorted((r["year"], school_of(r["school"]), player_name(r["name"]), r["pos"], r["unanimous"]) for r in picks)
    awards = []
    for key, name, given_for, first, position in AWARDS:
        winners = read_award(lines, first)
        if key == "heisman":
            winners.append(BOOK_HEISMAN)
        seasons = [w[0] for w in winners]
        if gaps := set(range(seasons[0], through + 1)) - set(seasons):
            raise ValueError(f"{name}: no winner for {sorted(gaps)}")
        rows = [(y, school_of(s), player_name(p), pos or position) for y, p, s, pos in winners]
        player, school, pos = LATEST_WINNERS[key]
        awards.append({"key": key, "name": name, "for": given_for, "rows": [*rows, (LATEST, school_of(school), player, pos)]})
    order = sorted(schools)
    at = {s: i for i, s in enumerate(order)}
    dump = lambda value: json.dumps(value, ensure_ascii=False, separators=(",", ":"))  # noqa: E731
    text = ",\n".join(
        [
            f'"through":{through},"latest":{LATEST}',
            f'"schools":{dump([[s, *schools[s]] for s in order])}',
            '"awards":['
            + ",\n".join(dump({**a, "rows": [[y, at[s], *rest] for y, s, *rest in a["rows"]]}) for a in awards)
            + "]",
            f'"allAmericans":{dump([[y, at[s], n, p, *([1] if u else [])] for y, s, n, p, u in all_americans])}',
        ]
    )
    args.out.write_text(f"{{{text}}}\n")
    print(f"{len(all_americans)} All-Americans at {len({r[1] for r in all_americans})} schools, {sum(r[4] for r in all_americans)} unanimous")
    print({a["key"]: (len(a["rows"]), a["rows"][0][0]) for a in awards})
    print(f"{args.out.stat().st_size} bytes; {sum(1 for v in schools.values() if v[0] is None)} schools without a team")


if __name__ == "__main__":
    main()
