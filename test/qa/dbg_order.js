const { E, Road } = require('./lib.js');
const road = new Road().straight(700).kink(35, 'R').straight(28).kink(35, 'L').straight(28).kink(35, 'R').straight(28).kink(35, 'L').straight(500);
const coords = road.coords(); const path = E.buildPath(coords); const cam = E.pointAt(path, 800);
const route = E.analyzeRoute({ coords, hazards: [{ lat: cam.lat, lon: cam.lon, type: 'camera', id: 1 }] }, {});
console.log(route.notes.map(n => `${n.id}:${n.kind}:${n.hz || ''}@${n.s.toFixed(1)}-${n.s1.toFixed(1)}`).join('  '));
const sched = E.createScheduler(route, {}); sched.reset(0);
for (let s = 0, t = 0; s < 700; s += 5, t += 0.2) { const u = sched.update(s, 25, t * 1000); if (u) console.log('car', s, 'call ids', u.notes.map(n => n.id), E.render(u.tokens, {}).text); }
