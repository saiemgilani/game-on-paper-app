<script lang="ts">
    import Chart from 'chart.js/auto';
    import { espnLogoLeague, LEAGUES, leagueFromLocation, leaguePath, teamLogoUrl } from '../../utils/league';
    import { type ChartConfiguration, type ChartItem } from 'chart.js';
    import { chartGridLines } from '../../resources/chart';
    import { AVAILABLE_SEASONS, SDV_TEAM_SUMMARY_AVAILABLE_COLUMNS, SPECIAL_IMAGES, SPECIAL_IMAGES_DARK } from '../../utils/constants';
    import { formatNumberForMetric, getAxisTitleSizeForViewport, getCurrentViewport, getImageSizeForViewport, getTitleSizeForViewport, roundNumber, waitForElement, metricHasBetterSide, generateCategoryForMetric, generateSubCategoryForMetric, STANDARD_THEME_COLOR, cleanField, generateColorRampValue, isTeamFavorite, escapeHtml } from '../../utils/misc'
    import "bootstrap-icons/font/bootstrap-icons.css";
    import { builderUrl, carriedFilters, CHART_TEXT, chartLabelLayout, compareAxis, chartSummary, chartTitle, dotColor, emptyChartMessage, filterPlayers, formatPlayerAxis, keepPreviewSurface, LABEL_PX, labelOrder, lowerIsBetter, metricRail, metricTitle, PLAYER_AXES, PLAYER_CATEGORY_TITLES, PLAYER_DEFAULT_AXES, PLAYER_NOUN, PLAYER_VOLUME, playerBuilderUrl, playerChartHref, playerMetricTitle, playerRail, placeLabels, plottedMedians, positionsPresent, quadrantLabels, randomAxes } from '../../utils/chartBuilder';
    import { GAME_BACKGROUNDS } from '../../utils/misc';
    import { PLAYER_CATEGORIES } from '../../utils/players';

    // `league` comes from the SSR page; the FBS group/conference filters and
    // copy only make sense for college football
    // `players` / `player` ('chart-builder-players', S4.2): the Teams / Players select, and player mode's data
    const { season, x, y, points, league = 'cfb', v2 = false, highlight = '', mode = 'logos', registry = false, players = false, player = null } = $props();
    // player mode: every title, format and flip below reads the category's columns instead of the team ones
    const cat = player?.category;
    const teamTitle = (m: string) => metricTitle(m, registry);
    // 'metric-registry': titles and the lower-is-better list from the metric registry; off, today's
    const generateTeamMetricTitle = (m: string) => cat ? playerMetricTitle(cat, m) : teamTitle(m);
    // and its short label in the metric menus, its axis label on the axes (each the full title where it has none)
    const menuTitle = (m: string) => metricTitle(m, registry, 'short');
    const axisTitle = (m: string) => cat ? playerMetricTitle(cat, m) : metricTitle(m, registry, 'axis');
    const formatValue = (m: string, v: unknown) => cat ? formatPlayerAxis(cat, m, v) : formatNumberForMetric(m, v);
    const isLowerBetter = (m: string) => cat ? !!PLAYER_AXES[cat][m]?.lower : lowerIsBetter(m, v2, registry);
    const hasBetterSide = (m: string) => cat ? !PLAYER_AXES[cat][m]?.counting : metricHasBetterSide(m);
    let selectedSeason = season;
    let selectedMetricX = x;
    let selectedMetricY = y;

    // v2 ('chart-builder-v2'): the bar above the chart only edits these. Plot is a GET of the builder URL
    // (SSR, cached per URL), so the chart and table keep showing the loaded season/x/y until then.
    const teamFamilies = metricRail(undefined, registry);
    let formEntity = $state(player ? 'player' : 'team');
    let formCategory = $state(cat ?? 'passing');
    let metricFamilies = $derived(formEntity === 'player' ? playerRail(formCategory) : teamFamilies);
    let metricKeys = $derived(metricFamilies.flatMap((f) => f.metrics.map((m) => m.key)));
    let formSeason = $state(String(season));
    let formX = $state(x);
    let formY = $state(y);
    function onRandom() {
        const [nx, ny] = randomAxes(metricKeys);
        formX = nx;
        formY = ny;
    }
    // switching Teams / Players or the category keeps the axes when the new menus have them, else its defaults
    function onEntityChange() {
        if (metricKeys.includes(formX) && metricKeys.includes(formY)) return;
        [formX, formY] = formEntity === 'player' ? PLAYER_DEFAULT_AXES[formCategory] : ['adj_off_epa', 'adj_def_epa'];
    }
    function onPlot(e: SubmitEvent) {
        e.preventDefault();
        // position and minimum carry over only within the loaded category (carriedFilters)
        const target = formEntity === 'player'
            ? playerBuilderUrl(league, { season: formSeason, category: formCategory, x: formX, y: formY, hl: highlight,
                ...carriedFilters(formCategory, cat, selectedPos, selectedMin), mode: cat ? selectedMode : 'dots' })
            : builderUrl(league, { season: formSeason, x: formX, y: formY, hl: highlight, mode: cat ? 'logos' : mode });
        window.location.href = keepPreviewSurface(target, window.location.pathname);
    }

    let conferenceList = [...new Set(points.map(p => p.conference))].sort()

    // player mode's own filters, live like the FBS ones and written back to the URL so the view is shareable
    const positions = cat ? positionsPresent(points) : [];
    // a ?pos= with nobody at that position this season (a shared WR link opened on passing) reads as All
    let selectedPos = $state(player && positions.includes(player.pos) ? player.pos : 'all');
    let selectedMin = $state(player?.min ?? 0);
    let selectedMode = $state(mode);
    const volume = cat ? PLAYER_VOLUME[cat] : null;
    function syncPlayerUrl() {
        const target = playerBuilderUrl(league, { season, category: cat, x, y, hl: highlight, pos: selectedPos, min: selectedMin, mode: selectedMode });
        history.replaceState(history.state, '', keepPreviewSurface(target, window.location.pathname));
        waitToGenerateChart();
    }

    let selectedSort = $state("x");
    let selectedFBSClassFilter = $state("all");
    let selectedConferenceFilter = $state("all");
    // v2: one answer for "is a filter on", read by the chart title and the canvas's accessible name
    let filtered = $derived(selectedFBSClassFilter !== 'all' || selectedConferenceFilter !== 'all' || selectedPos !== 'all' || selectedMin > 0);
    let flipArrow = $derived(isLowerBetter(selectedSort == "x" ? selectedMetricX : selectedMetricY))
    let chartedPoints = $derived(
        (cat ? filterPlayers(points, selectedPos, selectedMin) : points)
            .filter((p) => (selectedFBSClassFilter == "all") || (selectedFBSClassFilter == p.fbs_class))
            .filter((p) => (selectedConferenceFilter == "all") || (selectedConferenceFilter == p.conference))
            // player mode puts a player with no value last; team mode sorts as it always has
            .toSorted((a, b) => cat ? compareAxis(a[selectedSort], b[selectedSort], flipArrow)
                : flipArrow ? (a[selectedSort] - b[selectedSort]) : (b[selectedSort] - a[selectedSort]))
    )
    // the chart and the table title, in player mode naming the category
    const titleFor = (sx: string, sy: string, s: string | number, f: boolean) => cat
        ? `${generateTeamMetricTitle(sy)} vs ${generateTeamMetricTitle(sx)}: ${PLAYER_CATEGORY_TITLES[cat]} (${s})${f ? ' (Filtered)' : ''}`
        : chartTitle(sx, sy, s, f, registry);
    // keyboard and pointer: a name in the table shows that player's tooltip on the chart
    function showPoint(i: number | null) {
        if (!builderChart) return;
        const active = i === null ? [] : [{ datasetIndex: 0, index: i }];
        builderChart.setActiveElements(active);
        builderChart.tooltip?.setActiveElements(active, { x: 0, y: 0 });
        // no animation: sweeping the pointer down 700 rows must not queue 700 animated redraws
        builderChart.update('none');
    }

    // v2 lists the league's own seasons (NFL from 2002), and the copy reads from the same list
    const seasonList = v2 ? LEAGUES[league].seasons : AVAILABLE_SEASONS;
    const yearRange = seasonList.length > 1 ? `${seasonList[0]} to ${seasonList[seasonList.length - 1]}` : `${seasonList[0]}`

    const availableMetricColumns = SDV_TEAM_SUMMARY_AVAILABLE_COLUMNS.filter(m => !["fbs_class", "valid_games", "team_id", "pos_team", "division", "conference", "season"].includes(m) && !m.endsWith("_rank"))
    let availableMetricCategories: Record<string, Record<string, string>> = {
        "Differential - Passing": {},
        "Differential - Rushing": {},
        "Differential - Other": {},
        "Offensive - Passing": {},
        "Defensive - Passing": {},
        "Offensive - Rushing": {},
        "Defensive - Rushing": {},
        "Offensive - Other": {},
        "Defensive - Other": {}
    };

    for (const m of availableMetricColumns) {
        if (m.includes("passrate") && m.includes("_rush")) {
            continue
        }

        if (m.includes("rushrate") && m.includes("_pass")) {
            continue
        }
        
        let category = generateCategoryForMetric(m)
        let subcat = generateSubCategoryForMetric(m)
        const title = menuTitle(m)
        availableMetricCategories[`${category} - ${subcat}`][m] = title;
    }

    const viewport = getCurrentViewport(document, window)
    const imageSize = getImageSizeForViewport(viewport);
    const isDarkMode = window.matchMedia('(prefers-color-scheme: dark)').matches;

    let builderChart: Chart | null = null;
    // v2: the canvas's medians and corner meanings as text, for screen readers
    let summary = $state('');

    function generateChart(chartContext: HTMLElement | null, x: string, y: string) {
        // the grid rule all the site's Chart.js axes share, from the page's text colour
        // read the theme at draw time: isDarkMode was captured at load and goes stale after an OS theme change
        const ink = getComputedStyle(document.body).color;
        const isDarkMode = window.matchMedia('(prefers-color-scheme: dark)').matches;
        const gridLines = chartGridLines(ink, isDarkMode);
        // the axis lines take the zero line's colour; unset, Chart.js draws them near-black, invisible in dark mode
        const axisBorder = { color: (isDarkMode) ? "#8D8D8D" : "#AAAAAA" };
        const minX = Math.min(...chartedPoints.map((t: any) => t.x))
        const maxX = Math.max(...chartedPoints.map((t: any) => t.x))
        const minY = Math.min(...chartedPoints.map((t: any) => t.y))
        const maxY = Math.max(...chartedPoints.map((t: any) => t.y))
        // the public builder's mean, as on main (it drops zeros, so a column of zeros throws into the error note)
        const mean = (k: 'x' | 'y') => (chartedPoints.map((t: any) => parseFloat(t[k])).filter((t: any) => !!t).reduce((a: number, b: number) => a + b)) / chartedPoints.length
        // v2 draws the MEDIAN crosshair (quadrants split the field in half), and never computes the mean.
        // Both medians come from the teams that plot (x and y both present), never reading a null as 0.
        const crosshair = v2 ? plottedMedians(chartedPoints) : null;
        const centerX = crosshair ? (crosshair.x ?? 0) : mean('x');
        const centerY = crosshair ? (crosshair.y ?? 0) : mean('y');
        console.log(`X: centre - ${centerX}, min - ${minX}, max - ${maxX}`)
        console.log(`Y: centre - ${centerY}, min - ${minY}, max - ${maxY}`)

        const suggestedRange = {
            min: {
                x: minX * 1.25,
                y: minY * 1.25,
            },
            max: {
                x: maxX * 1.25,
                y: maxY * 1.25
            }
        }

        const margin = 0.075
        const baseMultiplier = 0.475
        const lineMultiplier = 0.125
        const xAdjust = 0.05

        const shouldFlipYAxis = isLowerBetter(selectedMetricY);
        const shouldFlipXAxis = isLowerBetter(selectedMetricX);
        const quadrants = quadrantLabels(generateTeamMetricTitle(selectedMetricX), generateTeamMetricTitle(selectedMetricY),
            hasBetterSide(selectedMetricX), hasBetterSide(selectedMetricY));
        if (crosshair) {
            summary = chartSummary(crosshair.teams,
                { title: generateTeamMetricTitle(selectedMetricX), median: formatValue(selectedMetricX, centerX) },
                { title: generateTeamMetricTitle(selectedMetricY), median: formatValue(selectedMetricY, centerY) }, quadrants,
                cat ? PLAYER_NOUN[cat] : undefined);
        }

        // player mode's marks: a team-colour dot (outlined in the axis colour, so a dark navy still reads on
        // the dark theme) or a smaller team logo, one Image per team rather than per player
        const background = isDarkMode ? GAME_BACKGROUNDS.dark : GAME_BACKGROUNDS.light;
        const logoSize = Math.max(14, Math.round(imageSize / 2));
        const logos = new Map<string, HTMLImageElement>();
        const logoFor = (teamId: string | number) => {
            const key = String(teamId);
            if (!logos.has(key)) {
                const img = new Image(logoSize, logoSize);
                img.src = isDarkMode && key in SPECIAL_IMAGES_DARK ? SPECIAL_IMAGES_DARK[key]
                    : key in SPECIAL_IMAGES ? SPECIAL_IMAGES[key] : teamLogoUrl(league, key, isDarkMode);
                logos.set(key, img);
            }
            return logos.get(key)!;
        };
        const dotRadius = viewport === 'xs' || viewport === 'sm' ? 4 : 5;
        const markRadius = selectedMode === 'logos' ? logoSize / 2 : dotRadius;
        const playerDataset = cat ? {
            type: 'scatter' as const,
            data: chartedPoints.map((t: any) => ({ x: t.x, y: t.y })),
            showLine: false,
            fill: false,
            ...(selectedMode === 'logos'
                ? { pointRadius: markRadius, pointStyle: chartedPoints.map((t: any) => logoFor(t.team_id)) }
                : {
                    pointRadius: dotRadius,
                    pointHoverRadius: dotRadius + 3,
                    pointStyle: 'circle' as const,
                    backgroundColor: chartedPoints.map((t: any) => dotColor(player.colors[String(t.team_id)], background) ?? STANDARD_THEME_COLOR),
                    borderColor: axisBorder.color,
                    borderWidth: 1,
                }),
        } : null;
        // name labels: the highlight's matches first, then the outliers, wherever a name fits clear of every
        // other name and mark (utils/chartBuilder placeLabels); fewer on a narrow chart
        const labelPx = viewport === 'xs' || viewport === 'sm' ? 9 : 10;
        const maxLabels = viewport === 'xl' || viewport === 'lg' ? 14 : viewport === 'md' ? 8 : 5;
        // the label order and the name widths depend only on the points, so they are worked out once per chart,
        // not on every hover redraw; only the mark positions are read at draw time
        const labelPoints = cat ? chartedPoints : [];
        const order = labelOrder(labelPoints, highlight);
        let widths: number[] | null = null;
        const labelsPlugin = {
            id: 'player-labels',
            afterDatasetsDraw: (chart: any) => {
                const marks = chart.getDatasetMeta(0).data;
                const ctx = chart.ctx;
                ctx.save();
                ctx.font = `${labelPx}px "Chivo", "Fira Mono", serif`;
                widths ??= labelPoints.map((p: any) => ctx.measureText(p.name).width);
                const cands = labelPoints.map((_: any, i: number) => ({
                    x: marks[i]?.x ?? NaN, y: marks[i]?.y ?? NaN, r: markRadius, h: labelPx + 2, w: widths![i],
                }));
                const placed = placeLabels(cands, order.filter((i) => Number.isFinite(cands[i].x) && Number.isFinite(cands[i].y)), chart.chartArea, maxLabels);
                // a halo of the theme's page background keeps a name readable over the median lines
                ctx.lineJoin = 'round';
                ctx.lineWidth = 3;
                ctx.strokeStyle = background;
                ctx.fillStyle = isDarkMode ? CHART_TEXT.dark : CHART_TEXT.light;
                for (const l of placed) {
                    ctx.textAlign = l.align;
                    ctx.strokeText(labelPoints[l.i].name, l.x, l.y);
                    ctx.fillText(labelPoints[l.i].name, l.x, l.y);
                }
                ctx.restore();
            },
        };

        const config: ChartConfiguration<'scatter'> = {
            type: 'scatter',
            data: {
                datasets: playerDataset ? [playerDataset] : [
                    {
                        type: "scatter",
                        data: chartedPoints.map((t: any) => { 
                            return { x: t.x, y: t.y }
                        }),
                        pointRadius: imageSize / 2,
                        pointStyle: chartedPoints.map((t: any) => {
                            const img = new Image(imageSize, imageSize)
                            if (isDarkMode && Object.keys(SPECIAL_IMAGES_DARK).includes(String(t.team_id))) {
                                img.src = SPECIAL_IMAGES_DARK[t.team_id];
                            } else if (Object.keys(SPECIAL_IMAGES).includes(String(t.team_id))) {
                                img.src = SPECIAL_IMAGES[t.team_id];
                            } else {
                                img.src = teamLogoUrl(leagueFromLocation(), t.team_id, isDarkMode)
                            }
                            return img
                        }),
                        showLine: false,
                        fill: false,
                    },
                ]
            },
            plugins: [{
                id: "captions-plugin",
                beforeDatasetsDraw: (chart: any) => {
                    if (viewport == "xl" || viewport == "lg") {
                        let sizeWidth = chart.ctx.canvas.clientWidth;
                        let sizeHeight = chart.ctx.canvas.clientHeight;

                        /* credit */
                        if (selectedMetricX.includes("_adj_") || selectedMetricX.startsWith("adj_") || selectedMetricY.includes("_adj_") || selectedMetricY.startsWith("adj_")) {
                            chart.ctx.save()
                            chart.ctx.textAlign = "right"
                            chart.ctx.font = "8px Helvetica";
                            chart.ctx.globalAlpha = 0.75;
                            chart.ctx.fillStyle = window.matchMedia('(prefers-color-scheme: dark)').matches ? '#e8e6e3' : '#525252';
                            chart.ctx.fillText("Adj EPA/Play methodology adapted from Makenna Hack (@makennahack) and Bud Davis (@jbuddavis).", sizeWidth * (1 - margin + xAdjust), (baseMultiplier - lineMultiplier) * (sizeHeight / 8))
                            chart.ctx.restore();
                        }

                        chart.ctx.save()
                        chart.ctx.textAlign = "left"
                        chart.ctx.font = "8px Helvetica";
                        chart.ctx.globalAlpha = 0.75;
                        chart.ctx.fillStyle = window.matchMedia('(prefers-color-scheme: dark)').matches ? '#e8e6e3' : '#525252';
                        chart.ctx.fillText("From GameOnPaper.com, by Akshay Easwaran (@akeaswaran)", sizeWidth * (margin - 0.02), (baseMultiplier - (2 * lineMultiplier)) * (sizeHeight / 8))
                        chart.ctx.fillText("and Saiem Gilani (@saiemgilani).", sizeWidth * (margin - 0.02), (baseMultiplier - (lineMultiplier)) * (sizeHeight / 8))
                        chart.ctx.restore();

                        // show filters
                        chart.ctx.save()
                        chart.ctx.textAlign = "right"
                        chart.ctx.font = "8px Helvetica";
                        chart.ctx.globalAlpha = 0.75;
                        chart.ctx.fillStyle = window.matchMedia('(prefers-color-scheme: dark)').matches ? '#e8e6e3' : '#525252';
                        const playerFilters = cat ? `, Position - ${selectedPos}, Min. ${volume.label} - ${selectedMin}` : '';
                        chart.ctx.fillText(`Filters: FBS groups - ${selectedFBSClassFilter}, Conferences - ${selectedConferenceFilter}${playerFilters}`, sizeWidth * (1 - margin + xAdjust), (baseMultiplier - (2 * lineMultiplier)) * (sizeHeight / 8))
                        chart.ctx.restore();

                        // v2 lifts the axis-flip note above its bottom quadrant labels, which would sit on top of it
                        const noteX = v2 ? chart.chartArea.right - 4 : sizeWidth * (1 - margin + xAdjust);
                        const noteY = v2 ? chartLabelLayout(chart.chartArea, viewport).flipNote
                            : [(sizeHeight * 0.95) - ((baseMultiplier - (lineMultiplier)) * (sizeHeight / 8)), (sizeHeight * 0.95) - ((baseMultiplier - (2 * lineMultiplier)) * (sizeHeight / 8))];
                        if (shouldFlipYAxis && !shouldFlipXAxis) {
                            chart.ctx.save()
                            chart.ctx.textAlign = "right"
                            chart.ctx.font = "italic 8px Helvetica";
                            chart.ctx.globalAlpha = 0.5;
                            chart.ctx.fillStyle = window.matchMedia('(prefers-color-scheme: dark)').matches ? '#e8e6e3' : '#525252';
                            chart.ctx.fillText("NOTE: y-axis is flipped to ensure 'good' performances are", noteX, noteY[0])
                            chart.ctx.fillText("towards the top and 'bad' performances are towards the bottom.", noteX, noteY[1])
                            chart.ctx.restore();
                        } else if (shouldFlipXAxis && !shouldFlipYAxis) {
                            chart.ctx.save()
                            chart.ctx.textAlign = "right"
                            chart.ctx.font = "italic 8px Helvetica";
                            chart.ctx.globalAlpha = 0.5;
                            chart.ctx.fillStyle = window.matchMedia('(prefers-color-scheme: dark)').matches ? '#e8e6e3' : '#525252';
                            chart.ctx.fillText("NOTE: x-axis is flipped to ensure 'good' performances are", noteX, noteY[0])
                            chart.ctx.fillText("towards the right and 'bad' performances are towards the left.", noteX, noteY[1])
                            chart.ctx.restore();
                        } else if (shouldFlipXAxis && shouldFlipYAxis) {
                            chart.ctx.save()
                            chart.ctx.textAlign = "right"
                            chart.ctx.font = "italic 8px Helvetica";
                            chart.ctx.globalAlpha = 0.5;
                            chart.ctx.fillStyle = window.matchMedia('(prefers-color-scheme: dark)').matches ? '#e8e6e3' : '#525252';
                            chart.ctx.fillText("NOTE: both axes are flipped to ensure 'good' performances are", noteX, noteY[0])
                            chart.ctx.fillText("towards the top-right and 'bad' performances are towards the bottom-left.", noteX, noteY[1])
                            chart.ctx.restore();
                        }
                    }
                },
                afterDraw: (chart) => {
                    const yValue = chart.scales.y.getPixelForValue(centerY);
                    const xValue = chart.scales.x.getPixelForValue(centerX);

                    const ctx = chart.ctx;
                    ctx.save();
                    ctx.beginPath();
                    ctx.moveTo(chart.chartArea.left, yValue);
                    ctx.lineTo(chart.chartArea.right, yValue);
                    ctx.strokeStyle = STANDARD_THEME_COLOR;
                    ctx.globalAlpha = 0.75;
                    ctx.setLineDash([5, 15]);
                    ctx.lineWidth = 2;
                    ctx.stroke();
                    ctx.restore();

                    ctx.save();
                    ctx.beginPath();
                    ctx.moveTo(xValue, chart.chartArea.top);
                    ctx.lineTo(xValue, chart.chartArea.bottom);
                    ctx.strokeStyle = STANDARD_THEME_COLOR;
                    ctx.globalAlpha = 0.75;
                    ctx.setLineDash([5, 15]);
                    ctx.lineWidth = 2;
                    ctx.stroke();
                    ctx.restore();

                    if (v2) {
                        const area = chart.chartArea;
                        const rows = chartLabelLayout(area, viewport);
                        const q = quadrants;
                        const text = isDarkMode ? CHART_TEXT.dark : CHART_TEXT.light;
                        // the MEDIAN labels sit on a pill of the page background (as the drive chart labels its field),
                        // so a logo under one never makes it unreadable
                        const surface = getComputedStyle(document.body).backgroundColor;
                        const pill = (label: string, cx: number, baseline: number) => {
                            const w = ctx.measureText(label).width;
                            ctx.save();
                            ctx.globalAlpha = 0.85;
                            ctx.fillStyle = surface;
                            ctx.beginPath();
                            ctx.roundRect(cx - w / 2 - 3, baseline - rows.median - 2, w + 6, rows.median + 5, 3);
                            ctx.fill();
                            ctx.restore();
                            ctx.fillText(label, cx, baseline);
                        };
                        ctx.save();
                        ctx.fillStyle = text;
                        ctx.font = `bold ${rows.median}px "Chivo", "Fira Mono", serif`;
                        ctx.textAlign = 'center';
                        const yLabel = `MEDIAN ${formatValue(selectedMetricY, centerY)}`;
                        pill(yLabel, area.left + 7 + ctx.measureText(yLabel).width / 2, rows.medianY(yValue));
                        const xLabel = `MEDIAN ${formatValue(selectedMetricX, centerX)}`;
                        pill(xLabel, rows.medianXCentre(xValue, ctx.measureText(xLabel).width), rows.medianX);
                        ctx.font = `${LABEL_PX.quadrant}px "Chivo", "Fira Mono", serif`;
                        ctx.globalAlpha = 0.6;
                        // two labels share each edge: draw them only where they fit side by side (not on a phone-width chart)
                        const widest = Math.max(...Object.values(q).map((t) => ctx.measureText(t).width));
                        if (2 * widest + 16 < area.right - area.left) {
                            ctx.textAlign = 'right';
                            ctx.fillText(q.topRight, area.right - 4, rows.quadrantTop);
                            ctx.fillText(q.bottomRight, area.right - 4, rows.quadrantBottom);
                            ctx.textAlign = 'left';
                            ctx.fillText(q.topLeft, area.left + 4, rows.quadrantTop);
                            ctx.fillText(q.bottomLeft, area.left + 4, rows.quadrantBottom);
                        }
                        ctx.restore();
                    }
                }
            }, ...(cat ? [labelsPlugin] : [])],
            options: {
                responsive: true,
                scales: {
                    x: {
                        reverse: shouldFlipXAxis,
                        border: axisBorder,
                        grid: gridLines,
                        title: {
                        display: true,
                            text: axisTitle(selectedMetricX),
                            color: (isDarkMode) ? '#e8e6e3' : '#525252',
                            font: {
                                size: getAxisTitleSizeForViewport(viewport),
                                family: '"Chivo", "Fira Mono", serif'
                            }
                        },
                        type: 'linear',
                        position: 'bottom',
                        ticks: {
                            color: ink
                        },
                    },
                    y: {
                        reverse: shouldFlipYAxis,
                        border: axisBorder,
                        grid: gridLines,
                        title: {
                        display: true,
                            text: axisTitle(selectedMetricY),
                            color: (isDarkMode) ? '#e8e6e3' : '#525252',
                            font: {
                                size: getAxisTitleSizeForViewport(viewport),
                                family: '"Chivo", "Fira Mono", serif'
                            }
                        },
                        type: 'linear',
                        position: 'bottom',
                        ticks: {
                            color: ink
                        },
                    }
                },
                plugins: {
                    title: {
                        display: true,
                        text: v2 ? titleFor(selectedMetricX, selectedMetricY, selectedSeason, filtered) : `${generateTeamMetricTitle(selectedMetricX)} vs ${generateTeamMetricTitle(selectedMetricY)} - ${selectedSeason}`,
                        color: (isDarkMode) ? "white" : "black",
                        // v2: drop the title below the credit lines, which it overlaps at desktop width (drawn on lg/xl only)
                        ...(v2 && (viewport == "xl" || viewport == "lg") ? { padding: { top: 34, bottom: 10 } } : {}),
                        font: {
                            size: getTitleSizeForViewport(viewport),
                            family: '"Chivo", "Fira Mono", serif'
                        },
                    },
                    legend: {
                        display: false
                    },
                    tooltip: {
                        callbacks: {
                            title: (items) => {
                                const p = chartedPoints[items[0].dataIndex];
                                // player mode: who, for which team, at which position
                                return cat ? `${p.name} (${p.pos_team}${p.pos && p.pos !== 'other' ? `, ${p.pos}` : ''})` : p.pos_team
                            },
                            label: (item) => {
                                const lines = [
                                    `${generateTeamMetricTitle(selectedMetricX)}: ${formatValue(selectedMetricX, item.parsed.x)},`,
                                    `${generateTeamMetricTitle(selectedMetricY)}: ${formatValue(selectedMetricY, item.parsed.y)}`
                                ]
                                // and his volume, the number the minimum filters on
                                if (cat) lines.push(`${volume.label[0].toUpperCase()}${volume.label.slice(1)}: ${formatValue(volume.column, chartedPoints[item.dataIndex].vol)}`)
                                return cat ? lines : lines.join("\n")
                            }
                        }
                    }
                }
            }
        }
        
        if (!builderChart) {
            // Stores the controller so that the chart initialization routine can look it up
            builderChart = new Chart(
                chartContext as ChartItem,
                config
            )
        } else {
            console.log("reloading data with new config")
            builderChart.data = config.data
            builderChart.plugins = config.plugins
            builderChart.options = config.options
            builderChart.update()
        }
    }

    /** An error whose message is the user-facing note, shown in place of "Unable to generate chart." */
    class ChartNoteError extends Error {}

    async function waitToGenerateChart() {
        try {
            const context = await waitForElement(document, "metric_chart_canvas")
            // v2: a season with no values for the pair names what is missing in the error note
            const empty = v2 ? emptyChartMessage(points, selectedMetricX, selectedMetricY, selectedSeason, registry, generateTeamMetricTitle) : null;
            if (empty) throw new ChartNoteError(empty);
            // player mode's filters can match nobody (a minimum above every player): draw the empty chart and keep
            // the canvas, so loosening the filter draws again; the count line says why it is empty
            if (chartedPoints.length == 0 && !cat) {
                throw new Error("Unable to generate chart, no points available.")
            }
            generateChart(context, selectedMetricX, selectedMetricY)
        } catch (e) {
            console.error(e);
            const container = document.getElementById("chart_container");
            if (container) {
                // escapeHtml: the metric keys in a ChartNoteError come from the URL
                const note = e instanceof ChartNoteError ? escapeHtml(e.message) : "Unable to generate chart.";
                container.innerHTML = `<p class='m-0 mb-3 text-muted text-small'>${note} Please reach out to <a href="https://bsky.app/profile/akeaswaran.me">@akeaswaran.me</a> or <a href="https://bsky.app/profile/saiemgilani.bsky.social">@saiemgilani</a> on Bluesky with the page and chart options you're trying to access.</p>`
            }
        }
    }

    async function onChangeSeason(e: Event) {
        selectedSeason = e.target.value
    }

    async function onChangeMetricX(e: Event) {
        selectedMetricX = e.target.value
    }

    async function onChangeMetricY(e: Event) {
        selectedMetricY = e.target.value
    }

    async function onChangeConferenceFilter(e: Event) {
        selectedConferenceFilter = e.target.value
        waitToGenerateChart()
    }

    async function onChangeFBSClassFilter(e: Event) {
        selectedFBSClassFilter = e.target.value
        waitToGenerateChart()
    }

    async function onSubmit(e: Event) {
        e.preventDefault()
        const urlParams = new URLSearchParams({
            season: selectedSeason,
            x: selectedMetricX,
            y: selectedMetricY
        })
        window.location = leaguePath(league, `/charts/builder?${urlParams.toString()}`)
    }

    if (document.readyState !== 'loading') {
        console.log(`DOM ready state`)
        waitToGenerateChart()
    } else {
        document.addEventListener('DOMContentLoaded', () => {
            console.log(`DOM content loaded state`)
            waitToGenerateChart()
        })
    }
