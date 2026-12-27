"""Build the all-conference teams on /honors from Wikipedia. The table is private: it goes to R2 and never into this repository.

Wikipedia keeps each season's team on a page of its own ("2024 All-SEC football team") or in the conference's season article. Its live API turns
cloud machines away, so this reads the public monthly dump: the index names the block a page sits in, and only those blocks are fetched. The text
is CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/), so the table is too: keep it in its own file, credit Wikipedia and link the
pages wherever it is shown, say it was changed, and never mix another source's numbers into it.

Every pick has to name a school that was in the conference that season (the `cfb_schedules` release), and each selector's team has to be
the size of a team; anything else stops the build until SLIPS or OFF_SIZE says why. Rosters (`espn_cfb_rosters`)
check the names and schools, and a player with a passing, rushing or receiving row that season carries his ESPN id for the link to his page.

    uv run python tools/build_cfb_all_conference.py <work folder> --out <work folder>/cfb-all-conference.json
    npx wrangler r2 object put gop-pro/honors/cfb-all-conference.json --remote --content-type application/json --file <the file>

The second line changes the site: run it with the owner's yes. astro/src/resources/allConference.ts reads it, within six
hours of a change; a public page can stay cached for two days on top of that.

The work folder keeps the dump's index, the pages and the release files, so a second run reads nothing from the network. Delete it to start over
from a newer dump.
"""

import argparse
import bisect
import bz2
import html
import json
import re
import unicodedata
import urllib.request
from collections import Counter, defaultdict
from email.utils import parsedate_to_datetime
from pathlib import Path

import polars as pl

