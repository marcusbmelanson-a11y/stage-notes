#!/bin/sh
# QA helper: take a new snapshot of src (after the differences reported by check_src.sh have been reviewed)
cd "$(dirname "$0")/../.."
rm -rf test/qa/snapshot/src && cp -r src test/qa/snapshot/src && date > test/qa/snapshot/TAKEN_AT.txt
md5sum src/engine.js src/vocab.js src/js/*.js src/css/app.css src/index.html src/sw.js > test/qa/snapshot/md5.txt
echo "snapshot taken $(cat test/qa/snapshot/TAKEN_AT.txt)"
