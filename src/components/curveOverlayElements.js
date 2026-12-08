import { ReferenceArea, ReferenceLine } from 'recharts'

const LINE_COLORS = { LT1: '#22c55e', LT2: '#f43f5e', FTP: '#a855f7' }

/**
 * Zone bands and threshold lines (src/lib/curveOverlays.js) as Recharts children.
 * Returned as an array (not a component) so Recharts sees the ReferenceArea/ReferenceLine elements directly.
 * @param {{ bands: object[], lines: object[] }} overlay
 * @param {'x'|'y'} axis - the value axis: 'y' on the durational chart, 'x' on the sustained chart
 * @param {number} top - upper end for the open-ended top zone
 */
export function curveOverlayElements(overlay, axis, top) {
  if (!overlay) return []
  const out = []
  for (const b of overlay.bands) {
    const to = b.to ?? Math.max(top || 0, (b.from || 0) + 1)
    const range = axis === 'x' ? { x1: b.from, x2: to } : { y1: b.from, y2: to }
    out.push(
      <ReferenceArea
        key={`band-${b.label}`}
        {...range}
        fill={b.color}
        fillOpacity={0.2}
        stroke={b.color}
        strokeOpacity={0.35}
        ifOverflow="hidden"
        label={{ value: b.label, position: axis === 'x' ? 'insideBottom' : 'insideRight', fill: b.color, fontSize: 11, fontWeight: 800 }}
      />
    )
  }
  overlay.lines.forEach((l, idx) => {
    const pos = axis === 'x' ? { x: l.value } : { y: l.value }
    out.push(
      <ReferenceLine
        key={`line-${l.label}`}
        {...pos}
        stroke={LINE_COLORS[l.label] || '#64748b'}
        strokeDasharray="4 3"
        strokeWidth={1.5}
        ifOverflow="extendDomain"
        // Stagger the labels: FTP and LT2 are often only a few watts apart.
        label={{ value: `${l.label} ${l.value}`, position: axis === 'x' ? 'insideTopLeft' : 'insideBottomLeft', ...(axis === 'x' ? { dy: idx * 12 } : { dx: idx * 64 }), fill: LINE_COLORS[l.label] || '#64748b', fontSize: 10, fontWeight: 700 }}
      />
    )
  })
  return out
}