FIRST, LAST = 2004, 2025
DUMP = "https://dumps.wikimedia.org/enwiki/latest/enwiki-latest-pages-articles-multistream"
RELEASES = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download"
AGENT = {"User-Agent": "all-conference-build/1.0"}
#: key: (the page's name, the yearly page's conference, the season article's conference, the schedule's conference, seasons kept)
CONFERENCES = {
    "sec": ("SEC", ["SEC"], ["Southeastern Conference"], ["SEC"], range(2004, 2026)),
    "big-ten": ("Big Ten", ["Big Ten Conference"], ["Big Ten Conference"], ["Big Ten"], range(2004, 2026)),
    "acc": ("ACC", ["Atlantic Coast Conference"], ["Atlantic Coast Conference"], ["ACC"], range(2004, 2026)),
    "big-12": ("Big 12", ["Big 12 Conference"], ["Big 12 Conference"], ["Big 12"], range(2004, 2026)),
    "pac-12": (
        "Pac-12",
        ["Pacific-10 Conference", "Pac-12 Conference"],
        ["Pac-12 Conference"],
        ["Pac-10", "Pac-12"],
        range(2004, 2024),
    ),
    "big-east": ("Big East", ["Big East Conference"], ["Big East Conference"], ["Big East"], range(2004, 2013)),
    "american": (
        "American",
        [],
        ["American Athletic Conference", "American Conference"],
        ["American Athletic", "American"],
        range(2013, 2026),
    ),
    "mountain-west": (
        "Mountain West",
        [],
        ["Mountain West Conference", "Mountain West"],
        ["Mountain West"],
        range(2004, 2026),
    ),
    "sun-belt": ("Sun Belt", [], ["Sun Belt Conference"], ["Sun Belt"], range(2004, 2026)),
    "conference-usa": (
        "Conference USA",
        [],
        ["Conference USA"],
        ["Conference USA"],
        [y for y in range(2009, 2026) if y not in (2015, 2016)],
    ),
    # its 2011 and 2012 pages list a website's own teams, not the conference's
    "wac": ("WAC", [], ["Western Athletic Conference"], ["Western Athletic"], range(2009, 2011)),
    "mac": (
        "MAC",
        ["Mid-American Conference"],
        ["Mid-American Conference"],
        ["Mid-American"],
        range(2009, 2026),
    ),
}
#: the least share of the record book's consensus All-Americans to find on a first team: 544 of 562 on 2026-12-26
CONSENSUS_SHARE = 0.96
#: what the table lacks, as the page says it
GAPS = "Not covered: the WAC except 2009 and 2010, Conference USA and the MAC before 2009, and Conference USA in 2015 and 2016."
#: who picks a team that names its selectors. Other outlets' own teams (ESPN, Rivals) are left out
SELECTORS = {"Coaches": "C", "Media": "M", "AP": "A"}
TIERS = {"first": 1, "1st": 1, "second": 2, "2nd": 2, "third": 3, "3rd": 3}
#: a position as the pages write it, by its letters alone
POSITIONS = {
    "QB": "qb quarterback quarterbacks",
    "RB": "rb hb tb fb rbs runningback runningbacks fullback fullbacks back backs",
    "WR": "wr wrs widereceiver widereceivers receiver receivers slot",
    "TE": "te tightend tightends tightendsflex h hback teh",
    "T": "t ot lt rt tackle tackles offensivetackle offensivetackles",
    "G": "g og lg rg guard guards offensiveguard offensiveguards",
    "C": "c center centers",
    "OL": "ol offensiveline offensivelineman offensivelinemen linemen lineman",
    "DE": "de end ends defensiveend defensiveends edge",
    "DT": "dt nt ng defensivetackle defensivetackles noseguard nosetackle",
    "DL": "dl defensiveline defensivelineman defensivelinemen downlineman downlinemen downlineback",
    "LB": "lb ilb olb mlb linebacker linebackers insidelinebacker outsidelinebacker",
    "CB": "cb cornerback cornerbacks",
    "S": "s fs ss safety safeties freesafety strongsafety",
    "DB": "db defensiveback defensivebacks",
    "K": "k pk kicker kickers placekicker placekickers",
    "P": "p punter punters",
    "LS": "ls ds longsnapper longsnappers",
    "RS": "rs kr pr krpr ret returner returnspecialist returnspecialists kickreturner puntreturner kickoffreturnspecialist puntreturnspecialist "
    "kickreturnspecialist returnspecialistskr kickpuntreturner prkr krs prs",
    "AP": "ap allpurpose allpurposeback all-purpose allpurposereturnspecialist allpurposereturnspecialists returnspecialistsallpurpose rsap aprs "
    "allpurposeplayer apst flex offflex",
    "ST": "st sp spec specialist specialists specialteams specialteamsplayer specialteamer",
}
SPOT = {word: spot for spot, words in POSITIONS.items() for word in words.split()}
#: which side of the ball a spot and a roster position play on
OFFENSE = {"QB", "RB", "FB", "HB", "TB", "WR", "TE", "T", "G", "C", "OL", "OT", "OG"}
DEFENSE = {"DE", "DT", "DL", "NT", "LB", "ILB", "OLB", "CB", "S", "DB"}
#: the roster positions a spot can hold; a spot left out can be anyone
ROSTER = {
    "QB": {"QB"}, "RB": {"RB", "FB", "HB", "TB"}, "WR": {"WR"}, "TE": {"TE"},
    **dict.fromkeys(("T", "G", "C", "OL"), {"OL", "OT", "G", "C", "OG", "T"}),
    **dict.fromkeys(("DE", "DT", "DL"), {"DL", "DE", "DT", "NT", "LB"}),
    "LB": {"LB", "DE", "ILB", "OLB"}, **dict.fromkeys(("CB", "S", "DB"), {"DB", "CB", "S"}), "K": {"PK", "K", "P"}, "P": {"P", "PK", "K"},
}  # fmt: skip
#: a school as the pages write it where it is not a schedule name, by its letters alone
SCHOOLS = {
    "appalachianstate": "App State",
    "connecticut": "UConn",
    "fiu": "Florida International",
    "kstate": "Kansas State",
    "latech": "Louisiana Tech",
    "louisianalafayette": "Louisiana",
    "louisianamonroe": "UL Monroe",
    "miami": "Miami (OH)",
    "middletennesseestate": "Middle Tennessee",
    "missst": "Mississippi State",
    "northcarolinastate": "NC State",
    "temp": "Temple",
    "troystate": "Troy",
    "ullafayette": "Louisiana",
    "umass": "Massachusetts",
}
#: (page, what it says, what it should say): slips, each one checked against that season's rosters. A page that no longer says it stops the build
SLIPS = [
    ("2008 All-Big East Conference football team", "[[Kenny Britt]], Rutger (", "[[Kenny Britt]], Rutgers ("),
    ("2008 All-Big East Conference football team", "[[Pat McAfee]] (", "[[Pat McAfee]], West Virginia ("),
    ("2011 All-Pac-12 Conference football team", "|Jonathan Martin]] (", "|Jonathan Martin]], Stanford ("),
    ("2013 All-Pac-12 Conference football team", "Arizona St. (2nd)", "Arizona St. (Coaches-2)"),
    # no team given
    ("2013 All-Big Ten Conference football team", "* Mike Meyer, Iowa\n", ""),
    ("2015 American Athletic Conference football season", "[[Keyarris Garrett]], TUL<", "[[Keyarris Garrett]], TLSA<"),
    ("2016 Mid-American Conference football season", "Ju'Wuan Woodley Toledo", "Ju'Wuan Woodley, Toledo"),
    ("2019 Conference USA football season", "Jaylord Adams", "Jaylond Adams"),
    ("2019 All-Big Ten Conference football team", "[[Tariq Castro-Fields]], (", "[[Tariq Castro-Fields]], Penn State ("),
    ("2021 Sun Belt Conference football season", "Georgia State Panthers}}| State", "Georgia State Panthers}}| Georgia State"),
    ("2021 All-SEC football team", "Texas A&M, Ole Miss (", "Texas A&M ("),
    ("2024 All-SEC football team", "[[Dylan Sampson]] (Coaches-1)", "[[Dylan Sampson]], Tennessee (Coaches-1)"),
    # the punter's and the returner's labels are swapped
    (
        "2025 Mountain West Conference football season",
        '| PR\n| style="background:white" | Bryan Hansen',
        '| P\n| style="background:white" | Bryan Hansen',
    ),
    (
        "2025 Mountain West Conference football season",
        '| P\n| style="background:white" | Jordan Napier',
        '| PR\n| style="background:white" | Jordan Napier',
    ),
    ("2025 All-SEC football team", "[[Gunner Stockton]] (", "[[Gunner Stockton]], Georgia ("),
]
#: (conference, season, player) -> his school, where the page has him at another: each one is on that school's roster and not on the other's
MOVED = {
    ("mountain-west", 2010, "Tejay Johnson"): "TCU",
    ("mountain-west", 2014, "Terry Poole"): "San Diego State",
    ("sun-belt", 2017, "Blake Mack"): "Arkansas State",
    ("sun-belt", 2017, "Colby Gossett"): "App State",
    ("conference-usa", 2019, "Austin Watkins Jr."): "UAB",
    ("acc", 2022, "Sean Maginn"): "Wake Forest",
    ("mac", 2023, "Jhaylin Embry"): "Bowling Green",
    ("conference-usa", 2024, "Tre Stewart"): "Jacksonville State",
}
#: players missing from their school's roster file who share a name and position with someone at another
NAMESAKES = {("sec", 2021, "Jordan Davis")}
#: players whose spot and roster position are on different sides of the ball, each one looked up: they played both, moved, or the roster is wrong
BOTH_WAYS = {
    ("pac-12", 2014, "Shaq Thompson"),
    ("mountain-west", 2014, "Scott Harding"),
    ("big-12", 2017, "Joel Lanning"),
    ("pac-12", 2018, "Chuma Edoga"),
    ("sun-belt", 2019, "Hunter Atkinson"),
    ("big-12", 2022, "Dillon Doyle"),
    ("big-12", 2024, "Travis Hunter"),
}
#: teams the page has only begun: left out
UNFINISHED = {("sec", 2024, "Coaches", 3)}
#: (conference, season, selector, team) -> players, for a team of fewer than 22 or more than 33: what the page lists, ties and gaps included
OFF_SIZE = {
    ("sec", 2004, "AP", 2): 20,
    ("sec", 2006, "Coaches", 2): 36,
    ("big-ten", 2007, "Coaches", 2): 19,
    ("big-ten", 2007, "Media", 2): 19,
    ("mountain-west", 2019, "", 1): 34,
}


