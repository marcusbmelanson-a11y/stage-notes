/* Stage Notes: the car and driver profile.
 *
 * Turns what the driver says about the car, the tyres and themselves, plus the road today, into three numbers:
 *   mu      how much grip the tyres likely have on this surface (a friction coefficient)
 *   aLat    the sideways pull corners are planned for (m/s2): a chosen share of that grip, never near its limit
 *   brake   the slowing the calls are timed for (m/s2)
 * These are estimates from published ranges for tyre and road friction, not measurements of this car. The app
 * rounds every speed down and never plans above the posted limit.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SNProfile = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const G = 9.81;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

  // Peak friction by tyre kind and road state. Middle-of-the-range figures: dry asphalt 0.7 to 1.0, wet 0.45 to
  // 0.75, packed snow 0.15 to 0.4, ice 0.07 to 0.3 (studs).
  const TYRES = {
    summer_perf: { name: 'Summer performance', dry: 1.00, wet: 0.75, snow: 0.15, ice: 0.07, summer: true },
    summer: { name: 'Summer touring', dry: 0.90, wet: 0.70, snow: 0.15, ice: 0.07, summer: true },
    all_season: { name: 'All-season', dry: 0.85, wet: 0.65, snow: 0.25, ice: 0.10 },
    all_weather: { name: 'All-weather (snowflake mark)', dry: 0.85, wet: 0.65, snow: 0.32, ice: 0.13 },
    winter: { name: 'Winter, no studs', dry: 0.75, wet: 0.60, snow: 0.40, ice: 0.18, winter: true },
    studded: { name: 'Winter, studded', dry: 0.70, wet: 0.55, snow: 0.42, ice: 0.28, winter: true },
    all_terrain: { name: 'All-terrain', dry: 0.75, wet: 0.55, snow: 0.28, ice: 0.10 },
    mud: { name: 'Mud-terrain', dry: 0.65, wet: 0.45, snow: 0.22, ice: 0.08 }
  };
  // What worn tread costs: almost nothing in the dry, a lot where water or snow has to be cleared.
  const TREAD = {
    new: { name: 'New', dry: 1, wet: 1, snow: 1, ice: 1 },
    good: { name: 'Good', dry: 1, wet: 0.97, snow: 0.95, ice: 1 },
    worn: { name: 'Worn', dry: 1, wet: 0.85, snow: 0.75, ice: 0.95 },
    low: { name: 'Near the wear bars', dry: 1, wet: 0.70, snow: 0.55, ice: 0.90 }
  };
  // How much of the tyre's pull a body style can use in comfort, when its measurements are not known.
  const BODY = {
    car: { name: 'Car', f: 1.00 }, sports: { name: 'Sports car', f: 1.03 }, crossover: { name: 'Crossover', f: 0.96 },
    suv: { name: 'SUV', f: 0.93 }, pickup: { name: 'Pickup', f: 0.92 }, van: { name: 'Van', f: 0.92 }
  };
  const COMFORT = { relaxed: { name: 'Relaxed', share: 0.30, brake: 2.0 }, normal: { name: 'Normal', share: 0.38, brake: 2.5 }, brisk: { name: 'Brisk', share: 0.46, brake: 3.0 } };
  const STATES = { dry: 'dry', wet: 'wet', snow: 'packed snow', ice: 'ice' };

  const DEFAULTS = {
    car: { year: '', make: '', model: '', body: 'car', km: '', condition: 'good', lowered: false, lifted: false, load: false, brakes: false, specs: null },
    tyres: { kind: 'all_season', tread: 'good', old: false },
    driver: { years: '', kmInCar: '', trained: false, comfort: 'normal' },
    prev: { year: '', make: '', model: '', body: 'car', tyres: 'all_season', specs: null },
    road: 'auto', speak: 'fast', theory: true, learn: true, obs: []
  };
  function fill(p) {
    const o = {};
    for (const k in DEFAULTS) o[k] = DEFAULTS[k] && typeof DEFAULTS[k] === 'object' && !Array.isArray(DEFAULTS[k]) ? Object.assign({}, DEFAULTS[k], p && p[k]) : (p && p[k] != null ? p[k] : DEFAULTS[k]);
    if (!Array.isArray(o.obs)) o.obs = [];
    return o;
  }
  const num = (x) => { const n = parseFloat(x); return isFinite(n) ? n : null; };

  /** Static stability factor: track width over twice the height of the centre of mass (taken as 40% of the roof height). */
  function ssf(specs) {
    if (!specs) return null;
    const t = specs.trackF && specs.trackR ? (specs.trackF + specs.trackR) / 2 : specs.trackF || specs.trackR;
    return t && specs.heightCm ? t / (0.8 * specs.heightCm) : null;
  }
  /** How much of the tyre's pull this vehicle can use in comfort: tall and narrow leans and loads its outer tyres more. */
  function vehicleFactor(car) {
    const k = ssf(car && car.specs);
    let f = k ? clamp(0.62 + 0.28 * k, 0.85, 1.03) : (BODY[car && car.body] || BODY.car).f;
    if (car && car.lifted) f -= 0.04;
    if (car && car.lowered) f += 0.01;
    if (car && car.load) f -= 0.03;
    return clamp(f, 0.8, 1.04);
  }

  /**
   * The road surface today, from the weather. w: { tempC, wet, code, snowDepthCm, snow12Cm, rain12Mm } (any may be
   * missing). pick: 'auto' or a state chosen by hand. Returns { state, why }.
   */
  function surfaceState(w, pick, at) {
    if (pick && pick !== 'auto' && STATES[pick]) return { state: pick, why: 'set by hand' };
    if (!w || w.tempC == null) {
      // No report: plan for the worse case the season allows, and say so. at: { lat, month (0 to 11) }
      const winter = at && at.lat != null && at.month != null && ((at.lat >= 43 && (at.month >= 10 || at.month <= 2)) || (at.lat <= -43 && at.month >= 4 && at.month <= 8));
      return winter ? { state: 'snow', why: 'no weather report: planned as packed snow, as the season allows. Set it by hand if the road is clear' } : { state: 'wet', why: 'no weather report: planned as wet to be safe. Set it by hand if the road is dry' };
    }
    const t = w.tempC, code = w.code, depth = w.snowDepthCm || 0, snow12 = w.snow12Cm || 0, rain12 = w.rain12Mm || 0;
    if (code === 56 || code === 57 || code === 66 || code === 67) return { state: 'ice', why: 'freezing rain' };
    if (t <= 0.5 && rain12 > 0.3 && snow12 < 0.3) return { state: 'ice', why: 'rain in the last hours, now at or below freezing' };
    if (t <= 1 && (snow12 > 0.3 || depth >= 1)) return { state: 'snow', why: snow12 > 0.3 ? 'snow in the last hours' : 'snow on the ground and freezing' };
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return { state: 'snow', why: 'snowing' };
    if (w.wet || rain12 > 1) return { state: 'wet', why: w.wet ? 'raining' : 'rain in the last hours' };
    return { state: 'dry', why: t <= 0 ? 'no snow or rain reported, freezing: ice patches are possible' : 'no rain or snow reported' };
  }

  /** Grip of the tyres on a road state at a temperature. */
  function grip(tyres, state, tempC) {
    const k = TYRES[tyres && tyres.kind] || TYRES.all_season, tr = TREAD[tyres && tyres.tread] || TREAD.good;
    let mu = k[state] * tr[state];
    if (tyres && tyres.old) mu *= 0.93;                         // rubber hardens with age
    if (tempC != null && (state === 'dry' || state === 'wet')) {
      if (k.summer && tempC < 7) mu *= tempC < 0 ? 0.75 : 0.85;   // summer compounds stiffen in the cold
      else if (!k.summer && !k.winter && tempC < -10) mu *= 0.9;
      else if (k.winter && tempC > 15) mu *= 0.92;                // winter compounds squirm in the warm
    }
    return mu;
  }

  /** The share of the grip the driver plans corners with, and why. */
  function share(p, state, f) {
    const c = COMFORT[p.driver.comfort] || COMFORT.normal, parts = [];
    let s = c.share;
    const add = (d, why) => { if (d) { s += d; parts.push((d > 0 ? '+' : '') + Math.round(d * 100) + ': ' + why); } };
    const years = num(p.driver.years), inCar = num(p.driver.kmInCar), km = num(p.car.km), year = num(p.car.year);
    if (years != null) add(years < 2 ? -0.04 : years < 5 ? -0.02 : years >= 10 ? 0.01 : 0, years < 5 ? 'few years of driving' : 'long experience');
    if (p.driver.trained) add(0.02, 'advanced training');
    if (inCar != null) add(inCar < 1000 ? -0.04 : inCar < 5000 ? -0.02 : 0, 'still new to this car');
    add(p.car.condition === 'poor' ? -0.06 : p.car.condition === 'fair' ? -0.02 : 0, 'condition of the car');
    if (km != null && km > 250000 && p.car.condition !== 'excellent') add(-0.02, 'high mileage: worn dampers and bushings');
    if (year != null && year < 2012) add(-0.03, 'built before stability control was required');
    // Habits come from the last car. If that one held the road better, the same habits leave less in hand here.
    if (p.prev && (p.prev.make || p.prev.model || p.prev.specs) && (inCar == null || inCar < 5000)) {
      const was = (TYRES[p.prev.tyres] || TYRES.all_season).dry * vehicleFactor(p.prev), now = (TYRES[p.tyres.kind] || TYRES.all_season).dry * f;
      if (now < was * 0.93) add(-0.03, 'the previous car held the road better');
    }
    // What the driver actually does, once there are enough corners to go by: it may lower the plan freely and
    // raise it only a little.
    const learned = p.learn ? habit(p.obs) : null;
    if (learned) { const to = clamp(learned.share, s - 0.10, s + 0.06); add(to - s, 'your own cornering over ' + learned.n + ' corners'); }
    s = clamp(s, 0.20, 0.50);
    if (state === 'snow') s *= 0.85; else if (state === 'ice') s *= 0.75;   // patchy grip: keep more in hand
    return { share: s, parts };
  }

  /** The middle of what the driver has done in corners, as a share of the grip there was. obs: [{k: share, t}] */
  function habit(obs) {
    const xs = (obs || []).map((o) => o && o.k).filter((k) => k > 0.05 && k < 0.9).sort((a, b) => a - b);
    if (xs.length < 12) return null;
    return { n: xs.length, share: xs[Math.floor(xs.length / 2)] };
  }
  /** Add what the driver did in one corner: the slowest speed inside it (m/s), its radius (m), the grip and vehicle factor of the day. */
  function observe(p, vMin, radius, mu, f) {
    if (!(vMin >= 4) || !(radius > 5 && radius <= 200) || !(mu > 0.5)) return false;   // not stopped, a real corner, a grippy day
    const k = vMin * vMin / radius / (mu * G * f);
    if (!(k > 0.05 && k < 0.9)) return false;
    p.obs.push({ k: +k.toFixed(3), t: Date.now() });
    if (p.obs.length > 80) p.obs.splice(0, p.obs.length - 80);
    return true;
  }

  /**
   * Everything the planner needs. p: profile, w: weather. Returns
   * { state, why, mu, f, share, aLat, aLoose, brake, g (aLat in g), parts: [reasons] }
   */
  function numbers(profile, w, at) {
    const p = fill(profile);
    const st = surfaceState(w, p.road, at), f = vehicleFactor(p.car);
    const mu = grip(p.tyres, st.state, w && w.tempC);
    const sh = share(p, st.state, f);
    const aLat = Math.max(0.25, sh.share * mu * G * f);
    const c = COMFORT[p.driver.comfort] || COMFORT.normal;
    let brake = Math.min(c.brake, 0.45 * mu * G);
    if (p.car.condition === 'poor') brake *= 0.85;
    if (p.car.load) brake *= 0.9;
    // loose surfaces: about 0.55 at best, whatever the tyre
    const aLoose = Math.max(0.25, sh.share * Math.min(mu, 0.55) * G * f);
    return { state: st.state, stateName: STATES[st.state], why: st.why, mu, f, ssf: ssf(p.car.specs), share: sh.share, aLat, aLoose, brake: Math.max(0.4, brake), g: aLat / G, parts: sh.parts, learned: p.learn ? habit(p.obs) : null };
  }

  /** The entry speed a radius gets with these numbers (m/s), before any limit. */
  function speedFor(radius, n) { return Math.sqrt(n.aLat * Math.max(4, radius)); }

  /** Canadian Vehicle Specifications (Transport Canada, served by NHTSA vPIC) to a short list of trims. */
  function parseSpecs(json) {
    const out = [];
    for (const r of (json && json.Results) || []) {
      const m = {};
      for (const s of r.Specs || []) m[s.Name] = s.Value;
      const n = (k) => { const x = parseFloat(m[k]); return isFinite(x) && x > 0 ? x : null; };
      const o = { label: String(m.Model || '').replace(/[<>]/g, '').slice(0, 60), make: String(m.Make || '').replace(/[<>]/g, '').slice(0, 30), lengthCm: n('OL'), widthCm: n('OW'), heightCm: n('OH'), wheelbaseCm: n('WB'), kg: n('CW'), trackF: n('TWF'), trackR: n('TWR') };
      if (o.label && o.heightCm) out.push(o);
    }
    return out;
  }
  /** One line about a car for the screen. */
  function carName(c) { return [c.year, c.make, c.model].filter(Boolean).join(' ').trim(); }

  return { TYRES, TREAD, BODY, COMFORT, STATES, DEFAULTS, G, fill, ssf, vehicleFactor, surfaceState, grip, share, habit, observe, numbers, speedFor, parseSpecs, carName };
});
