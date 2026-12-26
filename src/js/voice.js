/* Stage Notes voice.
 * Two ways to speak:
 *   pack    recorded clips (voice/voice-<id>.mp3 + .json) played back to back through Web Audio
 *   system  the phone's own speech synthesizer
 * The pack is the default. If it cannot load, or a clip is missing, the system voice is used instead.
 * Calls are queued one at a time; a call that is no longer relevant when its turn comes is dropped.
 */
(function (root) {
  'use strict';
  const E = root.SNEngine;

  const o = { engine: 'a', systemVoice: null, rate: 1.1, volume: 1.0, muted: false, mix: true, style: 'numbers', unit: 'm' };
  let ctx = null, gain = null, comp = null, keepAlive = null;
  const packs = {};          // id -> { buffer, clips } | 'loading' | 'failed'
  const queue = [];
  let busy = false, current = null, watchdog = null;
  const listeners = new Set();
  let unlocked = false, basePath = 'voice/';
  // the build stamps a version on the page: a voice table is then never paired with a stored copy of older audio
  const ver = root.SN_VERSION && !/^__/.test(root.SN_VERSION) ? '?v=' + root.SN_VERSION : '';

  function emit(type, detail) { listeners.forEach(fn => { try { fn(type, detail); } catch (e) { /* listener error */ } }); }

  function ensureContext() {
    if (ctx) return ctx;
    const AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC({ latencyHint: 'interactive' });
      gain = ctx.createGain();
      comp = ctx.createDynamicsCompressor();
      // acts as a limiter so a boosted voice does not distort
      comp.threshold.value = -4; comp.knee.value = 2; comp.ratio.value = 16; comp.attack.value = 0.002; comp.release.value = 0.12;
      gain.connect(comp); comp.connect(ctx.destination);
      gain.gain.value = o.volume;
    } catch (e) { ctx = null; }
    return ctx;
  }

  function applySession() {
    // iOS: 'ambient' plays over other apps' audio but follows the silent switch;
    // 'playback' ignores the silent switch but pauses other apps' audio.
    try { if (navigator.audioSession) navigator.audioSession.type = o.mix ? 'ambient' : 'playback'; } catch (e) { /* unsupported */ }
  }

  /** Find where each clip really starts and ends in this browser's decoding of the sprite. */
  function refine(buffer, clips) {
    const data = buffer.getChannelData(0), sr = buffer.sampleRate, out = {};
    const TH = 0.006, pad = Math.round(0.012 * sr), slack = Math.round(0.09 * sr);
    for (const key in clips) {
      let a = Math.max(0, Math.round(clips[key][0] * sr) - slack);
      let b = Math.min(data.length - 1, Math.round((clips[key][0] + clips[key][1]) * sr) + slack);
      while (a < b && Math.abs(data[a]) < TH) a++;
      while (b > a && Math.abs(data[b]) < TH) b--;
      a = Math.max(0, a - pad); b = Math.min(data.length - 1, b + pad);
      out[key] = b - a > 0.05 * sr ? [a / sr, (b - a) / sr] : clips[key].slice();
    }
    return out;
  }

  async function loadPack(id) {
    if (packs[id] && packs[id] !== 'failed') return packs[id] !== 'loading';
    if (!ensureContext()) { packs[id] = 'failed'; return false; }
    packs[id] = 'loading';
    try {
      const [meta, audio] = await Promise.all([
        fetch(basePath + 'voice-' + id + '.json' + ver).then(r => { if (!r.ok) throw new Error('voice json ' + r.status); return r.json(); }),
        fetch(basePath + 'voice-' + id + '.mp3' + ver).then(r => { if (!r.ok) throw new Error('voice mp3 ' + r.status); return r.arrayBuffer(); })
      ]);
      const buffer = await new Promise((res, rej) => {
        const p = ctx.decodeAudioData(audio, res, rej);
        if (p && p.then) p.then(res, rej);
      });
      packs[id] = { buffer, clips: refine(buffer, meta.clips), meta };
      emit('pack', { id, ok: true });
      return true;
    } catch (err) {
      packs[id] = 'failed';
      emit('pack', { id, ok: false, error: String(err && err.message || err) });
      return false;
    }
  }

  function packReady(id) { const p = packs[id]; return p && typeof p === 'object' ? p : null; }

  function systemVoices() {
    const ss = root.speechSynthesis;
    if (!ss) return [];
    return ss.getVoices().filter(v => /^en([-_]|$)/i.test(v.lang));
  }
  function pickSystemVoice() {
    const list = systemVoices();
    if (!list.length) return null;
    if (o.systemVoice) { const m = list.find(v => v.voiceURI === o.systemVoice || v.name === o.systemVoice); if (m) return m; }
    const lang = (navigator.language || 'en-US').toLowerCase();
    return list.find(v => v.default && v.lang.toLowerCase() === lang) || list.find(v => v.lang.toLowerCase() === lang) || list.find(v => v.default) || list[0];
  }

  function finish() {
    if (watchdog) { clearTimeout(watchdog); watchdog = null; }
    const was = current;
    busy = false; current = null;
    if (was) emit('end', was);
    pump();
  }

  function playPack(pack, clips) {
    const t0 = ctx.currentTime + 0.04;
    let t = t0;
    const nodes = [];
    for (const key of clips) {
      const c = pack.clips[key];
      const src = ctx.createBufferSource();
      src.buffer = pack.buffer; src.playbackRate.value = o.rate;
      src.connect(gain);
      src.start(t, c[0], c[1]);
      nodes.push(src);
      t += c[1] / o.rate + (key.charAt(0) === 'd' ? 0.10 : key === 'h:caution' ? 0.14 : 0.07);
    }
    current.nodes = nodes;
    const total = (t - t0) * 1000;
    nodes[nodes.length - 1].onended = () => { if (current && current.nodes === nodes) finish(); };
    watchdog = setTimeout(() => { if (current && current.nodes === nodes) finish(); }, total + 1500);
  }

  function playSystem(text) {
    const ss = root.speechSynthesis;
    if (!ss || !root.SpeechSynthesisUtterance) { finish(); return; }
    const u = new root.SpeechSynthesisUtterance(text);
    const v = pickSystemVoice();
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-US';
    u.rate = Math.max(0.6, Math.min(1.6, o.rate * 0.98));
    u.volume = Math.max(0, Math.min(1, o.volume));
    current.utter = u; // keeps a reference alive; some browsers drop unreferenced utterances
    const words = text.split(/\s+/).length;
    u.onend = u.onerror = () => { if (current && current.utter === u) finish(); };
    watchdog = setTimeout(() => { if (current && current.utter === u) { try { ss.cancel(); } catch (e) { /* ignore */ } finish(); } }, 2500 + words * 700);
    try { ss.speak(u); } catch (e) { finish(); }
  }

  function pump() {
    if (busy) return;
    let item = null;
    while (queue.length) {
      const q = queue.shift();
      if (q.relevant && !q.relevant()) { emit('drop', q); continue; }
      item = q; break;
    }
    if (!item) return;
    busy = true; current = item;
    const words = E.render(item.tokens, { style: o.style, unit: o.unit });
    if (root.SNDebug) root.SNDebug.log('SAY ' + words.text);
    item.words = words;
    emit('start', item);
    if (o.muted || !words.text) { setTimeout(finish, 0); return; }
    const pack = o.engine !== 'system' ? packReady(o.engine) : null;
    if (pack && ctx && words.clips.length && words.clips.every(k => pack.clips[k])) {
      item.via = 'pack';
      const go = () => playPack(pack, words.clips);
      if (ctx.state !== 'running') { ctx.resume().then(go, () => { item.via = 'system'; playSystem(words.text); }); } else go();
    } else { item.via = 'system'; playSystem(words.text); }
  }

  const Voice = {
    init(opt) { if (opt && opt.basePath) basePath = opt.basePath; ensureContext(); if (root.speechSynthesis) { try { root.speechSynthesis.getVoices(); } catch (e) { /* ignore */ } } },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    options() { return Object.assign({}, o); },
    setOptions(p) {
      Object.assign(o, p);
      if (gain) gain.gain.value = o.volume;
      if (p.mix != null) applySession();
      if (p.engine && p.engine !== 'system') loadPack(p.engine);
    },
    loadPack, systemVoices,
    packState(id) { const p = packs[id]; return !p ? 'none' : typeof p === 'object' ? 'ready' : p; },
    /** Must be called from a tap: lets the browser play sound later without one. */
    unlock() {
      applySession();
      if (ensureContext()) {
        if (ctx.state !== 'running') ctx.resume().catch(() => {});
        try { const b = ctx.createBuffer(1, 1, 22050); const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(0); } catch (e) { /* ignore */ }
      }
      if (!unlocked && root.speechSynthesis && root.SpeechSynthesisUtterance) {
        try { const u = new root.SpeechSynthesisUtterance(' '); u.volume = 0; root.speechSynthesis.speak(u); } catch (e) { /* ignore */ }
      }
      unlocked = true;
    },
    /** Keeps the audio route open during a drive so the first syllable of a call is not lost on Bluetooth. */
    setActive(on) {
      if (!ensureContext()) return;
      if (on && !keepAlive) {
        try {
          const len = ctx.sampleRate; const b = ctx.createBuffer(1, len, ctx.sampleRate); const d = b.getChannelData(0);
          for (let i = 0; i < len; i++) d[i] = (Math.random() - 0.5) * 2e-4;
          keepAlive = ctx.createBufferSource(); keepAlive.buffer = b; keepAlive.loop = true; keepAlive.connect(ctx.destination); keepAlive.start();
        } catch (e) { keepAlive = null; }
      } else if (!on && keepAlive) { try { keepAlive.stop(); } catch (e) { /* ignore */ } keepAlive = null; }
    },
    resume() { if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {}); },
    /** tokens: engine tokens. opt: { relevant: () => bool, priority: bool } */
    say(tokens, opt) {
      const item = Object.assign({ tokens }, opt || {});
      if (item.priority) queue.unshift(item); else queue.push(item);
      while (queue.length > 3) { const d = queue.findIndex(q => !q.priority); emit('drop', queue.splice(d < 0 ? 0 : d, 1)[0]); }
      pump();
      return item;
    },
    stop() {
      queue.length = 0;
      if (current) {
        if (current.nodes) current.nodes.forEach(n => { try { n.onended = null; n.stop(); } catch (e) { /* ignore */ } });
        if (current.utter && root.speechSynthesis) { try { root.speechSynthesis.cancel(); } catch (e) { /* ignore */ } }
      }
      if (watchdog) { clearTimeout(watchdog); watchdog = null; }
      busy = false; current = null;
    },
    get busy() { return busy; },
    get pending() { return queue.length; }
  };

  root.SNVoice = Voice;
})(typeof self !== 'undefined' ? self : this);
