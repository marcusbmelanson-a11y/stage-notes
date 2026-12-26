'use strict';
/* Analyse a real route from the local mock services. Usage: node test/real.js lat,lon lat,lon [lat,lon ...] */
const E = require('../src/engine.js');
const BASE = 'http://127.0.0.1:8787';
async function j(url, opt) { const r = await fetch(url, opt); const t = await r.text(); try { return JSON.parse(t); } catch (e) { throw new Error(r.status + ' ' + t.slice(0, 200)); } }
async function getRoute(points) {
  const locations = points.map((p, i) => ({ lat: p[0], lon: p[1], type: (i === 0 || i === points.length - 1) ? 'break' : 'break_through' }));
  const body = { locations, costing: 'auto', units: 'kilometers', directions_options: { units: 'kilometers', language: 'en-US' } };
  const route = await j(BASE + '/valhalla/route?json=' + encodeURIComponent(JSON.stringify(body)));
  const input = E.fromValhalla(route, null);
  const drop = new Set(input.legEnds.slice(0, -1));
  const ab = { encoded_polyline: E.encodePolyline(input.coords.filter((c, i) => !drop.has(i)), 6), shape_match: 'edge_walk', costing: 'auto', filters: { attributes: ['edge.names', 'edge.length', 'edge.begin_shape_index', 'edge.end_shape_index', 'edge.surface', 'edge.unpaved', 'edge.bridge', 'edge.tunnel', 'edge.roundabout', 'edge.speed_limit', 'edge.road_class', 'shape'], action: 'include' } };
  const attrs = await j(BASE + '/valhalla/trace_attributes', { method: 'POST', body: JSON.stringify(ab) });
  if (attrs.error) throw new Error('trace_attributes: ' + attrs.error);
  const fake = { trip: { legs: [{ shape: E.encodePolyline(input.coords, 6), maneuvers: [], summary: {} }] } };
  input.edges = E.fromValhalla(fake, attrs).edges;
  const pts = E.thin(input.coords, 15, 400);
  const q = '[out:json][timeout:40];node(around:60,' + pts.map(p => p[0].toFixed(5) + ',' + p[1].toFixed(5)).join(',') + ')->.n;(node.n[highway=speed_camera];node.n[traffic_calming];node.n[railway=level_crossing];node.n[barrier=cattle_grid];node.n[ford];);out body;';
  const hz = await j(BASE + '/overpass/api/interpreter', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) });
  input.hazards = E.hazardsFromOverpass(hz);
  return { input, route, attrs };
}
module.exports = { getRoute };
if (require.main === module) {
  (async () => {
    const pts = process.argv.slice(2).filter(a => /,/.test(a)).map(a => a.split(',').map(Number));
    const { input, route } = await getRoute(pts);
    const r = E.analyzeRoute(input, {});
    const sm = r.summary;
    console.log(`length ${(r.length / 1000).toFixed(2)} km, points ${input.coords.length}, edges ${input.edges.length}, maneuvers ${input.maneuvers.length}, hazards ${r.hazards.length}`);
    console.log('corners', sm.corners, 'byGrade', JSON.stringify(sm.byGrade), 'hairpins', sm.hairpins, 'squares', sm.squares, 'rbt', sm.roundabouts, 'tunnels', sm.tunnels, 'bridges', sm.bridges, 'surface', JSON.stringify(sm.surface.map(s => s.cat + ':' + s.pct.toFixed(0))));
    console.log('maneuvers:', route.trip.legs.map(l => l.maneuvers.map(m => `${m.type}@${m.begin_shape_index}-${m.end_shape_index}${m.roundabout_exit_count ? ' exit' + m.roundabout_exit_count : ''}`).join(' ')).join(' | '));
    if (process.argv.includes('--book')) for (const b of E.roadbook(r, {})) console.log(`  ${(b.note.s / 1000).toFixed(2).padStart(6)}  ${b.lead.text.padEnd(7)} ${b.call.text}` + (b.note.corner ? `   [${b.note.corner.angle.toFixed(0)}deg r${b.note.corner.rEff.toFixed(0)} len${b.note.corner.len.toFixed(0)}]` : ''));
    if (process.argv.includes('--rbt')) console.log('rbtSpans', JSON.stringify(r.rbtSpans.map(s => s.map(x => +x.toFixed(0)))), 'maneuvers', JSON.stringify(r.maneuvers.map(m => [m.kind, +m.s.toFixed(0), +m.sEnd.toFixed(0), m.exit])));
  })().catch(e => { console.error(e); process.exit(1); });
}
