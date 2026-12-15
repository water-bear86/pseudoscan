import { Box3, Frustum, Matrix4, Vector3, MathUtils } from 'three';

export const STEP = 166;
export const MAX_DEPTH = 116;
export const MAX_HEIGHT = 144;
const { clamp, damp, lerp, smoothstep } = MathUtils;
const tracks = new WeakMap();

// The scene builds a new array when the route changes. Cache the control hull
// once per route, shared by the camera and all the points in the tracer tail.
function trackFor(route) {
  if (tracks.has(route)) return tracks.get(route);
  const start = route[0].getPoint(0).x;
  const end = route.at(-1).getPoint(1).x;
  const sign = Math.sign(end - start);
  const bounds = new Box3();
  const ends = [];
  let previous = start;
  let monotone = sign !== 0;
  for (const curve of route) {
    const points = curve.isCubicBezierCurve3
      ? [curve.v0, curve.v1, curve.v2, curve.v3]
      : curve.isLineCurve3
        ? [curve.v1, curve.v2]
        : curve.getPoints(32);
    if (points[0].x !== previous || points.at(-1).x === previous) monotone = false;
    for (const p of points) {
      if ((p.x - previous) * sign < 0) monotone = false;
      bounds.expandByPoint(p);
      previous = p.x;
    }
    ends.push(previous * sign);
  }
  const track = { start, end, sign, ends, bounds, monotone };
  tracks.set(route, track);
  return track;
}

export function tourStop(route, progress) {
  if (!route.length || progress <= 0) return 0;
  if (progress >= 1) return route.length;
  const { start, end, ends, sign, monotone } = trackFor(route);
  if (!monotone) return Math.floor(progress * route.length);
  const x = lerp(start, end, progress) * sign;
  const next = ends.findIndex((stop) => stop > x);
  return next < 0 ? route.length : next;
}

// Match the tracer to a constant-speed horizontal dolly, even on curved or
// unequal hops. Only the tracer follows the curve's vertical and depth changes.
export function tourPoint(route, progress, dest) {
  if (!route.length) return dest.set(0, 0, 0);
  if (!(progress > 0)) return route[0].getPoint(0, dest);
  if (progress >= 1) return route.at(-1).getPoint(1, dest);
  const { start, end, sign, ends, monotone } = trackFor(route);
  if (!monotone) {
    const f = progress * route.length;
    return route[Math.floor(f)].getPoint(f % 1, dest);
  }
  const x = lerp(start, end, progress) * sign;
  let first = 0,
    last = route.length - 1;
  while (first < last) {
    const middle = (first + last) >> 1;
    if (ends[middle] < x) first = middle + 1;
    else last = middle;
  }
  const curve = route[first];
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 24; i++) {
    const t = (lo + hi) / 2;
    curve.getPoint(t, dest);
    if (Math.abs(dest.x * sign - x) < 1e-6) break;
    if (dest.x * sign < x) lo = t;
    else hi = t;
  }
  return dest;
}

// Intersect the visible frustum with the graph's central plane. Clipping this
// rectangle stays finite even when an orbit turns the camera edge-on.
export function visiblePlane(camera, left, right, halfHeight) {
  const matrix = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const { planes } = new Frustum().setFromProjectionMatrix(matrix);
  let polygon = [[left, -halfHeight], [right, -halfHeight], [right, halfHeight], [left, halfHeight]];
  for (const plane of planes) {
    const inside = [];
    const side = ([x, y]) => plane.normal.x * x + plane.normal.y * y + plane.constant;
    for (let i = 0; i < polygon.length; i++) {
      const p = polygon[i], q = polygon[(i + 1) % polygon.length];
      const a = side(p), b = side(q);
      if (a >= 0) inside.push(p);
      if ((a < 0) !== (b < 0)) {
        const t = a / (a - b);
        inside.push([lerp(p[0], q[0], t), lerp(p[1], q[1], t)]);
      }
    }
    polygon = inside;
  }
  return polygon;
}

