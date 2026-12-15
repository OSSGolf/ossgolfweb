#!/usr/bin/env python3
"""Apply the OSSGolf header to RSS Lobster's generated pages.

    python3 graphics/postbuild.py        (./build.sh runs it after every regenerate)

RSS Lobster gives the homepage a title, tagline and RSS link, and post pages only a small site
link and RSS. This makes them the same everywhere: it adds a GitHub icon link beside RSS on every
page, puts the "for the hackers" tagline under the site name, makes the name and tagline one
link to the homepage, and gives post pages the description line the homepage has.

It also removes the causes of layout shift: every image and video gets explicit width and height
(so the browser reserves its space before it loads), and the header font is embedded in the page
itself, cut down to the dozen letters the wordmark uses, so the header never renders in a
stand-in font first. In the head it adds PNG and ICO icon links, drops the duplicate small
twitter:card, and cuts descriptions off where they run into an image's text.

The utilities (small apps under _site/utilities/, written by hand and left alone by RSS Lobster)
get a "Utilities" link in every header, a list page at /utilities/ made from the homepage so it
keeps the site's look, and their lines in the sitemap. Safe to run twice. Needs fontTools with
brotli.
"""
import base64
import html
import io
import json
import re
import subprocess
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "_site"
CONFIG = json.loads((ROOT / "rsslobster.json").read_text())
TAGLINE = "for the hackers"  # the wordmark's tagline; graphics/logo.py draws the same text

# GitHub's mark, from the MIT-licensed Octicons set.
GITHUB_ICON = (
    '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 16 16" fill="currentColor" '
    'aria-hidden="true"><path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 '
    "0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36"
    "-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 "
    "1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61"
    ".55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 "
    '1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>'
)

# The apps under _site/utilities/, in the order the list page shows them.
UTILITIES = [
    {"href": "/utilities/tempo/", "title": "Tempo", "kind": "Metronome and swing sound",
     # A screenshot of the app. A changed picture gets a new file name (-v2), as post images do.
     "image": "/images/utility-tempo-v1.jpg",
     "alt": "The Tempo utility: a swing drawn as a rising pitch curve from start to top to impact, "
            "with play, loop and volume controls under it",
     "text": "A metronome set to tour swing tempos, and a swing sound you can shape, loop and "
             "download as a practice track."},
]
UTILITIES_TEXT = "Small golf tools that run in your browser. Everything they make is made on your device."

RSS_LINK = re.compile(r'<a href="/feed\.xml" class="header-rss".*?</a>', re.S)
HEADER = re.compile(r"(<body>.*?<header>)(.*?)(</header>)", re.S)


def patch(page: str) -> str:
    m = HEADER.search(page)
    if not m or "header-links" in m.group(2):
        return page
    inner = m.group(2)
    github = (f'<a href="{html.escape(CONFIG["authorUrl"])}" class="header-gh" '
              f'aria-label="{html.escape(CONFIG["author"])} on GitHub">{GITHUB_ICON}</a>')
    utilities = '<a href="/utilities/" class="header-util">Utilities</a>'
    inner, n = RSS_LINK.subn(lambda r: f'<span class="header-links">{utilities}{github}{r.group(0)}</span>', inner, count=1)
    if n != 1:
        raise SystemExit("could not find the RSS link in a page header; has RSS Lobster's markup changed?")
    if "<p>" not in inner:  # post pages have no description line of their own
        inner = inner.rstrip() + f'\n    <p>{html.escape(CONFIG["description"])}</p>\n  '
    # Wrap the site name and the tagline in one link to the homepage. The homepage has the name
    # as an <h1>, post pages as a small link inside <nav>.
    tagline = f'<span class="site-tagline">{html.escape(TAGLINE)}</span>'
    label = f'aria-label="{html.escape(CONFIG["title"])}, {html.escape(TAGLINE)}: home"'
    inner, home = re.subn(
        r"<h1>(.*?)</h1>",
        rf'<a class="site-mark" href="/" {label}><h1 class="site-name">\1</h1>{tagline}</a>', inner, count=1)
    inner, post = re.subn(
        r'<nav><a href="/">(.*?)</a></nav>',
        rf'<nav><a class="site-mark" href="/" {label}><span class="site-name">\1</span>{tagline}</a></nav>',
        inner, count=1)
    if home + post != 1:
        raise SystemExit("could not find the site name in a page header; has RSS Lobster's markup changed?")
    return page[:m.start(2)] + inner + page[m.end(2):]


