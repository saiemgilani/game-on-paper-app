import { quantile } from "d3-array";
import { Delaunay } from "d3-delaunay";
import { scaleSqrt, type ScalePower } from "d3-scale";
import { pointer, select, type Selection } from "d3-selection";
import type { Court } from "../../basketball/config";
import { shrunkDiff, type HexVsLeague, type Split, type Zone } from "../data/aggregate";
import { COURT, toSvg, toSvgLength, zoneAreas, type Viewport } from "../data/court";
import { courtViewport, DEFAULT_WIDTH, drawCourt } from "./court";
import { emitDistance, onDistance } from "./link";
import { fmtDec, fmtPct, fmtPts } from "../format";
import { chartTheme, diffColor, diffKey, drawDiffLegend, drawNotes, FONT_PX, LEAGUE, motionMs, setViewBox, SHOOTER_SIDES, shrinkNote, tooltip, TOKENS, uniqueId, type Baseline, type ChartTheme, type G } from "./theme";

interface ZoneComparison {
  player: Split;
  league: Split;
}

// Square bins, the owner's call (2026-11-02), as sdvplot-js draws them. The file keeps its hex-era name; hexes are a view
// the reader can pick ('bball-shot-views').
export interface HexShotChartData {
  /** Player squares from `squaresVsLeague`, legacy frame (hexes when `hex` is set). */
  squares: HexVsLeague[];
  /** Square side in tenths of a foot; a hex's circumradius when `hex` is set. */
  side: number;
  /** The cells are pointy-top hexes ('bball-shot-views'); absent, squares. */
  hex?: true;
  /** `statsByZone` for the player and the league. */
  zones: Record<Zone, ZoneComparison>;
  /** The court the zones were cut on and the chart draws; absent = the NBA's COURT. */
  court?: Court;
}

export type HexMode = "squares" | "zones";

export interface HexShotChartOptions {
  width: number;
  mode: HexMode;
  /** What the league side of `data` holds, for the words; absent, the league. */
  versus?: Baseline;
  /** Grow the hexes in (first draw only; redraws on resize or theme change are instant). */
  animate?: boolean;
}

export const ZONE_LABELS: Record<Zone, string> = {
  restricted_area: "Restricted area",
  paint: "Paint (non-RA)",
  mid_range: "Mid-range",
  corner_3_left: "Left corner 3",
  corner_3_right: "Right corner 3",
  above_break_3: "Above-the-break 3",
};


/** Server-rendered viewBox before measuring (court + a typical legend). */
export const HEX_VIEWBOX = { width: DEFAULT_WIDTH, height: courtViewport().height + 110 };

/** The colour a hex or zone gets: its FG% vs league, shrunk toward the league (null without a league rate). */
export function colourDiff(makes: number, attempts: number, league: number | null): number | null {
  return league === null || attempts === 0 ? null : shrunkDiff(makes, attempts, league);
}

/** A square of side `s` px centred on the origin (sdvplot-js's squarePath). */
const squarePath = (s: number): string => `M${-s / 2},${-s / 2}h${s}v${s}h${-s}z`;

/** A pointy-top hex of circumradius `r` px centred on the origin, as d3-hexbin lays its lattice. */
const hexPath = (r: number): string => `M${[0, 1, 2, 3, 4, 5].map((i) => `${r * Math.sin((i * Math.PI) / 3)},${-r * Math.cos((i * Math.PI) / 3)}`).join("L")}Z`;

/** Cells away from the linked distance fade to this opacity. */
const DIM = 0.2;

/**
 * The 2021 Blazing the Nets sizing (Hexagon/index.js renderSize): a cell with one attempt is not drawn, and the busiest
 * cell stops short of its lattice square so neighbours never touch (the sqrt-to-p95 scale tiled them edge to edge).
 */
export const MIN_DRAWN_ATTEMPTS = 2;
export const SQUARE_FILL = 0.88;

