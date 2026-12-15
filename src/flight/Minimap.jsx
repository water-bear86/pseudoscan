import { useEffect, useMemo, useRef, useState } from 'react';
import { MAX_HEIGHT, STEP, visiblePlane } from './camera.js';
import { layout } from './scene.js';
import './minimap.css';

const WIDTH = 200, HEIGHT = 78, EXTENT = MAX_HEIGHT + 22;
const compact = '(max-width: 760px), (max-height: 560px)';
const top = (y) => (1 - y / EXTENT) * HEIGHT / 2;

// Batch each colour into one SVG path, keeping individual wallets out of the
// DOM. Positions are taken from the same stable layout as the main graph.
function overview(model) {
  const positions = layout(model, 1);
  let left = 0, right = 0;
  for (const p of positions.values()) {
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
  }
  left -= 48;
  right += 48;
  const across = x => (x - left) * WIDTH / (right - left);
  const dots = { in: '', out: '', link: '' };
  for (const n of model.nodes) {
    const p = positions.get(n.id);
    const side = n.side === 'in' || n.side === 'out' ? n.side : 'link';
    dots[side] += 'M' + across(p.x).toFixed(1) + ' ' + top(p.y).toFixed(1) + 'h.01';
  }
  let edges = '';
  for (const edge of model.links) {
    const a = positions.get(edge.source), b = positions.get(edge.target);
    if (!a || !b) continue;
    edges += 'M' + across(a.x).toFixed(1) + ' ' + top(a.y).toFixed(1) +
      'L' + across(b.x).toFixed(1) + ' ' + top(b.y).toFixed(1);
  }
  return { positions, left, right, across, dots, edges };
}

export function Minimap({ scene, model }) {
  const [open, setOpen] = useState(() => !matchMedia(compact).matches);
  const map = useMemo(() => overview(model), [model]);
  const field = useRef(null), graph = useRef(null), target = useRef(null), selected = useRef(null);
  const toggle = useRef(null);

  useEffect(() => {
    const media = matchMedia(compact);
    const fold = () => { if (media.matches) setOpen(false); };
    media.addEventListener('change', fold);
    return () => media.removeEventListener('change', fold);
  }, []);

  useEffect(() => {
    if (!open) return;
    // The parent mounts the WebGL scene in its effect. Subscribe after that
    // mount so camera changes only update SVG attributes, never React state.
    let unsubscribe;
    const frame = requestAnimationFrame(() => {
      unsubscribe = scene.current?.watchMap((camera, pose, scale, focus) => {
        if (!field.current || !pose) return;
        const corners = visiblePlane(camera, map.left, map.right, EXTENT);
        field.current.setAttribute('points', corners.map(([x, y]) => map.across(x) + ',' + top(y)).join(' '));
        graph.current.setAttribute('transform', `translate(0 ${HEIGHT / 2 * (1 - scale)}) scale(1 ${scale})`);
        target.current.setAttribute('transform', `translate(${map.across(pose.pan)} ${top(pose.elevation)})`);
        const point = map.positions.get(focus);
        selected.current.setAttribute('visibility', point ? 'visible' : 'hidden');
        if (point) selected.current.setAttribute('transform', `translate(${map.across(point.x)} ${top(point.y * scale)})`);
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      unsubscribe?.();
    };
  }, [scene, open, map]);

  function jump(e) {
    const r = e.currentTarget.getBoundingClientRect();
    scene.current?.jump(
      map.left + (map.right - map.left) * (e.clientX - r.left) / r.width,
      EXTENT * (1 - 2 * (e.clientY - r.top) / r.height),
    );
  }
  function keys(e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const view = scene.current;
    if (!view) return;
    const { pan, elevation } = view.snapshot();
    switch (e.key) {
      case 'ArrowLeft': view.jump(pan - STEP, elevation); break;
      case 'ArrowRight': view.jump(pan + STEP, elevation); break;
      case 'ArrowUp': view.jump(pan, elevation + 45); break;
      case 'ArrowDown': view.jump(pan, elevation - 45); break;
      case 'Escape': setOpen(false); toggle.current.focus(); break;
      default: return;
    }
    e.preventDefault();
  }

  return (
    <div className="flight-minimap">
      <button type="button" className="minimap-toggle" ref={toggle}
        aria-label={open ? 'Hide minimap' : 'Show minimap'} aria-expanded={open}
        onClick={() => setOpen(!open)}>
        <svg width="16" height="16" viewBox="0 0 20 20" stroke="currentColor" strokeWidth="1.5" fill="none" aria-hidden="true">
          <path d="M2 5 7 3l6 2 5-2v12l-5 2-6-2-5 2ZM7 3v12m6-10v12" />
        </svg>
        <span>Minimap</span>
        <svg width="13" height="13" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.5" fill="none" aria-hidden="true">
          <path d={open ? 'M3 6l5 5 5-5' : 'M3 10l5-5 5 5'} />
        </svg>
      </button>
      {open && (
        <button type="button" className="minimap-surface" onKeyDown={keys}
          aria-label="Move the camera with the arrow keys or press Enter to return to the origin"
          title="Click or drag to move around the graph"
          onPointerDown={e => {
            if (!e.isPrimary || e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            jump(e);
          }}
          onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) jump(e); }}
          onClick={e => { if (e.detail === 0) scene.current?.jump(0, 0); }}>
          <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden="true" fill="none">
            <polygon ref={field} fill="#64ffda" fillOpacity=".075" stroke="#80f1d7" strokeOpacity=".7" strokeWidth="1.6" />
            <g ref={graph}>
              <path d={map.edges} stroke="#73b1bf" strokeWidth=".65" strokeOpacity=".28" />
              <g strokeLinecap="round" strokeWidth="2.5">
                <path d={map.dots.in} stroke="var(--aqua)" />
                <path d={map.dots.out} stroke="var(--gold)" />
                <path d={map.dots.link} stroke="#b0bffc" />
              </g>
            </g>
            <circle cx={map.across(0)} cy={top(0)} r="3.3" fill="white" stroke="#0c483d" />
            <circle ref={selected} r="4" stroke="white" visibility="hidden" />
            <path ref={target} d="M-8 0h4m8 0h4M0 -8v4m0 8v4" stroke="white" strokeWidth="1.5" />
          </svg>
        </button>
      )}
    </div>
  );
}
