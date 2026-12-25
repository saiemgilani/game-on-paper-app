"""Draw the state borders behind the stadium map (astro/src/static/us-states.json) from us-atlas's states-albers-10m.json.

us-atlas 3 (ISC license) redistributes the Census Bureau's cartographic boundary files, already projected to a 975 by 610 canvas
(d3's geoAlbersUsa, scale 1300, translate 487.5 305). Each border is drawn once and thinned to `--tolerance` pixels.

    npm pack us-atlas@3 && tar xzf us-atlas-3.*.tgz
    python tools/build_us_outline.py package/states-albers-10m.json ../astro/src/static/us-states.json
"""

import argparse
import json
from pathlib import Path

Point = tuple[float, float]


def decode(topology: dict) -> list[list[Point]]:
    """The topology's arcs as absolute points."""
    (kx, ky), (dx, dy) = topology["transform"]["scale"], topology["transform"]["translate"]
    out = []
    for arc in topology["arcs"]:
        x = y = 0
        line = []
        for step in arc:
            x, y = x + step[0], y + step[1]
            line.append((x * kx + dx, y * ky + dy))
        out.append(line)
    return out


def thin(line: list[Point], tolerance: float) -> list[Point]:
    """Douglas-Peucker: drop the points closer than `tolerance` to the line between their neighbors."""
    if len(line) < 3:
        return line
    (x0, y0), (x1, y1) = line[0], line[-1]
    length = ((x1 - x0) ** 2 + (y1 - y0) ** 2) ** 0.5
    far, at = 0.0, 0
    for i, (x, y) in enumerate(line[1:-1], start=1):
        off = abs((x1 - x0) * (y0 - y) - (x0 - x) * (y1 - y0)) / length if length else ((x - x0) ** 2 + (y - y0) ** 2) ** 0.5
        if off > far:
            far, at = off, i
    if far <= tolerance:
        return [line[0], line[-1]]
    return thin(line[: at + 1], tolerance)[:-1] + thin(line[at:], tolerance)


def main() -> None:
    """Write the outline."""
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("topology", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--tolerance", type=float, default=1.0)
    parser.add_argument("--smallest", type=float, default=4.0)
    args = parser.parse_args()
    parts = []
    for line in decode(json.loads(args.topology.read_text())):
        points = [f"{x:.1f} {y:.1f}" for x, y in thin(line, args.tolerance)]
        width = max(x for x, _ in line) - min(x for x, _ in line)
        height = max(y for _, y in line) - min(y for _, y in line)
        # an island too small to see
        if len(set(points)) > 1 and max(width, height) >= args.smallest:
            parts.append("M" + "L".join(points))
    args.out.write_text(json.dumps({"width": 975, "height": 610, "path": "".join(parts)}) + "\n")
    print(f"{len(parts)} borders, {args.out.stat().st_size} bytes")


if __name__ == "__main__":
    main()