FONT_FILE = SITE / "fonts" / "vt323-latin.woff2"
FONT_URL = 'url("/fonts/vt323-latin.woff2")'  # as written in custom.css
WORDMARK_TEXT = "> oss/golf " + TAGLINE       # every character the header sets in VT323
MEDIA_TAG = re.compile(r"<(img|video)\b([^>]*)>")


@lru_cache(maxsize=None)
def pixel_size(src: str):
    """Width and height of a local image, or None if it is not a file in the site."""
    path = SITE / src.lstrip("/")
    if not src.startswith("/") or not path.is_file():
        return None
    out = subprocess.run(["sips", "-g", "pixelWidth", "-g", "pixelHeight", str(path)],
                         capture_output=True, text=True).stdout
    w, h = re.search(r"pixelWidth: (\d+)", out), re.search(r"pixelHeight: (\d+)", out)
    return (int(w.group(1)), int(h.group(1))) if w and h else None


def size_media(page: str) -> str:
    """Give images and videos their width, height and aspect ratio, so their space is reserved
    before load and keeps its shape whatever arrives.

    The width/height attributes alone only hold until the file loads. The CSS aspect-ratio also
    holds afterwards, which matters when something between the site and the reader swaps the file
    for a placeholder of another shape (some content filters send a 1x2 blank).
    """
    def fix(m: re.Match) -> str:
        tag, attrs = m.group(1), m.group(2)
        w, h = re.search(r'\bwidth="(\d+)"', attrs), re.search(r'\bheight="(\d+)"', attrs)
        if w and h:
            size = (int(w.group(1)), int(h.group(1)))
        else:
            src = re.search(r'\b(?:poster|src)="([^"]+)"' if tag == "video" else r'\bsrc="([^"]+)"', attrs)
            size = pixel_size(src.group(1)) if src else None
            if not size:
                return m.group(0)
            attrs += f' width="{size[0]}" height="{size[1]}"'
        if "aspect-ratio" not in attrs:
            attrs += f' style="aspect-ratio: {size[0]} / {size[1]}"'
        return f"<{tag}{attrs}>"
    return MEDIA_TAG.sub(fix, page)


@lru_cache(maxsize=None)
def font_data_uri() -> str:
    """VT323 reduced to the wordmark's characters, as a data: URI (about 3 KB)."""
    from fontTools import subset
    from fontTools.ttLib import TTFont

    font = TTFont(FONT_FILE, recalcTimestamp=False)  # keep the file's date, so every build gives the same bytes
    options = subset.Options(flavor="woff2", layout_features=[])
    subsetter = subset.Subsetter(options)
    subsetter.populate(text=WORDMARK_TEXT)
    subsetter.subset(font)
    out = io.BytesIO()
    font.flavor = "woff2"
    font.save(out)
    return "data:font/woff2;base64," + base64.b64encode(out.getvalue()).decode()


def inline_font(page: str) -> str:
    """Swap the font file reference for the embedded font, so there is no request to wait on."""
    return page.replace(FONT_URL, f'url("{font_data_uri()}")')


# Phones ignore SVG favicons, so every page also points at the PNG and ICO copies logo.py writes.
ICON_LINKS = ('<link rel="icon" href="/favicon.ico" sizes="32x32">\n  '
              '<link rel="icon" type="image/png" sizes="512x512" href="/icon.png">\n  ')
SVG_ICON_LINK = '<link rel="icon" href="/favicon.svg" type="image/svg+xml">'
SMALL_CARD = re.compile(r'\s*<meta name="twitter:card" content="summary">')
DESCRIPTION = re.compile(
    r'(<meta (?:name|property)="(?:description|og:description|twitter:description)" content=")([^"]*)(")')
IMAGE_TEXT = re.compile(r'\s*\[?!\[?\S.*$')  # where a post's first image starts in the excerpt


def fix_head(page: str) -> str:
    """Add PNG and ICO icon links, keep one twitter:card (the large one RSS Lobster adds when a
    post has an image), and end each description before the excerpt runs into an image's text."""
    if 'href="/favicon.ico"' not in page and SVG_ICON_LINK in page:
        page = page.replace(SVG_ICON_LINK, ICON_LINKS + SVG_ICON_LINK, 1)
    if 'content="summary_large_image"' in page:
        page = SMALL_CARD.sub("", page)
    return DESCRIPTION.sub(lambda m: m.group(1) + IMAGE_TEXT.sub("", m.group(2)) + m.group(3), page)


