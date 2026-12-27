#!/bin/sh
# Assemble the site in dist/ : plain files, no bundling.
set -e
cd "$(dirname "$0")"
rm -rf dist && mkdir -p dist/js dist/css dist/fonts dist/vendor dist/voice dist/icons
cp src/index.html src/manifest.webmanifest dist/
[ -f src/diag.html ] && cp src/diag.html dist/
[ -f src/sw.js ] && cp src/sw.js dist/
cp src/css/app.css dist/css/
cp src/vocab.js src/engine.js dist/js/
cp src/js/*.js dist/js/
cp src/fonts/*.woff2 src/fonts/OFL.txt dist/fonts/
cp src/icons/*.png dist/icons/
cp vendor/maplibre-gl.js vendor/maplibre-gl.css vendor/maplibre-LICENSE.txt dist/vendor/
for f in voice/voice-*.mp3 voice/voice-*.json; do [ -f "$f" ] && cp "$f" dist/voice/; done
cp README.md dist/
mkdir -p dist/data && cp src/data/* dist/data/
[ -f LICENSE ] && cp LICENSE dist/
# Stamp a version on the app's own files, so a new build is never mixed with stored copies of an old one.
V=$(cat dist/js/*.js dist/css/app.css dist/sw.js dist/vendor/maplibre-gl.js dist/voice/*.json 2>/dev/null | cksum | cut -d' ' -f1)
sed -i -e "s|src=\"js/\([a-z]*\)\.js\"|src=\"js/\1.js?v=$V\"|g" \
  -e "s|href=\"css/app.css\"|href=\"css/app.css?v=$V\"|" \
  -e "s|src=\"vendor/maplibre-gl.js\"|src=\"vendor/maplibre-gl.js?v=$V\"|" \
  -e "s|href=\"vendor/maplibre-gl.css\"|href=\"vendor/maplibre-gl.css?v=$V\"|" \
  -e "s|__SN_VERSION__|$V|" -e "s|__SN_BUILT__|$(date -u +'%-d %b %Y, %H:%M UTC')|" dist/index.html
touch dist/.nojekyll
# The Lookout page is the same app for a Safari tab: no Home Screen app tags (a Safari extension cannot run in
# a Home Screen app), its own name and icon, and every address one folder up.
mkdir -p dist/lookout
sed -e '/rel="manifest"/d' -e '/apple-mobile-web-app-capable/d' -e '/"mobile-web-app-capable"/d' -e '/apple-mobile-web-app-status-bar-style/d' \
  -e 's|<title>Stage Notes</title>|<title>Lookout</title>|' -e 's|apple-mobile-web-app-title" content="Stage Notes"|apple-mobile-web-app-title" content="Lookout"|' \
  -e 's|href="icons/icon-180.png"|href="../icons/lookout-180.png"|' -e 's|href="icons/|href="../icons/|g' -e 's|href="fonts/|href="../fonts/|g' \
  -e 's|href="css/|href="../css/|g' -e 's|href="vendor/|href="../vendor/|g' -e 's|src="js/|src="../js/|g' -e 's|src="vendor/|src="../vendor/|g' \
  -e 's|window.SN_VERSION = |window.SN_BASE = "../"; window.SN_LOOKOUT = true; window.SN_VERSION = |' dist/index.html > dist/lookout/index.html
echo "built: $(find dist -type f | wc -l) files, $(du -sh dist | cut -f1)"
