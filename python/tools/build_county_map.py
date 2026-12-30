"""Cut the map behind /territory (astro/src/static/us-counties.json) into counties from us-atlas.

us-atlas 3 (ISC license) redistributes the Census Bureau's cartographic boundary files (its 2017 edition: Connecticut still has its eight counties).
`counties-albers-10m.json` is already projected to a 975 by 610 canvas (d3's geoAlbersUsa, scale 1300, translate 487.5 305), and
`counties-10m.json` holds the same counties in degrees. Everything drawn here is in whole units of that canvas.

`counties` is `[FIPS code, latitude, longitude, x, y, area]`: the middle in degrees, for the nearest stadium, and on the canvas, for a logo.
`borders` is `[county, county, x, y, dx, dy, dx, dy, ...]`: every border once, with the places in `counties` of the county on each side, -1 for water or
another country. The first county has the border in its own direction and the second in reverse, so any set of counties can be outlined
by joining the borders with one side in it.

    npm pack us-atlas@3 && tar xzf us-atlas-3.*.tgz
    python tools/build_county_map.py package/counties-albers-10m.json package/counties-10m.json ../astro/src/static/us-counties.json
"""

import argparse
import json
from pathlib import Path

from build_us_outline import Point, decode, thin

CANVAS = (975, 610)


def polygons(shape: dict) -> list[list[list[int]]]:
    """A county's polygons, each a list of rings of arc numbers."""
    if shape["type"] == "Polygon":
        return [shape["arcs"]]
    return shape["arcs"]


def middle(shape: dict, arcs: list[list[Point]], across: bool = False) -> tuple[float, float, float]:
    """The area and its center of mass. `across`: in degrees, so land past the date line counts on from it."""
    total = mx = my = 0.0
    corners = []
    for ring in (ring for polygon in polygons(shape) for ring in polygon):
        line = [p for i in ring for p in (arcs[i] if i >= 0 else arcs[~i][::-1])]
        if across and min(x for x, _ in line) > 0:
            line = [(x - 360, y) for x, y in line]
        corners += line
        for (x0, y0), (x1, y1) in zip(line, line[1:] + line[:1], strict=True):
            cross = x0 * y1 - x1 * y0
            total, mx, my = total + cross, mx + (x0 + x1) * cross, my + (y0 + y1) * cross
    # us-atlas's own rounding leaves three small Virginia cities no area
    if total == 0:
        return 0, sum(x for x, _ in corners) / len(corners), sum(y for _, y in corners) / len(corners)
    return abs(total) / 2, mx / (3 * total), my / (3 * total)


def main() -> None:
    """Write the counties."""
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("projected", type=Path)
    parser.add_argument("degrees", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--tolerance", type=float, default=1.0, help="how far a line may be off")
    parser.add_argument("--smallest", type=float, default=2.0, help="an island narrower than this both ways is left out")
    args = parser.parse_args()
    projected, degrees = (json.loads(path.read_text()) for path in (args.projected, args.degrees))
    arcs, round_arcs = decode(projected), decode(degrees)
    shapes = sorted(projected["objects"]["counties"]["geometries"], key=lambda s: s["id"])
    in_degrees = {s["id"]: s for s in degrees["objects"]["counties"]["geometries"]}

    counties, sides = [], [([], []) for _ in arcs]
    # an islet is left out, but never a county's largest piece
    islets = set()
    for n, shape in enumerate(shapes):
        area, x, y = middle(shape, arcs)
        _, lon, lat = middle(in_degrees[shape["id"]], round_arcs, across=True)
        place = [round(lat, 3), round(lon, 3), round(x), round(y)]
        counties.append([shape["id"], *place, max(1, round(area))])
        spans = []
        for polygon in polygons(shape):
            points = [p for i in polygon[0] for p in arcs[i if i >= 0 else ~i]]
            spans.append(max(max(p[axis] for p in points) - min(p[axis] for p in points) for axis in (0, 1)))
            for i in (i for ring in polygon for i in ring):
                sides[i if i >= 0 else ~i][i < 0].append(n)
        for polygon, span in zip(polygons(shape), spans, strict=True):
            if span < args.smallest and span < max(spans) and len(polygon) == 1 and len(polygon[0]) == 1:
                islets.add(polygon[0][0] if polygon[0][0] >= 0 else ~polygon[0][0])

    borders = []
    for number, (line, (left, right)) in enumerate(zip(arcs, sides, strict=True)):
        # a county that runs out along a border and back is on neither side of it (Hitchcock, Nebraska, once)
        a, b = ([n for n in side if n not in other] or [-1] for side, other in ((left, right), (right, left)))
        assert len(a) == len(b) == 1, "a border with two counties on one side"
        (a,), (b,) = a, b
        if number in islets and -1 in (a, b):
            continue
        points = [(round(x), round(y)) for x, y in thin(line, args.tolerance)]
        steps = [(x1 - x0, y1 - y0) for (x0, y0), (x1, y1) in zip(points, points[1:], strict=False)]
        steps = [s for s in steps if s != (0, 0)]
        # both ends on one point: the counties around it meet there
        if steps:
            borders.append([a, b, *points[0], *(v for s in steps for v in s)])

    size = {"width": CANVAS[0], "height": CANVAS[1]}
    text = json.dumps({**size, "counties": counties, "borders": borders}, separators=(",", ":"))
    args.out.write_text(text + "\n")
    print(f"{len(counties)} counties, {len(borders)} borders, {args.out.stat().st_size} bytes")


if __name__ == "__main__":
    main()
