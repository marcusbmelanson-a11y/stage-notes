/* Stage Notes Lookout: recognises police and public-safety equipment from what it broadcasts over Bluetooth LE.
 *
 * This file is free software under the GNU General Public License, version 3 (see LICENSE). Its signatures and its
 * patrol-vehicle grouping are a port of the content-based rules in RF Sentinel (https://github.com/CIS-C0/RFSentinel,
 * GPL-3.0): SignatureEngine.kt and PatrolCluster.kt. Only rules that work without a hardware address are here,
 * because an iPhone never shows one. Listening only: nothing is transmitted and nothing leaves the phone.
 */
(function (root) {
  'use strict';
  const CID = { APPLE: 0x004C, TASER: 0x034D, MOTOROLA: 0x04EC, XUNTONG: 0x09C8, LUXOTTICA: 0x0D53, SNAP: 0x03C2, VUZIX: 0x060C,
    META: 0x01AB, META_TECH: 0x058E, ZEBRA: 0x01F1, BROTHER: 0x0755, DRAEGER: 0x04BC, STRYKER: 0x0A5F };
  const AXON_UUIDS = { 0xFC81: 'Axon Enterprise', 0xFE6B: 'TASER International', 0xFE6C: 'TASER International' };
  const MOTOROLA_UUIDS = [0xFD8E, 0xFE04], ZEBRA_UUIDS = [0xFE79, 0xFD66], FORTIN_UUIDS = [0xFDE1, 0xFDCA], ZOLL_UUIDS = [0xFE22, 0xFE23];
  const UUID_DRAEGER = 0xFCDA, UUID_STRYKER = 0xFC6E, UUID_REMOTE_ID = 0xFFFA, UUID_IDO = 0x0AF0, UUID_SPECTACLES = 0xFE45, META_UUIDS = [0xFEB7, 0xFEB8];
  const RAVEN = { 0x3100: 'GPS', 0x3101: 'GPS', 0x3102: 'GPS', 0x3200: 'power', 0x3300: 'network', 0x3400: 'upload', 0x3500: 'error' };
  const RAVEN_MAIN = [0x3100, 0x3200, 0x3300, 0x3400, 0x3500];
  const FLOCK_GATT = 'e8ccbb38-9532-46a8-9fe5-1814df172e6f', FLOCK_GATT_2 = '20c944c1-add2-42d7-a638-967ee9a26ff6';
  const PTT_CODA = '2320ae58-8394-4652-95f7-0a872ac0958f', HEYCYAN = '7905fff0-b5ce-4e99-a40f-4b1e122d00d0';
  const RX = {
    penguin: /^Penguin-\d+$/, fsHex: /^FS-[0-9A-Fa-f]+$/, penguinNum: /^\d{8,12}$/, zebraSerial: /^[A-Z0-9]{2}[A-Z]{3}\d{9}$/, zebraZq5: /^XXRB[A-Z]\d{9}$/,
    aina: /^ASB[0-9A-F]{6}$/, brotherMobile: /^(rj|pj)-?\d{3,4}/i, metaHeadset: /quest|oculus/i, idoWatch: /^ID[A-Z]?\d{2,4}[A-Z]?$/, rayban: /ray-?ban/i, heycyan: /heycyan|nilox/i
  };
  const PTT_Z = ['PTT-Z', 'PTT-AZ', 'PTT-Z01'];

  // ------------------------------------------------------------------ adverts
  const SHORT = /^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/;
  function shortOf(u) {
    if (typeof u === 'number') return u;
    const s = String(u).toLowerCase();
    const m = SHORT.exec(s);
    return m ? parseInt(m[1], 16) : /^[0-9a-f]{4}$/.test(s) ? parseInt(s, 16) : null;
  }
  function bytesOf(v) {
    if (!v) return new Uint8Array(0);
    if (v instanceof Uint8Array) return v;
    if (v.buffer) return new Uint8Array(v.buffer, v.byteOffset || 0, v.byteLength);
    return new Uint8Array(v);
  }
  function hasAscii(bytes, text) {
    outer: for (let i = 0; i + text.length <= bytes.length; i++) {
      for (let k = 0; k < text.length; k++) if (bytes[i + k] !== text.charCodeAt(k)) continue outer;
      return true;
    }
    return false;
  }
  /** Turns a Web Bluetooth advertisement event (or a plain object of the same shape) into the form the rules read. */
  function normalize(ev, now) {
    const mfr = new Map(), svc = new Map();
    const each = (m, fn) => { if (m && m.forEach) m.forEach((v, k) => fn(k, v)); else if (m) Object.keys(m).forEach((k) => fn(k, m[k])); };
    each(ev.manufacturerData, (k, v) => mfr.set(+k, bytesOf(v)));
    each(ev.serviceData, (k, v) => svc.set(String(k).toLowerCase(), bytesOf(v)));
    const uuids = (ev.uuids || []).map((u) => String(u).toLowerCase());
    const shorts = new Set();
    uuids.forEach((u) => { const s = shortOf(u); if (s != null) shorts.add(s); });
    svc.forEach((v, k) => { const s = shortOf(k); if (s != null) shorts.add(s); });
    const dev = ev.device || {};
    return { id: String(dev.id || ev.id || ''), name: String(ev.name || dev.name || '').trim(), rssi: typeof ev.rssi === 'number' ? ev.rssi : null,
      tx: typeof ev.txPower === 'number' ? ev.txPower : null, uuids, shorts, mfr, svc, t: now };
  }

  // ------------------------------------------------------------------ rules
  // cat: body (camera, TASER) | safety (radios, screening, vehicle modules) | printer | alpr | sensor | drone | ems | glasses
  // role: the part a device can play in a patrol vehicle's kit (see groups()).
  function classify(a) {
    const hits = [], name = a.name, sh = a.shorts;
    const any = (list) => list.some((u) => sh.has(u));
    const add = (cat, label, score, why, role) => hits.push({ cat, label, score, why, role: role || null });
    const hex4 = (n) => '0x' + n.toString(16).toUpperCase().padStart(4, '0');
    let tagged = false;
    a.mfr.forEach((v) => { if (hasAscii(v, 'BWCDEVICE')) tagged = true; });
    a.svc.forEach((v) => { if (hasAscii(v, 'BWCDEVICE')) tagged = true; });
    if (tagged) add('body', 'Axon body camera', 90, 'Its broadcast carries Axon\'s "BWCDEVICE" tag', 'body camera');
    // Cheap IDO / VeryFit watches reuse TASER's company ID. Without a hardware address the tell is their own service or name.
    const squatter = a.mfr.has(CID.TASER) && (sh.has(UUID_IDO) || RX.idoWatch.test(name));
    if (a.mfr.has(CID.TASER) && !squatter) add('body', 'Axon / TASER equipment (type unknown)', 60, 'Maker data from company ID 0x034D (TASER International): body cameras, holster sensors, TASER handles and batteries', 'body camera');
    const ax = Object.keys(AXON_UUIDS).map(Number).find((u) => sh.has(u));
    if (ax != null) add('body', 'Axon / TASER equipment (type unknown)', 60, 'Service ' + hex4(ax) + ' (' + AXON_UUIDS[ax] + ')', 'body camera');
    if (/BodyWorn Remote/i.test(name)) add('body', 'Utility BodyWorn camera remote', 80, 'Name contains "BodyWorn Remote"', 'body camera');
    if (a.mfr.has(CID.MOTOROLA) || any(MOTOROLA_UUIDS)) add('safety', 'Motorola Solutions equipment (radio, camera or accessory)', 45, 'Motorola Solutions company ID 0x04EC or service 0xFD8E / 0xFE04. Shops, schools and venues use the same radios', 'two-way radio');
    const ptt = a.uuids.includes(PTT_CODA) ? 'Coda / Blu-PTT service' : RX.aina.test(name) ? 'AINA PTT button name "' + name + '"' : PTT_Z.includes(name) ? 'push-to-talk button name "' + name + '"' : null;
    if (ptt) add('safety', 'Push-to-talk button (phone radio app)', 30, ptt + '. Used by police and EMS, and by guards, schools and transport crews');
    const zu = ZEBRA_UUIDS.find((u) => sh.has(u));
    if (zu != null) {
      if (RX.zebraZq5.test(name)) add('printer', 'Zebra ZQ511/ZQ521 mobile printer (e-ticket printer in patrol cars)', 65, 'Zebra service ' + hex4(zu) + ' and a ZQ511/ZQ521 factory serial name. Also used by parking officers and field crews', 'mobile printer');
      else if (RX.zebraSerial.test(name)) add('printer', 'Zebra mobile printer (e-ticket printer in patrol cars)', 50, 'Zebra service ' + hex4(zu) + ' and a factory serial name: an unrenamed fleet printer. Also couriers and technicians', 'mobile printer');
      else add('printer', 'Zebra printer', 30, 'Zebra service ' + hex4(zu) + '. Common in warehouses, stores and deliveries', 'mobile printer');
    }
    if (RX.zebraZq5.test(name) && zu == null) add('printer', 'Possible Zebra ZQ511/ZQ521 mobile printer', 40, 'ZQ511/ZQ521 factory serial name, but no Zebra service heard', 'mobile printer');
    if (a.mfr.has(CID.ZEBRA) && zu == null) add('printer', 'Zebra device (mobile printer or handheld)', 25, 'Zebra company ID 0x01F1: e-ticket printers, and also store scanners and handhelds', 'mobile printer');
    if (a.mfr.has(CID.BROTHER)) {
      if (RX.brotherMobile.test(name)) add('printer', 'Brother mobile printer (RuggedJet / PocketJet)', 35, 'Brother company ID 0x0755 and a mobile-printer model name. In-car printers for tickets, and also utility and delivery vans', 'mobile printer');
      else add('printer', 'Brother printer', 20, 'Brother company ID 0x0755. Mostly home and office printers');
    }
    if (any(FORTIN_UUIDS)) add('safety', 'Fortin vehicle interface module', 20, 'Fortin service 0xFDE1 / 0xFDCA: used when fitting out police vehicles, and in remote starters of ordinary cars', 'vehicle interface module');
    if (a.mfr.has(CID.DRAEGER) || sh.has(UUID_DRAEGER)) add('safety', 'Dräger device (breath or drug screening, or medical)', 35, 'Dräger company ID 0x04BC or service 0xFCDA: roadside breath and drug screeners, and hospital and gas-detection gear', 'impairment-screening device');
    if (any(ZOLL_UUIDS)) add('ems', 'ZOLL medical device (ambulance defibrillator or monitor)', 40, 'Zoll service 0xFE22 / 0xFE23. Also hospital gear and wearable defibrillators');
    if (a.mfr.has(CID.STRYKER) || sh.has(UUID_STRYKER)) add('ems', 'Stryker medical device (LIFEPAK defibrillator, ambulance stretcher)', 35, 'Stryker company ID 0x0A5F or service 0xFC6E. Also plenty of hospital equipment');
    const xun = a.mfr.has(CID.XUNTONG), xd = a.mfr.get(CID.XUNTONG);
    const tn = !!xd && (() => { for (let i = 0; i + 3 < xd.length; i++) if (xd[i] === 0x54 && xd[i + 1] === 0x4E && xd[i + 2] >= 0x30 && xd[i + 2] <= 0x39) return true; return false; })();
    if (/FS Ext Battery/i.test(name)) add('alpr', 'Flock Safety camera battery', 80, 'Name "FS Ext Battery"', 'plate reader');
    else if (RX.penguin.test(name)) add('alpr', 'Flock Safety device', xun ? 80 : 70, 'Name pattern "Penguin-<digits>"' + (xun ? ' plus the XUNTONG module ID' : ''), 'plate reader');
    else if (RX.fsHex.test(name)) add('alpr', 'Flock Safety device', xun ? 80 : 70, 'Name pattern "FS-<hex>"' + (xun ? ' plus the XUNTONG module ID' : ' (a generic prefix: verify)'), 'plate reader');
    else if (xun && RX.penguinNum.test(name)) add('alpr', 'Flock Safety device', 80, 'Numeric name plus the XUNTONG module ID 0x09C8', 'plate reader');
    else if (xun && tn) add('alpr', 'Flock Safety device', 80, 'XUNTONG module ID 0x09C8 with a "TN<digits>" serial in its data', 'plate reader');
    else if (/^Flock/i.test(name)) add('alpr', 'Possible Flock Safety device', 55, 'Name starts with "Flock" (verify)', 'plate reader');
    else if (/Pigvision/i.test(name)) add('alpr', 'Possible Flock Safety device', 55, 'Name contains "Pigvision" (verify)', 'plate reader');
    else if (xun) add('alpr', 'XUNTONG Bluetooth module (used in Flock hardware)', 45, 'Company ID 0x09C8: shared silicon, also in other products', 'plate reader');
    const hasU = (u) => a.uuids.includes(u) || a.svc.has(u);
    if (hasU(FLOCK_GATT) || hasU(FLOCK_GATT_2)) add('alpr', 'Flock Safety device', 80, 'Flock accessory service from the camera firmware', 'plate reader');
    const rv = Object.keys(RAVEN).map(Number).filter((u) => a.uuids.some((x) => shortOf(x) === u));
    if (rv.length) {
      if (rv.some((u) => RAVEN_MAIN.includes(u))) add('sensor', 'Flock Raven audio / gunshot sensor', 80, 'Raven services: ' + rv.map(hex4).join(', '));
      else add('sensor', 'Possible Flock Raven sensor', 35, 'Raven GPS services only. Ordinary devices use them too');
    }
    const rid = a.svc.get('0000fffa-0000-1000-8000-00805f9b34fb') || a.svc.get('fffa');
    if (rid && rid.length >= 3 && rid[0] === 0x0D) add('drone', 'Drone broadcasting Remote ID' + droneId(rid), 95, 'ASTM F3411 Remote ID message on service 0xFFFA');
    // camera glasses
    if (a.uuids.includes(HEYCYAN) || RX.heycyan.test(name)) add('glasses', 'Camera glasses (HeyCyan type)', 60, 'HeyCyan smart-glasses service or name');
    if (a.mfr.has(CID.LUXOTTICA) || RX.rayban.test(name)) add('glasses', 'Ray-Ban Meta camera glasses', a.mfr.has(CID.LUXOTTICA) ? 70 : 50, 'Luxottica company ID 0x0D53 or a Ray-Ban name');
    if (a.mfr.has(CID.SNAP) || sh.has(UUID_SPECTACLES)) add('glasses', 'Snap Spectacles camera glasses', 60, 'Snapchat company ID 0x03C2 or service 0xFE45');
    if (a.mfr.has(CID.VUZIX)) add('glasses', 'Vuzix smart glasses', 60, 'Vuzix company ID 0x060C');
    if ((a.mfr.has(CID.META) || a.mfr.has(CID.META_TECH) || any(META_UUIDS)) && !RX.metaHeadset.test(name) && !a.mfr.has(CID.LUXOTTICA)) add('glasses', 'Meta device (glasses or headset)', 35, 'Meta company ID or service. Shared with VR headsets');
    return hits.sort((p, q) => q.score - p.score);
  }
  /** The serial in a Remote ID "Basic ID" message, as " (serial)" or "". */
  function droneId(d) {
    if (d.length < 25 || (d[2] >> 4) !== 0) return '';
    let s = '';
    for (let i = 4; i < 24 && d[i]; i++) s += String.fromCharCode(d[i]);
    return /^[\x20-\x7e]{4,}$/.test(s) ? ' (' + s.trim() + ')' : '';
  }

  // ------------------------------------------------------------------ patrol vehicle grouping
  const RECENT_MS = 60000, ARRIVAL_MS = 30000, WINDOW_MS = 120000, MIN_OVERLAP = 8, MIN_CORR = 0.6, MIN_SPREAD = 2;
  const SUPPORT = ['impairment-screening device', 'vehicle interface module', 'mobile printer'];
  const DUAL_USE = ['two-way radio', 'vehicle cellular router'];
  /** Compares two signal-strength histories second by second: moving together, both still, one still, or too short to say. */
  function motion(a, b, now) {
    const bucket = (s) => { const m = new Map(); for (const p of s) if (now - p[0] <= WINDOW_MS) m.set(Math.floor(p[0] / 1000), p[1]); return m; };
    const ba = bucket(a), bb = bucket(b), xs = [], ys = [];
    ba.forEach((v, k) => { if (bb.has(k)) { xs.push(v); ys.push(bb.get(k)); } });
    if (xs.length < MIN_OVERLAP) return { kind: 'short' };
    const mean = (v) => v.reduce((p, q) => p + q, 0) / v.length, mx = mean(xs), my = mean(ys);
    const sd = (v, m) => Math.sqrt(v.reduce((p, q) => p + (q - m) * (q - m), 0) / v.length), sx = sd(xs, mx), sy = sd(ys, my);
    if (sx < MIN_SPREAD && sy < MIN_SPREAD) return { kind: 'flat' };
    if (sx < MIN_SPREAD || sy < MIN_SPREAD) return { kind: 'one' };
    let cov = 0; for (let i = 0; i < xs.length; i++) cov += (xs[i] - mx) * (ys[i] - my);
    return { kind: 'moving', r: cov / xs.length / (sx * sy) };
  }
  /** Whether a set of roles is worth calling a vehicle: a police-specific role, or two different dual-use ones. */
  function isVehicle(roles) {
    if (roles.length < 2) return false;
    const core = roles.filter((r) => !SUPPORT.includes(r));
    return core.some((r) => !DUAL_USE.includes(r)) || core.length >= 2;
  }
  /**
   * Groups of two or more different kinds of gear that travel or sit together.
   * members: [{id, role, first, last, samples: [[ms, dBm]]}]
   * An iPhone often reports each device once, not once a second, so two devices with too little shared history are
   * judged like two parked ones: together if they arrived within half a minute of each other.
   */
  function groups(members, now) {
    const live = members.filter((m) => m.role && now - m.last <= RECENT_MS);
    if (live.length < 2) return [];
    const parent = live.map((_, i) => i), find = (i) => { while (parent[i] !== i) i = parent[i]; return i; };
    const corr = new Set();
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
      const a = live[i], b = live[j];
      if (a.role === b.role) continue;
      const m = motion(a.samples, b.samples, now);
      const together = m.kind === 'moving' ? m.r >= MIN_CORR : m.kind === 'one' ? false : Math.abs(a.first - b.first) <= ARRIVAL_MS;
      if (together) { parent[find(i)] = find(j); if (m.kind === 'moving') { corr.add(i); corr.add(j); } }
    }
    const by = new Map();
    live.forEach((m, i) => { const r = find(i); if (!by.has(r)) by.set(r, []); by.get(r).push(i); });
    const out = [];
    by.forEach((idx) => {
      const roles = Array.from(new Set(idx.map((i) => live[i].role)));
      if (!isVehicle(roles)) return;
      const correlated = idx.some((i) => corr.has(i));
      out.push({ members: idx.map((i) => live[i]), roles, correlated, confidence: Math.min(88, 24 + 12 * roles.length + (correlated ? 10 : 0)) });
    });
    return out;
  }

  // ------------------------------------------------------------------ distance, bearing, signal
  const R = 6371008.8, D2R = Math.PI / 180;
  function distM(la1, lo1, la2, lo2) { const a = Math.sin((la2 - la1) * D2R / 2) ** 2 + Math.cos(la1 * D2R) * Math.cos(la2 * D2R) * Math.sin((lo2 - lo1) * D2R / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(a)); }
  function bearing(la1, lo1, la2, lo2) { const y = Math.sin((lo2 - lo1) * D2R) * Math.cos(la2 * D2R), x = Math.cos(la1 * D2R) * Math.sin(la2 * D2R) - Math.sin(la1 * D2R) * Math.cos(la2 * D2R) * Math.cos((lo2 - lo1) * D2R); return (Math.atan2(y, x) / D2R + 360) % 360; }
  const COMPASS = ['north', 'north east', 'east', 'south east', 'south', 'south west', 'west', 'north west'];
  function compass(deg) { return COMPASS[Math.round(deg / 45) % 8]; }
  /** How near a signal is, in words. Signal strength is a rough guide, not a ruler: a body or a car door changes it. */
  function nearness(rssi) { return rssi == null ? 'near' : rssi > -60 ? 'very close' : rssi > -75 ? 'close' : rssi > -88 ? 'near' : 'far'; }
  function metres(rssi, tx) { if (rssi == null) return null; const at1 = tx != null && tx > -30 && tx < 20 ? tx - 59 : -59; return Math.min(300, Math.max(1, Math.pow(10, (at1 - rssi) / 24))); }
  /** Signal strength gives distance only loosely: [nearest, farthest] likely metres, from a path through bodies and
   *  car panels (signal falling with the cube of distance) to a clear line of sight (the square). */
  function metresRange(rssi, tx) {
    if (rssi == null) return null;
    const at1 = tx != null && tx > -30 && tx < 20 ? tx - 59 : -59;
    const tidy = (d) => { d = Math.min(300, Math.max(1, d)); return d < 10 ? Math.round(d) : d < 100 ? Math.round(d / 5) * 5 : Math.round(d / 10) * 10; };
    return [tidy(Math.pow(10, (at1 - rssi) / 30)), tidy(Math.pow(10, (at1 - rssi) / 20))];
  }
  /** closing, receding or steady, from the slope of the last few seconds of signal strength. */
  function trend(samples, now) {
    const pts = samples.filter((p) => now - p[0] <= 8000);
    if (pts.length < 3 || pts[pts.length - 1][0] - pts[0][0] < 2000) return 'steady';
    const n = pts.length, mt = pts.reduce((s, p) => s + p[0], 0) / n, mr = pts.reduce((s, p) => s + p[1], 0) / n;
    let num = 0, den = 0; for (const p of pts) { num += (p[0] - mt) * (p[1] - mr); den += (p[0] - mt) ** 2; }
    const slope = den ? num / den * 1000 : 0; // dB per second
    return slope > 1.2 ? 'closing' : slope < -1.2 ? 'receding' : 'steady';
  }

  // ------------------------------------------------------------------ registry of what is in the air
  function createRegistry() {
    const devs = new Map();
    return {
      devs,
      /** Takes one advert. Returns the device record, with `fresh` true the first time it is flagged. */
      ingest(ev, now) {
        const a = normalize(ev, now);
        if (!a.id) return null;
        let d = devs.get(a.id);
        if (!d) { d = { id: a.id, name: '', first: now, last: now, samples: [], hits: [], best: null, role: null, rssi: null, tx: null, mfr: [], shorts: [], announced: false }; devs.set(a.id, d); }
        d.last = now; if (a.name) d.name = a.name; if (a.tx != null) d.tx = a.tx;
        if (a.rssi != null) { d.rssi = d.rssi == null ? a.rssi : d.rssi + 0.4 * (a.rssi - d.rssi); d.samples.push([now, a.rssi]); if (d.samples.length > 240) d.samples.splice(0, 60); }
        a.mfr.forEach((v, k) => { if (!d.mfr.includes(k)) d.mfr.push(k); });
        a.shorts.forEach((s) => { if (!d.shorts.includes(s)) d.shorts.push(s); });
        const hits = classify(a);
        for (const h of hits) if (!d.hits.some((x) => x.label === h.label)) d.hits.push(h);
        d.hits.sort((p, q) => q.score - p.score);
        d.best = d.hits[0] || null;
        d.role = (d.hits.find((h) => h.role) || {}).role || null;
        return d;
      },
      /** Drops what has not been heard for a while. */
      prune(now, keepMs) { devs.forEach((d, k) => { if (now - d.last > (keepMs || 180000)) devs.delete(k); }); },
      flagged(now) { return Array.from(devs.values()).filter((d) => d.best && now - d.last <= RECENT_MS).sort((p, q) => q.best.score - p.best.score || (q.rssi || -200) - (p.rssi || -200)); },
      all(now) { return Array.from(devs.values()).filter((d) => now - d.last <= RECENT_MS).sort((p, q) => (q.rssi || -200) - (p.rssi || -200)); },
      vehicles(now) { return groups(Array.from(devs.values()), now); }
    };
  }

  // ------------------------------------------------------------------ police aircraft
  /** Canadian marks map to ICAO addresses in alphabetical blocks: C-F from C00001, C-G from C044A9, C-I from C0CDF9. */
  function hexOfCanadianReg(reg) {
    const m = /^C-?([FGI])([A-Z])([A-Z])([A-Z])$/.exec(String(reg).toUpperCase());
    if (!m) return null;
    const base = { F: 0xC00001, G: 0xC044A9, I: 0xC0CDF9 }[m[1]], n = (c) => c.charCodeAt(0) - 65;
    return (base + n(m[2]) * 676 + n(m[3]) * 26 + n(m[4])).toString(16);
  }
  // Not in the registry extract, whose owner match is by name: the Edmonton Police Service's two H125 helicopters.
  const EXTRA_AIRCRAFT = [['C-FEPU', 'Edmonton Police Service (Air 1)', 'Airbus Helicopters H125'], ['C-GEPS', 'Edmonton Police Service (Air 2)', 'Airbus Helicopters H125']];
  /** Parses the aircraft list (hex, registration, owner, type per line) into a map by ICAO address. */
  function parseAircraft(tsv) {
    const map = new Map();
    for (const line of String(tsv || '').split('\n')) {
      if (!line || line[0] === '#') continue;
      const f = line.split('\t');
      if (f.length >= 3 && /^[0-9a-f]{6}$/i.test(f[0])) map.set(f[0].toLowerCase(), { reg: f[1], owner: f[2].trim(), type: (f[3] || '').trim() });
    }
    for (const x of EXTRA_AIRCRAFT) { const h = hexOfCanadianReg(x[0]); if (h) map.set(h, { reg: x[0], owner: x[1], type: x[2] }); }
    return map;
  }
  /** Picks the listed aircraft out of an ADS-B feed answer and measures them from a position. */
  /** OpenSky gives rows of values; this turns them into the records the other feeds give (feet and knots). */
  function fromOpenSky(feed) {
    return ((feed && feed.states) || []).filter(Array.isArray).map((r) => ({ hex: r[0], flight: r[1], lon: r[5], lat: r[6],
      alt_baro: r[8] === true ? 'ground' : typeof r[7] === 'number' ? r[7] * 3.28084 : null, alt_geom: typeof r[13] === 'number' ? r[13] * 3.28084 : null,
      gs: typeof r[9] === 'number' ? r[9] * 1.94384 : null }));
  }
  function policeAircraft(feed, list, lat, lon) {
    const out = [];
    for (const p of feed && feed.states ? fromOpenSky(feed) : (feed && (feed.ac || feed.aircraft)) || []) {
      const hex = String(p.hex || '').toLowerCase().replace(/^~/, ''), info = list.get(hex);
      if (!info || typeof p.lat !== 'number' || typeof p.lon !== 'number') continue;
      const alt = typeof p.alt_baro === 'number' ? p.alt_baro : typeof p.alt_geom === 'number' ? p.alt_geom : null;
      out.push({ hex, reg: info.reg, owner: info.owner, type: info.type, lat: p.lat, lon: p.lon, altFt: alt, ground: p.alt_baro === 'ground',
        speedKt: typeof p.gs === 'number' ? p.gs : null, dist: distM(lat, lon, p.lat, p.lon), bearing: bearing(lat, lon, p.lat, p.lon) });
    }
    return out.sort((a, b) => a.dist - b.dist);
  }
  /** Feed addresses for a point and a range. The position is rounded to about a kilometre: the feeds need no more. */
  function feedUrls(lat, lon, km) {
    const nm = Math.max(1, Math.min(250, Math.ceil(km / 1.852) + 1)),   // whole nautical miles, with one to spare for the rounded position
      la = lat.toFixed(2), lo = lon.toFixed(2);
    // OpenSky first: of the open feeds it is the one that lets a web page read it. The other two answer apps
    // only (checked from the live site, December 2026) and stay as spares in case that changes.
    const dLat = (km + 1.5) / 111.2, dLon = dLat / Math.max(0.2, Math.cos(lat * D2R));
    const box = 'lamin=' + (lat - dLat).toFixed(2) + '&lomin=' + (lon - dLon).toFixed(2) + '&lamax=' + (lat + dLat).toFixed(2) + '&lomax=' + (lon + dLon).toFixed(2);
    return ['https://opensky-network.org/api/states/all?' + box, 'https://api.adsb.lol/v2/point/' + la + '/' + lo + '/' + nm, 'https://opendata.adsb.fi/api/v2/lat/' + la + '/lon/' + lo + '/dist/' + nm];
  }

  // ------------------------------------------------------------------ memory of past sightings
  /** Places where gear was seen on two or more different days, nearest first. log: [{t, lat, lon, k, label}] */
  function hotSpots(log, lat, lon, rangeM) {
    const spots = [];
    for (const e of log) {
      let c = null;
      for (const s of spots) if (distM(s.lat / s.n, s.lon / s.n, e.lat, e.lon) <= 150) { c = s; break; }
      if (!c) { c = { lat: 0, lon: 0, n: 0, days: new Set(), labels: new Set(), last: 0 }; spots.push(c); }
      c.lat += e.lat; c.lon += e.lon; c.n++; c.days.add(Math.floor(e.t / 86400000)); c.labels.add(e.label); c.last = Math.max(c.last, e.t);
    }
    const out = [];
    for (const c of spots) {
      if (c.days.size < 2) continue;
      const la = c.lat / c.n, lo = c.lon / c.n, d = distM(lat, lon, la, lo);
      if (d <= rangeM) out.push({ lat: la, lon: lo, dist: d, bearing: bearing(lat, lon, la, lo), times: c.days.size, labels: Array.from(c.labels).slice(0, 3), last: c.last });
    }
    return out.sort((x, y) => x.dist - y.dist);
  }

  root.SNLookout = { classify, normalize, motion, groups, isVehicle, createRegistry, trend, nearness, metres, metresRange, distM, bearing, compass,
    hexOfCanadianReg, parseAircraft, policeAircraft, feedUrls, hotSpots, shortOf, RECENT_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.SNLookout;
})(typeof self !== 'undefined' ? self : this);
