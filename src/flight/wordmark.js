import { Color, Path, QuadraticBezierCurve3, Vector3 } from 'three';

// These curves only bias the density of the anonymous accounts. No outline
// or letter is drawn. Each of the six neighborhoods has its own loose axis.
function letters() {
  const start = (x, y) => new Path().moveTo(x, y);
  return {
    P: [
      start(-57, -87).lineTo(-57, 88),
      start(-57, 88).lineTo(5, 88).bezierCurveTo(87, 88, 87, -14, 5, -14).lineTo(-57, -14),
    ],
    S: [
      start(56, 63)
        .bezierCurveTo(19, 110, -58, 91, -58, 44)
        .bezierCurveTo(-58, -10, 60, 16, 60, -43)
        .bezierCurveTo(60, -98, -28, -107, -61, -61),
    ],
    U: [start(-62, 87).lineTo(-62, -30).bezierCurveTo(-62, -109, 62, -109, 62, -30).lineTo(62, 87)],
    E: [
      start(-55, -88).lineTo(-55, 88),
      start(-55, 88).lineTo(57, 88),
      start(-55, 2).lineTo(40, 2),
      start(-55, -88).lineTo(57, -88),
    ],
    D: [
      start(-58, -88).lineTo(-58, 88),
      start(-58, 88).lineTo(-11, 88).bezierCurveTo(91, 88, 91, -88, -11, -88).lineTo(-58, -88),
    ],
    O: [start(0, 90).bezierCurveTo(93, 90, 93, -90, 0, -90).bezierCurveTo(-93, -90, -93, 90, 0, 90)],
  };
}

// The lens follows -Z and looks along -X at rest. Scatter the junctions in
// depth, so their loose alignment is only apparent from the final angle.
export function wordmark(rand, cyan, gold) {
  const strokes = [],
    nodes = [],
    hubs = [];
  const signed = () => 2 * rand() - 1;
  const tint = () => new Color(rand() < 0.58 ? cyan : gold);
  // Preserve seeded scatter by generating the clusters in their original order.
  Object.entries(letters()).forEach(([glyph, paths]) => {
    const index = 'PSEUDO'.indexOf(glyph);
    const center = (index - 2.5) * 194 + signed() * 10;
    const lift = signed() * 20,
      lean = signed() * 0.16;
    const project = (p, x, y, depth) =>
      new Vector3(depth, lift + p.y + y, -(center + p.x + lean * p.y + x));
    const junctions = new Map();
    function hub(p) {
      const key = Math.round(p.x) + ',' + Math.round(p.y);
      if (junctions.has(key)) return junctions.get(key);
      const node = {
        p: project(p, signed() * 16, signed() * 15, signed() * 95),
        color: tint(),
        size: 24 + 22 * rand(),
      };
      junctions.set(key, node);
      hubs.push(node);
      return node;
    }
    for (const path of paths) {
      const count = Math.max(1, Math.round(path.getLength() / 90));
      const points = path.getSpacedPoints(count * 20);
      for (let section = 0; section < count; section++) {
        const base = section * 20;
        const a = hub(points[base]),
          b = hub(points[base + 20]);
        const population = 10 + Math.floor(rand() * 9);
        for (let j = 0; j < population; j++) {
          // Some spokes trail off early. Others wander outside the band or
          // cross into an adjacent cluster, leaving gaps between the hubs.
          const reverse = j % 2 === 1;
          const root = reverse ? b : a;
          const length = 3 + Math.floor(rand() * 17);
          const sample = (t) => points[base + (reverse ? 20 - t : t)];
          const spread = 14 + 45 * rand() ** 2;
          const endpoint = project(
            sample(length),
            signed() * spread,
            signed() * spread,
            signed() * 134,
          );
          const mid = project(
            sample(Math.round(length / 2)),
            signed() * 24,
            signed() * 24,
            signed() * 106,
          );
          const color = rand() < 0.56 ? root.color : tint();
          const route = new QuadraticBezierCurve3(root.p, mid, endpoint).getPoints(15);
          strokes.push({ route, color, brightness: 0.14 + 0.5 * rand() });
          nodes.push({ p: endpoint, color, size: 8 + rand() ** 1.6 * 16 });
        }
      }
    }
  });
  return { strokes, hubs, nodes };
}
