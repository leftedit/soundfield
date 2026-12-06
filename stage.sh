#!/bin/sh
# Stage one tool as a standalone page (for hosts that can't navigate between pages, e.g. the claude.ai viewer).
# usage: ./stage.sh drift|lab OUTDIR
set -e
APP=$1; OUT=$2
rm -rf "$OUT"; mkdir -p "$OUT"
cp -r packages apps icon.svg "$OUT/"
sed -e "s#src=\"./$APP.js\"#src=\"./apps/$APP/$APP.js\"#" -e "s#src=\"./lab.js\"#src=\"./apps/lab/lab.js\"#" \
    -e 's#href="../../manifest.webmanifest"#href="./manifest.webmanifest"#' \
    -e 's#<a href="../../index.html">All tools</a>##' \
    "apps/$APP/index.html" > "$OUT/index.html"
