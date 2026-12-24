// The shot chart's density view ('bball-shot-views'): where the shots came from, as nested contours of one colour.
import { contourDensity, type ContourDensity, type ContourMultiPolygon } from "d3-contour";
import { select } from "d3-selection";
import type { Court } from "../../basketball/config";
import { COURT, toSvg, toSvgLength } from "../data/court";
import { courtViewport, drawCourt } from "./court";
import { onDrawnCourt, type GameShot } from "./gameShotChart";
import { drawNotes, setViewBox, TOKENS, uniqueId, type G } from "./theme";

/** Each contour holds at least this share of the busiest spot's density; the rim's peak is many times any other, so they are not even steps. */
export const DENSITY_LEVELS = [0.02, 0.05, 0.1, 0.2, 0.35, 0.6];

type Point = { x: number; y: number };
// d3-contour 4's density.contours(data), which @types/d3-contour (still at 3) leaves out
type Contouring = ContourDensity<Point> & { contours(data: Point[]): ((value: number) => ContourMultiPolygon) & { max: number } };
type Ring = [number, number][];
const polygons = (coordinates: number[][][][]): string => coordinates.flatMap((p) => p.map((ring) => `M${(ring as Ring).map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join("L")}Z`)).join("");

/** `blur`: the kernel's standard deviation in tenths of a foot. */
export function renderDensityChart(svg: SVGSVGElement, shots: GameShot[], { width, blur, court = COURT }: { width: number; blur: number; court?: Court }): () => void {
  const v = courtViewport(width);
  const root = select(svg).append("g") as unknown as G;
  const clip = uniqueId("bn-density");
  root.append("clipPath").attr("id", clip).append("rect").attr("width", v.width).attr("height", v.height);
  const points = shots.filter((s) => onDrawnCourt(s, court)).map((s) => toSvg(s, v));
  if (points.length > 0) {
    const density = contourDensity<Point>().x((p) => p.x).y((p) => p.y).size([v.width, v.height]).cellSize(2).bandwidth(toSvgLength(blur, v)) as Contouring;
    const at = density.contours(points);
    root
      .append("g")
      .attr("class", "density")
      .attr("clip-path", `url(#${clip})`)
      .selectAll("path")
      .data(DENSITY_LEVELS.map((l) => at(l * at.max)))
      .join("path")
      .attr("d", (c) => polygons(c.coordinates))
      .attr("fill-rule", "evenodd")
      .style("fill", TOKENS.accent)
      .style("fill-opacity", 0.2)
      .style("stroke", TOKENS.accent)
      .style("stroke-opacity", 0.35)
      .style("stroke-width", 0.75);
  }
  drawCourt(root, v, { court });
  const used = drawNotes(root, 12, v.height + 8, width - 24, [`darker: more shots. The lines are ${DENSITY_LEVELS.map((l) => `${Math.round(l * 100)}%`).join(", ")} of the busiest spot's rate`]);
  setViewBox(svg, width, v.height + 16 + used);
  return () => { root.remove(); };
}
