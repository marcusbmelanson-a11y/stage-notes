#!/bin/sh
# Assemble the site in dist/ : plain files, no bundling.
set -e
cd "$(dirname "$0")"
rm -rf dist && mkdir -p dist/js dist/css dist/fonts dist/vendor dist/voice dist/icons
cp src/index.html src/manifest.webmanifest dist/
[ -f src/sw.js ] && cp src/sw.js dist/
cp src/css/app.css dist/css/
cp src/vocab.js src/engine.js dist/js/
cp src/js/*.js dist/js/
cp src/fonts/*.woff2 src/fonts/OFL.txt dist/fonts/
cp src/icons/*.png dist/icons/
cp vendor/maplibre-gl.js vendor/maplibre-gl.css vendor/maplibre-LICENSE.txt dist/vendor/
for f in voice/voice-*.mp3 voice/voice-*.json; do [ -f "$f" ] && cp "$f" dist/voice/; done
cp README.md dist/
# Stamp a version on the app's own files, so a new build is never mixed with stored copies of an old one.
V=$(cat dist/js/*.js dist/css/app.css dist/sw.js dist/vendor/maplibre-gl.js dist/voice/*.json 2>/dev/null | cksum | cut -d' ' -f1)
sed -i -e "s|src=\"js/\([a-z]*\)\.js\"|src=\"js/\1.js?v=$V\"|g" \
  -e "s|href=\"css/app.css\"|href=\"css/app.css?v=$V\"|" \
  -e "s|src=\"vendor/maplibre-gl.js\"|src=\"vendor/maplibre-gl.js?v=$V\"|" \
  -e "s|href=\"vendor/maplibre-gl.css\"|href=\"vendor/maplibre-gl.css?v=$V\"|" \
  -e "s|__SN_VERSION__|$V|" -e "s|__SN_BUILT__|$(date -u +'%-d %b %Y, %H:%M UTC')|" dist/index.html
touch dist/.nojekyll
echo "built: $(find dist -type f | wc -l) files, $(du -sh dist | cut -f1)"