/** The pinned cell per chart, by its lattice centre, so a resize or theme redraw keeps it. */
const pins = new WeakMap<SVGSVGElement, { x: number; y: number }>();

export interface HexMark {
  hex: HexVsLeague;
  cx: number;
  cy: number;
  r: number;
  fill: string;
}

/**
 * Pixel marks for the cells inside the viewport: size is a sqrt scale of attempts capped at the
 * 95th percentile (so one busy rim cell does not shrink the rest), colour is the shrunk FG% vs league.
 * `radius` is a full-size mark in tenths (a hex's radius or a square's side), and `r` comes back in the same sense.
 */
export function layoutHexes(
  hexes: HexVsLeague[],
  radius: number,
  v: Viewport,
  theme: ChartTheme = "light",
): { marks: HexMark[]; cap: number; size: ScalePower<number, number> } {
  const cap = Math.max(2, Math.ceil(quantile(hexes, 0.95, (h) => h.attempts) ?? 2));
  const size = scaleSqrt().domain([0, cap]).range([0, toSvgLength(radius, v)]).clamp(true);
  const marks = hexes
    .filter((h) => h.y <= v.top)
    .map((hex) => {
      const p = toSvg(hex, v);
      return { hex, cx: p.x, cy: p.y, r: size(hex.attempts), fill: diffColor(colourDiff(hex.makes, hex.attempts, hex.leagueFgPct), theme) };
    })
    .sort((a, b) => a.hex.attempts - b.hex.attempts);
  return { marks, cap, size };
}

/** A zone label with a background-coloured halo so it reads over any fill. */
const label = (g: G, text: string, y = 0): Selection<SVGTextElement, unknown, null, undefined> =>
  g
    .append("text")
    .attr("text-anchor", "middle")
    .attr("y", y)
    .text(text)
    .style("font-size", `${FONT_PX}px`)
    .style("fill", TOKENS.fg)
    .style("stroke", TOKENS.bg)
    .style("stroke-width", 3)
    .style("stroke-linejoin", "round")
    .style("paint-order", "stroke");

function drawZones(root: G, data: HexShotChartData, v: Viewport, theme: ChartTheme, tip: ReturnType<typeof tooltip>, court: Court, versus: Baseline): void {
  const areas = zoneAreas(v, court);
  root
    .append("g")
    .selectAll("path")
    .data(areas)
    .join("path")
    .attr("d", (a) => a.d)
    .attr("fill-rule", "evenodd")
    .style("fill", (a) => {
      const z = data.zones[a.zone];
      return diffColor(colourDiff(z.player.makes, z.player.attempts, z.league.fgPct), theme);
    })
    // a zone with no attempts has no colour to give: a faint tint, not a solid block of grey
    .style("fill-opacity", (a) => (data.zones[a.zone].player.attempts > 0 ? 0.85 : 0.12))
    .on("pointermove", (event: PointerEvent, a) => {
      const z = data.zones[a.zone];
      const [px, py] = pointer(event, root.node());
      tip.show(px, py, [
        ZONE_LABELS[a.zone],
        `${z.player.makes}/${z.player.attempts} FG, ${fmtPct(z.player.fgPct)}`,
        `${versus.name} ${fmtPct(z.league.fgPct)}` +
          (z.player.fgPct !== null && z.league.fgPct !== null ? ` (${fmtPts(z.player.fgPct - z.league.fgPct)})` : ""),
      ]);
    })
    .on("pointerleave", () => tip.hide());
  drawCourt(root, v, { zones: true, court });
  const labels = root.append("g").attr("pointer-events", "none");
  for (const a of areas) {
    const { player: z, league } = data.zones[a.zone];
    const g = labels.append("g").attr("transform", `translate(${a.label.x},${a.label.y})${a.vertical ? " rotate(-90)" : ""}`);
    if (a.vertical) {
      label(g, `${fmtPct(z.fgPct, 0)}, ${z.makes}/${z.attempts}`, -2);
      label(g, `${versus.short} ${fmtPct(league.fgPct, 0)}`, FONT_PX);
    } else {
      label(g, fmtPct(z.fgPct, 0)).style("font-weight", "600");
      label(g, `${z.makes}/${z.attempts}`, FONT_PX + 2);
      label(g, `${versus.short} ${fmtPct(league.fgPct, 0)}`, 2 * (FONT_PX + 2));
    }
  }
}

