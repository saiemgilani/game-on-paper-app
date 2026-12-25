
<script>
import { onMount, untrack } from "svelte";
import { determineLuminance, teamColorHex } from "../../../utils/misc";
// dark*: the page's dark-theme pair, passed only with 'game-colours' on
const { id, subtitle, result, plays, offenseColor, defenseColor, darkOffenseColor = null, darkDefenseColor = null, isNeutralSite } = $props();

let fieldColor = "rgb(0, 153, 41)" //"rgba(0, 153, 41, 1.0)" // transparent to avoid issues with team colors
// if (!isNeutralSite && homeTeam.id == 68) {
//     fieldColor = "#12329A"; // Boise State
// } else if (!isNeutralSite && homeTeam.id == 324) {
//     fieldColor = "#307077"; // Coastal Carolina
// }

/* Based off https://github.com/criscokid/Canvas-Field */
class FootballField {
    constructor(elementId, fieldColor = "rgb(0, 153, 41)", team1Color = "#B3A369", team2Color = "#80000A", baseLineWidth = 10, subtitle = null) {
        this.currentPoint = 0;
        this.currentPlayY = 15;
        this.isDrawn = false;

        this.sourceElement = document.getElementById(elementId);

        this.sourceElement.style.width = "720px";
        this.sourceElement.style.height = "300px";
        this.sourceElement.style.border = `12px white solid`;

        // below md the element shrinks to the screen and keeps the bitmap's 2.4:1 ratio (the border
        // is inside the width: Bootstrap makes every element border-box). Desktop keeps the fixed
        // 720x300: a percentage max-width there drops the canvas from the drives table's
        // min-content width and shrinks the whole table.
        const narrow = window.matchMedia("(max-width: 767.98px)");
        const fit = () => {
            this.sourceElement.style.maxWidth = narrow.matches ? "100%" : "";
            this.sourceElement.style.height = narrow.matches ? "auto" : "300px";
        };
        fit();
        narrow.addEventListener("change", fit);
        this.dispose = () => narrow.removeEventListener("change", fit);

        // Set actual size in memory (scaled to account for extra pixel density).
        const dpi = window.devicePixelRatio; // Change to 1 on retina screens to see blurry canvas.
        this.sourceElement.width = 720 * dpi;
        this.sourceElement.height = 300 * dpi;

        this.ctx = this.sourceElement.getContext('2d');
        this.ctx.scale(dpi, dpi);

        this.fieldWidth = 720;
        this.fieldHeight = 300;

        this.playLineWidth = (baseLineWidth / 300) * this.fieldHeight;
        this.playYSpacer = ((baseLineWidth / 5) / 300) * this.fieldHeight;

        this.fieldColor = fieldColor;
        this.fieldSegment = this.fieldWidth / 12;


        this.draw = function () {
            if (this.isDrawn) {
                return;
            }
            this.ctx.save();
            this.ctx.fillStyle = this.fieldColor;
            this.ctx.fillRect(0, 0, this.fieldWidth, this.fieldHeight);
            // this.drawMidfieldLogo("/assets/img/favicon.svg");
            this.fillEndZones();
            this.drawFieldLines();
            this.ctx.restore();

            this.drawRoundedRectText("From GameOnPaper.com, by Akshay Easwaran (@akeaswaran) and Saiem Gilani (@saiemgilani)", this.fieldWidth - (0.5 * this.fieldWidth) + 5, this.fieldHeight - 15, "8px sans-serif");

            if (subtitle) {
                this.drawRoundedRectText(subtitle, 5, (this.fieldHeight - 15), "8px sans-serif");
            }

            this.isDrawn = true;
        };

        this.drawRoundedRectText = function (text, x, y, font = "10px sans-serif", rectColor = "rgba(0,0,0,0.7)", textColor = "white", textAlign = "left", padding = 3) {
            this.ctx.save();
            this.ctx.beginPath();
            this.ctx.font = font;
            let textWidth = this.ctx.measureText(text).width;
            this.ctx.fillStyle = rectColor;

            let fontHeight = parseInt(font, 10);
            let lineHeight = fontHeight + 2.5;

            this.ctx.roundRect(x - (padding / 2), y - (lineHeight / 2), textWidth + padding, lineHeight, (3.125 / 8) * fontHeight);
            this.ctx.fill();
            this.ctx.restore();

            this.ctx.save();
            this.ctx.font = font;
            this.ctx.textAlign = textAlign;
            this.ctx.fillStyle = textColor;
            this.ctx.fillText(text, x, y + (3 / 8) * fontHeight);
            this.ctx.restore();
        };

        this.drawMidfieldLogo = function (url) {
            var ctx = this.ctx;
            let fieldWidth = this.fieldWidth;
            let fieldHeight = this.fieldHeight;

            const logo = new Image();
            logo.crossOrigin = 'anonymous'; // CORS-clean, so Chrome can copy the canvas (resources/chart.ts chartTeamLogo)
            logo.src = url;
            logo.onload = function () {
                var imgSize = (50 / 300) * fieldHeight; // get the context

                // ctx.save();
                ctx.save();
                ctx.globalAlpha = 0.5;
                ctx.drawImage(logo, (fieldWidth / 2) - (imgSize / 2), (fieldHeight / 2) - (imgSize / 2), imgSize, imgSize);
                ctx.restore();
            };
        };

        this.drawFieldLines = function () {
            this.ctx.strokeStyle = "rgb(255, 255, 255)";
            this.ctx.lineWidth = 2;

            let hashmarkWidth = this.fieldSegment / 10;
            let fiveYardHeight = (8 / 300) * this.fieldHeight;
            let twoYardHeight = (5 / 300) * this.fieldHeight;

            // actual field height = 53.3 yards
            // hash width = 40 feet
            let middleHashmarkSeparation = ((40 * 1.875) / 300) * this.fieldHeight;

            //create yard lines
            for (var i = 0; i < 11; i++) {
                if (i != 0) {
                    // top
                    for (var j = 0; j < 5; j++) {
                        this.drawVerticalLine((i * this.fieldSegment) + (j * hashmarkWidth), 0, twoYardHeight);
                    }
                    this.drawVerticalLine((i * this.fieldSegment) + 5 * hashmarkWidth, 0, fiveYardHeight);
                    for (var j = 6; j < 10; j++) {
                        this.drawVerticalLine((i * this.fieldSegment) + (j * hashmarkWidth), 0, twoYardHeight);
                    }

                    for (var j = 0; j < 10; j++) {
                        this.drawVerticalLine((i * this.fieldSegment) + (j * hashmarkWidth), (this.fieldHeight / 2) - (middleHashmarkSeparation / 2) - (fiveYardHeight / 2), (this.fieldHeight / 2) - (middleHashmarkSeparation / 2) + (fiveYardHeight / 2));
                        this.drawVerticalLine((i * this.fieldSegment) + (j * hashmarkWidth), (this.fieldHeight / 2) + (middleHashmarkSeparation / 2) - (fiveYardHeight / 2), (this.fieldHeight / 2) + (middleHashmarkSeparation / 2) + (fiveYardHeight / 2));
                    }

                    // bottom
                    for (var j = 0; j < 5; j++) {
                        this.drawVerticalLine((i * this.fieldSegment) + (j * hashmarkWidth), (this.fieldHeight - twoYardHeight), this.fieldHeight);
                    }
                    this.drawVerticalLine((i * this.fieldSegment) + 5 * hashmarkWidth, (this.fieldHeight - fiveYardHeight), this.fieldHeight);
                    for (var j = 6; j < 10; j++) {
                        this.drawVerticalLine((i * this.fieldSegment) + (j * hashmarkWidth), (this.fieldHeight - twoYardHeight), this.fieldHeight);
                    }
                }

                if (i == 1 || i == 10) {
                    this.drawVerticalLine((i * this.fieldSegment) + 5 * hashmarkWidth, (this.fieldHeight / 2) - (fiveYardHeight / 2), (this.fieldHeight / 2) + (fiveYardHeight / 2));
                }

                // G22 (ACC-2026-0150): the 50 is the heaviest line, so midfield reads at a glance (a phone
                // draws the 720-wide field at about half size); the goal lines stay at 5
                if (i == 5) {
                    this.drawVerticalLine(this.fieldSegment + (i * this.fieldSegment), 0, this.fieldHeight, 9);
                } else if ((i % 5) == 0) {
                    this.drawVerticalLine(this.fieldSegment + (i * this.fieldSegment), 0, this.fieldHeight, 5);
                } else {
                    this.drawVerticalLine(this.fieldSegment + (i * this.fieldSegment), 0, this.fieldHeight, 2);
                }


            }

            let goalpostWidth = (18.5 * 1.875 / 300) * this.fieldHeight;
            this.drawLine(0, (this.fieldHeight / 2) - (goalpostWidth / 2), 0, (this.fieldHeight / 2) + (goalpostWidth / 2), 10, "yellow");
            this.drawLine(this.fieldWidth, (this.fieldHeight / 2) - (goalpostWidth / 2), this.fieldWidth, (this.fieldHeight / 2) + (goalpostWidth / 2), 10, "yellow");
            // this.drawMidfieldLogo(team1.url)
        };

        this.drawVerticalLine = function (x, minY = 0, maxY = this.fieldHeight, lineWidth = 2) {
            this.ctx.save();
            this.ctx.lineWidth = lineWidth;
            this.ctx.beginPath();
            this.ctx.moveTo(x, minY);
            this.ctx.lineTo(x, maxY);
            this.ctx.stroke();
            this.ctx.restore();
        };

        this.drawHorizontalLine = function (minX = 0, maxX = this.fieldWidth, y = 0, lineWidth = 2) {
            this.ctx.save();
            this.ctx.lineWidth = lineWidth;
            this.ctx.beginPath();
            this.ctx.moveTo(minX, y);
            this.ctx.lineTo(maxX, y);
            this.ctx.stroke();
            this.ctx.restore();
        };

        this.drawLine = function (minX = 0, minY = 0, maxX = this.fieldWidth, maxY = this.fieldHeight, lineWidth = null, color = null, shadow = null) {
            if (color) {
                this.ctx.strokeStyle = color;
            }

            if (lineWidth) {
                this.ctx.lineWidth = lineWidth;
            }

            if (shadow) {
                this.ctx.shadowColor = shadow;
                this.ctx.shadowOffsetX = 0;
                this.ctx.shadowOffsetY = 1.25;
            }

            this.ctx.beginPath();
            this.ctx.moveTo(minX, minY);
            this.ctx.lineTo(maxX, maxY);
            this.ctx.stroke();
        };

        this.fillEndZones = function () {
            this.ctx.fillStyle = teamColorHex(team1Color);
            this.ctx.fillRect(0, 0, this.fieldSegment, this.fieldHeight);
            this.ctx.fillStyle = teamColorHex(team2Color);
            this.ctx.fillRect(this.fieldWidth - this.fieldSegment, 0, this.fieldSegment, this.fieldHeight);
        };

        this.translateYardsToGoal = function (x) {
            return (((100 - x) / 100) * (this.fieldWidth - (2 * this.fieldSegment))) + this.fieldSegment;
        };

        this.markPlay = function (color, startYardline, endYardline, text = null, annotation = null) {
            this.ctx.save();
            let startX = this.translateYardsToGoal(startYardline);
            let endX = this.translateYardsToGoal(endYardline);

            let capLength = (this.fieldSegment / 10) / 2;
            this.drawLine(startX, this.currentPlayY, endX - capLength, this.currentPlayY, this.playLineWidth, color);

            let capColor = (determineLuminance(color) > 0.5) ? "black" : "white";
            this.drawLine(endX - capLength, this.currentPlayY, endX, this.currentPlayY, this.playLineWidth, capColor);

            if (text) {
                var minX = (startYardline < endYardline) ? endYardline : startYardline;
                minX = this.translateYardsToGoal(minX - 0.5);
                if (minX >= (endX - capLength) && minX <= endX) {
                    minX += (capLength + 2);
                }
                this.drawRoundedRectText(text, minX, this.currentPlayY, "8px sans-serif", "#00000000", "white");
            }

            if (annotation) {
                let maxX = (startX > endX) ? startX : endX;
                this.drawRoundedRectText(annotation, maxX + 3, this.currentPlayY);
            }

            this.currentPlayY = this.currentPlayY + this.playLineWidth + this.playYSpacer;
            this.ctx.restore();
        };

        this.draw();
    }
}

