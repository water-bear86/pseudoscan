import * as T from 'three';
import { wordmark } from './wordmark.js';
import { brandImage } from './labels.js';
import { STEP, MAX_DEPTH, MAX_HEIGHT, createCameraRig, tourPoint, tourStop } from './camera.js';
import { short } from '../util.js';
import { tourRoute } from './graph.js';

const cyan = '#60f8eb',
  teal = '#42f0c0',
  gold = '#ffbc6e',
  ice = '#a5baff',
  sun = '#d3fffb';
const { clamp } = T.MathUtils;
const colorOf = (n) =>
  n.side === 'in' ? cyan : n.side === 'out' ? gold : n.side === 'link' ? ice : sun;
const traceColor = (incoming, possible) => (possible ? gold : incoming ? cyan : teal);

function randomSequence(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

const spreadScale = (spread, scale) => scale.set(1, 0.48 + 0.52 * spread, spread);

// The order of discovery is stable. A new neighbor only takes a free position,
// even when the same account shows up in several layers or has two-way flows.
export function layout(model, spread) {
  const counts = new Map(),
    places = new Map(),
    bands = new Map();
  const adjustable = !model.trace && Number.isFinite(spread);
  const scale = adjustable && spreadScale(clamp(spread, 0, 1), new T.Vector3());
  const route = new Set(model.path);
  for (const n of model.nodes) {
    const d = n.layer || 0;
    const index = counts.get(d) || 0;
    counts.set(d, index + 1);
    const rand = randomSequence(
      Array.from(n.id).reduce((v, c) => Math.imul(v ^ c.charCodeAt(0), 16777619), 37),
    );
    const main = route.has(n.id) || n.id === model.root;
    const phase = (index * 0.618033989 + (d > 0 ? (adjustable ? 0.73 : 0.58) : 0.24)) % 1;
    const band = 1 + Math.floor(index / 20);
    const height = adjustable
      ? Math.min(MAX_HEIGHT, 130 + (band - 1) * 5)
      : Math.min(153, 111 + (band - 1) * 12);
    const p = new T.Vector3(d * STEP, 0, 0);
    if (!main) {
      p.x += (rand() - 0.5) * 100;
      p.y = (phase - 0.5) * 2 * height;
      if (adjustable && n.parent && n.parent !== model.root) {
        // One narrow depth band per opened wallet, spread progressively
        // across the volume without reassigning earlier branches.
        if (!bands.has(n.parent)) {
          const lane = (0.77 + bands.size * 0.414213562) % 1;
          bands.set(n.parent, (2 * lane - 1) * (MAX_DEPTH - 21));
        }
        p.z = bands.get(n.parent) + (rand() - 0.5) * 42;
      } else {
        p.z = (rand() - 0.5) * (adjustable ? 2 * MAX_DEPTH : 145);
      }
      if (d === 0 && Math.abs(p.y) < 32) p.y += p.y < 0 ? -36 : 36;
    } else if (n.id !== model.root) {
      p.y = Math.sin(d * 2) * (adjustable ? 58 : 34);
      p.z = Math.cos(d * 3) * (adjustable ? 78 : 20);
    }
    if (adjustable) p.multiply(scale);
    places.set(n.id, p);
  }
  return places;
}

export function routeIds(model) {
  if (model.trace) {
    // The transaction joins transfers from potentially unrelated senders.
    // Only include a sender if the receipt pairs it with this destination.
    const incoming = model.links.filter((l) => !l.possible && l.target === model.root);
    const outgoing = model.links.filter((l) => !l.possible && l.source === model.root);
    const preferred = model.path || [];
    const preferredTarget = preferred[0] === model.root ? preferred[1] : preferred[2];
    const recipient = outgoing.find((l) => l.target === preferredTarget) || outgoing[0];
    const paired = preferred[1] === model.root && preferred[2] === recipient?.target;
    const sender = paired ? incoming.find((l) => l.source === preferred[0]) : null;
    return [
      sender?.source || (incoming.length === 1 && incoming[0].source),
      model.root,
      recipient?.target,
    ].filter(Boolean);
  }
  if (model.path.length) return model.path;
  const nodes = new Map(model.nodes.map((n) => [n.id, n]));
  const outward = (side) => {
    let best = [];
    for (const n of model.nodes) {
      if (n.layer * side <= best.length) continue;
      const ids = [];
      let cursor = n;
      while (cursor && cursor.layer * side > 0) {
        ids.unshift(cursor.id);
        cursor = nodes.get(cursor.parent);
      }
      if (cursor?.id === model.root) best = ids;
    }
    return best;
  };
  const route = [...outward(-1).reverse(), model.root, ...outward(1)];
  return route.length > 1 ? route : tourRoute(model);
}

function linkCurve(a, b) {
  const p = b.clone().sub(a);
  const u = a.clone().add(new T.Vector3(p.x * 0.42, p.y * 0.03, p.z * 0.1 + 12));
  const v = b.clone().sub(new T.Vector3(p.x * 0.42, p.y * 0.03, p.z * 0.1 + 12));
  return new T.CubicBezierCurve3(a, u, v, b);
}

// All render passes use matching gaps. A hover highlight must never turn an
// inferred continuation into the solid stroke used for a recorded transfer.
function drawSegments(curve, possible, quality, add) {
  const coords = curve.getPoints(possible ? 48 : quality);
  for (let i = 1; i < coords.length; i++) {
    if (possible && (i - 1) % 4 >= 2) continue;
    add(coords[i - 1], coords[i]);
  }
}

function lineSet(parent, pos, colors, opacity, material) {
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  const mat =
    material ??
    new T.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity,
      depthWrite: false,
      blending: T.AdditiveBlending,
    });
  const mesh = new T.LineSegments(g, mat);
  mesh.frustumCulled = false;
  parent.add(mesh);
  return mesh;
}

function glow(parent, items, shader, order = 1, fly = false) {
  const g = new T.BufferGeometry();
  const values = new Float32Array(items.length * 3);
  const colors = new Float32Array(values.length);
  const sizes = new Float32Array(items.length);
  items.forEach((item, i) => {
    item.p.toArray(values, i * 3);
    new T.Color(item.color).toArray(colors, i * 3);
    sizes[i] = item.size;
  });
  g.setAttribute('position', new T.BufferAttribute(values, 3));
  g.setAttribute('tint', new T.BufferAttribute(colors, 3));
  g.setAttribute('radius', new T.BufferAttribute(sizes, 1));
  const mat = new T.ShaderMaterial({
    uniforms: { scale: { value: 1 }, intensity: { value: 1 }, overview: { value: 0 } },
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: T.AdditiveBlending,
    vertexShader: `
    attribute float radius;
    attribute vec3 tint;
    uniform float scale;
    uniform float overview;
    varying vec3 pigment;
    void main(){
      vec4 p=modelViewMatrix * vec4(position,1.);
      gl_Position=projectionMatrix*p;
      gl_PointSize=clamp(scale * radius / max(8.,gl_Position.w),1.,460.);
      pigment=tint;
      ${
        fly
          ? `
      float fade=smoothstep(3.,32.,-p.z)*mix(1.-smoothstep(240.,1050.,-p.z),1.,overview);
      pigment *= fade;
      gl_PointSize = min(gl_PointSize,230.)*smoothstep(1.,18.,-p.z);
      `
          : ''
      }
    }`,
    fragmentShader:
      `
    varying vec3 pigment;
    uniform float intensity;
    void main(){
      vec2 v = gl_PointCoord * 2. - 1.;
      float r=length(v);
      if(r>1.) discard;
      ` +
      shader +
      `
    }`,
  });
  const mesh = new T.Points(g, mat);
  mesh.renderOrder = order;
  mesh.frustumCulled = false;
  parent.add(mesh);
  return mesh;
}

