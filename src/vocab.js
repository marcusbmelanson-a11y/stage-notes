/* Stage Notes: spoken vocabulary.
 * Single source of truth for every phrase the co-driver can say.
 * Each key maps to the text that is recorded for the voice pack and that the
 * system voice reads when the voice pack is unavailable.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SNVocab = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const NUM = ['zero', 'one', 'two', 'three', 'four', 'five', 'six'];
  const DIR = { L: 'left', R: 'right' };
  const MODS = { t: 'tightens', o: 'opens', l: 'long', v: 'very long' };
  const SIMPLE = { easy: 'Easy', med: 'Medium', tight: 'Tight' };
  const ORD = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth'];

  // Distances the co-driver can call, in the display unit (meters or yards).
  const DISTANCES = [20, 30, 40, 50, 60, 70, 80, 90, 100, 120, 150, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000];
  const DIST_WORDS = {
    20: 'twenty', 30: 'thirty', 40: 'forty', 50: 'fifty', 60: 'sixty', 70: 'seventy', 80: 'eighty', 90: 'ninety',
    100: 'one hundred', 120: 'one twenty', 150: 'one fifty', 200: 'two hundred', 250: 'two fifty', 300: 'three hundred',
    350: 'three fifty', 400: 'four hundred', 450: 'four fifty', 500: 'five hundred', 600: 'six hundred',
    700: 'seven hundred', 800: 'eight hundred', 900: 'nine hundred', 1000: 'one thousand'
  };
  // Speed limits that can be announced (km/h and mph values share clips).
  const LIMITS = [20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 90, 100, 110, 120, 130];
  const LIMIT_WORDS = {
    20: 'twenty', 25: 'twenty five', 30: 'thirty', 35: 'thirty five', 40: 'forty', 45: 'forty five', 50: 'fifty',
    55: 'fifty five', 60: 'sixty', 65: 'sixty five', 70: 'seventy', 75: 'seventy five', 80: 'eighty', 90: 'ninety',
    100: 'one hundred', 110: 'one ten', 120: 'one twenty', 130: 'one thirty'
  };

  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

  function build() {
    const v = {};
    // Corners, numbered style: 1 is tightest, 6 is fastest.
    for (const d of ['L', 'R']) {
      for (let g = 1; g <= 6; g++) {
        const base = cap(DIR[d]) + ' ' + NUM[g];
        v['c:' + d + g] = base + '.';
        for (const m in MODS) v['c:' + d + g + ':' + m] = base + ', ' + MODS[m] + '.';
      }
      v['c:' + d + 'H'] = 'Hairpin ' + DIR[d] + '.';
      v['c:' + d + 'S'] = 'Square ' + DIR[d] + '.';
      // Corners, plain-words style.
      for (const k in SIMPLE) {
        const base = SIMPLE[k] + ' ' + DIR[d];
        v['s:' + d + ':' + k] = base + '.';
        for (const m in MODS) v['s:' + d + ':' + k + ':' + m] = base + ', ' + MODS[m] + '.';
      }
    }
    // Stand-alone modifiers, for corners that carry two of them.
    for (const m in MODS) v['m:' + m] = cap(MODS[m]) + '.';
    // Links between calls.
    v['k:into'] = 'Into.';
    v['k:and'] = 'And.';
    // Distances.
    for (const n of DISTANCES) v['d:' + n] = cap(DIST_WORDS[n]) + '.';
    // Road hazards and features.
    Object.assign(v, {
      'h:caution': 'Caution!',
      'h:bump': 'Bump.',
      'h:bumps': 'Bumps.',
      'h:dip': 'Dip.',
      'h:rumble': 'Rumble strips.',
      'h:chicane': 'Chicane.',
      'h:narrows': 'Narrows.',
      'h:camera': 'Speed camera.',
      'h:bridge': 'Bridge.',
      'h:tunnel': 'Tunnel.',
      'h:rail': 'Rail crossing.',
      'h:grid': 'Cattle guard.',
      'h:ford': 'Water crossing.',
      'h:gravel': 'Onto gravel.',
      'h:dirt': 'Onto dirt.',
      'h:asphalt': 'Onto asphalt.',
      'h:cobbles': 'Onto cobbles.',
      'h:rough': 'Rough surface.',
      'h:pothole': 'Potholes.',
      'h:animals': 'Animal crossing.',
      'h:rocks': 'Falling rocks.',
      'h:slippery': 'Slippery.',
      'h:redlight': 'Red light camera.',
      'h:roadwork': 'Road works.',
      'h:closed': 'Road closed ahead.',
      'h:incident': 'Incident ahead.'
    });
    // Entry speed of a corner ("Left three. At forty."), km/h and mph values share clips.
    for (const n of LIMITS) v['v:' + n] = 'At ' + LIMIT_WORDS[n] + '.';
    for (const n of LIMITS) v['l:' + n] = 'Limit ' + LIMIT_WORDS[n] + '.';
    // Navigation.
    Object.assign(v, {
      'n:junction': 'Junction.',
      'n:turnL': 'Turn left.',
      'n:turnR': 'Turn right.',
      'n:bearL': 'Bear left.',
      'n:bearR': 'Bear right.',
      'n:keepL': 'Keep left.',
      'n:keepR': 'Keep right.',
      'n:exitL': 'Exit left.',
      'n:exitR': 'Exit right.',
      'n:straight': 'Straight on.',
      'n:uturn': 'U turn.',
      'n:merge': 'Merge.',
      'n:rbt': 'Roundabout.',
      'n:checkpoint': 'Checkpoint.',
      'n:finish': 'Finish.'
    });
    for (let i = 1; i <= 6; i++) v['n:exit' + i] = cap(ORD[i]) + ' exit.';
    // System messages.
    Object.assign(v, {
      'y:ready': 'Notes ready.',
      'y:gpsLost': 'G P S signal lost.',
      'y:gpsWeak': 'G P S signal weak.',
      'y:gpsBack': 'G P S is back.',
      'y:offRoute': 'Off route.',
      'y:onRoute': 'Back on route.',
      'y:reroute': 'New notes ready.',
      'y:roam': 'Free roam.',
      'y:test': 'Left four, tightens. Into. Right five. One hundred.'
    });
    return v;
  }

  const VOCAB = build();

  /** Nearest callable distance value for a distance already converted to the display unit. */
  function snapDistance(x) {
    let best = DISTANCES[0], bd = Infinity;
    for (const n of DISTANCES) { const d = Math.abs(n - x); if (d < bd) { bd = d; best = n; } }
    return best;
  }
  function snapLimit(x) {
    let best = null, bd = Infinity;
    for (const n of LIMITS) { const d = Math.abs(n - x); if (d < bd) { bd = d; best = n; } }
    return bd <= 2.5 ? best : null;
  }

  return { VOCAB, DISTANCES, LIMITS, MODS, snapDistance, snapLimit };
});