def letters(text: str) -> str:
    """Lower case letters and digits only, without accents."""
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]", "", text)


def name_key(name: str) -> str:
    """A player's name for matching: no accents, punctuation or suffix."""
    return letters(re.sub(r"(?i)[\s,]+(jr|sr|ii|iii|iv|v)\.?$", "", name.strip()))


def fetch(url: str, path: Path, headers: dict | None = None) -> bytes:
    """A file, kept in the work folder."""
    if not path.exists():
        with urllib.request.urlopen(urllib.request.Request(url, headers={**AGENT, **(headers or {})}), timeout=300) as r:
            path.write_bytes(r.read())
            if url.startswith(DUMP):
                stamp = parsedate_to_datetime(r.headers["Last-Modified"])
                (path.parent / "dump.txt").write_text(f"{stamp:%Y-%m}", encoding="utf-8")
    return path.read_bytes()


def titles(conference: str, season: int) -> list[str]:
    """The pages that can hold a team, best first."""
    _, own, articles, _, _ = CONFERENCES[conference]
    return [f"{season} All-{c} football team" for c in own] + [f"{season} {c} football season" for c in articles]


def read_pages(work: Path) -> dict[str, str]:
    """Every page a team can be on, as wikitext."""
    kept = work / "pages.json"
    if kept.exists():
        return json.loads(kept.read_text(encoding="utf-8"))
    want = {t for c, spec in CONFERENCES.items() for y in spec[4] for t in titles(c, y)}
    offsets, blocks = set(), defaultdict(set)
    for line in bz2.decompress(fetch(f"{DUMP}-index.txt.bz2", work / "index.bz2")).decode().rstrip("\n").split("\n"):
        at, _, title = line.split(":", 2)
        offsets.add(int(at))
        if html.unescape(title) in want:
            blocks[int(at)].add(html.unescape(title))
    order = sorted(offsets)
    pages = {}
    for at, names in sorted(blocks.items()):
        end = order[bisect.bisect_right(order, at)] - 1
        request = urllib.request.Request(f"{DUMP}.xml.bz2", headers={**AGENT, "Range": f"bytes={at}-{end}"})
        with urllib.request.urlopen(request, timeout=120) as r:
            block = bz2.decompress(r.read()).decode()
        for page in re.findall(r"(?s)<page>.*?</page>", block):
            head, text = re.search("<title>(.*?)</title>", page), re.search(r"(?s)<text[^>]*?(?:/>|>(.*?)</text>)", page)
            if head is None or text is None:
                raise ValueError(f"a page in the dump at byte {at} has no title or no text")
            if (title := html.unescape(head[1])) in names:
                pages[title] = html.unescape(text[1] or "")
    kept.write_text(json.dumps(pages, ensure_ascii=False), encoding="utf-8")
    return pages


