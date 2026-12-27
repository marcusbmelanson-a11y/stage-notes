/* Stage Notes map style: a quiet base map drawn from OpenFreeMap vector tiles (OpenMapTiles schema),
 * with the app's own route, corner and hazard layers built in. Two palettes: day (paper) and night (slate).
 */
(function (root) {
  'use strict';

  const GRADE = { 1: '#C2185B', 2: '#E4572E', 3: '#F08A24', 4: '#E6C229', 5: '#5DBB63', 6: '#2AA7A1', 7: '#7B2CBF' };
  const GRADE_INK = { 1: '#FFFFFF', 2: '#FFFFFF', 3: '#14181C', 4: '#14181C', 5: '#14181C', 6: '#FFFFFF', 7: '#FFFFFF' };

  const PAL = {
    day: {
      bg: '#EEF1EC', wood: '#DCE6D6', grass: '#E4EBDE', resid: '#E9ECE6', park: '#D9E6D2', water: '#C3D5E0', waterline: '#B0C6D3',
      building: '#DFE2DA', minor: '#FFFFFF', minorCase: '#C4CAC2', major: '#FFFFFF', majorCase: '#A7AFA6',
      motorway: '#FBF3DD', motorwayCase: '#BFAE7C', track: '#B3A68A', rail: '#B5BAB4', boundary: '#A79DB6',
      label: '#333D44', labelMinor: '#66727A', halo: '#EEF1EC', unpaved: '#9A5B14',
      routeInk: '#14181C', routeCase: '#FFFFFF', mark: '#FFFFFF', markInk: '#14181C', bump: '#B8650B', camera: '#B3123F'
    },
    night: {
      bg: '#0F1519', wood: '#121C1A', grass: '#131D1B', resid: '#121A1F', park: '#13201B', water: '#091C29', waterline: '#102C3B',
      building: '#172027', minor: '#2A353D', minorCase: '#0A0F12', major: '#3B4954', majorCase: '#0A0F12',
      motorway: '#51606C', motorwayCase: '#0A0F12', track: '#4B4636', rail: '#2C363C', boundary: '#4D4763',
      label: '#C6D0D6', labelMinor: '#87949C', halo: '#0F1519', unpaved: '#D9A24E',
      routeInk: '#F2F5F6', routeCase: '#0B1014', mark: '#182026', markInk: '#F2F5F6', bump: '#E9A24A', camera: '#FF5C8A'
    }
  };

  function zw(base, stops) { return ['interpolate', ['exponential', base], ['zoom']].concat(stops); }
  const isLine = ['==', ['geometry-type'], 'LineString'];
  const cls = (list) => ['match', ['get', 'class'], list, true, false];
  const notTunnel = ['!=', ['get', 'brunnel'], 'tunnel'];

  function buildStyle(theme, cfg) {
    const p = PAL[theme] || PAL.day;
    const name = ['coalesce', ['get', 'name:latin'], ['get', 'name']];
    const road = (id, filter, color, width, extra, minzoom) => {
      const l = { id, type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['all', isLine].concat(filter),
        layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: Object.assign({ 'line-color': color, 'line-width': width }, extra || {}) };
      if (minzoom != null) l.minzoom = minzoom;
      return l;
    };
    // widths as zoom stops; a casing is the same curve with a little added at every stop
    const stops = { motor: [5, 0.7, 10, 2.4, 14, 6.5, 18, 28], major: [7, 0.5, 10, 1.5, 14, 4.8, 18, 24], minor: [11, 0.5, 14, 2.8, 18, 17], service: [13, 0.4, 16, 3, 18, 9], route: [8, 3, 12, 5, 16, 9, 19, 16] };
    const grow = (st, add) => st.map((v, i) => (i % 2 ? v + add : v));
    const wMotor = zw(1.4, stops.motor), wMajor = zw(1.4, stops.major), wMinor = zw(1.4, stops.minor), wService = zw(1.4, stops.service);
    const plus = (st, add) => zw(1.4, grow(st, add));
    const gradeColor = ['match', ['get', 'g'], 1, GRADE[1], 2, GRADE[2], 3, GRADE[3], 4, GRADE[4], 5, GRADE[5], 6, GRADE[6], 7, GRADE[7], p.routeInk];
    const gradeInk = ['match', ['get', 'g'], 1, GRADE_INK[1], 2, GRADE_INK[2], 3, GRADE_INK[3], 4, GRADE_INK[4], 5, GRADE_INK[5], 6, GRADE_INK[6], 7, GRADE_INK[7], '#FFFFFF'];
    const wRoute = zw(1.3, stops.route);
    const wRouteCase = zw(1.3, grow(stops.route, 3.5)), wRouteWide = zw(1.3, grow(stops.route, 5));
    const empty = { type: 'FeatureCollection', features: [] };

    return {
      version: 8,
      name: 'Stage Notes ' + theme,
      glyphs: cfg.glyphs,
      sources: {
        omt: { type: 'vector', url: cfg.tiles, attribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' },
        route: { type: 'geojson', data: empty },
        marks: { type: 'geojson', data: empty },
        ovl: { type: 'geojson', data: empty },
        area: { type: 'geojson', data: empty },
        qual: { type: 'geojson', data: empty },
        trail: { type: 'geojson', data: empty }
      },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': p.bg } },
        { id: 'landcover-wood', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'wood'], paint: { 'fill-color': p.wood, 'fill-antialias': false } },
        { id: 'landcover-grass', type: 'fill', source: 'omt', 'source-layer': 'landcover', filter: ['match', ['get', 'class'], ['grass', 'farmland'], true, false], paint: { 'fill-color': p.grass, 'fill-antialias': false, 'fill-opacity': 0.6 } },
        { id: 'landuse-resid', type: 'fill', source: 'omt', 'source-layer': 'landuse', filter: ['match', ['get', 'class'], ['residential', 'suburb', 'neighbourhood'], true, false], paint: { 'fill-color': p.resid, 'fill-antialias': false } },
        { id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: { 'fill-color': p.park, 'fill-opacity': 0.55, 'fill-antialias': false } },
        { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', filter: ['!=', ['get', 'brunnel'], 'tunnel'], paint: { 'fill-color': p.water } },
        { id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway', filter: ['!=', ['get', 'brunnel'], 'tunnel'], paint: { 'line-color': p.waterline, 'line-width': zw(1.3, [9, 0.5, 14, 1.6, 18, 6]) } },
        { id: 'building', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 14, paint: { 'fill-color': p.building, 'fill-opacity': zw(1, [14, 0, 15, 1]) } },

        road('road-path', [cls(['path'])], p.track, zw(1.3, [14, 0.6, 18, 2.5]), { 'line-dasharray': [1.5, 2] }, 14),
        road('road-track', [cls(['track'])], p.track, zw(1.3, [11, 0.5, 14, 1.4, 18, 6]), { 'line-dasharray': [3, 1.5] }, 11),
        road('road-service-case', [cls(['service']), notTunnel], p.minorCase, plus(stops.service, 1.2), null, 13),
        road('road-minor-case', [cls(['minor'])], p.minorCase, plus(stops.minor, 1.4), null, 11),
        road('road-major-case', [cls(['primary', 'secondary', 'tertiary'])], p.majorCase, plus(stops.major, 1.6)),
        road('road-motorway-case', [cls(['motorway', 'trunk'])], p.motorwayCase, plus(stops.motor, 1.8)),
        road('road-service', [cls(['service']), notTunnel], p.minor, wService, null, 13),
        road('road-minor', [cls(['minor'])], p.minor, wMinor, null, 11),
        road('road-major', [cls(['primary', 'secondary', 'tertiary'])], p.major, wMajor),
        road('road-motorway', [cls(['motorway', 'trunk'])], p.motorway, wMotor),
        // road surface layer: unpaved roads, shown when the Surface layer is switched on
        Object.assign(road('road-unpaved', [['==', ['get', 'surface'], 'unpaved'], cls(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'track'])], p.unpaved,
          zw(1.4, [8, 1.2, 12, 2.2, 14, 4, 18, 14]), { 'line-dasharray': [1.6, 1.3], 'line-opacity': 0.95 }), { layout: { 'line-cap': 'butt', 'line-join': 'round', visibility: 'none' } }),
        { id: 'rail', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: ['all', isLine, cls(['rail'])], minzoom: 10, paint: { 'line-color': p.rail, 'line-width': zw(1.3, [10, 0.6, 16, 2]), 'line-dasharray': [4, 2] } },
        { id: 'boundary', type: 'line', source: 'omt', 'source-layer': 'boundary', filter: ['all', ['<=', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': p.boundary, 'line-width': 1, 'line-dasharray': [3, 2], 'line-opacity': 0.7 } },

        // driven trail (free roam and off-route driving)
        { id: 'trail-line', type: 'line', source: 'trail', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': p.routeInk, 'line-opacity': 0.35, 'line-width': zw(1.3, [8, 2, 14, 4, 18, 9]) } },

        // the route: an ink line with corners painted in their grade colour
        // recorded road quality and where enforcement used to work, switched on from the top bar; under the route
        { id: 'qual-line', type: 'line', source: 'qual', layout: { 'line-cap': 'round', 'line-join': 'round', visibility: 'none' }, paint: { 'line-color': ['match', ['get', 'q'], 'good', '#2E9E5B', 'mid', '#E6A23C', 'bad', '#D7263D', 'loose', p.unpaved, '#8B98A1'], 'line-width': zw(1.4, [10, 1.5, 14, 4, 18, 9]), 'line-opacity': ['match', ['get', 'q'], 'plain', 0.45, 0.85] } },
        { id: 'area-heat', type: 'heatmap', source: 'area', filter: ['==', ['get', 'k'], 'hist'], layout: { visibility: 'none' }, paint: { 'heatmap-weight': ['get', 'w'], 'heatmap-intensity': zw(1.2, [8, 0.6, 14, 1.6]), 'heatmap-radius': zw(1.6, [8, 8, 12, 22, 15, 60]), 'heatmap-opacity': 0.75,
          'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(230,194,41,0)', 0.25, 'rgba(230,194,41,0.45)', 0.55, 'rgba(228,120,46,0.7)', 1, 'rgba(200,30,50,0.85)'] } },
        { id: 'route-case', type: 'line', source: 'route', filter: ['==', ['get', 'k'], 'base'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': p.routeCase, 'line-width': wRouteCase, 'line-opacity': 0.9 } },
        { id: 'route-line', type: 'line', source: 'route', filter: ['==', ['get', 'k'], 'base'], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': p.routeInk, 'line-width': wRoute } },
        { id: 'route-unpaved', type: 'line', source: 'route', filter: ['==', ['get', 'k'], 'unpaved'], layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': p.unpaved, 'line-width': wRouteWide, 'line-dasharray': [0.5, 0.6], 'line-offset': 0, 'line-opacity': 0.9 } },
        { id: 'route-line-top', type: 'line', source: 'route', filter: ['==', ['get', 'k'], 'unpaved'], layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': p.routeInk, 'line-width': wRoute } },
        { id: 'route-corner', type: 'line', source: 'route', filter: ['==', ['get', 'k'], 'corner'], layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': gradeColor, 'line-width': wRoute } },

        // map layers switched on from the top bar
        { id: 'ovl-bump', type: 'circle', source: 'ovl', filter: ['==', ['get', 't'], 'bump'], paint: { 'circle-radius': zw(1.3, [11, 3.5, 15, 7.5, 18, 11]), 'circle-color': p.bump, 'circle-stroke-color': p.halo, 'circle-stroke-width': 2 } },
        { id: 'ovl-bump-label', type: 'symbol', source: 'ovl', filter: ['==', ['get', 't'], 'bump'], minzoom: 14, layout: { 'text-field': 'B', 'text-font': ['Noto Sans Bold'], 'text-size': 9.5, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': '#FFFFFF' } },
        { id: 'ovl-camera', type: 'circle', source: 'ovl', filter: ['==', ['get', 't'], 'camera'], paint: { 'circle-radius': zw(1.3, [8, 3.5, 13, 7, 18, 11]), 'circle-color': p.camera, 'circle-stroke-color': p.halo, 'circle-stroke-width': 2 } },
        { id: 'ovl-camera-label', type: 'symbol', source: 'ovl', filter: ['==', ['get', 't'], 'camera'], minzoom: 11, layout: { 'text-field': 'C', 'text-font': ['Noto Sans Bold'], 'text-size': 10, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': '#FFFFFF' } },

        { id: 'area-isd', type: 'circle', source: 'area', filter: ['==', ['get', 'k'], 'isd'], layout: { visibility: 'none' }, paint: { 'circle-radius': zw(1.3, [8, 3.5, 13, 7.5, 18, 11]), 'circle-color': p.camera, 'circle-stroke-color': p.halo, 'circle-stroke-width': 2 } },
        { id: 'area-ev', type: 'circle', source: 'area', filter: ['==', ['get', 'k'], 'ev'], layout: { visibility: 'none' }, paint: { 'circle-radius': zw(1.3, [8, 3.5, 13, 7.5, 18, 11]), 'circle-color': p.bump, 'circle-stroke-color': p.halo, 'circle-stroke-width': 2 } },
        { id: 'area-own', type: 'circle', source: 'area', filter: ['==', ['get', 'k'], 'own'], layout: { visibility: 'none' }, paint: { 'circle-radius': zw(1.3, [8, 3, 13, 6.5, 18, 10]), 'circle-color': '#3B6FE0', 'circle-stroke-color': p.halo, 'circle-stroke-width': 2 } },
        { id: 'area-label', type: 'symbol', source: 'area', filter: ['!=', ['get', 'k'], 'hist'], minzoom: 11, layout: { visibility: 'none', 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 10, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': '#FFFFFF' } },

        // things on the route
        { id: 'mark-hz', type: 'circle', source: 'marks', filter: ['==', ['get', 'k'], 'hz'], minzoom: 10.5, paint: { 'circle-radius': zw(1.3, [10.5, 4, 14, 8.5, 18, 11]), 'circle-color': p.mark, 'circle-stroke-color': p.markInk, 'circle-stroke-width': 2 } },
        { id: 'mark-hz-label', type: 'symbol', source: 'marks', filter: ['==', ['get', 'k'], 'hz'], minzoom: 12.5, layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 10, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': p.markInk } },
        { id: 'mark-corner', type: 'circle', source: 'marks', filter: ['==', ['get', 'k'], 'corner'], minzoom: 13.2, paint: { 'circle-radius': zw(1.3, [13.2, 7, 16, 10.5]), 'circle-color': gradeColor, 'circle-stroke-color': p.routeCase, 'circle-stroke-width': 1.5 } },
        { id: 'mark-corner-label', type: 'symbol', source: 'marks', filter: ['==', ['get', 'k'], 'corner'], minzoom: 13.2, layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': zw(1, [13.2, 9.5, 16, 12]), 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': gradeInk } },

        // labels
        { id: 'label-road', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 13, filter: ['all', isLine],
          layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': zw(1, [13, 10, 17, 13]), 'symbol-spacing': 350, 'text-max-angle': 30 },
          paint: { 'text-color': p.labelMinor, 'text-halo-color': p.halo, 'text-halo-width': 1.5 } },
        { id: 'label-ref', type: 'symbol', source: 'omt', 'source-layer': 'transportation_name', minzoom: 8, maxzoom: 15, filter: ['all', isLine, ['has', 'ref'], cls(['motorway', 'trunk', 'primary', 'secondary'])],
          layout: { 'symbol-placement': 'line', 'text-field': ['get', 'ref'], 'text-font': ['Noto Sans Bold'], 'text-size': 10, 'symbol-spacing': 420, 'text-rotation-alignment': 'viewport', 'text-pitch-alignment': 'viewport' },
          paint: { 'text-color': p.label, 'text-halo-color': p.halo, 'text-halo-width': 2 } },
        { id: 'label-place-small', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 10, filter: ['match', ['get', 'class'], ['village', 'hamlet', 'suburb', 'quarter', 'neighbourhood'], true, false],
          layout: { 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': zw(1, [10, 10, 15, 13]), 'text-max-width': 8 },
          paint: { 'text-color': p.labelMinor, 'text-halo-color': p.halo, 'text-halo-width': 1.6 } },
        { id: 'label-state', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 4, maxzoom: 8, filter: ['match', ['get', 'class'], ['state', 'province'], true, false],
          layout: { 'text-field': name, 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-max-width': 7, 'text-letter-spacing': 0.08 },
          paint: { 'text-color': p.labelMinor, 'text-halo-color': p.halo, 'text-halo-width': 1.4 } },
        { id: 'label-country', type: 'symbol', source: 'omt', 'source-layer': 'place', maxzoom: 7, filter: ['==', ['get', 'class'], 'country'],
          layout: { 'text-field': name, 'text-font': ['Noto Sans Bold'], 'text-size': zw(1, [1, 10, 6, 15]), 'text-max-width': 7, 'symbol-sort-key': ['coalesce', ['get', 'rank'], 20] },
          paint: { 'text-color': p.label, 'text-halo-color': p.halo, 'text-halo-width': 1.6 } },
        { id: 'label-place', type: 'symbol', source: 'omt', 'source-layer': 'place', filter: ['match', ['get', 'class'], ['city', 'town'], true, false],
          layout: { 'text-field': name, 'text-font': ['Noto Sans Bold'], 'text-size': zw(1, [4, 10, 10, 14, 15, 18]), 'text-max-width': 8, 'symbol-sort-key': ['coalesce', ['get', 'rank'], 20] },
          paint: { 'text-color': p.label, 'text-halo-color': p.halo, 'text-halo-width': 1.8 } }
      ]
    };
  }

  root.SNMapStyle = { buildStyle, GRADE, GRADE_INK, PAL };
})(typeof self !== 'undefined' ? self : this);