export function renderHexShotChart(svg: SVGSVGElement, data: HexShotChartData, { width, mode, animate = true, versus = LEAGUE }: HexShotChartOptions): () => void {
  const v = courtViewport(width);
  const court = data.court ?? COURT;
  const theme = chartTheme(svg);
  const root = select(svg).append("g");
  const shape = data.hex ? hexPath : squarePath;
  let cells: ReturnType<typeof root.selectAll<SVGPathElement, HexMark>> | null = null;

  if (mode === "zones") {
    drawZones(root, data, v, theme, tooltip(root, v.width, v.height), court, versus);
    // Zones have no cells to pin: a pin from the squares view lets go.
    if (pins.delete(svg)) emitDistance(svg, { ft: null }, { pin: false });
  } else {
    drawCourt(root, v, { court });
    const { marks, cap, size } = layoutHexes(data.squares.filter((c) => c.attempts >= MIN_DRAWN_ATTEMPTS), data.side * SQUARE_FILL, v, theme);
    const ms = animate ? motionMs(500) : 0;
    cells = root
      .append("g")
      .selectAll<SVGPathElement, HexMark>("path")
      .data(marks)
      .join("path")
      .attr("transform", (m) => `translate(${m.cx},${m.cy})`)
      .attr("d", (m) => shape(ms ? 0 : m.r))
      .style("fill", (m) => m.fill)
      // A full-strength outline keeps average (near-background) cells visible: size carries meaning.
      .style("stroke", TOKENS.muted)
      .style("stroke-width", 0.85);
    if (ms) cells.transition().duration(ms).attr("d", (m) => shape(m.r));

    // Hover: nearest cell centre (Delaunay), within 18 px. A click pins the cell, and its distance, until the next click.
    const focus = root.append("path").style("fill", "none").style("stroke", TOKENS.fg).style("stroke-width", 1.5).style("display", "none");
    const tip = tooltip(root, v.width, v.height);
    const delaunay = Delaunay.from(marks, (m) => m.cx, (m) => m.cy);
    const nearest = (event: PointerEvent): HexMark | undefined => {
      const [px, py] = pointer(event, root.node());
      const m = marks.length ? marks[delaunay.find(px, py)] : undefined;
      return m && Math.hypot(m.cx - px, m.cy - py) <= 18 ? m : undefined;
    };
    const pin = pins.get(svg);
    let pinned = pin && marks.find((m) => m.hex.x === pin.x && m.hex.y === pin.y);
    const show = (m: HexMark | undefined) => {
      const held = { pin: m !== undefined && m === pinned };
      if (!m) {
        focus.style("display", "none");
        tip.hide();
        emitDistance(svg, { ft: null }, held);
        return;
      }
      const h = m.hex;
      focus.style("display", null).attr("transform", `translate(${m.cx},${m.cy})`).attr("d", shape(Math.max(m.r, 7)));
      tip.show(m.cx, m.cy, [
        ZONE_LABELS[h.zone],
        `${h.makes}/${h.attempts} FG, ${fmtPct(h.fgPct)}`,
        `${versus.name} ${fmtPct(h.leagueFgPct)}` +
          (h.fgPct !== null && h.leagueFgPct !== null ? ` (${fmtPts(h.fgPct - h.leagueFgPct)})` : ""),
        `${fmtDec(h.meanDistance)} ft` + (m === pinned ? " (click to unpin)" : ""),
      ]);
      emitDistance(svg, { ft: h.meanDistance, band: 1 }, held);
    };
    root
      .append("rect")
      .attr("width", v.width)
      .attr("height", v.height)
      .style("fill", "transparent")
      .style("cursor", "pointer")
      .on("pointermove", (event: PointerEvent) => {
        if (!pinned) show(nearest(event));
      })
      .on("pointerleave", () => {
        if (!pinned) show(undefined);
      })
      .on("click", (event: PointerEvent) => {
        const m = nearest(event);
        pinned = m && m !== pinned ? m : undefined;
        if (pinned) pins.set(svg, { x: pinned.hex.x, y: pinned.hex.y });
        else pins.delete(svg);
        show(pinned ?? m);
      });

    // Legend rows: colour key first, then the size key.
    const legend = root.append("g").attr("transform", `translate(12,${v.height + 12})`);
    const used = drawDiffLegend(legend, 0, 0, width - 24, theme, [shrinkNote(versus)], diffKey(versus));
    // a sparse chart (cap 2 or 3) gets one or two keys, never a middle step past the cap
    const steps = [...new Set([MIN_DRAWN_ATTEMPTS, Math.min(cap, Math.max(MIN_DRAWN_ATTEMPTS + 1, Math.round(cap / 2))), cap])];
    const key = legend.append("g").attr("transform", `translate(0,${used + 8})`);
    // the largest bins' marks outgrow the key's 34 px places: those are set side by side, a gap apart
    const across = steps.map((n) => size(n) * (data.hex ? 2 : 1));
    const big = across[across.length - 1];
    const wide = big > 30;
    const at = (i: number) => (wide ? across.slice(0, i).reduce((x, w) => x + Math.max(w, 24) + 8, Math.max(across[i], 24) / 2) : 12 + i * 34);
    const notesX = wide ? at(steps.length - 1) + big / 2 + 12 : 118;
    const base = wide ? big + 14 : 36;
    steps.forEach((n, i) => {
      const x = at(i);
      key.append("path").attr("transform", `translate(${x},${wide ? big / 2 : 10})`).attr("d", shape(size(n))).style("fill", TOKENS.muted);
      key
        .append("text")
        .attr("x", x)
        .attr("y", base)
        .attr("text-anchor", "middle")
        .style("font-size", `${FONT_PX}px`)
        .style("fill", TOKENS.muted)
        .text(i === steps.length - 1 ? `${n}+` : String(n));
    });
    const notes = drawNotes(key, notesX, 4, width - 24 - notesX, [`${data.hex ? "hex" : "square"} size: attempts (single attempts not drawn)`, "hover or click a cell to mark its distance on the other charts"]);
    setViewBox(svg, width, v.height + 12 + used + 8 + Math.max(base + 6, notes + 8));
    if (pinned) show(pinned);
    else if (pin) {
      // The pinned cell is gone (new data): release the pin.
      pins.delete(svg);
      emitDistance(svg, { ft: null }, { pin: false });
    }
  }

  if (mode === "zones") {
    const legend = root.append("g").attr("transform", `translate(12,${v.height + 12})`);
    const used = drawDiffLegend(legend, 0, 0, width - 24, theme, [shrinkNote(versus), SHOOTER_SIDES], diffKey(versus));
    setViewBox(svg, width, v.height + 12 + used + 6);
  }

  // The distance another chart is on (the 2021 site's linked visuals): a ring that far from the rim, and the cells near it stay lit.
  const rim = toSvg({ x: 0, y: 0 }, v);
  const clip = uniqueId("bn-court");
  root.append("clipPath").attr("id", clip).append("rect").attr("width", v.width).attr("height", v.height);
  const ring = root
    .append("circle")
    .attr("clip-path", `url(#${clip})`)
    .attr("cx", rim.x)
    .attr("cy", rim.y)
    .attr("pointer-events", "none")
    .style("fill", "none")
    .style("stroke", TOKENS.fg)
    .style("stroke-opacity", 0.55)
    .style("stroke-width", 2)
    .style("stroke-dasharray", "5 4")
    .style("display", "none");
  const unlink = onDistance(svg, ({ ft, band = 1 }) => {
    ring.style("display", ft === null ? "none" : "inline").attr("r", ft === null ? 0 : toSvgLength(ft * 10, v));
    cells?.style("opacity", (m) => (ft === null || Math.abs(m.hex.meanDistance - ft) <= band + 0.5 ? null : DIM));
  });

  return () => {
    unlink();
    cells?.interrupt();
    root.remove();
  };
}

