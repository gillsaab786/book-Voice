"""BookVoice app icons: 4 designs x every accent colour (keep ACCENTS in sync with src/ui/kit.tsx).

Run: python3 tools/make_icons.py  ->  assets/icons/<Design><Accent>.png (iOS, full square)
                                      assets/icons/<Design><Accent>-fg.png (Android adaptive foreground)
and src/ui/iconList.ts + the expo-alternate-app-icons entries in app.json.
"""
import json, math, os
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'assets', 'icons')
os.makedirs(OUT, exist_ok=True)
S, K = 1024, 2
N = S * K
ACCENTS = [('Amber', '#FF9F0A'), ('Cyanogen', '#00D4F5'), ('Teal', '#2EE6A6'), ('Rose', '#FF375F'), ('Purple', '#BF5AF2'),
           ('Blue', '#0A84FF'), ('Gold', '#FFD60A'), ('Green', '#30D158'), ('Sunset', '#FF6A3D')]
DESIGNS = ['Wave', 'Listen', 'Glass', 'Moon', 'Pages', 'Letter', 'Vinyl', 'Spark', 'Ribbon']
SERIF = '/usr/share/fonts/truetype/google-fonts/Lora-Variable.ttf'  # OFL; only used to draw the letter B

def rgb(h): return tuple(int(h[i:i+2], 16) for i in (1, 3, 5))
def mix(a, b, t): return tuple(int(round(a[i]*(1-t)+b[i]*t)) for i in range(3))

def bg(top=(22, 22, 26), bot=(2, 2, 4)):
    g = Image.new('RGB', (1, N))
    for y in range(N): g.putpixel((0, y), mix(top, bot, y/(N-1)))
    return g.resize((N, N)).convert('RGBA')

def book(d, cx, cy, w, h, fill, gap=0.02):
    # two pages of an open book, slightly lifted at the outer corners
    g = N*gap
    d.polygon([(cx-g, cy-h*0.42), (cx-w, cy-h*0.5), (cx-w, cy+h*0.5), (cx-g, cy+h*0.58)], fill=fill)
    d.polygon([(cx+g, cy-h*0.42), (cx+w, cy-h*0.5), (cx+w, cy+h*0.5), (cx+g, cy+h*0.58)], fill=fill)

def bars(d, cx, cy, heights, step, width, fill):
    n = len(heights)
    for i, hh in enumerate(heights):
        x = cx + (i-(n-1)/2)*step
        d.rounded_rectangle([x-width/2, cy-hh/2, x+width/2, cy+hh/2], radius=width/2, fill=fill)

def curved_book(d, c, top, w, h, a):
    # an open book seen from the front: two curved pages, page edges in the accent, a few text lines
    for side in (-1, 1):
        pts = []
        for i in range(41):
            t = i/40
            x = c + side*(N*0.01 + t*w)
            y = top - math.sin(t*math.pi*0.92)*h*0.30 + t*h*0.06
            pts.append((x, y))
        low = [(x, y + h) for x, y in reversed(pts)]
        d.polygon(pts + low, fill=(246, 244, 240, 255))
        for k in (1, 2):
            d.line([(x, y + h + k*N*0.011) for x, y in pts[1:]], fill=mix(a, (255, 255, 255), 0.25*k)+(255,), width=int(N*0.007))
        for k in range(4):
            yy = h*(0.22 + k*0.17)
            d.line([(x, y+yy) for x, y in pts[7:33]], fill=(196, 192, 186, 255), width=int(N*0.007))
    d.rectangle([c-N*0.009, top-h*0.02, c+N*0.009, top+h+N*0.02], fill=mix(a, (0, 0, 0), 0.2)+(255,))

def glow(layer, r=40):
    return layer.filter(ImageFilter.GaussianBlur(r*K/2))

