"""Voice pack check in the browser: packs load, every call plays from recorded clips, timing is sane."""
import sys, json
sys.path.insert(0, '/home/claude/stagenotes/test')
from e2e_quick import *
with sync_playwright() as p:
    b, ctx, page, logs = launch(p)
    page.goto(BASE + '/app/index.html'); wait_map(page)
    out = {}
    for vid in ('a', 'b'):
        page.evaluate("(id) => { SNVoice.setOptions({ engine: id, muted: false }); SNVoice.unlock(); }", vid)
        page.wait_for_function("(id) => SNVoice.packState(id) === 'ready' || SNVoice.packState(id) === 'failed'", arg=vid, timeout=30000)
        res = page.evaluate("""async (id) => {
          const log = []; const off = SNVoice.on((type, item) => { if (type === 'start') item._t0 = performance.now(); if (type === 'end') log.push({ text: item.words.text, via: item.via, ms: Math.round(performance.now() - item._t0), clips: item.words.clips.length }); });
          const say = (tokens) => new Promise((res) => { const un = SNVoice.on((type, item) => { if (type === 'end' && item.tokens === tokens) { un(); res(); } }); SNVoice.say(tokens); });
          await say([{ t: 'y', k: 'ready' }]);
          await say([{ t: 'd', m: 100 }, { t: 'c', dir: 'L', g: 4, mods: ['t'] }, { t: 'k', w: 'into' }, { t: 'c', dir: 'R', g: 5, mods: [] }]);
          await say([{ t: 'caution' }, { t: 'c', dir: 'R', g: 1, sp: 'H', mods: [] }, { t: 'k', w: 'and' }, { t: 'c', dir: 'L', g: 3, mods: ['l', 't'] }]);
          await say([{ t: 'd', m: 300 }, { t: 'n', k: 'rbt' }, { t: 'n', k: 'exit2' }]);
          await say([{ t: 'h', k: 'camera' }]);
          off();
          return { state: SNVoice.packState(id), log };
        }""", vid)
        out[vid] = res
    # the refined clip table must still cover everything and stay inside the audio
    print(json.dumps(out, indent=1))
    # words style + yards on the pack
    res = page.evaluate("""async () => { SNVoice.setOptions({ engine: 'a', style: 'words', unit: 'yd' }); const log = [];
      const say = (tokens) => new Promise((res) => { const un = SNVoice.on((type, item) => { if (type === 'end' && item.tokens === tokens) { un(); log.push([item.words.text, item.via]); res(); } }); SNVoice.say(tokens); });
      await say([{ t: 'd', m: 100 }, { t: 'c', dir: 'L', g: 4, mods: ['t'] }, { t: 'k', w: 'into' }, { t: 'c', dir: 'R', g: 5, mods: [] }]); return log; }""")
    print(res)
    print('LOGS:'); [print('  ', l) for l in logs if 'GL Driver' not in l[1]][:10]
    b.close()