const star = `
  float f=0.78*exp(-5.*r*r)+0.12*exp(-2.*r);
  gl_FragColor=vec4(pigment, f*intensity);`;
const beacon = `
  float aura = .88*exp(-4.5*r) + .47*exp(-14.*r);
  float body = 1.-smoothstep(.095,.14,r);
  float rays = .75*exp(-abs(v.x)*2.1-abs(v.y)*90.)+.36*exp(-abs(v.y)*5.-abs(v.x)*80.);
  vec3 light = pigment*(aura+body+rays)+vec3(.6)*pow(body,3.);
  gl_FragColor=vec4(light, (1.-smoothstep(.74,1.,r))*intensity);`;

function background(scene) {
  // A fine field of points with real parallax gives even long, sparse hops depth.
  const rnd = randomSequence(4634),
    dust = [];
  for (let i = 0; i < 9800; i++) {
    const p = new T.Vector3((rnd() - 0.5) * 2400, (rnd() - 0.5) * 1250, 175 - rnd() * 1300);
    const col = new T.Color(rnd() > 0.8 ? '#9ccfff' : '#b3dcf5').multiplyScalar(
      0.12 + rnd() ** 3 * 0.79,
    );
    dust.push({ p, color: col, size: 0.48 + rnd() ** 5 * 3.8 });
  }
  return glow(scene, dust, star, 0);
}

function disposeGroup(group) {
  group.traverse((m) => {
    m.geometry?.dispose();
    m.material?.dispose();
  });
  group.clear();
}