def plain(text: str) -> str:
    """Wikitext with its references, links and templates turned into words."""
    text = re.sub(r"(?s)<!--.*?-->", "", text)
    text = re.sub(r"(?s)<ref[^>/]*/>|<ref.*?</ref>", "", text)
    text = re.sub(r"(?i)\{\{sortname\|([^|}]*)\|([^|}]*)[^}]*\}\}", r"\1 \2", text)
    text = re.sub(r"(?i)\{\{(?:center|nowrap|small|nobold)\|([^{}]*)\}\}", r"\1", text)
    text = re.sub(r"(?i)\{\{(?:tooltip|abbr)\|([^{}|]*)\|[^{}]*\}\}", r"\1", text)
    text = re.sub(r"(?i)\{\{[^{}|]*(?:style|color cell)\|[^{}]*\}\}", "", text)
    # some tables label a returner "RT", which is a right tackle everywhere else
    text = re.sub(r"\[\[[Rr]eturn(?: specialist|er)[^|\]]*\|RT\]\]", "RS", text)
    text = re.sub(r"\[\[(?:File|Image|Category):[^\]]*\]\]", "", text)
    text = re.sub(r"\[\[(?:[^|\]]*\|)?([^\]]*)\]\]", r"\1", text)
    text = re.sub(r"(?i)</?(?:small|nowiki|center|span|sup|b|i|font|u|big|div)\b[^>]*>", "", text)
    return text.replace("&nbsp;", " ").replace("’", "'").replace("ʻ", "'").replace("‘", "'")


def words(text: str) -> str:
    """One cell or line without its marks."""
    for _ in range(3):
        text = re.sub(r"\{\{[^{}]*\}\}", "", text)
    return re.sub(r"\s+", " ", re.sub(r"'{2,}", "", text)).strip()


def sections(text: str) -> list[tuple[str, str]]:
    """Each heading's path and the text down to the next heading of any level."""
    heads = [(m.start(), m.end(), len(m[1]), m[2].strip()) for m in re.finditer(r"(?m)^(=+)([^=\n]+)\1\s*$", text)]
    out, path = [], []
    for i, (_, body, level, title) in enumerate(heads):
        path = [p for p in path if p[0] < level] + [(level, title)]
        out.append((" > ".join(t for _, t in path), text[body : heads[i + 1][0] if i + 1 < len(heads) else len(text)]))
    return out


def blocks_of(text: str) -> list[str | list[list[str | None]]]:
    """The lines and tables of a section in reading order. A table inside a table joins its rows."""
    out: list[str | list[list[str | None]]] = []
    depth, rows = 0, []
    for line in (raw.strip() for raw in text.split("\n")):
        if line.startswith("{|"):
            depth += 1
            rows.append("|-")
        elif depth and line.startswith("|}") and not line.startswith("|}}"):
            depth -= 1
            rows.append("|-")
            if depth == 0:
                out.append(grid(rows))
                rows = []
        elif depth:
            rows.append(line)
        else:
            out.append(line)
    return out


def grid(lines: list[str]) -> list[list[str | None]]:
    """A table's cells by row and column, with row and column spans filled in (None: the rest of a column span)."""
    rows, now = [], []
    for line in lines:
        if line.startswith("|-") or line.startswith("|+"):
            rows += [now, [[line[2:].split("|")[-1], 1, 1]]] if line[1] == "+" else [now]
            now = []
        elif line[:1] in ("|", "!"):
            for part in re.split(r"\|\||!!" if line[0] == "!" else r"\|\|", line[1:]):
                m = re.match(r"^([^|]*)\|(?!\|)(.*)$", part)
                attributes, text = (m[1], m[2]) if m and ("=" in m[1] or not m[1].strip()) else ("", part)
                spans = [re.search(rf'{k}\s*=\s*"?\s*(\d+)', attributes) for k in ("rowspan", "colspan")]
                now.append([re.sub(r"^\s*\|", "", text), *(int(s[1]) if s else 1 for s in spans)])
        elif now:
            now[-1][0] += "\n" + line
    rows.append(now)
    out, held = [], {}
    for row in rows:
        if not row:
            continue
        cells, queue = [], list(row)
        while queue or len(cells) in held:
            at = len(cells)
            if at in held:
                text, left = held.pop(at)
                cells.append(text)
                if left > 1:
                    held[at] = (text, left - 1)
                continue
            text, down, across = queue.pop(0)
            for i in range(min(across, 20)):
                if down > 1:
                    held[len(cells)] = (None if i else text, down - 1)
                cells.append(None if i else text)
        out.append(cells)
    return out