def utilities_page(home: str) -> str:
    """The list of utilities, made from the finished homepage: the same head, header and footer
    with the post list swapped for the list of apps. It has no search, so no script."""
    url = f'https://{CONFIG["domain"]}/utilities/'
    title = f'Utilities | {CONFIG["title"]}'
    page = re.sub(r"<title>.*?</title>", f"<title>{html.escape(title)}</title>", home, count=1)
    page = re.sub(r'(<meta (?:property="og:title"|name="twitter:title") content=")[^"]*(")',
                  lambda m: m.group(1) + "Utilities" + m.group(2), page)
    page = DESCRIPTION.sub(lambda m: m.group(1) + html.escape(UTILITIES_TEXT) + m.group(3), page)
    page = re.sub(r'(<meta property="og:url" content=")[^"]*(")', lambda m: m.group(1) + url + m.group(2), page)
    page = page.replace("</title>", f'</title>\n  <link rel="canonical" href="{url}">', 1)
    # One h1 a page: here it is "Utilities", so the site name in the header is plain text.
    page = re.sub(r'<h1 class="site-name">(.*?)</h1>', r'<span class="site-name">\1</span>', page, count=1)
    # A utility is an app, so it gets a card with its picture and an Open button, where a post
    # gets a headline. The picture and the button repeat the title's link, so only the title is
    # read out and tabbed to twice at most.
    items = "\n".join(
        f'      <article class="util-card">\n'
        f'        <a class="util-shot" href="{u["href"]}" aria-hidden="true" tabindex="-1">'
        f'<img src="{u["image"]}" alt="{html.escape(u["alt"])}" loading="lazy" decoding="async"></a>\n'
        f'        <div class="util-body">\n'
        f'          <p class="util-kind">{html.escape(u["kind"])}</p>\n'
        f'          <h2><a href="{u["href"]}">{html.escape(u["title"])}</a></h2>\n'
        f'          <p>{html.escape(u["text"])}</p>\n'
        f'          <a class="util-open" href="{u["href"]}" aria-label="Open {html.escape(u["title"])}">Open '
        f'{html.escape(u["title"])}</a>\n'
        f'        </div>\n      </article>' for u in UTILITIES)
    main = (f'<main id="main">\n    <h1 class="page-title">Utilities</h1>\n'
            f'    <p class="page-lead">{html.escape(UTILITIES_TEXT)}</p>\n'
            f'    <div class="util-list">\n{items}\n    </div>\n  </main>')
    page, n = re.subn(r'<main id="main">.*?</main>', lambda m: main, page, count=1, flags=re.S)
    if n != 1:
        raise SystemExit("could not find <main> on the homepage; has RSS Lobster's markup changed?")
    return size_media(re.sub(r"<script>.*?</script>\s*", "", page, flags=re.S))


def add_to_sitemap(sitemap: str) -> str:
    """List the utilities in the sitemap RSS Lobster wrote."""
    for path in ["/utilities/"] + [u["href"] for u in UTILITIES]:
        loc = f'<loc>https://{CONFIG["domain"]}{path}</loc>'
        if loc not in sitemap:
            entry = f"  <url>\n    {loc}\n    <changefreq>monthly</changefreq>\n    <priority>0.8</priority>\n  </url>\n"
            sitemap = sitemap.replace("</urlset>", entry + "</urlset>", 1)
    return sitemap


if __name__ == "__main__":
    changed = 0
    hand_made = SITE / "utilities"
    for path in sorted(SITE.rglob("*.html")):
        if hand_made in path.parents and path.parent != hand_made:
            continue  # an app's own page: not RSS Lobster's markup
        before = path.read_text()
        after = fix_head(inline_font(size_media(patch(before))))
        if after != before:
            path.write_text(after)
            changed += 1
    print(f"applied the site header, head tag and layout-shift fixes to {changed} pages")
    hand_made.mkdir(exist_ok=True)
    (hand_made / "index.html").write_text(utilities_page((SITE / "index.html").read_text()))
    sitemap = SITE / "sitemap.xml"
    sitemap.write_text(add_to_sitemap(sitemap.read_text()))
    print(f"wrote the utilities page ({len(UTILITIES)} listed) and its sitemap lines")