export function createScene(el, handlers) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('webgl2', {
    alpha: true,
    antialias: true,
    powerPreference: 'high-performance',
  });
  if (!context) throw new Error('WebGL 2 is unavailable');
  const renderer = new T.WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  renderer.setClearColor(0x000000, 1);
  canvas.setAttribute('aria-hidden', 'true');
  const camera = new T.PerspectiveCamera(46, 1, 0.6, 25000);
  const rig = createCameraRig(camera);
  const scene = new T.Scene();
  const dust = background(scene);
  const group = new T.Group();
  const fixed = new T.Group();
  scene.add(group, fixed);
  const tags = document.createElement('div');
  tags.className = 'map-tags';
  el.append(canvas, tags);

  let width = 0,
    height = 0,
    px = 1;
  const resize = () => {
    width = el.clientWidth || 1;
    height = el.clientHeight || 1;
    px = Math.min(window.devicePixelRatio || 1, 1.7, Math.max(1, Math.sqrt(2700000 / (width * height))));
    renderer.setPixelRatio(px);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(el);
  resize();

  let state = {
    pan: 0,
    elevation: 0,
    tour: null,
    wide: false,
    labels: true,
    identities: false,
    devs: false,
    reduced: false,
    orbit: false,
    focus: null,
    dragging: false,
  };
  let points = [],
    links = [],
    route = [],
    routeNodes = [],
    min = 0,
    max = 0;
  let lines,
    rangeLines,
    spine,
    devLinks,
    sprites,
    sparks,
    core,
    rays,
    cursor,
    pulses,
    hover = null;
  let tagEls = [],
    badgeEls = new Map(),
    prev = 0,
    time = 0,
    raf = 0;
  let selection = null,
    tracing = false,
    visibleTags = [],
    lastLayer = 0;
  let focusEdges, parents, edgeFor;
  let embers = [],
    stream,
    wake,
    trail,
    glider,
    ring,
    highlight;
  const zero = new T.Vector3(),
    screen = new T.Vector3();
  const hovered = (id) => {
    if (hover !== id) {
      hover = id;
      canvas.style.cursor = hover ? 'pointer' : 'grab';
      if (handlers.hover) {
        const n = id ? points.find((p) => p.id === id) : null;
        handlers.hover(n ? id : null, n?.x ?? 0, n?.y ?? 0, n);
      }
    }
  };

  let builtModel,
    builtExpanded,
    spreadTarget = null;

  function build(model, expanded, spread) {
    const target = !model.trace && Number.isFinite(spread) ? clamp(spread, 0, 1) : null;
    const sameGraph = model === builtModel && expanded === builtExpanded;
    const adjustable = target !== null;
    const sameMode = adjustable === (spreadTarget !== null);
    spreadTarget = target;
    // The slider changes the transform only. Keep every buffer, badge,
    // selection and in-flight particle alive while the control is moving.
    if (sameGraph && sameMode) return;
    if (!adjustable) group.scale.setScalar(1);
    else if (!sameMode || model.root !== builtModel?.root) spreadScale(target, group.scale);
    builtModel = model;
    builtExpanded = expanded;
    disposeGroup(group);
    disposeGroup(fixed);
    tracing = !!model.trace;
    focusEdges = null;
    tags.replaceChildren();
    badgeEls = new Map();
    visibleTags = [];
    const places = layout(model, adjustable ? 1 : undefined);
    if (!places.has(hover)) hovered(null);
    routeNodes = routeIds(model);
    route = routeNodes.slice(1).map((id, i) => linkCurve(places.get(routeNodes[i]), places.get(id)));
    const routeSet = new Set(routeNodes);
    const root = places.get(model.root);
    const previousMin = min,
      previousMax = max;
    min = 0;
    max = 0;
    parents = new Map(model.nodes.map((n) => [n.id, n.parent]));
    const oldIds = new Set(points.map((n) => n.id));
    // Limit additive overexposure locally. A large distribution on one
    // side must not dim the handful of counterparties on the other side.
    const density = new Map();
    for (const n of model.nodes) density.set(n.layer, (density.get(n.layer) || 0) + 1);
    const brightness = new Map();
    points = model.nodes.map((n) => {
      const p = places.get(n.id);
      min = Math.min(min, n.layer);
      max = Math.max(max, n.layer);
      const home = n.id === model.root;
      const hub = expanded.has(n.id) || routeSet.has(n.id);
      const light = clamp(56 / density.get(n.layer), 0.048, 1);
      brightness.set(n.id, light);
      const size = home ? 105 : hub ? 56 : Math.min(48, 25 + Math.sqrt(n.degree) * 6) * light ** 0.37;
      const color = tracing && !home ? traceColor(n.layer < 0, n.possible) : colorOf(n);
      return { ...n, p, size, home, hub, color, born: oldIds.has(n.id) ? -10 : time };
    });
    if (!tracing && (min > previousMin || max < previousMax))
      state.pan = clamp(state.pan, min * STEP, max * STEP);
    const segments = [],
      colors = [],
      bright = [],
      glints = [];
    const rand = randomSequence(6624);
    const add = (a, b, c, s = 1, active = false) => {
      const coords = active ? bright : segments,
        cols = active ? glints : colors;
      coords.push(a.x, a.y, a.z, b.x, b.y, b.z);
      const rgb = new T.Color(c).multiplyScalar(s);
      cols.push(rgb.r, rgb.g, rgb.b, rgb.r, rgb.g, rgb.b);
    };
    const flowPoints = [];
    embers = [];
    const stride = Math.max(1, Math.ceil(model.links.length / 540));
    links = model.links.map((edge, i) => {
      const a = places.get(edge.source),
        b = places.get(edge.target);
      const curve = linkCurve(a, b);
      const possible = tracing && edge.possible === true;
      const routeEdge = !possible && routeSet.has(edge.source) && routeSet.has(edge.target);
      const tint = tracing
        ? traceColor(edge.target === model.root, possible)
        : colorOf({ side: edge.dir || 'out' });
      const quality = model.links.length > 400 ? 20 : 44;
      const light = Math.min(brightness.get(edge.source), brightness.get(edge.target));
      const weight = possible
        ? 0.94 * light
        : routeEdge
          ? 0.85
          : (0.32 + Math.min(0.38, 0.065 * (edge.count || 0))) * light;
      const animated =
        !possible &&
        (tracing || edge.dir !== 'link') &&
        (i % Math.max(stride, Math.ceil(0.45 / light)) === 0 || routeEdge);
      drawSegments(curve, possible, quality, (start, end) => add(start, end, tint, weight, routeEdge));
      if (animated) {
        const n = Math.min(4, Math.ceil(Math.sqrt(edge.count || 1)));
        for (let j = 0; j < n; j++)
          flowPoints.push({
            p: a,
            color: tint,
            size: routeEdge ? 11 : 7,
            offset: (j + rand() * 0.55) / n,
            curve,
            edge,
            speed: 0.085 + rand() * 0.096,
          });
      }
      // A sparse stream of small particles gives each edge a sense of
      // depth and velocity independent of the transfer count pulses.
      if (animated) {
        const grain = routeEdge ? 124 : model.links.length > 100 ? 9 : 31;
        for (let k = 0; k < grain; k++) {
          const spread = routeEdge ? 4 : 2;
          embers.push({
            p: a,
            color: new T.Color(tint).multiplyScalar(0.28 + 0.66 * rand()),
            size: rand() * 1.6 + 0.45,
            curve,
            phase: rand(),
            speed: 0.044 + 0.116 * rand(),
            y: (rand() - 0.5) * spread,
            z: (rand() - 0.5) * spread,
          });
        }
      }
      return { ...edge, curve, tint, possible };
    });
    edgeFor = new Map();
    for (const edge of links) {
      edgeFor.set(edge.source + '|' + edge.target, edge);
      edgeFor.set(edge.target + '|' + edge.source, edge);
    }
    selection = undefined;
    lines = lineSet(group, segments, colors, 0.7);
    spine = lineSet(group, bright, glints, 0.95);
    // Range rings and tick marks are anchored to the queried wallet.
    if (root) {
      segments.length = colors.length = 0;
      const range = [23, 34, 60, 96, 145];
      for (const r of range) {
        const count = 256;
        const at = (i, s) =>
          new T.Vector3(
            Math.cos((i * Math.PI * 2) / count) * s,
            Math.sin((i * Math.PI * 2) / count) * s,
            0,
          ).add(root);
        for (let i = 0; i < count; i++) {
          if (r === 34 || r === 96) {
            if (i % 2 === 0)
              add(at(i, r), at(i, r + (i % 8 === 0 ? 2.2 : 0.7)), cyan, r === 34 ? 0.45 : 0.17);
          } else add(at(i, r), at(i + 1, r), cyan, r === 23 ? 0.46 : 0.105);
        }
      }
      rangeLines = lineSet(fixed, segments, colors, 0.7);
    } else rangeLines = null;
    // Only accent direct transfers between labeled developers. A shared
    // counterparty does not constitute a direct link.
    const developers = new Set(points.filter((n) => n.creator).map((n) => n.id));
    const devSegments = [],
      devColors = [];
    for (const link of links) {
      if (link.possible || !developers.has(link.source) || !developers.has(link.target)) continue;
      const coords = link.curve.getPoints(44);
      const color = new T.Color(link.tint).toArray();
      for (let j = 1; j < coords.length; j++) {
        devSegments.push(...coords[j - 1].toArray(), ...coords[j].toArray());
        devColors.push(...color, ...color);
      }
    }
    devLinks = devSegments.length ? lineSet(group, devSegments, devColors, 1) : null;
    sprites = glow(group, points, beacon, 3);
    if (root) {
      const clouds = [];
      for (let i = 0; i < 2450; i++) {
        const angle = rand() * 2 * Math.PI,
          r = 10 + rand() ** 1.9 * 108;
        const p = new T.Vector3(Math.cos(angle) * r, Math.sin(angle) * r, (rand() - 0.5) * r * 0.93).add(
          root,
        );
        clouds.push({
          p,
          color: new T.Color(i % 3 ? cyan : ice).multiplyScalar(0.13 + rand() * 0.42),
          size: rand() * 1.8 + 0.25,
        });
      }
      core = glow(fixed, clouds, star, 0);
    } else core = null;
    stream = glow(group, embers, star, 2);
    const white = '#e8fffa';
    glider = glow(group, [{ p: zero, color: white, size: 22 }], beacon, 7);
    const pathParticles = Array.from({ length: 82 }, (_, i) => ({
      p: zero,
      color: new T.Color(i % 3 ? white : cyan).multiplyScalar(1 - i / 83),
      size: (1 - i / 83) * 3.8,
    }));
    wake = glow(group, pathParticles, star, 5);
    trail = lineSet(
      group,
      new Array(81 * 6).fill(0),
      pathParticles.slice(1).flatMap((n) => [...n.color.toArray(), ...n.color.toArray()]),
      0.92,
    );
    const diamonds = [],
      fills = [];
    for (const n of points) {
      if ((tracing && n.home) || n.creator || n.brand || (!n.label && n.kind === 'wallet')) continue;
      for (const [x, y] of [
        [-1, 0],
        [0, 1],
        [0, 1],
        [1, 0],
        [1, 0],
        [0, -1],
        [0, -1],
        [-1, 0],
      ]) {
        diamonds.push(n.p.x + x * 6, n.p.y + y * 6, n.p.z);
        if (tracing && n.possible) fills.push(1, 0.5, 0.16);
        else fills.push(0.6, 0.86, 1);
      }
    }
    if (diamonds.length) lineSet(group, diamonds, fills, 0.8);
    const marks = [],
      colorsRing = [];
    for (let j = 0; j < 128; j++) {
      if (j % 32 > 20) continue;
      for (const i of [j, j + 1]) {
        const a = (i * Math.PI) / 64;
        marks.push(Math.cos(a), Math.sin(a), 0);
        colorsRing.push(0.68, 1, 1);
      }
    }
    ring = lineSet(fixed, marks, colorsRing, 0.89);
    highlight = glow(fixed, [{ p: zero, color: cyan, size: 64 }], star, 2);
    pulses = flowPoints;
    sparks = glow(group, pulses, star, 4);
    const tails = Array(flowPoints.length * 6).fill(0);
    rays = lineSet(
      group,
      tails,
      flowPoints.flatMap((p) => [
        ...new T.Color(p.color).multiplyScalar(0.04).toArray(),
        ...new T.Color(p.color).toArray(),
      ]),
      0.88,
    );
    cursor = glow(group, [{ p: zero, color: '#ffffff', size: 46 }], beacon, 6);
    for (const n of points) {
      if (tracing && n.home) {
        const marker = document.createElement('div');
        marker.className = 'map-mark home trace-origin';
        marker.textContent = '#';
        marker.hidden = true;
        n.marker = marker;
        tags.append(marker);
        continue;
      }
      const launch = n.creator?.launches?.[0];
      if (!n.brand && !launch) continue;
      const marker = document.createElement('div');
      const type = launch
        ? 'creator'
        : n.brand + ' ' + (n.source === 'Solscan' ? 'exchange' : 'protocol');
      marker.className = 'map-mark ' + type + (n.home ? ' home' : '');
      if (tracing && n.possible) marker.classList.add('possible');
      if (launch) {
        const fallback = document.createElement('span');
        fallback.textContent = launch.symbol.slice(0, 2);
        marker.append(fallback);
      }
      const src = launch ? launch.icon : brandImage(n.brand);
      if (src) {
        const icon = new Image();
        icon.alt = '';
        icon.referrerPolicy = 'no-referrer';
        icon.onerror = () => {
          if (launch) icon.remove();
          else {
            marker.remove();
            n.marker = null;
          }
        };
        icon.src = src;
        marker.append(icon);
      }
      marker.hidden = true;
      n.marker = marker;
      tags.append(marker);
    }
    drawOperatorLinks();
    updateContrast();
    tagEls = Array.from({ length: 19 }, () => {
      const tag = document.createElement('div');
      tag.className = 'map-tag';
      tag.append(document.createElement('span'), document.createElement('small'));
      tag.hidden = true;
      tags.append(tag);
      return tag;
    });
    if (!tracing && state.badges) {
      for (const n of points) {
        const info = state.badges.get(n.id);
        if (!info) continue;
        const badge = document.createElement('button');
        badge.type = 'button';
        badge.className = 'map-fold' + (info.open ? ' open' : '');
        badge.textContent = (info.open ? '−' : '+') + (info.count ? info.count : '');
        badge.title = info.open
          ? 'Collapse this branch' + (info.count ? ' (' + info.count + ' accounts fold away)' : '')
          : 'Expand this account' + (info.count ? ' (' + info.count + ' known accounts)' : '');
        badge.setAttribute('aria-label', badge.title + ': ' + n.id);
        badge.hidden = true;
        badge.addEventListener('pointerdown', (e) => e.stopPropagation());
        badge.addEventListener('click', (e) => {
          e.stopPropagation();
          handlers.manual();
          handlers.toggle?.(n.id);
        });
        badge.addEventListener('dblclick', (e) => e.stopPropagation());
        tags.append(badge);
        badgeEls.set(n.id, badge);
      }
    }
  }

  let operatorLines = null;
  // Dashed glowing "likely same operator" links from the dev connector.
  function drawOperatorLinks() {
    if (operatorLines) {
      operatorLines.removeFromParent();
      operatorLines.geometry.dispose();
      operatorLines.material.dispose();
      operatorLines = null;
    }
    const edges = state.operatorLinks;
    if (tracing || !state.operatorOn || !Array.isArray(edges) || !edges.length) return;
    const at = new Map(points.map((n) => [n.id, n.p]));
    const coords = [];
    const colors = [];
    for (const e of edges) {
      const a = at.get(e.source);
      const b = at.get(e.target);
      if (!a || !b) continue;
      const curve = linkCurve(a, b);
      const strength = 0.55 + 0.45 * Math.max(0, Math.min(1, e.score || 0));
      const color = new T.Color('#ff5fd2').multiplyScalar(strength).toArray();
      drawSegments(curve, true, 48, (p, q) => {
        coords.push(...p.toArray(), ...q.toArray());
        colors.push(...color, ...color);
      });
    }
    if (coords.length) operatorLines = lineSet(group, coords, colors, 0.95);
  }

  function updateContrast() {
    if (!sprites) return;
    const tint = sprites.geometry.attributes.tint;
    const color = new T.Color();
    points.forEach((n, i) => {
      const dim = state.devs ? !n.creator : state.identities && !n.name && !n.label;
      color
        .set(n.color)
        .multiplyScalar(dim ? 0.075 : 1)
        .toArray(tint.array, i * 3);
    });
    tint.needsUpdate = true;
    if (devLinks) devLinks.visible = state.devs;
    spine.material.opacity = state.devs ? 0.12 : 0.95;
    lines.material.opacity = state.devs || state.identities ? 0.24 : 0.7;
    if (rangeLines) rangeLines.material.opacity = lines.material.opacity;
    rays.material.opacity = state.devs || state.identities ? 0.26 : 0.88;
    stream.material.uniforms.intensity.value = sparks.material.uniforms.intensity.value =
      state.devs || state.identities ? 0.28 : 1;
  }

  const hit = (e) => {
    const rect = canvas.getBoundingClientRect();
    const label = visibleTags.find(
      (tag) =>
        Math.abs(e.clientX - rect.left - tag.x) < tag.w / 2 &&
        Math.abs(e.clientY - rect.top - tag.y) < tag.h / 2,
    );
    if (label) return label.node;
    let target = null,
      dist = e.pointerType === 'touch' ? 25 : 17;
    for (const n of points) {
      if (!n.visible || (state.devs && !n.creator)) continue;
      const d = Math.hypot(e.clientX - rect.left - n.x, e.clientY - rect.top - n.y);
      if (d < dist) {
        target = n;
        dist = d;
      }
    }
    return target;
  };
  function project() {
    const candidates = [];
    const compact = width < 760;
    for (const n of points) {
      screen.copy(n.p).multiply(group.scale);
      n.distance = screen.distanceTo(camera.position);
      screen.project(camera);
      n.x = ((screen.x + 1) * width) / 2;
      n.y = ((1 - screen.y) * height) / 2;
      n.visible = screen.z < 1 && screen.z > 0 && n.x > 0 && n.y > 0 && n.x < width && n.y < height;
      if (!n.visible || (state.devs && !n.creator)) {
        if (n.marker) n.marker.hidden = true;
        continue;
      }
      n.active = n.id === hover || n.id === state.focus;
      if (!n.active && !n.marker && (!state.labels || (state.identities && !n.name && !n.label)))
        continue;
      // Sort independently of camera position, so labels do not trade places
      // just because the camera crossed their midpoint.
      let priority = 0;
      if (n.active) priority = 10000;
      else if (n.home) priority = 4000;
      else if (n.creator) priority = 3500;
      else if (n.source === 'Solscan') priority = 3000;
      else if (n.marker) priority = 2000;
      else if (n.name || n.label) priority = 1500;
      else if (n.hub) priority = 1000;
      n.priority = priority + Math.min(45, n.degree);
      candidates.push(n);
    }
    candidates.sort((a, b) => b.priority - a.priority);
    const shown = [];
    visibleTags = shown;
    const overlap = (x, y, w, h) =>
      shown.some((b) => Math.abs(x - b.x) < (b.w + w) / 2 + 4 && Math.abs(y - b.y) < (b.h + h) / 2 + 4);
    const place = (el, x, y) => {
      el.hidden = false;
      el.style.transform =
        'translate(-50%,-50%) translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px)';
    };
    // Reserve the badge footprints first. Close groups remain individually
    // selectable via the account list and resolve into separate marks on zoom.
    for (const n of candidates) {
      if (!n.marker) continue;
      const diameter = n.home ? 66 : n.creator ? 42 : n.source === 'Solscan' ? 36 : 28;
      const w = compact ? Math.round(diameter * 0.8) : diameter;
      n.diameter = w;
      if (overlap(n.x, n.y, w, w) || shown.length >= 90) {
        n.marker.hidden = true;
        continue;
      }
      n.marker.style.width = w + 'px';
      n.marker.classList.toggle('hot', n.active);
      place(n.marker, n.x, n.y);
      shown.push({ node: n, x: n.x, y: n.y, w, h: w });
    }
    let i = 0;
    for (const n of candidates) {
      const { active } = n;
      const alias = n.name || n.label;
      const badge = n.marker && !n.marker.hidden;
      if (!active && (!state.labels || (n.marker && !badge) || (state.identities && !alias))) continue;
      const exchange = n.source === 'Solscan';
      const address = n.address || n.id;
      const sub = alias && ((active && !badge) || n.home || exchange || n.creator) ? short(address) : '';
      const title = alias || short(address);
      const w = Math.min(
        active ? 228 : 162,
        Math.max(sub.length * 7, title.length * (n.home ? 9 : exchange ? 7.6 : 6.8)) + 14,
      );
      const h = sub ? (n.home ? 42 : 34) : active || n.home ? 25 : 18;
      const gap = badge
        ? n.diameter / 2 + (n.creator ? 12 : 6)
        : Math.max(
            n.home ? 26 : n.hub ? 15 : 10,
            ((n.size * height) / Math.max(n.distance, 1)) * 0.092,
          );
      const below = [n.x, n.y + gap + h / 2],
        above = [n.x, n.y - gap - h / 2];
      const right = [n.x + gap + w / 2, n.y],
        left = [n.x - gap - w / 2, n.y];
      const options =
        badge && !n.home && !compact
          ? exchange
            ? [below, right, above, left]
            : [right, left, below, above]
          : [below, above];
      // Let adjacent developer labels stack when the phone overview is tight.
      if (compact && badge && n.creator && !n.home)
        options.push([n.x, below[1] + h + 18], [n.x, above[1] - h - 18]);
      const allowed = ([x, y]) =>
        x > w / 2 + 5 &&
        x < width - w / 2 - 5 &&
        y > h / 2 + 12 &&
        y < height - h / 2 - 86 &&
        !(x < 285 && y < (compact ? 188 : 159)) &&
        !(x > width - (compact ? 82 : 315) && y < (compact ? 335 : 90)) &&
        !(
          (x - w / 2 < (compact ? 57 : 92) || x + w / 2 > width - (compact ? 57 : 92)) &&
          Math.abs(y - height * (width < 560 ? 0.56 : 0.5)) < 64 + h / 2
        ) &&
        !overlap(x, y, w, h);
      const coord =
        options.find(allowed) ||
        (active ? [clamp(n.x, w / 2 + 5, width - w / 2 - 5), clamp(below[1], 20, height - 40)] : null);
      if (!coord) continue;
      const [x, y] = coord;
      const tag = tagEls[i++];
      const cls =
        'map-tag' +
        (n.home ? ' home' : '') +
        (active ? ' hot' : '') +
        (n.hub ? ' hub' : '') +
        (alias ? ' named' : '') +
        (exchange ? ' exchange' : '') +
        (n.creator ? ' creator' : '') +
        (tracing && n.possible ? ' possible' : '');
      if (tag.className !== cls) tag.className = cls;
      if (tag.firstChild.textContent !== title) tag.firstChild.textContent = title;
      if (tag.lastChild.textContent !== sub) tag.lastChild.textContent = sub;
      place(tag, x, y);
      tag.style.setProperty('--tone', n.color);
      shown.push({ x, y, w, h, node: n });
      if (i >= (compact ? 5 : width < 1024 ? 10 : 16)) break;
    }
    for (; i < tagEls.length; i++) tagEls[i].hidden = true;
    for (const [id, badge] of badgeEls) {
      const n = points.find((p) => p.id === id);
      if (!n || !n.visible || (state.devs && !n.creator)) {
        badge.hidden = true;
        continue;
      }
      const marker = n.marker && !n.marker.hidden ? n.diameter / 2 : 0;
      const off = Math.max(marker, n.home ? 22 : n.hub ? 13 : 9) + (compact ? 7 : 9);
      const x = n.x + off * 0.8;
      const y = n.y - off * 0.8;
      badge.hidden = x < 0 || y < 0 || x > width || y > height;
      badge.style.transform =
        'translate(-50%,-50%) translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px)';
    }
  }

  function animate(ts) {
    raf = requestAnimationFrame(animate);
    if (!sprites || document.hidden || !width || !height) return;
    const dt = Math.min(0.06, (ts - prev) / 1000);
    prev = ts;
    if (!state.reduced) time += dt;
    handlers.tick(dt);
    if (spreadTarget !== null && group.scale.z !== spreadTarget) {
      const instant = state.reduced || state.tour !== null;
      const spread = instant ? spreadTarget : T.MathUtils.damp(group.scale.z, spreadTarget, 18, dt);
      spreadScale(Math.abs(spread - spreadTarget) < 0.001 ? spreadTarget : spread, group.scale);
    }
    // Reserve space in the overview so opening a lead keeps the receipt fixed.
    rig.update({
      ...state,
      dt,
      min,
      max: tracing ? Math.max(max, 2) : max,
      route,
      graphScale: spreadTarget === null ? null : group.scale,
    });
    dust.position.x = camera.position.x * 0.82;
    const size = (height * px) / (2 * Math.tan((camera.fov * Math.PI) / 360));
    for (const obj of [dust, sprites, sparks, core, cursor]) {
      if (obj) obj.material.uniforms.scale.value = size;
    }
    if (core) core.rotation.z = time * 0.012;
    const positions = sparks.geometry.attributes.position;
    const tails = rays.geometry.attributes.position;
    const replay = state.event;
    const picked = hover || state.focus;
    if (selection !== picked) {
      if (focusEdges) {
        focusEdges.removeFromParent();
        focusEdges.geometry.dispose();
        focusEdges.material.dispose();
        focusEdges = null;
      }
      const coords = [],
        tints = [];
      // Highlight the first-discovered route, never an inferred ownership link.
      for (let id = picked; parents.get(id); id = parents.get(id)) {
        const edge = edgeFor.get(id + '|' + parents.get(id));
        if (!edge) break;
        const tint = tracing ? new T.Color(edge.tint).toArray() : [0.78, 0.96, 1];
        drawSegments(edge.curve, edge.possible, 52, (a, b) => {
          coords.push(...a.toArray(), ...b.toArray());
          tints.push(...tint, ...tint);
        });
      }
      if (coords.length) focusEdges = lineSet(group, coords, tints, 0.94);
    }
    const radii = sprites.geometry.attributes.radius;
    // Hover, selection and playback are independent of the camera target.
    const target = points.find((n) => n.id === picked && (!state.devs || n.creator));
    ring.visible = highlight.visible = !!target;
    if (target) {
      if (tracing && selection !== picked) {
        ring.material.color.set(target.possible ? gold : '#ffffff');
        const tint = new T.Color(target.color);
        const attr = highlight.geometry.attributes.tint;
        attr.setXYZ(0, tint.r, tint.g, tint.b);
        attr.needsUpdate = true;
      }
      ring.position.copy(target.p).multiply(group.scale);
      ring.quaternion.copy(camera.quaternion);
      ring.rotateZ(time * 0.45);
      ring.scale.setScalar((ring.position.distanceTo(camera.position) * 28) / height);
      highlight.position.copy(ring.position);
      highlight.material.uniforms.intensity.value = 0.33;
    }
    if (selection !== picked || !state.reduced) {
      points.forEach((n, i) => {
        const age = state.reduced ? 1 : clamp((time - n.born) * 2.2, 0, 1);
        radii.setX(i, n.size * (n.id === picked ? 1.32 : 1) * (1 - (1 - age) ** 3));
      });
      radii.needsUpdate = true;
      selection = picked;
    }
    pulses.forEach(({ offset, speed, curve }, i) => {
      const t = (time * speed + offset) % 1;
      curve.getPoint(t, screen);
      positions.setXYZ(i, screen.x, screen.y, screen.z);
      tails.setXYZ(i * 2 + 1, screen.x, screen.y, screen.z);
      curve.getPoint(Math.max(0, t - 0.082), screen);
      tails.setXYZ(i * 2, screen.x, screen.y, screen.z);
    });
    const specks = stream.geometry.attributes.position;
    if (!state.reduced) {
      embers.forEach(({ curve, phase, speed, y, z }, i) => {
        const f = (phase + time * speed) % 1;
        curve.getPoint(f, screen);
        const spread = Math.sin(f * Math.PI);
        specks.setXYZ(i, screen.x, screen.y + y * spread, screen.z + z * spread);
      });
      specks.needsUpdate = true;
    }
    stream.visible = !replay && !state.reduced;
    glider.visible =
      trail.visible =
      wake.visible =
        state.tour !== null && route.length > 0 && !state.reduced;
    if (glider.visible) {
      const trace = wake.geometry.attributes.position;
      const line = trail.geometry.attributes.position;
      for (let i = 0; i < trace.count; i++) {
        tourPoint(route, state.tour - (i * 0.0026) / route.length, screen);
        if (!i) glider.position.copy(screen);
        trace.setXYZ(i, screen.x, screen.y, screen.z);
        if (i > 0) line.setXYZ(i * 2 - 1, screen.x, screen.y, screen.z);
        if (i < trace.count - 1) line.setXYZ(i * 2, screen.x, screen.y, screen.z);
      }
      line.needsUpdate = trace.needsUpdate = true;
    }
    positions.needsUpdate = true;
    tails.needsUpdate = true;
    sparks.visible = rays.visible = !replay && !state.reduced;
    cursor.visible = !!replay;
    if (replay) {
      const link = links.find(
        (l) => !l.possible && l.source === replay.source && l.target === replay.target,
      );
      if (link) {
        link.curve.getPoint(state.reduced ? 0.5 : state.phase, screen);
        cursor.position.copy(screen);
      } else cursor.visible = false;
    }
    project();
    const layer = clamp(Math.round(state.pan / STEP), min, max);
    if (lastLayer !== layer) {
      lastLayer = layer;
      handlers.layer(layer);
    }
    renderer.render(scene, camera);
  }

  let drag = null,
    pinch = 0;
  const fingers = new Map();
  const span = () => {
    const [a, b] = fingers.values();
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const down = (e) => {
    canvas.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size > 1) {
      pinch = span();
      drag = null;
      return;
    }
    drag = {
      origin: hit(e)?.id,
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      orbit: state.orbit || e.shiftKey || e.button === 2,
    };
  };
  const move = (e) => {
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size > 1) {
      if (!state.dragging) {
        handlers.manual();
        state.dragging = true;
      }
      const d = span();
      if (d && pinch) rig.zoomBy(d / pinch);
      pinch = d;
      return;
    }
    if (!drag) {
      hovered(hit(e)?.id);
      return;
    }
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    if (!drag.active && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 5) return;
    if (!drag.active) {
      handlers.manual();
      drag.active = true;
      hovered(null);
    }
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (drag.orbit) rig.orbit(dx, dy);
    else {
      state.dragging = true;
      const factor =
        (2 *
          Math.tan((camera.fov * Math.PI) / 360) *
          Math.max(100, camera.position.distanceTo(screen.set(state.pan, state.elevation, 0)))) /
        height;
      state.pan = clamp(
        state.pan - dx * factor * (camera.matrixWorld.elements[0] < 0 ? -1 : 1),
        min * STEP - 40,
        max * STEP + 40,
      );
      state.elevation = clamp(state.elevation + dy * factor, -135, 135);
    }
  };
  const release = (e) => {
    fingers.delete(e.pointerId);
    const done = drag;
    drag = null;
    state.dragging = false;
    if (!done || e.type === 'pointercancel') return;
    if (!done.active) handlers.select(hit(e)?.id || null);
    else if (!done.orbit) {
      const dx = e.clientX - done.startX;
      if (Math.abs(dx) > 45 && done.origin) handlers.expand(done.origin);
      else if (Math.abs(dx) > 45 && state.pan * (dx > 0 ? -1 : 1) >= (dx > 0 ? -min : max) * STEP - 12)
        handlers.edge(dx > 0 ? -1 : 1);
    }
    if (e.pointerType !== 'mouse') hovered(null);
  };
  const wheel = (e) => {
    e.preventDefault();
    handlers.manual();
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY))
      state.pan = clamp(state.pan + e.deltaX * 0.5, min * STEP - 40, max * STEP + 40);
    else rig.zoomBy(Math.exp(-e.deltaY * 0.0013));
  };
  const events = {
    pointerdown: down,
    pointermove: move,
    pointerup: release,
    pointercancel: release,
    pointerleave: () => hovered(null),
    dblclick: (e) => {
      const target = hit(e);
      if (target && handlers.toggle) handlers.toggle(target.id);
    },
    wheel,
    contextmenu: (e) => e.preventDefault(),
    webglcontextlost: (e) => {
      e.preventDefault();
      handlers.failed();
    },
  };
  for (const [name, fn] of Object.entries(events)) canvas.addEventListener(name, fn, { passive: false });
  raf = requestAnimationFrame(animate);
  return {
    build,
    stopAt(progress) {
      return tourStop(route, progress);
    },
    set(next) {
      const operatorChanged =
        ('operatorLinks' in next && next.operatorLinks !== state.operatorLinks) ||
        ('operatorOn' in next && next.operatorOn !== state.operatorOn);
      const badgesChanged =
        'badges' in next &&
        (next.badges?.size !== state.badges?.size ||
          [...(next.badges || [])].some(([id, v]) => {
            const old = state.badges?.get(id);
            return !old || old.open !== v.open || old.count !== v.count;
          }));
      const changed =
        ('identities' in next && next.identities !== state.identities) ||
        ('devs' in next && next.devs !== state.devs);
      Object.assign(state, next);
      if (changed) {
        hovered(null);
        updateContrast();
      }
      if ((badgesChanged || operatorChanged) && builtModel) {
        const model = builtModel;
        builtModel = null;
        build(model, builtExpanded, spreadTarget);
      }
    },
    home() {
      rig.reset();
      state.pan = 0;
      state.elevation = 0;
    },
    hold() {
      rig.hold(state);
    },
    zoom: rig.zoomBy,
    go(layer) {
      state.pan = layer * STEP;
      state.elevation = 0;
    },
    step(dir) {
      const next = Math.round(state.pan / STEP) + dir;
      if (next < min || next > max) handlers.edge(dir);
      else {
        state.pan = next * STEP;
        state.elevation = 0;
      }
    },
    destroy() {
      cancelAnimationFrame(raf);
      observer.disconnect();
      for (const [name, fn] of Object.entries(events)) canvas.removeEventListener(name, fn);
      disposeGroup(scene);
      renderer.dispose();
      canvas.remove();
      tags.remove();
    },
  };
}

