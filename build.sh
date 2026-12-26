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
touch dist/.nojekyll
echo "built: $(find dist -type f | wc -l) files, $(du -sh dist | cut -f1)"
