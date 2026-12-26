#!/bin/sh
# QA helper: has the source changed since the snapshot that the review was based on?
cd "$(dirname "$0")/../.."
changed=0
for f in engine.js vocab.js js/api.js js/app.js js/mapstyle.js js/roam.js js/voice.js css/app.css index.html sw.js; do
  if ! cmp -s "src/$f" "test/qa/snapshot/src/$f"; then changed=1; echo "CHANGED since snapshot: src/$f"; diff "test/qa/snapshot/src/$f" "src/$f" | head -${1:-40}; fi
done
for f in index.html sw.js css/app.css js/api.js js/app.js js/mapstyle.js js/roam.js js/voice.js; do cmp -s src/$f dist/$f || { changed=1; echo "dist differs from src: $f"; }; done
cmp -s src/engine.js dist/js/engine.js || { changed=1; echo "dist differs from src: engine.js"; }
cmp -s src/vocab.js dist/js/vocab.js || { changed=1; echo "dist differs from src: vocab.js"; }
[ $changed = 0 ] && echo "source unchanged since $(cat test/qa/snapshot/TAKEN_AT.txt); dist matches src"
