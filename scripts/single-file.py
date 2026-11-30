"""Inline the Vite build (dist/) into one HTML body fragment for publishing as a single page.
Usage: python3 scripts/single-file.py OUT.html"""
import re, sys, glob
html = open('dist/index.html').read()
css = open(glob.glob('dist/assets/*.css')[0]).read()
js = open(glob.glob('dist/assets/*.js')[0]).read()
assert '</script' not in js.lower()
body = re.search(r'<body>(.*)</body>', html, re.S).group(1)
body = re.sub(r'<script[^>]*src="[^"]*"[^>]*></script>', '', body)
head = '''<title>סימולטור בלוק חיסין</title>
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Heebo:wght@400;500;700&family=IBM+Plex+Sans+Hebrew:wght@700&display=swap" rel="stylesheet">
'''
open(sys.argv[1], 'w').write(head + '<style>\nhtml{direction:rtl}\n' + css + '\n</style>\n<div dir="rtl" lang="he">' + body + '</div>\n<script type="module">\n' + js + '\n</script>\n')