def design(name, acc, transparent=False):
    a = rgb(acc)
    im = Image.new('RGBA', (N, N), (0, 0, 0, 0)) if transparent else bg()
    fx = Image.new('RGBA', (N, N), (0, 0, 0, 0))
    d = ImageDraw.Draw(fx)
    c = N/2
    if name == 'Wave':
        book(d, c, c+N*0.02, N*0.30, N*0.40, a+(255,))
        bars(d, c, c+N*0.03, [N*x for x in (0.09, 0.15, 0.21, 0.25, 0.17, 0.11)], N*0.075, N*0.034, (8, 8, 10, 255))
    elif name == 'Listen':
        # headphones around a closed book spine
        d.arc([c-N*0.30, c-N*0.30, c+N*0.30, c+N*0.30], 200, 340, fill=a+(255,), width=int(N*0.05))
        for sx in (-1, 1):
            d.rounded_rectangle([c+sx*N*0.30-N*0.065, c-N*0.03, c+sx*N*0.30+N*0.065, c+N*0.20], radius=N*0.05, fill=a+(255,))
        d.rounded_rectangle([c-N*0.15, c-N*0.13, c+N*0.15, c+N*0.25], radius=N*0.03, fill=(245, 245, 247, 255))
        d.rectangle([c-N*0.15, c-N*0.13, c-N*0.11, c+N*0.25], fill=mix(a, (0, 0, 0), 0.25)+(255,))
        bars(d, c+N*0.02, c+N*0.06, [N*x for x in (0.06, 0.12, 0.16, 0.10)], N*0.05, N*0.024, mix(a, (0, 0, 0), 0.15)+(255,))
    elif name == 'Glass':
        # frosted glass tile with a glowing wave ring (liquid glass look)
        ring = Image.new('RGBA', (N, N), (0, 0, 0, 0))
        rd = ImageDraw.Draw(ring)
        rd.ellipse([c-N*0.25, c-N*0.25, c+N*0.25, c+N*0.25], fill=a+(255,))
        im.alpha_composite(glow(ring, 90))
        tile = Image.new('RGBA', (N, N), (0, 0, 0, 0))
        td = ImageDraw.Draw(tile)
        td.rounded_rectangle([c-N*0.31, c-N*0.31, c+N*0.31, c+N*0.31], radius=N*0.12, fill=(255, 255, 255, 46), outline=(255, 255, 255, 110), width=int(N*0.006))
        im.alpha_composite(tile)
        bars(d, c, c, [N*x for x in (0.08, 0.16, 0.26, 0.32, 0.22, 0.13, 0.07)], N*0.065, N*0.03, (255, 255, 255, 245))
    elif name == 'Moon':
        # crescent moon + stars: stories at night
        m = Image.new('L', (N, N), 0)
        md = ImageDraw.Draw(m)
        md.ellipse([c-N*0.25, c-N*0.33, c+N*0.25, c+N*0.17], fill=255)
        md.ellipse([c-N*0.12, c-N*0.42, c+N*0.34, c+N*0.04], fill=0)
        moon = Image.new('RGBA', (N, N), a+(255,))
        moon.putalpha(m)
        im.alpha_composite(glow(moon, 60))
        im.alpha_composite(moon)
        for (x, y, r) in ((0.22, -0.24, 0.022), (0.30, -0.08, 0.014), (0.10, -0.34, 0.012)):
            d.ellipse([c+N*x-N*r, c+N*y-N*r, c+N*x+N*r, c+N*y+N*r], fill=(255, 255, 255, 235))
        book(d, c, c+N*0.29, N*0.20, N*0.13, (245, 245, 247, 255), gap=0.012)
    elif name == 'Pages':
        # a glowing open book with sound rising out of its pages
        halo = Image.new('RGBA', (N, N), (0, 0, 0, 0))
        ImageDraw.Draw(halo).ellipse([c-N*0.30, c-N*0.22, c+N*0.30, c+N*0.26], fill=a+(255,))
        im.alpha_composite(glow(halo, 120).point(lambda v: v*0.55))
        wave = Image.new('RGBA', (N, N), (0, 0, 0, 0))
        bars(ImageDraw.Draw(wave), c, c-N*0.13, [N*x for x in (0.07, 0.13, 0.20, 0.27, 0.20, 0.13, 0.07)], N*0.058, N*0.03, a+(255,))
        im.alpha_composite(glow(wave, 40))
        im.alpha_composite(wave)
        curved_book(d, c, c+N*0.07, N*0.36, N*0.20, a)
    elif name == 'Letter':
        # a bold serif B on a frosted glass tile (minimal)
        halo = Image.new('RGBA', (N, N), (0, 0, 0, 0))
        ImageDraw.Draw(halo).ellipse([c-N*0.26, c-N*0.26, c+N*0.26, c+N*0.26], fill=a+(255,))
        im.alpha_composite(glow(halo, 120).point(lambda v: v*0.8))
        tile = Image.new('RGBA', (N, N), (0, 0, 0, 0))
        ImageDraw.Draw(tile).rounded_rectangle([c-N*0.30, c-N*0.30, c+N*0.30, c+N*0.30], radius=N*0.11, fill=(255, 255, 255, 40), outline=(255, 255, 255, 120), width=int(N*0.006))
        im.alpha_composite(tile)
        f = ImageFont.truetype(SERIF, int(N*0.44))
        try:
            f.set_variation_by_name('Bold')
        except Exception:
            pass
        box = d.textbbox((0, 0), 'B', font=f)
        tw, th = box[2]-box[0], box[3]-box[1]
        d.text((c - tw/2 - box[0], c - th/2 - box[1] - N*0.01), 'B', font=f, fill=(255, 255, 255, 250))
        bars(d, c, c+N*0.225, [N*x for x in (0.02, 0.035, 0.05, 0.035, 0.02)], N*0.03, N*0.014, (255, 255, 255, 230))
    elif name == 'Vinyl':
        # a record with grooves; the label is your colour with a waveform
        rec = Image.new('RGBA', (N, N), (0, 0, 0, 0))
        rd = ImageDraw.Draw(rec)
        rd.ellipse([c-N*0.36, c-N*0.36, c+N*0.36, c+N*0.36], fill=(14, 14, 16, 255), outline=mix(a, (40, 40, 44), 0.6)+(255,), width=int(N*0.006))
        for k in range(14):
            r = N*(0.34 - k*0.014)
            rd.ellipse([c-r, c-r, c+r, c+r], outline=(36, 36, 40, 255), width=max(1, int(N*0.002)))
        im.alpha_composite(glow(Image.composite(Image.new('RGBA', (N, N), a+(255,)), Image.new('RGBA', (N, N), (0, 0, 0, 0)), rec.split()[3]), 60).point(lambda v: v*0.6))
        im.alpha_composite(rec)
        shine = Image.new('RGBA', (N, N), (0, 0, 0, 0))
        ImageDraw.Draw(shine).pieslice([c-N*0.35, c-N*0.35, c+N*0.35, c+N*0.35], 200, 240, fill=(255, 255, 255, 34))
        im.alpha_composite(shine.filter(ImageFilter.GaussianBlur(8*K)))
        d.ellipse([c-N*0.13, c-N*0.13, c+N*0.13, c+N*0.13], fill=a+(255,))
        bars(d, c, c, [N*x for x in (0.04, 0.08, 0.12, 0.08, 0.04)], N*0.032, N*0.016, (12, 12, 14, 255))
        d.ellipse([c+N*0.075, c-N*0.012, c+N*0.099, c+N*0.012], fill=(12, 12, 14, 255))
    elif name == 'Spark':
        # AI sparkle over an open book: the book that talks back
        def star(cx, cy, r, w):
            pts = []
            for k in range(8):
                ang = math.pi/4*k - math.pi/2
                rad = r if k % 2 == 0 else r*w
                pts.append((cx + math.cos(ang)*rad, cy + math.sin(ang)*rad))
            return pts
        sp = Image.new('RGBA', (N, N), (0, 0, 0, 0))
        sd = ImageDraw.Draw(sp)
        sd.polygon(star(c, c-N*0.10, N*0.22, 0.22), fill=a+(255,))
        sd.polygon(star(c+N*0.21, c-N*0.25, N*0.07, 0.25), fill=(255, 255, 255, 240))
        sd.polygon(star(c-N*0.20, c-N*0.22, N*0.045, 0.25), fill=mix(a, (255, 255, 255), 0.5)+(255,))
        im.alpha_composite(glow(sp, 70))
        im.alpha_composite(sp)
        curved_book(d, c, c+N*0.17, N*0.30, N*0.17, a)
    elif name == 'Ribbon':
        # a bookmark ribbon with a play button cut in: pick up where you left off
        rib = [(c-N*0.17, c-N*0.36), (c+N*0.17, c-N*0.36), (c+N*0.17, c+N*0.36), (c, c+N*0.22), (c-N*0.17, c+N*0.36)]
        rb = Image.new('RGBA', (N, N), (0, 0, 0, 0))
        ImageDraw.Draw(rb).polygon(rib, fill=a+(255,))
        im.alpha_composite(glow(rb, 60).point(lambda v: v*0.7))
        im.alpha_composite(rb)
        d.rectangle([c-N*0.17, c-N*0.36, c+N*0.17, c-N*0.33], fill=mix(a, (255, 255, 255), 0.35)+(255,))
        d.polygon([(c-N*0.06, c-N*0.13), (c-N*0.06, c+N*0.07), (c+N*0.10, c-N*0.03)], fill=(10, 10, 12, 255))
    if name in ('Wave', 'Listen'):
        im.alpha_composite(glow(fx, 50).point(lambda v: v*0.55))
    im.alpha_composite(fx)
    return im.resize((S, S), Image.LANCZOS)

