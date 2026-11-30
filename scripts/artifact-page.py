"""Turn the Vite build (dist/) into a page for a multi-file artifact: the page body plus its assets.
Usage: python3 scripts/artifact-page.py OUT_DIR   (writes OUT_DIR/index.html and copies OUT_DIR/assets/*)"""
import pathlib, re, shutil, sys
out = pathlib.Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
html = pathlib.Path('dist/index.html').read_text()
css = re.findall(r'href="\./(assets/[^"]+\.css)"', html)
js = re.findall(r'src="\./(assets/[^"]+\.js)"', html)
body = re.search(r'<body>(.*)</body>', html, re.S).group(1)
body = re.sub(r'<script[^>]*src="[^"]*"[^>]*></script>', '', body)
page = ('<title>שלושה בלוקים בתל אביב</title>\n<meta name="claude:viewport-fit-sides" content="cover">\n'
        '<link rel="preconnect" href="https://fonts.googleapis.com">\n'
        '<link href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;500;700&family=IBM+Plex+Sans+Hebrew:wght@700&display=swap" rel="stylesheet">\n'
        + ''.join(f'<link rel="stylesheet" href="{c}">\n' for c in css)
        + '<style>html{direction:rtl}</style>\n<div dir="rtl" lang="he">' + body + '</div>\n'
        + ''.join(f'<script type="module" src="{j}"></script>\n' for j in js))
(out / 'index.html').write_text(page)
if (out / 'assets').exists(): shutil.rmtree(out / 'assets')
shutil.copytree('dist/assets', out / 'assets')
print('\n'.join(str(p.relative_to(out)) for p in sorted(out.rglob('*')) if p.is_file()))