export const LANDING_DURATION = 16;
const halfFov = Math.tan(Math.PI / 6);

export function flightPose(seconds, aspect, still = false) {
  const t = still ? LANDING_DURATION : clamp(seconds, 0, LANDING_DURATION);
  const smooth = (a, b) => T.MathUtils.smoothstep(t, a, b);
  const wide = smooth(9.6, LANDING_DURATION);
  const distance = Math.max(382, 698 / aspect) / halfFov;
  // Brake along the centerline, round the last hub, then look back
  // along the branches as the camera settles into its side view.
  const brake = clamp(t - 8, 0, 1.6);
  const approach = 1424 - 150 * (Math.min(8, t) + brake - (brake * brake) / 3.2);
  const yaw = 2.16 * smooth(8, 11.3) - (2.16 - Math.PI / 2) * smooth(11.3, LANDING_DURATION);
  const radius = T.MathUtils.lerp(approach, distance, wide);
  const pivot = -540 * (1 - smooth(10.8, 15.8));
  return { x: radius * Math.sin(yaw), z: pivot + radius * Math.cos(yaw), yaw, wide };
}

function openingGraph() {
  const rand = randomSequence(473812);
  const { strokes, hubs, nodes } = wordmark(rand, cyan, gold);
  const anchors = [],
    branches = [];
  // A small, anonymous graph links the letter clusters. Use the explorer's
  // transfer curves in its native coordinates and rotate the flow down -Z.
  const connect = (a, b, color, brightness) => {
    const local = (p) => new T.Vector3(-p.z, p.y, p.x);
    const route = linkCurve(local(a), local(b)).getPoints(32);
    for (const p of route) p.set(p.z, p.y, -p.x);
    branches.push({ route, color, brightness });
  };
  let last;
  for (let i = 0; i <= 12; i++) {
    const angle = i * 2.4;
    const color = new T.Color(rand() < 0.58 ? cyan : gold);
    const center = new T.Vector3(
      36 * Math.cos(angle),
      (22 + 13 * rand()) * Math.sin(angle),
      612 - i * 102 + (rand() - 0.5) * 42,
    );
    anchors.push({ p: center, color, size: 43 });
    // Range rings pick out the principal hubs, as in the account view.
    if (i === 1 || i === 6 || i === 11) {
      for (const r of [14, 22, 55]) {
        const route = [];
        for (let step = 0; step <= 120; step++) {
          const a = (2 * Math.PI * step) / 120;
          const x = r * Math.cos(a),
            y = r * Math.sin(a);
          route.push(new T.Vector3(i === 11 ? 0 : x, y, i === 11 ? x : 0).add(center));
        }
        branches.push({ route, color, brightness: r === 14 ? 0.43 : 0.18, ring: true });
      }
    }
    if (last) connect(last, center, color, 0.9);
    last = center;
    for (const h of hubs) {
      if (Math.abs(center.z - h.p.z) <= 51) connect(center, h.p, color, 0.68);
    }
    for (let k = 0; k < 22; k++) {
      const phi = (k / 22) * Math.PI * 2 + rand() * 0.25;
      const r = 44 + 152 * rand();
      const sign = k % 2 ? 1 : -1;
      const end = new T.Vector3(
        Math.cos(phi) * r,
        Math.sin(phi) * r,
        center.z + sign * (84 + 135 * rand()),
      );
      const tint = new T.Color(sign > 0 ? cyan : gold);
      connect(center, end, tint, 0.35 + 0.25 * rand());
      anchors.push({ p: end, color: tint, size: 11 + 13 * rand() });
    }
  }
  return { strokes, hubs, nodes, anchors, branches };
}

