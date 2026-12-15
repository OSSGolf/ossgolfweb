#!/bin/sh
# Rebuild the site. RSS Lobster regenerates every page plus the preview image and favicons
# with its defaults, so two scripts run afterwards: postbuild.py applies the shared header
# (GitHub link, tagline on post pages) and logo.py puts the oss/golf images back.
set -e
cd "$(dirname "$0")"
rsslobster regenerate .
# The scripts need fontTools and brotli. Use the python3 on the PATH if it has them, or else the
# system one, which is where pip installs them on a Mac with a newer Homebrew Python in front.
PY=python3
"$PY" -c 'import fontTools, brotli' 2>/dev/null || PY=/usr/bin/python3
"$PY" -c 'import fontTools, brotli' || { echo "build.sh: no python3 with fontTools and brotli (pip install fonttools brotli)" >&2; exit 1; }
"$PY" graphics/postbuild.py
"$PY" graphics/logo.py