def tier_of(text: str) -> int | None:
    """Which team a heading, caption or cell opens (0: honorable mentions); None when it names none."""
    if re.search(r"(?i)honou?rable mention|all[- ]freshman|\bfreshman (?:team|all)", text):
        return 0
    m = re.search(r"(?i)\b(first|second|third|1st|2nd|3rd)[- ]?team\b", text)
    return TIERS[m[1].lower()] if m else None


def spot_of(text: str) -> str | None:
    """A position in its short form. "WR/RS" is the first of the two."""
    whole = letters(text)
    return SPOT.get(whole) or next((SPOT[p] for p in map(letters, re.split(r"[/,&(]| and ", text)) if p in SPOT), None)


def listed(text: str) -> tuple[str, str, str] | None:
    """(position, player, school) from "QB – Geno Smith, SO, West Virginia" or "QB Josh Nesbitt- Georgia Tech"."""
    text = words(text).lstrip(":*• ")
    m = re.match(r"^([A-Za-z][A-Za-z/ \-]*?)\s*(?:\s[–—-]+|[–—:])\s*(.+?)\s*,\s*(?:(?:R-?|RS\s?)?(?:FR|SO|JR|SR|GR)\.?\s*,\s*)?([^,]+)$", text, re.I)
    if m and spot_of(m[1]):
        return m[1], m[2], m[3]
    m = re.match(r"^([A-Z/]{1,5})\s+(.+?)\s*(?:-\s|\s-\s*|[–—,])\s*(.+)$", text)
    return (m[1], m[2], m[3]) if m and spot_of(m[1]) else None


def unread(text: str) -> bool:
    """Whether a line that is no pick starts like one: a position, then a name."""
    text = words(text).lstrip(":*• ")
    head = re.match(r"^([A-Za-z/ -]+?)(?:\s*[–—:]|\s-)\s*[A-Z]\S*\s", text)
    plain_start = re.match(r"^([A-Za-z/]+(?: [A-Za-z/]+){0,2}?) [A-Z][^ =]* ", text)
    return any(m is not None and spot_of(m[1]) is not None for m in (head, plain_start))


def yearly(text: str) -> list[dict]:
    """The picks of a page of its own: a bullet a player under a heading for the position, "(AP-1, Coaches-2)" after the school."""
    out, head, unit = [], "", ""
    for line in plain(text).split("\n"):
        if m := re.match(r"^(=+)\s*(.*?)\s*=+\s*$", line):
            head = m[2]
            unit = head if len(m[1]) == 2 else unit
        elif line.startswith("*") and head not in ("References", "See also", "Key", "Individual awards", "Honorees by team"):
            text = words(line.lstrip("*"))
            at = text.find("(")
            who, _, school = (
                (text if at < 0 else text[:at]).strip(" ,").rpartition(",")
                if "," in (text if at < 0 else text[:at])
                else (text[:at] if at > 0 else text, "", "")
            )
            said = text[at:] if at >= 0 else ""
            marks = [(s, int(t)) for s, t in re.findall(r"\b(Coaches|Media|AP)-(\d)", said)] or [
                ("", TIERS[t]) for t in re.findall(r"\b(1st|2nd|3rd)\b", said)
            ]
            if spot_of(head) is None:
                raise ValueError(f"unknown position {head}")
            if marks or not re.search(r"ESPN|Rivals", said):
                # no mark: the page doesn't say whose team, so SLIPS has to
                # "Tackles" and "Linemen" stand under both units
                spot = spot_of(head)
                spot = {"T": "DT", "OL": "DL"}.get(spot, spot) if unit.startswith("Defensive") else spot
                out += [{"pos": spot, "name": who.strip(), "school": school.strip(), "by": s, "tier": t} for s, t in marks or [("", 0)]]
    return out


def article(text: str) -> list[dict]:
    """The picks in a season article: tables, bullets or plain lines, whichever its editors chose that year."""
    out = []
    for path, body in sections(plain(text)):
        if not re.search(r"(?i)all[- –]|awards|honors", path) or re.search(
            r"(?i)pre-?season|all[- –]americ|academic|player of the|players of|freshm|watch|national", path
        ):
            continue
        tier = tier_of(path)
        for part in blocks_of(body):
            if isinstance(part, str):
                for line in re.split(r"(?i)<br\s*/?>", part):
                    if (found := tier_of(line)) is not None:
                        tier = found
                    elif tier and (row := listed(line)):
                        out.append({"pos": row[0], "name": row[1], "school": row[2], "by": "", "tier": tier})
                    elif tier and unread(line):
                        raise ValueError(f"cannot read {line}")
            else:
                rows, tier = table(part, tier)
                out += rows
    return out


