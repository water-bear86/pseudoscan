const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
const colors = { buy: '#58f7d4', sell: '#ffb567', pool: '#acfff5' };
const tau = Math.PI * 2;

function seedFor(key) {
  let seed = 2166136261;
  for (const ch of key) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619);
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

// Each address keeps its own coordinates as other wallets enter or leave.
// An arm groups swaps by direction, never by inferred wallet ownership.
function place(node) {
  const random = seedFor(node.address);
  const sign = node.side === 'buy' ? -1 : 1;
  const t = 0.13 + 0.85 * random();
  const lane = Math.floor(random() * 5) - 2;
  const spread = Math.sin(Math.PI * t * 0.86);
  const x = sign * t;
  const y = sign * (0.26 * Math.sin(t * 5.5) + (lane + random() - 0.5) * (0.15 + spread * 0.13));
  const z = Math.sin(lane * 2.7 + t * 4) * 0.32 + (random() - 0.5) * 0.9;
  const sweep = sign * (random() * 0.34 + 0.18);
  return {
    ...node,
    x, y, z,
    a: [x * 0.34, y * 0.12 + sweep * t, z * 0.28],
    b: [x * 0.67 + sign * (random() - 0.5) * 0.23, y * 0.9 + sweep * t, z * 0.92],
    phase: random(),
    speed: 0.18 + random() * 0.21,
    size: 2.3 + Math.min(11, 2.7 * Math.log10(1 + node.usd)),
  };
}

function disc(ctx, x, y, r) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, tau);
}

function sprite(color) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const halo = ctx.createRadialGradient(64, 64, 10, 64, 64, 64);
  halo.addColorStop(0, color + 'a8');
  halo.addColorStop(0.16, color + '40');
  halo.addColorStop(0.55, color + '0d');
  halo.addColorStop(1, color + '00');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, 128, 128);
  const body = ctx.createRadialGradient(60, 59, 0, 64, 64, 12);
  body.addColorStop(0, '#ffffff');
  body.addColorStop(0.42, color);
  body.addColorStop(0.87, color + '80');
  body.addColorStop(1, '#ffffff');
  disc(ctx, 64, 64, 12);
  ctx.fillStyle = body;
  ctx.fill();
  return canvas;
}

