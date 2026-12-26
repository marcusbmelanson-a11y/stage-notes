/* Stage Notes on-screen log. Add ?debug=1 to the address to see errors, network answers and spoken calls
 * on the page itself: a phone has no console to look at. Does nothing without that flag. */
(function () {
  'use strict';
  if (!/[?&]debug=1/.test(location.search)) return;
  const lines = [];
  let box = null;
  function show() {
    if (!document.body) return;
    if (!box) {
      box = document.createElement('pre');
      box.id = 'dbg';
      box.setAttribute('aria-label', 'Debug log');
      box.style.cssText = 'position:fixed;left:0;right:0;top:0;max-height:34%;overflow:auto;margin:0;padding:6px 8px;' +
        'font:11px/1.35 ui-monospace,Menlo,monospace;background:rgba(0,0,0,.84);color:#9f9;z-index:99999;white-space:pre-wrap;pointer-events:none';
      document.body.appendChild(box);
    }
    box.textContent = lines.slice(-36).join('\n');
    box.scrollTop = box.scrollHeight;
  }
  function log(s) { lines.push(new Date().toISOString().slice(11, 19) + ' ' + s); if (lines.length > 400) lines.splice(0, 200); show(); }
  self.SNDebug = { log, lines };
  self.addEventListener('error', (e) => log('ERROR ' + (e.message || e.type) + (e.filename ? ' @' + e.filename.split('/').pop() + ':' + e.lineno : '')));
  self.addEventListener('unhandledrejection', (e) => log('REJECTED ' + (e.reason && (e.reason.message || e.reason))));
  const realFetch = self.fetch;
  if (realFetch) {
    self.fetch = function (input) {
      const url = String((input && input.url) || input), t0 = Date.now();
      const short = url.replace(/^https?:\/\//, '').replace(/\?.*$/, '?…').slice(0, 64);
      const quiet = /\.pbf|\/voice\/|\.woff2|\.png|\/planet$/.test(url);
      return realFetch.apply(this, arguments).then(
        (r) => { if (!quiet || !r.ok) log(r.status + ' ' + (Date.now() - t0) + 'ms ' + short); return r; },
        (err) => { if (err.name !== 'AbortError') log('FETCH FAILED ' + short + ' ' + err.message); throw err; });
    };
  }
  document.addEventListener('DOMContentLoaded', () => { log('debug on, build ' + (self.SN_VERSION || '?') + ', ' + navigator.userAgent.slice(0, 50)); });
})();