export function createCameraRig(camera) {
  let yaw = 0,
    pitch = 0,
    zoom = 1,
    x = 0,
    y = 0;
  const look = new Vector3();
  const offset = new Vector3();
  let mode = null,
    transition = null,
    previousTour = null;
  let angle = 0,
    tilt = 0,
    distance = 0,
    replay = false,
    spreadable = false;
  const tangent = () => Math.tan((camera.fov * Math.PI) / 360);
  const baseDistance = () => {
    const normal = clamp(661 / camera.aspect, 345, 620) / (2 * tangent());
    if (!spreadable) return normal;
    // Reserve the entire first hop once, even on portrait screens. Moving
    // the spread slider must never push the camera backward or forward.
    const fit = Math.max(MAX_HEIGHT + 14, (STEP + 68) / camera.aspect);
    return Math.max(normal, MAX_DEPTH + fit / tangent());
  };
  const place = () => {
    offset.set(Math.sin(angle) * Math.cos(tilt), Math.sin(tilt), Math.cos(angle) * Math.cos(tilt));
    camera.position.copy(look).addScaledVector(offset, distance);
    camera.lookAt(look);
    camera.updateMatrixWorld();
  };

  return {
    // Save the rendered pose, including a partially eased move. Restoring
    // as a held view prevents replaying the approach on the return trip.
    snapshot() {
      // A Replay scene may remount before its first animation frame.
      if (!distance) return replay ? { pan: x, elevation: y, yaw, pitch, zoom } : null;
      return { pan: look.x, elevation: look.y, yaw: angle, pitch: tilt, zoom: baseDistance() / distance };
    },
    restore(state, pose, adjustable) {
      if (!pose || ![pose.pan, pose.elevation, pose.yaw, pose.pitch, pose.zoom].every(Number.isFinite)
        || pose.zoom <= 0 || pose.zoom > 3.8 + 1e-9) return false;
      spreadable = adjustable;
      zoom = pose.zoom;
      angle = yaw = pose.yaw;
      tilt = pitch = pose.pitch;
      state.pan = x = pose.pan;
      state.elevation = y = pose.elevation;
      look.set(x, y, 0);
      distance = baseDistance() / zoom;
      mode = 'manual';
      transition = previousTour = null;
      place();
      return true;
    },
    orbit(dx, dy) {
      yaw -= dx * 0.006;
      yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
      const limit = replay ? 1.5 : 1.18;
      pitch = clamp(pitch + dy * 0.005, -limit, limit);
    },
    zoomBy(factor) {
      // A held overview can be wider than the normal zoom limits.
      zoom = clamp(zoom * factor, Math.min(zoom, 0.38), 3.8);
    },
    reset() {
      replay = false;
      yaw = pitch = 0;
      zoom = 1;
      if (mode) mode = 'reset';
    },
    replayView(side) {
      replay = true;
      // Let the view transition handle centering without a second pan ease.
      x = y = yaw = 0;
      pitch = side ? -1.47 : -0.24;
      zoom = 1;
      if (mode) mode = 'reset';
    },
    hold(state) {
      if (!mode || (mode === 'manual' && !transition)) return;
      zoom = baseDistance() / camera.position.distanceTo(look);
      yaw = angle;
      pitch = tilt;
      state.pan = x = look.x;
      state.elevation = y = look.y;
      mode = 'manual';
      transition = null;
    },
    update({ dt, pan, elevation, dragging, tour, reduced, wide, min, max, route, graphScale }) {
      spreadable = !!graphScale;
      const snap = reduced || dragging;
      x = snap ? pan : damp(x, pan, 6, dt);
      y = snap ? elevation : damp(y, elevation, 6, dt);
      const flying = Number.isFinite(tour) && route.length > 0;
      const next = flying ? 'flight' : wide ? 'wide' : 'manual';
      const restart = flying && previousTour === 1 && tour === 0;
      if (snap) transition = null;
      else if (mode && (next !== mode || restart)) {
        transition = { x: look.x, y: look.y, angle, tilt, distance, elapsed: 0 };
      }
      previousTour = tour;
      mode = next;

      const base = baseDistance();
      const horizontal = tangent() * camera.aspect;
      angle = yaw;
      tilt = pitch;
      distance = base / zoom;
      look.set(x, y, 0);
      if (flying) {
        const { start, end, bounds, monotone } = trackFor(route);
        // A route that doubles back, or reduced motion, gets one stationary
        // overview. The camera never reverses direction to chase the tracer.
        const stationary = reduced || !monotone;
        const left = bounds.min.x,
          right = bounds.max.x;
        const targetX = stationary ? (left + right) / 2 : lerp(start, end, clamp(tour, 0, 1));
        const halfWidth = stationary ? (right - left) / 2 + 24 : 24;
        const halfHeight =
          Math.max(Math.abs(bounds.min.y), Math.abs(bounds.max.y)) * (graphScale?.y ?? 1);
        const fit = Math.max(halfHeight / (0.68 * tangent()), halfWidth / (0.8 * horizontal));
        distance = Math.max(base, bounds.max.z * (graphScale?.z ?? 1) + fit);
        look.set(targetX, 0, 0);
        angle = tilt = 0;
      } else if (wide) {
        look.set(((min + max) * STEP) / 2, 0, 0);
        distance = Math.max(base, ((max - min) * STEP * 1.16 + 315) / (2 * horizontal), 415);
        if (spreadable)
          distance = Math.max(distance, MAX_DEPTH + (((max - min) * STEP) / 2 + 68) / horizontal);
        angle = tilt = 0;
      }

      // Ease only a change of view. After the transition the dolly follows
      // exact progress with no smoothing or per-hop acceleration.
      if (transition) {
        transition.elapsed += dt;
        const t = smoothstep(transition.elapsed, 0, 0.65);
        look.x = lerp(transition.x, look.x, t);
        look.y = lerp(transition.y, look.y, t);
        angle = lerp(transition.angle, angle, t);
        tilt = lerp(transition.tilt, tilt, t);
        distance = lerp(transition.distance, distance, t);
        if (t === 1) transition = null;
      }
      place();
    },
  };
}
