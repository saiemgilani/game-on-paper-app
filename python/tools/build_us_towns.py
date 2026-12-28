"""Writes astro/src/static/us-towns.json: every US city and town of 5,000 people or more, by state, with where it is.

The realignment page (/realignment) names the one nearest a conference's middle. Both files are the Census Bureau's and in the public domain:
the 2024 Gazetteer's places (where) and the 2024 population estimates of incorporated places (how many people).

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
PEOPLE = f"{CENSUS}/programs-surveys/popest/datasets/2020-2024/cities/totals/sub-est2024.csv"
MIN_PEOPLE = 5000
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
    return COMMON.get(name) or (re.split(r"[-/]", name)[0] if merged else name)


def main() -> None:
    people = {
        r["STATE"] + r["PLACE"]: int(r["POPESTIMATE2024"])
        for r in csv.DictReader(io.StringIO(read(PEOPLE).decode("latin-1")))
        if r["SUMLEV"] == "162"
    }
    with zipfile.ZipFile(io.BytesIO(read(PLACES))) as z:
        text = z.read(next(n for n in z.namelist() if n.endswith(".txt"))).decode("utf-8")
    delimiter = "|" if "|" in text.split("\n", 1)[0] else "\t"
    states: dict[str, list] = {}
    for r in csv.DictReader(io.StringIO(text), delimiter=delimiter):
        r = {k.strip(): (v or "").strip() for k, v in r.items()}
        if people.get(r["GEOID"], 0) >= MIN_PEOPLE:
            states.setdefault(r["USPS"], []).append([plain(r["NAME"]), round(float(r["INTPTLAT"]), 2), round(float(r["INTPTLONG"]), 2)])
    OUT.write_text(json.dumps(dict(sorted(states.items())), separators=(",", ":"), ensure_ascii=False) + "\n", encoding="utf-8")
    print(OUT, sum(map(len, states.values())), "towns in", len(states), "states")


if __name__ == "__main__":
    main()