names = []
for dname in DESIGNS:
    for aname, hexv in ACCENTS:
        n = f'{dname}{aname}'
        names.append((n, dname, aname, hexv))
        design(dname, hexv).convert('RGB').save(os.path.join(OUT, f'{n}.png'), optimize=True)
        fg = design(dname, hexv, transparent=True)
        canvas = Image.new('RGBA', (S, S), (0, 0, 0, 0))
        small = fg.resize((int(S*0.72), int(S*0.72)), Image.LANCZOS)
        canvas.alpha_composite(small, ((S-small.width)//2, (S-small.height)//2))
        canvas.save(os.path.join(OUT, f'{n}-fg.png'), optimize=True)

# main icon = WaveAmber
design('Wave', '#FF9F0A').convert('RGB').save(os.path.join(ROOT, 'assets', 'icon.png'))

# src/ui/iconList.ts
with open(os.path.join(ROOT, 'src', 'ui', 'iconList.ts'), 'w') as f:
    f.write('// Generated by tools/make_icons.py\n')
    f.write('export const ICONS: { name: string; design: string; accent: string; img: any }[] = [\n')
    for n, dname, aname, _ in names:
        f.write(f"  {{ name: '{n}', design: '{dname}', accent: '{aname}', img: require('../../assets/icons/{n}.png') }},\n")
    f.write('];\n')

# app.json plugin entry
p = os.path.join(ROOT, 'app.json')
j = json.load(open(p))
plugins = [x for x in j['expo']['plugins'] if not (isinstance(x, list) and x[0] == 'expo-alternate-app-icons') and x != 'expo-alternate-app-icons']
plugins.append(['expo-alternate-app-icons', [
    {'name': n, 'ios': f'./assets/icons/{n}.png', 'android': {'foregroundImage': f'./assets/icons/{n}-fg.png', 'backgroundColor': '#050507'}}
    for n, *_ in names]])
j['expo']['plugins'] = plugins
json.dump(j, open(p, 'w'), indent=2, ensure_ascii=False)
open(p, 'a').write('\n')
print(len(names), 'icons')