def table(rows: list[list[str | None]], tier: int | None) -> tuple[list[dict], int | None]:
    """The picks of one table, and the team it ends on. Teams can follow each other down the rows or sit side by side."""
    out: list[dict] = []
    groups: list[tuple[int, int, int]] = []
    tiers: dict[int, int] = {}
    for row in rows:
        cells = [None if c is None else words(re.sub(r"(?i)<br\s*/?>|\n", " ", c)) for c in row]
        named = {i: t for i, c in enumerate(cells) if c and len(c) < 80 and (t := tier_of(c)) is not None}
        if named:
            tiers = named if len(named) > 1 else {}
            tier = next(iter(named.values()))
            continue
        heads = [letters(c or "") for c in cells]
        if any(h in ("player", "name", "selection") for h in heads):
            groups = []
            for i, h in enumerate(heads):
                if h in ("player", "name", "selection"):
                    pos = next((j for j in range(i - 1, -1, -1) if heads[j] in ("position", "pos")), 0)
                    school = next((j for j in range(i + 1, len(heads)) if heads[j] in ("team", "school")), None)
                    if school is not None:
                        groups.append((pos, i, school))
            continue

        def team_at(column: int, now: dict[int, int] = tiers, level: int | None = tier) -> int | None:
            return now[max(k for k in now if k <= column)] if now and column >= min(now) else level

        if groups:
            for pos, player, school in groups:
                level = team_at(player)
                if level and school < len(cells) and cells[player] and cells[school]:
                    if spot_of(cells[pos] or "") is None:
                        raise ValueError(f"unknown position {row}")
                    # two players can share a cell
                    names, schools = ([words(p) for p in re.split(r"(?i)<br\s*/?>", row[k] or "") if words(p)] for k in (player, school))
                    if len(names) != len(schools):
                        names, schools = [cells[player]], [cells[school]]
                    out += [{"pos": cells[pos], "name": n, "school": s, "by": "", "tier": level} for n, s in zip(names, schools, strict=True)]
            continue
        lines = [[words(p) for p in re.split(r"(?i)<br\s*/?>|\n", c or "") if words(p)] for c in row]
        if len(lines) == 2 and lines[0] and spot_of(lines[0][0]) and tier:
            # a position and its players: "Alex Smith, Jr, Utah"
            for p in lines[1]:
                if m := re.match(r"^(.+?)\s*,\s*(?:(?:Fr|So|Jr|Sr)\.?\s*,\s*)?([^,]+)$", p):
                    out.append({"pos": lines[0][0], "name": m[1], "school": m[2], "by": "", "tier": tier})
            continue
        for i, cell in enumerate(lines):
            level = team_at(i)
            for p in cell if level else []:
                if r := listed(p):
                    out.append({"pos": r[0], "name": r[1], "school": r[2], "by": "", "tier": level})
                elif unread(p):
                    raise ValueError(f"cannot read {p}")
    return out, tier


def clean_name(text: str) -> str:
    """A player's name without a class or the marks for ties, unanimous picks and repeat winners."""
    text = re.sub(r"\s*\((?:\d+|tie)\)|[*†‡^#+~]|\s*\[[^\]]*\]|,\s*(?:Fr|So|Jr|Sr|Gr)\.?\s*$|^\([A-Z/]+\)", "", text)
    return re.sub(r"\s+", " ", text).strip(" ,.;-–") + ("." if re.search(r"(?i)\b(jr|sr)\.\W*$", text) else "")


def membership(work: Path, season: int) -> dict[str, dict[str, tuple[str, int]]]:
    """Each conference's schools that season, by every way we know to write them: {conference: {letters: (school, ESPN id)}}."""
    path = work / f"schedule_{season}.parquet"
    fetch(f"{RELEASES}/cfb_schedules/cfb_schedules_{season}.parquet", path)
    games = pl.read_parquet(path)
    out: dict[str, dict] = defaultdict(dict)
    for side in ("home", "away"):
        for team, i, short, conference in (
            games.select(f"{side}_team", f"{side}_id", f"{side}_abbreviation", f"{side}_conference").unique().iter_rows()
        ):
            if team and conference:
                out[conference][letters(team)] = (team, int(i))
                if short:
                    out[conference].setdefault(letters(short), (team, int(i)))
    return out


def school_of(text: str, teams: dict[str, tuple[str, int]]) -> tuple[str, int] | None:
    """A school of the conference, from however the page writes it."""
    key = letters(re.sub(r"\s*\(\d+\)|[*†‡^]", "", text))
    return teams.get(key) or teams.get(letters(SCHOOLS.get(key, key))) or teams.get(re.sub(r"st$", "state", key))


def differs(spot: str, rostered: str | None) -> bool:
    """Whether a spot and a roster position can't be the same player: another side of the ball, or a kicker on one of them only."""
    sides = (OFFENSE, DEFENSE, {"K", "PK", "P"})
    there = next((n for n, side in enumerate(sides) if rostered in side), None)
    here = next((n for n, side in enumerate(sides) if spot in side), None)
    if there is None or (here is None and spot != "RS"):
        return False
    return there == 2 if here is None else here != there


