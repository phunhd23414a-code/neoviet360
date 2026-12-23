#!/usr/bin/env node
/**
 * Draws public/home-wave.svg and home-wave-small.svg: the ribbon "N" made of fine lines behind the home balance.
 * Each sheet of the ribbon is two edge curves with the same number of points; the lines are
 * the curves in between. Edit the points and run: node scripts/gen-home-wave.js
 */
const fs = require("fs");
const path = require("path");

const INK = "#3fa673";
const W = 1248;
const H = 921;
const GATHERED = 6;

// from / to: the two edges. lines: how many curves. opacity: of the first and the last line.
// width: at least 2.8, one screen pixel at the size it is shown; thinner strokes are drawn as dots.
// bow: pushes the start of the middle lines out, so that they begin on a curve and not on a straight cut.
const SHEETS = [
  // Right leg, rising from behind the diagonal
  {
    from: [[834, 456], [838, 428], [846, 390], [866, 290], [908, 178], [1000, 60], [1125, 12], [1260, 4]],
    to: [[1090, 728], [1124, 698], [1157, 622], [1181, 540], [1203, 460], [1226, 380], [1246, 310], [1268, 240]],
    lines: 20, width: 2.9, opacity: [0.7, 0.55], bow: [0, 4]
  },
  // Left leg, over the crest and into the diagonal
  {
    from: [[50, 925], [130, 790], [184, 600], [236, 392], [310, 258], [452, 198], [580, 236], [712, 342], [836, 456]],
    to: [[462, 925], [522, 800], [562, 640], [590, 520], [610, 462], [642, 416], [690, 393], [756, 398], [836, 458]],
    lines: 25, width: 2.9, opacity: [0.72, 0.62]
  },
  // Lines that cross the foot of the left leg
  {
    from: [[50, 925], [190, 800], [330, 716], [470, 650], [570, 602]],
    to: [[400, 925], [440, 890], [478, 846], [514, 790], [540, 720]],
    lines: 9, width: 2.9, opacity: [0.45, 0.35]
  },
  // Front of the diagonal, round the lower fold
  {
    from: [[690, 393], [772, 412], [850, 470], [930, 552], [1000, 628], [1046, 678], [1088, 710]],
    to: [[596, 530], [668, 624], [738, 716], [806, 770], [900, 788], [1012, 771], [1118, 706]],
    lines: 21, width: 2.9, opacity: [0.75, 0.7], bow: [-22, -16], gather: true
  },
  // Faint echo under the fold
  {
    from: [[1010, 768], [1100, 778], [1180, 806], [1262, 838]],
    to: [[806, 772], [890, 868], [1040, 915], [1262, 924]],
    lines: 9, width: 2.9, opacity: [0.25, 0.25]
  }
];

const mix = (a, b, t) => a + (b - a) * t;
const r = (n) => Math.round(n * 10) / 10;

/** Catmull-Rom through the points, written as cubic Beziers. */
function curve(points) {
  const at = (i) => points[Math.max(0, Math.min(points.length - 1, i))];
  let d = `M${r(points[0][0])} ${r(points[0][1])}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${[...c1, ...c2, ...p2].map(r).join(" ")}`;
  }
  return d;
}

/** share: how much of the lines to draw; weight: how much thicker they are. */
function draw(file, share, weight) {
  const groups = SHEETS.map((s) => {
    const lines = Math.round(s.lines * share);
    const paths = [];
    for (let i = 0; i < lines; i += 1) {
      const t = i / (lines - 1);
      const points = s.from.map((p, k) => [mix(p[0], s.to[k][0], t), mix(p[1], s.to[k][1], t)]);
      // Where a sheet narrows, lines meet in groups at the end, so the fold stays drawn and not filled.
      if (s.gather) {
        const u = Math.round(t * GATHERED) / GATHERED;
        const [a, b] = [s.from.at(-1), s.to.at(-1)];
        points[points.length - 1] = [mix(a[0], b[0], u), mix(a[1], b[1], u)];
      }
      if (s.bow) points[0] = points[0].map((v, k) => v + s.bow[k] * Math.sin(Math.PI * t));
      paths.push(`<path opacity="${mix(s.opacity[0], s.opacity[1], t).toFixed(2)}" d="${curve(points)}"/>`);
    }
    return `<g stroke-width="${r(s.width * weight)}">${paths.join("")}</g>`;
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" fill="none" stroke="${INK}" stroke-linecap="round">${groups.join("")}</svg>\n`;
  fs.writeFileSync(path.resolve(__dirname, "..", "public", file), svg);
  console.log(`${file}: ${(svg.length / 1024).toFixed(1)} kB`);
}

draw("home-wave.svg", 1, 1);
draw("home-wave-small.svg", 0.5, 2); // phones show it about 140px wide, where the full set would blur