export function createReplayScene(host, { onHover, onSelect }) {
  const base = document.createElement('canvas');
  base.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:grab';
  base.setAttribute('aria-hidden', 'true');
  const canvas = base.cloneNode();
  base.style.pointerEvents = 'none';
  const ctx = base.getContext('2d');
  const fx = canvas.getContext('2d');
  host.append(base, canvas);
  const orbs = { buy: sprite(colors.buy), sell: sprite(colors.sell), pool: sprite(colors.pool) };
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const events = new AbortController();
  const pointers = new Map();
  const random = seedFor('psuedo.replay');
  const stars = Array.from({ length: 950 }, () => [random(), random(), random()]);
  let width, height, cx, cy, yaw = 0, pitch = 0, zoom = 1;
  let points = [], selected = null, hovered = null, frame = 0, dirty = false;
  let dragged = false, last = 0;

  function paint() {
    const sinY = Math.sin(yaw), cosY = Math.cos(yaw);
    const sinX = Math.sin(pitch), cosX = Math.cos(pitch);
    const depth = Math.min(cx, cy * 1.35);
    const focal = Math.max(cx, cy) * 2.85;
    const project = (x, y, z) => {
      x *= cx * 0.84;
      y *= cy * 0.82;
      z *= depth * 0.68;
      const back = z * cosY - x * sinY;
      const scale = focal / (focal - (back * cosX + y * sinX));
      return {
        x: cx + (x * cosY + z * sinY) * zoom * scale,
        y: cy + (y * cosX - back * sinX) * zoom * scale,
        scale,
      };
    };
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#a7d9ff';
    for (const [u, v, light] of stars) {
      ctx.globalAlpha = 0.09 + light * light * 0.38;
      const s = 0.55 + light ** 7;
      ctx.fillRect(((u + yaw * light * 0.018) % 1 + 1) % 1 * width, (v + pitch * light * 0.03) * height, s, s);
    }
    const density = clamp(Math.sqrt((width * height) / (1350 * (points.length + 35))), 0.56, 1.22);
    const lineAlpha = clamp(4 / Math.sqrt(points.length), 0.12, 0.55);
    for (const p of points) {
      p.end = project(p.x, p.y, p.z);
      p.start = project(...p.a);
      p.bend = project(...p.b);
      p.r = clamp(p.size * density * p.end.scale * Math.sqrt(zoom), 2, 30);
    }
    points.sort((a, b) => a.end.scale - b.end.scale);
    for (const p of points) {
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.bezierCurveTo(p.start.x, p.start.y, p.bend.x, p.bend.y, p.end.x, p.end.y);
      ctx.globalAlpha = lineAlpha * (p.active ? 1.35 : 0.72);
      ctx.strokeStyle = colors[p.side];
      ctx.lineWidth = 0.48 + p.r * 0.057;
      ctx.stroke();
    }
    for (const p of points) {
      const { x, y, scale } = p.end;
      const r = p.r * 5.33;
      ctx.globalAlpha = clamp((p.active ? 1.08 : 0.78) * scale, 0.46, 1);
      ctx.drawImage(orbs[p.side], x - r, y - r, 2 * r, 2 * r);
    }
    ctx.globalAlpha = 1;
    const core = clamp(Math.min(width, height) * 0.033, 9, 18) * Math.sqrt(zoom);
    ctx.drawImage(orbs.pool, cx - core * 6, cy - core * 6, core * 12, core * 12);
    ctx.lineWidth = 1;
    for (const dir of [0, 1]) {
      ctx.beginPath();
      ctx.arc(cx, cy, core * 1.58, dir * Math.PI + 0.13, (dir + 1) * Math.PI - 0.13);
      ctx.strokeStyle = dir ? colors.buy : colors.sell;
      ctx.stroke();
    }
    disc(ctx, cx, cy, core * 2.06);
    ctx.strokeStyle = '#bdfffb44';
    ctx.stroke();
  }

  function render(now) {
    frame = 0;
    const moving = !motion.matches && points.length > 0;
    if (moving) frame = requestAnimationFrame(render);
    if (!dirty && now - last < (points.length > 280 ? 31 : 15)) return;
    if (dirty) paint();
    last = now;
    dirty = false;
    fx.clearRect(0, 0, width, height);
    for (const p of points) {
      const { x, y } = p.end;
      const focus = p.address === selected || p.address === hovered;
      if (focus) {
        fx.beginPath();
        fx.moveTo(cx, cy);
        fx.bezierCurveTo(p.start.x, p.start.y, p.bend.x, p.bend.y, x, y);
        fx.lineWidth = 1.4;
        fx.strokeStyle = colors[p.side];
        fx.stroke();
        disc(fx, x, y, p.r + 5);
        fx.strokeStyle = '#eeffff';
        fx.stroke();
      }
      if (!moving || (!focus && p.phase * points.length > (p.active ? 150 : 55))) continue;
      const clock = (now * 0.001 * p.speed + p.phase) % 1;
      const t = p.side === 'buy' ? clock : 1 - clock;
      const u = 1 - t;
      const px = u ** 3 * cx + 3 * u * u * t * p.start.x + 3 * t * t * u * p.bend.x + t ** 3 * x;
      const py = u ** 3 * cy + 3 * u * u * t * p.start.y + 3 * t * t * u * p.bend.y + t ** 3 * y;
      const size = focus ? 14 : p.active ? 9 : 6;
      fx.drawImage(orbs[p.side], px - size, py - size, 2 * size, 2 * size);
    }
  }

  function refresh() {
    dirty = true;
    if (!frame) frame = requestAnimationFrame(render);
  }
  function hover(point) {
    const address = point?.address ?? null;
    if (hovered === address) return;
    hovered = address;
    canvas.style.cursor = hovered ? 'pointer' : 'grab';
    onHover(hovered, point?.end.x ?? 0, point?.end.y ?? 0);
    refresh();
  }
  function hit(event) {
    const bounds = canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
    let winner, score = 1;
    for (const p of points) {
      if (!p.end) continue;
      const distance = Math.hypot(p.end.x - x, p.end.y - y);
      const radius = Math.max(p.r + 4, event.pointerType === 'touch' ? 18 : 8);
      if (distance / radius <= score) {
        winner = p;
        score = distance / radius;
      }
    }
    return winner;
  }
  function resize() {
    width = Math.max(1, host.clientWidth);
    height = Math.max(1, host.clientHeight);
    cx = width / 2;
    cy = height / 2;
    const dpr = Math.min(devicePixelRatio || 1, 2, Math.sqrt(2800000 / (width * height)));
    for (const layer of [ctx, fx]) {
      layer.canvas.width = Math.round(width * dpr);
      layer.canvas.height = Math.round(height * dpr);
      layer.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    hover(null);
    refresh();
  }

  const observer = new ResizeObserver(resize);
  observer.observe(host);
  resize();
  const listen = (type, fn) => canvas.addEventListener(type, fn, { signal: events.signal });
  motion.addEventListener('change', refresh, { signal: events.signal });
  listen('pointerdown', (e) => {
    if (e.button !== 0) return;
    hover(null);
    pointers.set(e.pointerId, e);
    dragged = pointers.size > 1;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
  });
  listen('pointermove', (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) {
      if (e.pointerType !== 'touch' && !pointers.size) hover(hit(e));
      return;
    }
    const dx = e.clientX - prev.clientX, dy = e.clientY - prev.clientY;
    if (!dragged && Math.hypot(dx, dy) < 4) return;
    dragged = true;
    if (pointers.size === 1) {
      yaw += dx * 0.007;
      pitch = clamp(pitch - dy * 0.006, -1.35, 1.35);
    } else {
      const other = [...pointers.values()].find((p) => p !== prev);
      const gap = (p) => Math.max(1, Math.hypot(p.clientX - other.clientX, p.clientY - other.clientY));
      zoom = clamp(zoom * gap(e) / gap(prev), 0.42, 4);
    }
    pointers.set(e.pointerId, e);
    refresh();
  });
  function release(e) {
    if (!pointers.delete(e.pointerId) || pointers.size) return;
    canvas.style.cursor = 'grab';
    if (e.type === 'pointerup' && !dragged) onSelect(hit(e)?.address ?? null);
  }
  listen('pointerup', release);
  listen('lostpointercapture', release);
  listen('pointercancel', release);
  listen('pointerleave', () => hover(null));
  listen('wheel', (e) => {
    e.preventDefault();
    hover(null);
    zoom = clamp(zoom * Math.exp(-e.deltaY * (e.deltaMode ? 0.04 : 0.0016)), 0.42, 4);
    refresh();
  });

  return {
    update(nodes, selectedAddress) {
      points = nodes.map(place);
      selected = selectedAddress;
      if (hovered && !nodes.some((p) => p.address === hovered)) hover(null);
      refresh();
    },
    reset() {
      yaw = pitch = 0;
      zoom = 1;
      hover(null);
      refresh();
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      events.abort();
      base.remove();
      canvas.remove();
    },
  };
}
