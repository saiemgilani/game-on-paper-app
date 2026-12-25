"""Cut the map behind /territory (astro/src/static/us-hexes.json) into hexagons from us-atlas's nation-albers-10m.json.

us-atlas 3 (ISC license) redistributes the Census Bureau's cartographic boundary files, already projected to a 975 by 610 canvas
(d3's geoAlbersUsa, scale 1300, translate 487.5 305). A hexagon is kept when its center is on land. Rows are `[row, first column, count]`;
hexagon (row, column) has its center at x = (column + 0.5 in odd rows) * width, y = row * width * sqrt(3) / 2.

    npm pack us-atlas@3 && tar xzf us-atlas-3.*.tgz
    python tools/build_territory_grid.py package/nation-albers-10m.json ../astro/src/static/us-hexes.json
"""

import argparse
import json
from pathlib import Path

from build_us_outline import Point, decode

CANVAS = (975, 610)


def rings(topology: dict) -> list[list[Point]]:
    """Every outer ring of the nation: the mainland, Alaska, Hawaii and the islands."""
    arcs = decode(topology)
    out = []
    for shape in topology["objects"]["nation"]["geometries"]:
        for polygon in [shape["arcs"]] if shape["type"] == "Polygon" else shape["arcs"]:
            ring: list[Point] = []
            for i in polygon[0]:
                ring += arcs[i] if i >= 0 else arcs[~i][::-1]
            out.append(ring)
    return out


def crossings(ring: list[Point], y: float) -> list[float]:
    """Where a level line crosses a ring."""
    return [
        (x1 - x0) * (y - y0) / (y1 - y0) + x0
        for (x0, y0), (x1, y1) in zip(ring, ring[1:] + ring[:1], strict=True)
        if (y0 > y) != (y1 > y)
    ]


def main() -> None:
    """Write the grid."""
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("topology", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--width", type=float, default=12)
    args = parser.parse_args()
    land = rings(json.loads(args.topology.read_text()))
    height = args.width * 3**0.5 / 2
    rows = []
    for row in range(1, int(CANVAS[1] / height) + 1):
        y = row * height
        cuts = [sorted(crossings(ring, y)) for ring in land]
        on = []
        for column in range(int(CANVAS[0] / args.width) + 1):
            x = (column + (row % 2) / 2) * args.width
            if any(sum(cut > x for cut in line) % 2 for line in cuts):
                on.append(column)
        for column in on:
            if rows and rows[-1][0] == row and sum(rows[-1][1:]) == column:
                rows[-1][2] += 1
            else:
                rows.append([row, column, 1])
    args.out.write_text(json.dumps({"width": args.width, "rows": rows}, separators=(",", ":")) + "\n")
    print(f"{sum(r[2] for r in rows)} hexagons, {args.out.stat().st_size} bytes")


if __name__ == "__main__":
    main()