// Use the same coordinates for the still image when WebGL is unavailable.
export function drawLandingStill(canvas) {
  const ctx = canvas?.getContext('2d');
  if (!ctx) return;
  const { strokes, hubs, nodes, anchors, branches } = openingGraph();
  canvas.width = 2792;
  canvas.height = 840;
  ctx.setTransform(2, 0, 0, -2, canvas.width / 2, canvas.height / 2);
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineWidth = 0.85;
  for (const { route, color, brightness } of [...branches, ...strokes]) {
    ctx.beginPath();
    for (const p of route) ctx.lineTo(-p.z, p.y);
    ctx.strokeStyle = color.getStyle();
    ctx.globalAlpha = brightness * 0.77;
    ctx.stroke();
  }
  ctx.globalAlpha = 0.95;
  for (const { p, color, size } of [...anchors, ...hubs, ...nodes]) {
    ctx.shadowColor = ctx.fillStyle = color.getStyle();
    ctx.shadowBlur = size * 0.43;
    ctx.beginPath();
    ctx.arc(-p.z, p.y, size * 0.084, 0, Math.PI * 2);
    ctx.fill();
  }
}

function openingNetwork(scene) {
  const { strokes, hubs, nodes, anchors, branches } = openingGraph();
  const rand = randomSequence(32801);
  const sparks = [];
  const bundle = (items) => {
    const pos = [],
      colors = [];
    for (const { route, color, brightness, ring } of items) {
      const c = color.clone().multiplyScalar(brightness);
      for (let j = 1; j < route.length; j++) {
        pos.push(...route[j - 1].toArray(), ...route[j].toArray());
        colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
      if (!ring && rand() < 0.6)
        sparks.push({
          route,
          color,
          p: route[0],
          offset: rand(),
          rate: 0.17 + 0.34 * rand(),
          size: 7,
        });
    }
    const material = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: T.AdditiveBlending,
      vertexColors: true,
      uniforms: { wide: { value: 0 }, strength: { value: 1 } },
      vertexShader: `varying vec3 pigment; varying float depth;
        void main(){ vec4 p=modelViewMatrix*vec4(position,1.); pigment=color;depth=-p.z;
          gl_Position=projectionMatrix*p; }`,
      fragmentShader: `varying vec3 pigment;varying float depth;uniform float wide;uniform float strength;
        void main(){float fade=smoothstep(3.,46.,depth)*mix(1.-smoothstep(180.,970.,depth),1.,wide);
          gl_FragColor=vec4(pigment,fade*strength);}`,
    });
    lineSet(scene, pos, colors, 1, material);
    return material.uniforms;
  };
  const letters = bundle(strokes);
  const links = bundle(branches);
  const layer = (items, shader, order) => glow(scene, items, shader, order, true).material.uniforms;
  const mist = layer(
    hubs.map((h) => ({ ...h, size: 105 })),
    star,
    1,
  );
  const dots = layer([...nodes, ...hubs], beacon, 2);
  const flow = layer(anchors, beacon, 2);
  const pulses = glow(scene, sparks, beacon, 3, true);
  const positions = pulses.geometry.attributes.position;
  const moving = pulses.material.uniforms;
  const point = new T.Vector3();
  return (time, wide, scale) => {
    letters.wide.value = links.wide.value = wide;
    letters.strength.value = 0.6 + 0.37 * wide;
    links.strength.value = 1 - 0.33 * wide;
    for (const layer of [mist, dots, flow, moving]) {
      layer.scale.value = scale * (0.55 + 0.85 * wide);
      layer.overview.value = wide;
    }
    mist.intensity.value = 0.105 + 0.058 * wide;
    flow.intensity.value = 1 - 0.21 * wide;
    // Keep the small moving transfers legible once the camera is far away.
    moving.scale.value *= 1 + wide * 0.55;
    moving.intensity.value = 1 - wide * 0.1;
    sparks.forEach(({ route, offset, rate }, i) => {
      const u = ((time * rate + offset) % 1) * (route.length - 1);
      const j = Math.floor(u);
      point.lerpVectors(route[j], route[j + 1], u - j);
      positions.setXYZ(i, point.x, point.y, point.z);
    });
    positions.needsUpdate = true;
  };
}