/** A text version for assistive tech: every zone's makes/attempts, FG% and the league FG%. */
export function describeHex(data: HexShotChartData, versus: Baseline = LEAGUE): string {
  // D32: no restricted area before the league drew one (restrictedRadius 0), as zoneAreas leaves it off the picture
  const noRim = (data.court ?? COURT).restrictedRadius === 0;
  const zones = (Object.keys(ZONE_LABELS) as Zone[]).filter((z) => !(noRim && z === "restricted_area")).map((z) => {
    const { player, league } = data.zones[z];
    return `${ZONE_LABELS[z]} ${player.makes}/${player.attempts} (${fmtPct(player.fgPct)}, ${versus.text} ${fmtPct(league.fgPct)})`;
  });
  // a game's zone view bins nothing
  if (data.squares.length === 0) return `By zone: ${zones.join("; ")}.`;
  const attempts = data.squares.reduce((a, h) => a + h.attempts, 0);
  const drawn = data.squares.filter((h) => h.attempts >= MIN_DRAWN_ATTEMPTS).length;
  return `${attempts} attempts; ${drawn} ${data.hex ? `${fmtDec(data.side * Math.sqrt(3) / 10)} ft hexes` : `${fmtDec(data.side / 10)} ft squares`} with ${MIN_DRAWN_ATTEMPTS} or more. By zone: ${zones.join("; ")}.`;
}