class Rosters:
    """ESPN ids by season, school and name."""

    def __init__(self, work: Path, season: int):
        path = work / f"roster_{season}.parquet"
        fetch(f"{RELEASES}/espn_cfb_rosters/cfb_rosters_{season}.parquet", path)
        self.players: dict[int, list[tuple[str, str, int]]] = defaultdict(list)
        frame = pl.read_parquet(path).select("team_id", "full_name", "position_abbreviation", "athlete_id").unique()
        for team, name, position, i in frame.iter_rows():
            if name and i:
                self.players[int(team)].append((name, position or "", int(i)))

    def position(self, team: int, player: int | None) -> str | None:
        """A player's roster position."""
        return next((p for _, p, i in self.players[team] if i == player), None)

    def exact(self, team: int, name: str, spot: str) -> bool:
        """Whether a school has a player of this name who can hold the spot."""
        return any(name_key(n) == name_key(name) and (spot not in ROSTER or p in ROSTER[spot]) for n, p, _ in self.players[team])

    def find(self, team: int, name: str, spot: str) -> int | None:
        """The one player it can be: the same name, or the same last name, position and first three letters."""
        fits = lambda position: spot not in ROSTER or position in ROSTER[spot]  # noqa: E731
        same = {i: p for n, p, i in self.players[team] if name_key(n) == name_key(name)}
        if len(same) != 1:
            same = {i: p for i, p in same.items() if fits(p)}
        if not same:
            last = name_key(" ".join(re.sub(r"(?i)[\s,]+(jr|sr|ii|iii|iv|v)\.?$", "", name).split()[1:]))
            close = [(n, p, i) for n, p, i in self.players[team] if fits(p) and name_key(" ".join(n.split()[1:])) == last]
            same = {i: p for n, p, i in close if letters(n)[:3] == letters(name)[:3]}
        return next(iter(same)) if len(same) == 1 else None


class Pages:
    """The ESPN ids a player page can show that season: the ones with a passing, rushing or receiving row."""

    def __init__(self, work: Path, season: int):
        self.players: dict[int, dict[int, str]] = defaultdict(dict)
        for kind, name in (("passing", "passer"), ("rushing", "rusher"), ("receiving", "receiver")):
            path = work / f"{kind}_{season}.parquet"
            fetch(f"{RELEASES}/espn_cfb_{kind}/cfb_{kind}_{season}.parquet", path)
            for team, i, player in pl.read_parquet(path).select("team_id", "player_id", f"{name}_player_name").iter_rows():
                if team and i and player:
                    self.players[int(team)][int(i)] = player

    def find(self, team: int, name: str, rostered: int | None) -> int | None:
        """The player's id: the roster's when he has a row, else the one row under his name (rosters before 2014 are thin)."""
        if rostered in self.players[team]:
            return rostered
        same = [i for i, n in self.players[team].items() if name_key(n) == name_key(name)]
        return same[0] if rostered is None and len(same) == 1 else None


