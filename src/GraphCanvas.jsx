import { useEffect, useRef, useState } from 'react';
import ForceGraph2D from 'react-force-graph-2d';
import { short, idOf, canon } from './util.js';

const depthColor = (d) =>
  ({ 0: '#f8fafc', 1: '#8b5cf6', 2: '#6366f1', 3: '#0ea5e9' }[d] || '#64748b');

const KIND_WORD = { program: 'program', token: 'token acct', pda: 'program acct' };

export default function GraphCanvas({
  graph,
  root,
  pathNodes,
  pathLinks,
  onNodeClick,
}) {
  const wrapRef = useRef(null);
  const fgRef = useRef(null);
  const [size, setSize] = useState({ w: 900, h: 640 });

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (fgRef.current && graph?.nodes?.length) {
      const t = setTimeout(() => fgRef.current.zoomToFit(450, 70), 120);
      return () => clearTimeout(t);
    }
  }, [graph]);

  // Tune the force layout: cap repulsion range so a star graph clusters instead
  // of sprawling across the canvas, and pull linked nodes closer.
  useEffect(() => {
    const fg = fgRef.current;
    if (!fg) return;
    try {
      fg.d3Force('charge').distanceMax(300);
      fg.d3Force('link').distance(45);
    } catch {
      /* force tuning is best-effort */
    }
  }, []);

  const nodeRadius = (node) =>
    node.id === root ? 6.5 : Math.min(10, 3.2 + Math.sqrt(node.degree || 0) * 1.3);

  const drawNode = (node, ctx, globalScale) => {
    const r = nodeRadius(node) / globalScale;
    const onPath = pathNodes && pathNodes.has(node.id);
    const infra = node.kind && node.kind !== 'wallet';
    const color = onPath
      ? '#38bdf8'
      : infra
        ? 'rgba(100,116,139,0.5)'
        : depthColor(node.depth);

    ctx.beginPath();
    if (infra) {
      const s = r * 1.35;
      ctx.moveTo(node.x, node.y - s);
      ctx.lineTo(node.x + s, node.y);
      ctx.lineTo(node.x, node.y + s);
      ctx.lineTo(node.x - s, node.y);
      ctx.closePath();
    } else {
      ctx.arc(node.x, node.y, r, 0, 2 * Math.PI, false);
    }
    ctx.fillStyle = color;
    ctx.fill();

    if (onPath || node.name || node.id === root || infra) {
      const label =
        node.name || node.label || (infra ? KIND_WORD[node.kind] || 'program' : short(node.id));
      const fontSize = 14 / globalScale;
      ctx.font = `${fontSize}px Terminess, "3270 Nerd Font Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = node.name
        ? 'rgba(232,233,242,0.92)'
        : infra
          ? 'rgba(148,163,184,0.6)'
          : 'rgba(139,139,163,0.75)';
      ctx.fillText(label, node.x, node.y + r + 2 / globalScale);
    }
  };

  const onPath = (link) => pathLinks && pathLinks.has(canon(link.source, link.target));

  return (
    <div ref={wrapRef} className="graph-wrap">
      <ForceGraph2D
        ref={fgRef}
        width={size.w}
        height={size.h}
        graphData={graph || { nodes: [], links: [] }}
        nodeId="id"
        backgroundColor="rgba(0,0,0,0)"
        nodeLabel={(n) => {
          const name =
            n.name || n.label || (n.kind && n.kind !== 'wallet' ? KIND_WORD[n.kind] || 'program' : null);
          return name ? `${name} · ${short(n.id)}` : `${short(n.id)} · ${n.degree || 0} links`;
        }}
        nodeVal={(n) => (n.id === root ? 11 : 3 + (n.degree || 0))}
        nodeRelSize={4}
        nodeCanvasObject={drawNode}
        linkColor={(l) => (onPath(l) ? '#38bdf8' : 'rgba(148,163,184,0.30)')}
        linkWidth={(l) =>
          onPath(l) ? 2.6 : Math.min(3, 0.8 + Math.log(1 + (l.count || 0)) * 0.8)
        }
        linkDirectionalParticleWidth={(l) => (onPath(l) ? 2.6 : 0)}
        linkDirectionalParticles={(l) => (onPath(l) ? 2 : 0)}
        linkDirectionalParticleSpeed={0.006}
        linkLabel={(l) =>
          `${short(idOf(l.source))} ↔ ${short(idOf(l.target))} · ${l.count || 0} txs`
        }
        onNodeClick={(n) => onNodeClick && onNodeClick(n)}
        onNodeHover={(n) => {
          if (fgRef.current) {
            fgRef.current.canvasEl.style.cursor = n ? 'pointer' : 'grab';
          }
        }}
      />
    </div>
  );
}