export function createLandingFlight(host, { skipIntro, startPaused, onArrive }) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('webgl2', {
    antialias: true,
    alpha: true,
    powerPreference: 'low-power',
  });
  if (!context) return null;
  const renderer = new T.WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  renderer.setClearColor(0x000000, 1);
  const camera = new T.PerspectiveCamera(60, 1, 1, 14000);
  const elevation = new T.Matrix4();
  const scene = new T.Scene();
  const dust = background(scene);
  // The normal explorer looks into -Z. Center its star field on the orbital pass.
  dust.position.z = 475;
  dust.material.uniforms.intensity.value = 0.76;
  const network = openingNetwork(scene);
  host.append(canvas);
  let raf,
    last = 0,
    time = skipIntro ? LANDING_DURATION : 0;
  let paused = startPaused,
    width,
    height,
    density,
    offset;
  const draw = () => {
    const { x, z, yaw, wide } = flightPose(time, camera.aspect);
    camera.position.set(x, 0, z);
    camera.rotation.set(0, yaw, 0);
    camera.setViewOffset(width, height, 0, height * offset * wide, width, height);
    // Settle into an orthographic view to preserve the cluster spacing on any screen.
    if (wide > 0) {
      const h = x * halfFov,
        w = h * camera.aspect;
      const shift = -h * 2 * offset * wide;
      elevation
        .makeOrthographic(-w, w, h + shift, -h + shift, camera.near, camera.far)
        .multiplyScalar(x);
      const projection = camera.projectionMatrix.elements;
      const blend = T.MathUtils.smoothstep(wide, 0.2, 1);
      for (let i = 0; i < 16; i++)
        projection[i] = T.MathUtils.lerp(projection[i], elevation.elements[i], blend);
    }
    const scale = (height * density) / (2 * halfFov);
    dust.scale.y = 1 + wide * Math.max(0, 1.75 / camera.aspect - 1);
    dust.material.uniforms.scale.value =
      scale * (0.95 + wide * Math.max(0, 0.98 / camera.aspect - 0.5));
    network(time, wide, scale);
    renderer.render(scene, camera);
  };
  function animate(now) {
    if (document.hidden) last = 0;
    else if (time < LANDING_DURATION || !last || now - last >= 1000 / 30 - 1) {
      // Only the camera clock stops. Keep the packets moving at up to 30 fps.
      const approaching = time < LANDING_DURATION;
      if (last) time += Math.min(0.08, (now - last) / 1000);
      last = now;
      draw();
      if (approaching && time >= LANDING_DURATION) onArrive();
    }
    raf = requestAnimationFrame(animate);
  }
  const query = host.parentElement.querySelector('.ps-query');
  function resize() {
    width = Math.max(1, host.clientWidth);
    height = Math.max(1, host.clientHeight);
    density = Math.min(1.7, window.devicePixelRatio || 1);
    renderer.setPixelRatio(density);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    const top = query?.getBoundingClientRect().top ?? height * 0.64;
    offset = clamp(0.5 - (top + Math.min(90, height * 0.15)) / (2 * height), 0.1, 0.26);
    draw();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  if (query) observer.observe(query);
  resize();
  if (!paused) raf = requestAnimationFrame(animate);
  return {
    pause(next) {
      if (paused === next) return;
      paused = next;
      last = 0;
      cancelAnimationFrame(raf);
      if (!paused) raf = requestAnimationFrame(animate);
    },
    settle() {
      if (time >= LANDING_DURATION) return;
      time = LANDING_DURATION;
      draw();
      onArrive();
    },
    destroy() {
      cancelAnimationFrame(raf);
      observer.disconnect();
      disposeGroup(scene);
      renderer.dispose();
      canvas.remove();
    },
  };
}
