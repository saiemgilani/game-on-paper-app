"""Writes astro/src/static/us-towns.json: every US city and town of 5,000 people or more, by state, with where it is.

The realignment page (/realignment) names the one nearest a conference's middle. The files are the Census Bureau's and in the public domain: the
2024 Gazetteer (where) and the 2024 population estimates (how many people). A town is an incorporated place, except in New England, whose towns
are county subdivisions.

    uv run python tools/build_us_towns.py
"""

import csv
import io
import json
import re
import urllib.request
import zipfile
from pathlib import Path

CENSUS = "https://www2.census.gov"
PLACES = f"{CENSUS}/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_place_national.zip"
TOWNS = f"{CENSUS}/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_cousubs_national.zip"
PEOPLE = f"{CENSUS}/programs-surveys/popest/datasets/2020-2024/cities/totals/sub-est2024.csv"
MIN_PEOPLE = 5000
NEW_ENGLAND = ("CT", "MA", "ME", "NH", "RI", "VT")
OUT = Path(__file__).resolve().parents[2] / "astro" / "src" / "static" / "us-towns.json"
KINDS = r"(city|town|village|borough|township|municipality|CDP|corporation|consolidated government|unified government|metropolitan government|metro government|urban county|city and borough)"

# the Census Bureau's own names for places everyone calls something shorter
COMMON = {"Macon-Bibb County": "Macon", "Urban Honolulu": "Honolulu", "Boise City": "Boise", "San Buenaventura (Ventura)": "Ventura", "El Paso de Robles (Paso Robles)": "Paso Robles"}


def read(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=120) as r:
        return r.read()


def plain(name: str) -> str:
    """'Nashville-Davidson metropolitan government (balance)' -> 'Nashville'; 'Mobile city' -> 'Mobile'."""
    name = re.sub(r"\s*\(balance\)$", "", name)
    name, merged = re.subn(rf"\s+{KINDS}$", "", name, count=1)[0], "government" in name or "urban county" in name
    # 'Barnstable Town city' is Barnstable; Old Town, Maine, is its name
    if name.endswith(" Town") and name != "Old Town":
        name = name[: -len(" Town")]
    return COMMON.get(name) or (re.split(r"[-/]", name)[0] if merged else name)


def gazetteer(url: str) -> list[dict[str, str]]:
    with zipfile.ZipFile(io.BytesIO(read(url))) as z:
        text = z.read(next(n for n in z.namelist() if n.endswith(".txt"))).decode("utf-8")
    delimiter = "|" if "|" in text.split("\n", 1)[0] else "\t"
    return [{k.strip(): (v or "").strip() for k, v in r.items()} for r in csv.DictReader(io.StringIO(text), delimiter=delimiter)]


def main() -> None:
    # by the Gazetteer's own ids: state and place, or state, county and subdivision
    people = {}
    for r in csv.DictReader(io.StringIO(read(PEOPLE).decode("latin-1"))):
        if r["SUMLEV"] in ("162", "061"):
            people[r["STATE"] + (r["PLACE"] if r["SUMLEV"] == "162" else r["COUNTY"] + r["COUSUB"])] = int(r["POPESTIMATE2024"])
    states: dict[str, list] = {}
    rows = [r for r in gazetteer(PLACES) if r["USPS"] not in NEW_ENGLAND] + [r for r in gazetteer(TOWNS) if r["USPS"] in NEW_ENGLAND]
    for r in rows:
        if people.get(r["GEOID"], 0) >= MIN_PEOPLE:
            states.setdefault(r["USPS"], []).append([plain(r["NAME"]), round(float(r["INTPTLAT"]), 2), round(float(r["INTPTLONG"]), 2)])
    OUT.write_text(json.dumps(dict(sorted(states.items())), separators=(",", ":"), ensure_ascii=False) + "\n", encoding="utf-8")
    print(OUT, sum(map(len, states.values())), "towns in", len(states), "states")


if __name__ == "__main__":
    main()