/**
 * One cell of a small-multiple square chart (BB-G16), compact because a league page ships one chart per team: the lattice
 * index (i, j), the attempts, and the colour's shrunk FG% vs league in thousandths (null without a league rate).
 */
export type SquareCell = [i: number, j: number, attempts: number, diff: number | null];

/** The cells a small multiple draws: what the full chart draws (MIN_DRAWN_ATTEMPTS or more), coloured as it colours them. */
export function squareCells(squares: Pick<HexVsLeague, "x" | "y" | "attempts" | "makes" | "leagueFgPct">[], side: number): SquareCell[] {
  return squares
    .filter((c) => c.attempts >= MIN_DRAWN_ATTEMPTS)
    .map((c) => {
      const d = colourDiff(c.makes, c.attempts, c.leagueFgPct);
      return [c.x / side || 0, c.y / side || 0, c.attempts, d === null ? null : Math.round(d * 1000)];
    });
}

/**
 * A team's squares on the half court, no legend or hover: the page draws one key for every chart. `cap` is shared by every
 * chart on the page, so a square's size means the same attempts in each.
 */
export function renderSquareMultiple(svg: SVGSVGElement, cells: SquareCell[], { width, side, cap, court = COURT }: { width: number; side: number; cap: number; court?: Court }): () => void {
  const v = courtViewport(width);
  const theme = chartTheme(svg);
  const root = select(svg).append("g");
  drawCourt(root, v, { court });
  const size = scaleSqrt().domain([0, cap]).range([0, toSvgLength(side * SQUARE_FILL, v)]).clamp(true);
  root
    .append("g")
    .selectAll("path")
    .data(cells.filter((c) => c[1] * side <= v.top).sort((a, b) => a[2] - b[2]))
    .join("path")
    .attr("transform", (c) => {
      const p = toSvg({ x: c[0] * side, y: c[1] * side }, v);
      return `translate(${p.x},${p.y})`;
    })
    .attr("d", (c) => squarePath(size(c[2])))
    .style("fill", (c) => diffColor(c[3] === null ? null : c[3] / 1000, theme))
    .style("stroke", TOKENS.muted)
    .style("stroke-width", 0.5);
  setViewBox(svg, v.width, v.height);
  return () => root.remove();
}