def main() -> None:
    """Write the table."""
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("work", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.work.mkdir(parents=True, exist_ok=True)
    pages = read_pages(args.work)
    faults: list[str] = []
    for page, said, right in SLIPS:
        if pages.get(page, "").count(said) != 1:
            faults.append(f"{page} no longer says {said!r}")
        pages[page] = pages.get(page, "").replace(said, right)
    unused = {*OFF_SIZE, *MOVED, *NAMESAKES, *BOTH_WAYS}
    schools: dict[str, int] = {}
    lists, matched, linked, total = [], 0, 0, 0
    for season in range(FIRST, LAST + 1):
        teams_by, rosters, shown = membership(args.work, season), Rosters(args.work, season), Pages(args.work, season)
        for key, (_, own, _, conferences, seasons) in CONFERENCES.items():
            if season not in seasons:
                continue
            teams = {k: v for c in conferences for k, v in teams_by.get(c, {}).items()}
            rows, page = [], ""
            for title in titles(key, season):
                text = pages.get(title, "")
                if text and not text.upper().startswith("#REDIRECT"):
                    rows = yearly(text) if title.endswith("team") else article(text)
                if rows:
                    page = title
                    break
            picks: dict[tuple[int, str, str], dict] = {}
            for row in rows:
                name = clean_name(row["name"])
                if (key, season, row["by"], row["tier"]) in UNFINISHED:
                    continue
                at = (key, season, name)
                unused.discard(at if at in MOVED else None)
                school, spot = school_of(MOVED.get(at, row["school"]), teams), spot_of(row["pos"])
                if "," in re.sub(r"(?i),? (jr|sr)\.?$", "", name):
                    faults.append(f"{key} {season}: more than a name: {name}")
                if spot is None:
                    faults.append(f"{key} {season}: unknown position: {name}, {row['pos']}")
                    continue
                if school is None:
                    faults.append(f"{key} {season}: no such school in the conference: {name}, {row['school']}")
                    continue
                if not row["tier"]:
                    faults.append(f"{key} {season}: no team given: {name}")
                    continue
                pick = picks.setdefault((school[1], name_key(name), spot), {"school": school, "name": name, "pos": spot, "by": {}})
                pick["by"][row["by"]] = min(row["tier"], pick["by"].get(row["by"], 9))
            # one spelling of a player listed at two spots ("Pooka Williams" and "Pooka Williams Jr.")
            fullest: dict[tuple[int, str], str] = {}
            for p in picks.values():
                same = (p["school"][1], name_key(p["name"]))
                fullest[same] = max(fullest.get(same, ""), p["name"], key=len)
            for p in picks.values():
                p["name"] = fullest[p["school"][1], name_key(p["name"])]
            sizes = Counter((by, tier) for p in picks.values() for by, tier in p["by"].items())
            if not picks:
                faults.append(f"{key} {season}: no team found")
            for (by, tier), n in sorted(sizes.items()):
                size_key = (key, season, by, tier)
                if size_key in OFF_SIZE:
                    unused.discard(size_key)
                if n != OFF_SIZE.get(size_key, n) or (size_key not in OFF_SIZE and not 22 <= n <= 33):
                    faults.append(f"{key} {season}: {by or 'team'} {tier} has {n} players")
            out = []
            for p in picks.values():
                school, team = p["school"]
                schools[school] = team
                i = rosters.find(team, p["name"], p["pos"])
                if i is None and (
                    others := [t for t, other in {v[1]: v[0] for v in teams.values()}.items() if t != team and rosters.exact(t, p["name"], p["pos"])]
                ):
                    if (key, season, p["name"]) in NAMESAKES:
                        unused.discard((key, season, p["name"]))
                    else:
                        faults.append(f"{key} {season}: {p['name']} of {school} is on the roster of {others}")
                listed_as = rosters.position(team, i)
                if differs(p["pos"], listed_as):
                    if (key, season, p["name"]) in BOTH_WAYS:
                        unused.discard((key, season, p["name"]))
                    else:
                        faults.append(f"{key} {season}: {p['name']} of {school} is {p['pos']} here and {listed_as} on the roster")
                total, matched = total + 1, matched + (i is not None)
                i = shown.find(team, p["name"], i)
                linked += i is not None
                mark = "".join(f"{SELECTORS.get(by, '')}{tier}" for by, tier in sorted(p["by"].items()))
                out.append([school, p["name"], p["pos"], mark, *([i] if i else [])])
            lists.append((key, season, page, out))
    firsts = {(y, schools[row[0]], name_key(row[1])) for _, y, _, rows in lists for row in rows if "1" in row[3]}
    covered = {(y, schools[row[0]]) for _, y, _, rows in lists for row in rows}
    book = json.loads((Path(__file__).parents[2] / "astro/src/static/cfb-honors.json").read_text(encoding="utf-8"))
    asked = [(r[0], book["schools"][r[1]][1], name_key(r[2])) for r in book["allAmericans"]]
    asked = [a for a in asked if a[:2] in covered]
    found = sum(a in firsts for a in asked)
    print(
        f"{found} of {len(asked)} consensus All-Americans of the NCAA record book are on a first team (nicknames and second-team picks are the rest)"
    )
    if found < CONSENSUS_SHARE * len(asked):
        faults.append("too few of the record book's consensus All-Americans are on a first team")
    faults += [f"never used: {k}" for k in sorted(unused, key=str)]
    for f in faults:
        print(f)
    print(
        f"{total} picks on {len(lists)} teams at {len(schools)} schools; {matched} matched to a roster ({matched / max(total, 1):.1%}), {linked} with a player page"
    )
    if faults:
        raise SystemExit(f"{len(faults)} faults; nothing written")
    info = args.work / "teams.parquet"
    fetch(f"{RELEASES}/cfb_team_info/cfb_team_info_{LAST + 1}.parquet", info)
    fbs = set(pl.read_parquet(info).filter(pl.col("classification") == "fbs")["team_id"].to_list())
    order = sorted(schools)
    at = {s: i for i, s in enumerate(order)}
    dump = lambda value: json.dumps(value, ensure_ascii=False, separators=(",", ":"))  # noqa: E731
    body = ",\n".join(dump([c, y, p, [[at[s], *rest] for s, *rest in rows]]) for c, y, p, rows in lists)
    names = [[k, v[0]] for k, v in CONFERENCES.items()]
    args.out.write_text(
        f'{{"license":"CC BY-SA 4.0","source":"Wikipedia","dump":"{(args.work / "dump.txt").read_text(encoding="utf-8")}","gaps":{dump(GAPS)},"conferences":{dump(names)},\n"schools":{dump([[s, schools[s], schools[s] in fbs] for s in order])},\n"teams":[{body}]}}\n',
        encoding="utf-8",
        newline="\n",
    )
    print(f"{args.out.stat().st_size} bytes")


if __name__ == "__main__":
    main()