</script>
<div class="container">
    <div class="row mb-3">
        <div class="col-lg-6 col-xs-12 mb-xs-3">
            <h1>Chart Builder</h1>
            <p class="m-0 text-muted"><strong>Available Seasons:</strong> {yearRange}{league === 'cfb' ? ' - Data shown is from FBS vs FBS games only.' : ''}</p>
            <p class="m-0 mb-2 text-muted text-small">Data from <a href="https://www.sportsdataverse.org">Sportsdataverse</a>, may differ from ESPN due to data availability/quality. Note: other than for Adj EPA/Play, metrics are <strong>not</strong> adjusted for quality of opponent or garbage time.</p>
            <p class="m-0 mb-2 text-muted text-small">Adj EPA/Play methodology adapted from <a href="https://makennnahack.github.io/makenna-hack.github.io/publications/opp_adj_rank_project/">this article</a> by <a href="https://twitter.com/makennnahack">Makenna Hack</a> and <a href="https://blog.collegefootballdata.com/opponent-adjusted-stats-ridge-regression/">this article</a> from <a href="https://twitter.com/jbuddavis">Bud Davis</a>, accounting for home-field advantage, quality of opponent, and garbage time. Only considers FBS vs FBS games -- as a result, adj EPA/Play and normal EPA/Play numbers may differ significantly until all teams have played multiple FBS vs FBS games.</p>
            <p class="m-0 mb-2 text-muted text-small">Note: this page is best viewed on desktop.</p>
        </div>
        {#if !v2}
        <div class="ms-auto col-lg-6 col-xs-12">
            <form class="mb-3 d-flex justify-content-xs-start justify-content-md-end">
                <div class="col-lg-auto mx-sx-0 mx-sm-2">
                    <select class="form-select form-select-md" onchange={onChangeSeason}>
                        <option value="-1" disabled>Choose Season...</option>
                        {#each AVAILABLE_SEASONS as s}
                            <option value={s} selected={(selectedSeason == s)}>{s}</option>
                        {/each}
                    </select>
                </div>
            </form>
            <form class="mb-3 d-flex justify-content-xs-start justify-content-md-end">
                <div class="col-auto mb-xs-3 mb-sm-0 mx-sx-0 mx-sm-2" onchange={onChangeMetricX}>
                    <select class="form-select form-select-md">
                        <option value="-1" disabled>Choose X-Axis Metric...</option>
                        {#each Object.entries(availableMetricCategories) as [cat, metrics]}
                            <optgroup label={cat}>
                                {#each Object.entries(metrics) as [metric, title]}
                                    <option value={metric} selected={(metric == selectedMetricX)}>{title}</option>
                                {/each}
                            </optgroup>
                        {/each}
                    </select>
                </div>
            </form>
            <form class="mb-3 d-flex justify-content-xs-start justify-content-md-end">
                <div class="col-auto mb-xs-3 mb-sm-0 mx-sx-0 mx-sm-2" onchange={onChangeMetricY}>
                    <select class="form-select form-select-md">
                        <option value="-1" disabled>Choose Y-Axis Metric...</option>
                        {#each Object.entries(availableMetricCategories) as [cat, metrics]}
                            <optgroup label={cat}>
                                {#each Object.entries(metrics) as [metric, title]}
                                    <option value={metric} selected={(metric == selectedMetricY)}>{title}</option>
                                {/each}
                            </optgroup>
                        {/each}
                    </select>
                </div>
            </form>
            <div class="mb-3 d-flex justify-content-xs-start justify-content-md-end  mb-xs-3 mb-sm-0 mx-sx-0 mx-sm-2">
                <!-- <a href="#" class="btn btn-md btn-secondary me-2" title="Download Chart" download={`chart-${x}-${y}-${season}.jpg`} id="chart-download">Download Chart</a> -->
                <button onclick={onSubmit} class="btn btn-md btn-primary" title="Generate">Generate</button>
            </div>
        </div>
        {/if}
    </div>
</div>

{#if v2}
<!-- the leaderboards' pickers row (dropdowns/TeamMetricDropdown.svelte), labelled like the player page's season picker -->
<div class="container">
    <form class="row" id="builder-controls" onsubmit={onPlot}>
        {#if players}
        <div class="col-auto mb-3 d-flex align-items-center gap-2">
            <label class="form-label text-muted text-small mb-0" for="builder-entity">Chart</label>
            <select id="builder-entity" class="form-select form-select-md w-auto" bind:value={formEntity} onchange={onEntityChange}>
                <option value="team">Teams</option>
                <option value="player">Players</option>
            </select>
        </div>
        {#if formEntity === 'player'}
        <div class="col-auto mb-3 d-flex align-items-center gap-2">
            <label class="form-label text-muted text-small mb-0" for="builder-category">Category</label>
            <select id="builder-category" class="form-select form-select-md w-auto" bind:value={formCategory} onchange={onEntityChange}>
                {#each PLAYER_CATEGORIES as c}<option value={c}>{PLAYER_CATEGORY_TITLES[c]}</option>{/each}
            </select>
        </div>
        {/if}
        {/if}
        <div class="col-auto mb-3 d-flex align-items-center gap-2">
            <label class="form-label text-muted text-small mb-0" for="builder-season">Season</label>
            <select id="builder-season" class="form-select form-select-md w-auto" bind:value={formSeason}>
                {#each seasonList as s}
                    <option value={String(s)}>{s}</option>
                {/each}
            </select>
        </div>
        {#snippet metricOptions()}
            {#each metricFamilies as fam}
                <optgroup label={fam.family}>
                    {#each fam.metrics as m}<option value={m.key} title={m.title !== m.label ? m.label : undefined}>{m.title}</option>{/each}
                </optgroup>
            {/each}
        {/snippet}
        <div class="col-auto mb-3 d-flex align-items-center gap-2">
            <label class="form-label text-muted text-small mb-0" for="builder-x">X axis</label>
            <select id="builder-x" class="form-select form-select-md w-auto" bind:value={formX}>{@render metricOptions()}</select>
        </div>
        <div class="col-auto mb-3 d-flex align-items-center gap-2">
            <label class="form-label text-muted text-small mb-0" for="builder-y">Y axis</label>
            <select id="builder-y" class="form-select form-select-md w-auto" bind:value={formY}>{@render metricOptions()}</select>
        </div>
        <div class="col-auto mb-3 d-flex gap-2">
            <button type="button" class="btn btn-md btn-outline-secondary" id="random-axes" onclick={onRandom}>Random</button>
            <button type="submit" class="btn btn-md btn-primary" id="plot-chart">Plot</button>
        </div>
    </form>
</div>
<div class="container mb-3" id="chart_container">
    <canvas id="metric_chart_canvas" class="mb-3" width="1200" height="800" role="img" aria-label={titleFor(selectedMetricX, selectedMetricY, selectedSeason, filtered)} aria-describedby="chart-summary"></canvas>
</div>
<p class="visually-hidden" id="chart-summary">{summary}</p>
{:else}
<div class="container mb-3" id="chart_container">
    <canvas id="metric_chart_canvas" class="mb-3" style="display: block; box-sizing: border-box; height: 1200px; width: 800px;"  width="1200" height="800"></canvas>
</div>
{/if}
<div class="container mb-3">
    <div class="row d-flex">
        <div class="col-xs-12 col-sm-auto mb-xs-1 mb-sm-3 mx-xs-0 mx-sm-1 d-flex justify-content-start">
            <span class="align-self-center">Focus on:</span>
        </div>
        {#if cat}
        <!-- player mode: position, a volume minimum and the marks, applied live and kept in the URL -->
        <form class="col-xs-12 col-sm-auto mb-3 mr-xs-0 mr-sm-2 d-flex align-items-center gap-2" onsubmit={(e) => e.preventDefault()}>
            <label class="visually-hidden" for="builder-pos">Position</label>
            <select id="builder-pos" class="form-select form-select-md w-auto" bind:value={selectedPos} onchange={syncPlayerUrl}>
                <option value="all">All Positions</option>
                {#each positions as p}<option value={p}>{p === 'other' ? 'Other' : p}</option>{/each}
            </select>
        </form>
        <form class="col-xs-12 col-sm-auto mb-3 mr-xs-0 mr-sm-2 d-flex align-items-center gap-2" onsubmit={(e) => e.preventDefault()}>
            <label class="form-label text-muted text-small mb-0 text-nowrap" for="builder-min">Min. {volume.label}</label>
            <input id="builder-min" class="form-control form-control-md w-auto" type="number" min="0" step="1" inputmode="numeric" size="5"
                value={selectedMin} onchange={(e) => { selectedMin = Math.max(0, Math.floor(Number(e.currentTarget.value) || 0)); e.currentTarget.value = String(selectedMin); syncPlayerUrl(); }} />
        </form>
        <form class="col-xs-12 col-sm-auto mb-3 mr-xs-0 mr-sm-2 d-flex align-items-center gap-2" onsubmit={(e) => e.preventDefault()}>
            <label class="form-label text-muted text-small mb-0" for="builder-marks">Marks</label>
            <select id="builder-marks" class="form-select form-select-md w-auto" bind:value={selectedMode} onchange={syncPlayerUrl}>
                <option value="dots">Team colours</option>
                <option value="logos">Team logos</option>
            </select>
        </form>
        {/if}

        {#if league === 'cfb'}
        <form class="col-xs-12 col-sm-auto mb-3 mr-xs-0 mr-sm-2 d-flex justify-content-start">
            <select class="form-select form-select-md" onchange={onChangeFBSClassFilter}>
                <option value="-1" disabled>Focus on FBS group...</option>
                <option value="all">All FBS Groups</option>
                {#if selectedSeason >= 2024}
                <option value="G6" selected={selectedFBSClassFilter == "G6"}>Group of 6</option>
                <option value="P4" selected={selectedFBSClassFilter == "P4"}>Power 4 + ND</option>
                {/if}
                {#if selectedSeason < 2024}
                <option value="G5" selected={selectedFBSClassFilter == "G5"}>Group of 5</option>
                <option value="P5" selected={selectedConferenceFilter == "P5"}>Power 5 + ND</option>
                {/if}
            </select>
            
        </form>
        <form class="col-xs-12 col-sm-auto mb-3 mr-xs-0 mr-sm-2 d-flex justify-content-start" onchange={onChangeConferenceFilter}>
            <select class="form-select form-select-md">
                <option value="-1" disabled>Focus on FBS conference...</option>
                <option value="all">All FBS Conferences</option>
                {#each conferenceList as c}
                <option value={c} selected={selectedConferenceFilter == c}>{c}</option>
                {/each}
            </select>
        </form>
        {/if}
    </div>
</div>

<div class="container" id="points_table">
    <div class="row">
        <div class="col-12">
            {#if cat}
            <p class="text-muted text-small mb-1" id="player-count" aria-live="polite">{chartedPoints.length} of {points.length} qualified {PLAYER_NOUN[cat]} (the season leaderboards' minimum){selectedMin > 0 ? `, at least ${selectedMin} ${volume.label}` : ''}.</p>
            <p class="text-muted text-small">Tap/click on the metric titles to sort the table. Focus or hover a name to find the player on the chart.</p>
            <div class="table">
                <table class="table table-responsive table-sm">
                    <thead>
                        <tr>
                            <th class="text-right" colspan="1">Rk</th>
                            <th class="text-left" colspan="1">Player</th>
                            <th class="text-left" colspan="1">Team</th>
                            <th class="text-center" colspan="1">Pos</th>
                            <th class="text-center" colspan="1">{playerMetricTitle(cat, volume.column)}</th>
                            <th class="text-center" colspan="1">
                                <a href="#points_table" class="text-reset" onclick={() => { selectedSort = "x" }}>{generateTeamMetricTitle(selectedMetricX)}</a>
                                <i hidden={selectedSort != "x"} class={`bi-arrow-${flipArrow ? "up" : "down"}`}></i>
                            </th>
                            <th class="text-center" colspan="1">
                                <a href="#points_table" class="text-reset" onclick={() => { selectedSort = "y" }}>{generateTeamMetricTitle(selectedMetricY)}</a>
                                <i hidden={selectedSort != "y"} class={`bi-arrow-${flipArrow ? "up" : "down"}`}></i>
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {#each chartedPoints as p, i (`${p.player_id}-${p.team_id}`)}
                        {@const href = playerChartHref(league, p.player_id, season, player.links)}
                        <tr>
                            <td class="text-right" colspan="1">{i + 1}</td>
                            <td class="text-left text-nowrap" colspan="1">
                                {#if href}
                                <a {href} onfocus={() => showPoint(i)} onblur={() => showPoint(null)} onmouseenter={() => showPoint(i)} onmouseleave={() => showPoint(null)}><strong>{p.name}</strong></a>
                                {:else}
                                <!-- no player page to link: still a focus stop, so the keyboard reaches every point -->
                                <button type="button" class="btn btn-link p-0 align-baseline fw-bold text-reset text-decoration-none" onclick={() => showPoint(i)} onfocus={() => showPoint(i)} onblur={() => showPoint(null)} onmouseenter={() => showPoint(i)} onmouseleave={() => showPoint(null)}>{p.name}</button>
                                {/if}
                            </td>
                            <td class="text-left text-nowrap" colspan="1"><a href={leaguePath(league, `/year/${season}/team/${p.team_id}`)}><img class={`img-fluid team-logo-${p.team_id} me-2`} width="20px" src={`https://a.espncdn.com/i/teamlogos/${espnLogoLeague(leagueFromLocation())}/500/${p.team_id}.png`} alt={`ESPN team id ${p.team_id} ${cleanField(p, "pos_team")}`} title={cleanField(p, "pos_team")}/>{cleanField(p, "pos_team")}</a></td>
                            <td class="text-center" colspan="1">{p.pos && p.pos !== 'other' ? p.pos : '—'}</td>
                            <td class="text-center" colspan="1">{formatValue(volume.column, p.vol)}</td>
                            <td class={`text-center ${generateColorRampValue(parseFloat(p.x_rank), points.length, true)}`} colspan="1">{formatValue(selectedMetricX, p.x)}</td>
                            <td class={`text-center ${generateColorRampValue(parseFloat(p.y_rank), points.length, true)}`} colspan="1">{formatValue(selectedMetricY, p.y)}</td>
                        </tr>
                        {/each}
                    </tbody>
                </table>
            </div>
            {:else}
            <p class="text-muted text-small">Tap/click on the metric titles to sort the table.</p>
            <div class="table">
                <table class="table table-responsive table-sm">
                    <thead>
                        <tr>
                            <th class="text-right" colspan="1">Rk</th>
                            <th class="text-left" colspan="1">Team</th>
                            <th class="text-center" colspan="1">
                                <a href="#points_table" style={isDarkMode ? "color: #e8e6e3" : "color: #212529"} onclick={() => { selectedSort = "x" }}>{generateTeamMetricTitle(selectedMetricX)}</a>
                                <i hidden={selectedSort != "x"} class={`bi-arrow-${flipArrow ? "up" : "down"}`}></i>
                            </th>
                            <th class="text-center" colspan="1">
                                <a href="#points_table" style={isDarkMode ? "color: #e8e6e3" : "color: #212529"} onclick={() => { selectedSort = "y" }}>{generateTeamMetricTitle(selectedMetricY)}</a>
                                <i hidden={selectedSort != "y"} class={`bi-arrow-${flipArrow ? "up" : "down"}`}></i>
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {#each chartedPoints as p, i}
                        <tr>
                            <td class="text-right" colspan="1">{i + 1}</td>
                            <td class="text-left" colspan="1"><a href={leaguePath(league, `/year/${season}/team/${p.team_id}`)}><img class={`img-fluid team-logo-${p.team_id} me-2`} width="20px" src={`https://a.espncdn.com/i/teamlogos/${espnLogoLeague(leagueFromLocation())}/500/${p.team_id}.png`} alt={`ESPN team id ${p.team_id} ${cleanField(p, "pos_team")}`} title={cleanField(p, "pos_team")}/><span class="visually-hidden">{cleanField(p, "pos_team")}</span><strong>{cleanField(p, "pos_team")}</strong></a></td>
                            <td class={`text-center ${generateColorRampValue(parseFloat(p.x_rank), points.length, true)}`} colspan="1">{formatNumberForMetric(selectedMetricX, p.x)}</td>
                            <td class={`text-center ${generateColorRampValue(parseFloat(p.y_rank), points.length, true)}`} colspan="1">{formatNumberForMetric(selectedMetricY, p.y)}</td>
                        </tr>
                        {/each}
                    </tbody>
                </table>
            </div>
            {/if}
        </div>
    </div>
</div>