// the field on the canvas now: a redraw replaces it, so its breakpoint listener must go with it
let activeField = null;
function drawDrive() {
    activeField?.dispose();
    // the dark pair when the page made one and the theme is dark, else the light pair / each team's own colour
    const dark = darkOffenseColor && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const offense = dark ? darkOffenseColor : offenseColor;
    const defense = dark ? darkDefenseColor : defenseColor;
    const field = new FootballField(
        `football-field-${id}`,
        fieldColor,
        offense,
        defense,
        10,
        subtitle
    )
    activeField = field;


    field.draw();


    for (var i = 0; i < plays.length; i++) {
        let play = plays[i];
        let annotation = (i == plays.length - 1) ? result : null
        var text = (play['rush'] == true) ? 'R' : null
        text = (play['pass'] == true) ? 'P' : text
        let endYardsToEndzone = (play.end.team.id != play.start.team.id) ? 100 - play.end.yardsToEndzone : play.end.yardsToEndzone
        endYardsToEndzone = (play.end.team.id == play.start.team.id & play.end.yardsToEndzone == 99) ? 0 : endYardsToEndzone
        endYardsToEndzone = (play.type.text.includes("Punt") || (play.end.team.id != play.start.team.id & play.end.yardsToEndzone == 99)) ? play.start.yardsToEndzone : endYardsToEndzone;
        if (!['Kickoff', 'Timeout', 'Kickoff Return (Offense)', "Field Goal Good", "Field Goal Missed"].includes(play.type.text)) {
            field.markPlay(teamColorHex(offense), play.start.yardsToEndzone, endYardsToEndzone, text, annotation);
        } else if (["Field Goal Good", "Field Goal Missed"].includes(play.type.text)) {
            field.markPlay(teamColorHex(offense), play.start.yardsToEndzone, play.start.yardsToEndzone, text, annotation);
        }
    }
}

// onMount, not DOMContentLoaded: a client:only island often mounts after that event
// has fired, and the listener then never runs (blank 300x150 canvas); onMount also
// guarantees the canvas below exists
onMount(() => {
    drawDrive();
    if (!darkOffenseColor) return () => activeField?.dispose();
    // a new FootballField resizes (and so clears) the canvas: redraw in the other theme's colours when it flips
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    scheme.addEventListener('change', drawDrive);
    return () => {
        scheme.removeEventListener('change', drawDrive);
        activeField?.dispose();
    };
});

// a live page's refresh (utils/liveRefresh.ts) hands the drive under way its new plays
let opened = false;
$effect(() => {
    void [plays, subtitle, result];
    if (opened) untrack(drawDrive);
    opened = true;
});

</script>

<canvas id={`football-field-${id}`}></canvas>