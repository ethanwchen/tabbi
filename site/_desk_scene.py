"""Draws the wallpaper behind the home page's notch demo: a pixel study desk
at night, in the pets' own pixel size, for Mochi to sit on.

    python3 site/_desk_scene.py      (needs Pillow; the site build does not)

Writes img/demo/desk.png, and img/demo/desk-lights.png, the same canvas with
only the string lights' and far windows' glow, which demo.css fades slowly up
and down over it. One image pixel is one sprite pixel; the page scales both
by whole numbers. The middle 256 px show on wide screens and about 115 px on
a phone, so everything that matters stays near the center (x = 160). Rows
above 0 are extra wall that only the tall phone scene shows.
"""

import math
import pathlib
import random

from PIL import Image

OUT = pathlib.Path(__file__).parent / 'img' / 'demo'
W, H = 320, 136
SKY_ROOM = 60  # rows of wall above y = 0
DESK = 101  # the desk's back edge; Mochi's paws stand at DESK + 8
FRONT = 119  # the desk's front edge


def rgb(color):
    return tuple(int(color[i:i + 2], 16) for i in (1, 3, 5))


def mix(a, b, t):
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


class Canvas:
    def __init__(self):
        self.image = Image.new('RGBA', (W, H + SKY_ROOM), (0, 0, 0, 0))
        self.px = self.image.load()

    def dot(self, x, y, color, alpha=255):
        if 0 <= x < W and -SKY_ROOM <= y < H:
            self.px[x, y + SKY_ROOM] = (rgb(color) if isinstance(color, str) else color) + (alpha,)

    def at(self, x, y):
        return self.px[x, y + SKY_ROOM][:3]

    def rect(self, x0, y0, x1, y1, color):
        """Both ends included."""
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                self.dot(x, y, color)

    def art(self, x, y, rows, colors):
        """Rows of characters, `.` clear, each looked up in `colors`."""
        for dy, row in enumerate(rows):
            for dx, key in enumerate(row):
                if key != '.':
                    self.dot(x + dx, y + dy, colors[key])


scene = Canvas()
lights = Canvas()
rng = random.Random(7)

# --- the wall, lit by the lamp in a few flat bands ---------------------------

WALL = [rgb(c) for c in ('#352723', '#3D2D28', '#47342D', '#533C32', '#614638', '#71523F')]
LAMP = (263, 82)


def band(x, y, reach, levels):
    """0 (dark) to levels - 1 (bright), falling off with distance from the lamp."""
    d = math.hypot(x - LAMP[0], (y - LAMP[1]) * 1.1)
    return max(0, min(levels - 1, int((1 - d / reach) * levels)))


for y in range(-SKY_ROOM, DESK):
    for x in range(W):
        scene.dot(x, y, WALL[band(x, y, 104, 6)])

# Quiet wallpaper: a little cross every 14 px, one shade up.
for row, y in enumerate(range(6 - 66, DESK, 11)):
    for x in range(4 + (row % 2) * 7, W, 14):
        shade = mix(WALL[band(x, y, 104, 6)], (255, 226, 190), 0.07)
        for dx, dy in ((0, 0), (1, 0), (-1, 0), (0, 1), (0, -1)):
            scene.dot(x + dx, y + dy, shade)

# --- the window ---------------------------------------------------------------

WX0, WY0, WX1, WY1 = 98, 15, 222, 93
SKY = ['#1B1B3A', '#23224A', '#2E2A5A', '#3E3368', '#543F74', '#70507C', '#8E627E']
for y in range(WY0, WY1 + 1):
    t = (y - WY0) / (WY1 - WY0)
    for x in range(WX0, WX1 + 1):
        scene.dot(x, y, SKY[min(len(SKY) - 1, int(t * len(SKY)))])

for _ in range(46):
    x, y = rng.randint(WX0 + 3, WX1 - 3), rng.randint(WY0 + 3, WY0 + 44)
    scene.dot(x, y, rng.choice(['#FFF3D6', '#C9C2EC', '#8D86C4', '#8D86C4']))
for x, y in ((116, 31), (150, 24), (171, 44), (131, 52)):
    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        scene.dot(x + dx, y + dy, '#8D86C4')
    scene.dot(x, y, '#FFFFFF')

# The moon, a soft ring around it, a few craters.
MX, MY, MR = 197, 36, 9
for y in range(MY - 15, MY + 16):
    for x in range(MX - 15, MX + 16):
        d = math.hypot(x - MX, y - MY)
        if d <= MR + 0.3:
            scene.dot(x, y, '#FFF0C4' if (x - MX) + (y - MY) < 7 else '#F0D59A')
        elif d <= 13.4:
            scene.dot(x, y, mix(scene.at(x, y), rgb('#F0D59A'), 0.16))
for x, y, w in ((193, 33, 2), (200, 38, 3), (195, 41, 1)):
    scene.rect(x, y, x + w, y + max(1, w - 1), '#EBCF92')

# Two thin clouds.
for x, y, w in ((108, 44, 22), (112, 46, 26), (172, 55, 24), (166, 57, 20)):
    scene.rect(x, y, x + w, y, '#6B5388')

# Rooftops, the far row paler than the near one, some windows still awake.
def roofs(base, color, heights, awake, seed):
    r = random.Random(seed)
    x = WX0
    for width, height, roof in heights:
        top = base - height
        scene.rect(x, top, min(WX1, x + width - 1), WY1, color)
        if roof == 'gable':
            for i in range(width // 2):
                scene.rect(x + i, top - 1 - i // 2, x + width - 1 - i, top - 1 - i // 2, color)
        elif roof == 'tank':
            scene.rect(x + 3, top - 4, x + 7, top - 1, color)
        elif roof == 'mast':
            scene.rect(x + width // 2, top - 6, x + width // 2, top - 1, color)
        for wy in range(top + 3, WY1 - 2, 5):
            for wx in range(x + 2, min(WX1 - 2, x + width - 3), 4):
                if r.random() < awake:
                    lit = r.choice(['#F4C978', '#FFE2A0', '#E8A868'])
                    scene.rect(wx, wy, wx + 1, wy + 1, lit)
                    if r.random() < 0.4:
                        lights.rect(wx, wy, wx + 1, wy + 1, '#FFF2C6')
        x += width


roofs(80, '#4A3A6B', [(14, 13, 'flat'), (11, 21, 'mast'), (16, 11, 'gable'), (13, 17, 'flat'), (18, 9, 'tank'),
                      (12, 19, 'flat'), (15, 12, 'gable'), (13, 22, 'mast'), (13, 14, 'flat')], 0.22, 3)
roofs(88, '#2C2547', [(18, 10, 'gable'), (13, 15, 'tank'), (20, 6, 'flat'), (16, 12, 'gable'), (15, 7, 'flat'),
                      (19, 13, 'tank'), (24, 9, 'gable')], 0.3, 11)

# The frame: a cross of wood, lit on the side that faces the lamp, and a sill.
WOOD, WOOD_HI, WOOD_LO = '#8A5F43', '#B07D55', '#5A3B2C'
for x0, y0, x1, y1 in ((WX0 - 4, WY0 - 4, WX1 + 4, WY0 - 1), (WX0 - 4, WY0 - 4, WX0 - 1, WY1 + 1), (WX1 + 1, WY0 - 4, WX1 + 4, WY1 + 1),
                       (159, WY0, 161, WY1), (WX0, 51, WX1, 53)):
    scene.rect(x0, y0, x1, y1, WOOD)
scene.rect(WX0 - 4, WY0 - 4, WX1 + 4, WY0 - 4, WOOD_HI)
scene.rect(WX1 + 4, WY0 - 4, WX1 + 4, WY1, WOOD_HI)
scene.rect(161, WY0, 161, 50, WOOD_HI)
scene.rect(161, 54, 161, WY1, WOOD_HI)
scene.rect(WX0, 51, 158, 51, WOOD_HI)
scene.rect(162, 51, WX1, 51, WOOD_HI)
scene.rect(WX0, WY0, WX1, WY0, WOOD_LO)
scene.rect(WX0, WY0, WX0, WY1, WOOD_LO)
scene.rect(WX0 - 7, WY1 + 1, WX1 + 7, WY1 + 2, WOOD_HI)
scene.rect(WX0 - 7, WY1 + 3, WX1 + 7, WY1 + 5, WOOD)
scene.rect(WX0 - 7, WY1 + 6, WX1 + 7, WY1 + 6, WOOD_LO)


# Curtains, gathered at the sides.
def curtain(x0, x1, tie, flip):
    folds = ['#C97B6E', '#B5675F', '#9C5450', '#B5675F']
    for y in range(8, 98):
        pinch = max(0, 5 - abs(y - tie) // 3)
        lo, hi = (x0, x1 - pinch) if not flip else (x0 + pinch, x1)
        for x in range(lo, hi + 1):
            scene.dot(x, y, folds[(x // 2) % 4])
    scene.rect(x0, tie, x1 - 5 if not flip else x1, tie + 2, '#F0C36A') if not flip else scene.rect(x0 + 5, tie, x1, tie + 2, '#F0C36A')


curtain(86, 101, 66, False)
curtain(219, 234, 66, True)
scene.rect(82, 6, 238, 8, WOOD_LO)
scene.rect(82, 6, 238, 6, WOOD)
for x in (80, 239):
    scene.rect(x, 5, x + 2, 9, '#F0C36A')

# --- string lights --------------------------------------------------------------

BULBS = ['#FFD873', '#FFA3A9', '#9AD8FF', '#FFD873', '#B7E8A0']


def garland(x0, x1, y, sag, count, first):
    for x in range(x0, x1 + 1):
        t = (x - x0) / (x1 - x0)
        scene.dot(x, round(y + sag * 4 * t * (1 - t)), '#1F1613')
    for i in range(count):
        t = (i + 0.5) / count
        x, cy = round(x0 + (x1 - x0) * t), round(y + sag * 4 * t * (1 - t))
        color = rgb(BULBS[(i + first) % len(BULBS)])
        scene.dot(x, cy + 1, '#1F1613')
        scene.rect(x, cy + 2, x + 1, cy + 4, color)
        scene.dot(x, cy + 2, mix(color, (255, 255, 255), 0.6))
        for dy in range(-3, 9):
            for dx in range(-4, 6):
                d = math.hypot(dx - 0.5, dy - 3)
                if d <= 4.6:
                    lights.dot(x + dx, cy + dy, color, 34 if d > 2.4 else 70)
        lights.rect(x, cy + 2, x + 1, cy + 4, mix(color, (255, 255, 255), 0.45))


garland(-10, 81, 12, 9, 7, 0)
garland(240, 330, 12, 9, 7, 2)
garland(70, 250, -44, 10, 13, 1)

# --- the shelf on the left ---------------------------------------------------------

scene.rect(30, 62, 80, 63, WOOD_HI)
scene.rect(30, 64, 80, 65, WOOD)
scene.rect(30, 66, 80, 66, WOOD_LO)
for x in (35, 73):
    scene.rect(x, 67, x + 1, 70, WOOD_LO)
x = 33
for width, height, color in ((4, 17, '#C65F63'), (3, 14, '#E8C07A'), (5, 19, '#5F7FA6'), (3, 16, '#7FA37A'), (4, 13, '#A98BC4'), (4, 18, '#D98A5B')):
    base = rgb(color)
    scene.rect(x, 62 - height, x + width - 1, 61, base)
    scene.rect(x + width - 1, 62 - height, x + width - 1, 61, mix(base, (30, 18, 20), 0.35))
    scene.rect(x, 62 - height + 2, x + width - 2, 62 - height + 3, mix(base, (255, 240, 210), 0.45))
    x += width
# A book leaning on the others, then a cactus in a pot.
for i in range(14):
    scene.rect(57 + i // 4, 48 + i, 59 + i // 4, 48 + i, '#E3D3B8')
    scene.dot(60 + i // 4, 48 + i, '#A8957A')
scene.art(65, 43, [
    '....p....',
    '...GGl...',
    '...Ggl...',
    '.l.Ggl...',
    '.G.Ggl.l.',
    '.GGGgl.G.',
    '...GglGG.',
    '...Ggl...',
    '...Ggl...',
    '...Ggl...',
    'tttttttto',
    'tttttttto',
    '.ttttttO.',
    '.ttttttO.',
    '.ttttttO.',
    '.ttttttO.',
    '..ttttO..',
    '..ttttO..',
    '..ttttO..',
], {'p': '#F2A0A6', 'G': '#6FA36B', 'g': '#5B8C5A', 'l': '#8CC084', 't': '#C9774F', 'o': '#A65D3D', 'O': '#A65D3D'})

# --- notes pinned on the right ---------------------------------------------------------

def note(x, y, w, h, paper, pin):
    scene.rect(x + 1, y + 1, x + w, y + h, '#3A2925')
    scene.rect(x, y, x + w - 1, y + h - 1, paper)
    scene.rect(x + w // 2, y - 1, x + w // 2 + 1, y, pin)


note(252, 27, 13, 14, '#F7E8C8', '#D9595C')
for y, w in ((31, 8), (33, 6), (35, 8), (37, 5)):
    scene.rect(254, y, 254 + w, y, '#B79F7F')
note(270, 24, 17, 18, '#FBF3E4', '#5F7FA6')
scene.rect(272, 26, 284, 36, '#5A6FA0')
scene.rect(272, 32, 284, 36, '#6FA36B')
scene.rect(280, 28, 282, 29, '#FFE2A0')
scene.art(275, 29, ['w...w', 'wwwww', 'wkwkw', 'wwwww', '.www.', '.www.'], {'w': '#F4EEE6', 'k': '#33405E'})
note(256, 46, 11, 10, '#F2B5B0', '#F0C36A')
scene.art(259, 48, ['.h.h.', 'hhhhh', 'hhhhh', '.hhh.', '..h..'], {'h': '#C9525A'})

# --- a cat clock over the window, for the tall phone scene ------------------------------

for y in range(-24, 0):
    for x in range(148, 173):
        d = math.hypot(x - 160, y + 11)
        if d <= 9.4:
            scene.dot(x, y, '#FBF3E4')
        elif d <= 11.4:
            scene.dot(x, y, WOOD_HI if x + y < 149 else WOOD)
for x, flip in ((150, 1), (170, -1)):
    for i in range(5):
        scene.rect(min(x, x + flip * i), -21 - i + 2, max(x, x + flip * i), -21 - i + 2, WOOD)
scene.rect(160, -17, 160, -11, '#4A3A36')
scene.rect(160, -11, 164, -11, '#C9525A')
for x, y in ((160, -19), (160, -3), (152, -11), (168, -11)):
    scene.dot(x, y, '#B79F7F')

# --- the desk ---------------------------------------------------------------------------

TOP = [rgb(c) for c in ('#7A5038', '#8A5C40', '#9C6A48', '#B07B52', '#C68F60', '#DDA872')]
for y in range(DESK, FRONT):
    for x in range(W):
        d = math.hypot((x - LAMP[0]) / 1.25, (y - 110) * 2.6)
        scene.dot(x, y, TOP[max(0, min(5, int((1 - d / 118) * 6)))])
scene.rect(0, DESK, W - 1, DESK, '#5E3D2C')
# Wood grain, short strokes a shade darker.
for _ in range(46):
    x, y, w = rng.randint(0, W), rng.randint(DESK + 2, FRONT - 2), rng.randint(5, 18)
    for i in range(w):
        if x + i < W:
            scene.dot(x + i, y, mix(scene.at(x + i, y), rgb('#5E3D2C'), 0.22))
scene.rect(0, FRONT, W - 1, FRONT + 1, '#D9A06C')
for x in range(W):
    scene.dot(x, FRONT, mix(rgb('#B07B52'), rgb('#F0C08A'), max(0, 1 - abs(x - LAMP[0]) / 130)))
    scene.dot(x, FRONT + 1, mix(rgb('#6E4833'), rgb('#A97450'), max(0, 1 - abs(x - LAMP[0]) / 130)))
scene.rect(0, FRONT + 2, W - 1, H - 1, '#54382A')
scene.rect(0, FRONT + 2, W - 1, FRONT + 3, '#432B21')
for x0, x1 in ((34, 104), (112, 208), (216, 286)):
    scene.rect(x0, FRONT + 6, x1, H - 1, '#5F4030')
    scene.rect(x0, FRONT + 6, x1, FRONT + 6, '#744F3A')
    scene.rect((x0 + x1) // 2 - 5, FRONT + 11, (x0 + x1) // 2 + 5, FRONT + 12, '#F0C36A')
    scene.rect((x0 + x1) // 2 - 5, FRONT + 13, (x0 + x1) // 2 + 5, FRONT + 13, '#432B21')


def shadow(x0, x1, y):
    for x in range(x0, x1 + 1):
        scene.dot(x, y, mix(scene.at(x, y), rgb('#3A2318'), 0.45))


# --- on the desk ---------------------------------------------------------------------------

# A pile of books at the left, with a trailing plant on top.
for i, (x0, x1, color) in enumerate(((42, 80, '#5F7FA6'), (45, 77, '#E8C07A'), (43, 74, '#C65F63'))):
    y1 = 110 - i * 5
    base = rgb(color)
    scene.rect(x0, y1 - 4, x1, y1, base)
    scene.rect(x0, y1, x1, y1, mix(base, (30, 18, 20), 0.4))
    scene.rect(x1 - 3, y1 - 3, x1, y1 - 1, '#F4E6CB')
    scene.rect(x0 + 4, y1 - 4, x0 + 5, y1, mix(base, (255, 240, 210), 0.5))
shadow(40, 83, 111)
scene.art(47, 78, [
    '......ll....l........',
    '..ll..Gl...lG...ll...',
    '.lGGl.GG..lGG..lGG...',
    '..GGG.gG..GGl.lGGg...',
    '...gGGgG.GGgGGGg..ll.',
    '.ll..gGGGGgGGg...lGG.',
    'lGGG..gGGGGGg..lGGg..',
    '.gGGGGGgGGgGGGGGg....',
    '...ggGGGGGGGGggg.....',
    '....wwwwwwwwwwws.....',
    '....wwwwwwwwwwws.....',
    '.....wwbwwbwwws......',
    '.....wwwwwwwwws......',
    '.....wwwwkkwwws......',
    '.....wwwwwwwwws......',
    '......wwwwwwws.......',
    '......wwwwwwws.......',
    '......sssssssS.......',
], {'l': '#9BCB8C', 'G': '#6FA36B', 'g': '#4F7F54', 'w': '#F1E6D4', 's': '#CDBCA3', 'S': '#B3A088', 'b': '#4A3A36', 'k': '#F2A0A6'})

# A mug beside the cat.
scene.art(119, 97, [
    '.cccccccc...',
    'cttttttttc..',
    'wccccccccwww',
    'wwwwwwwwws.w',
    'wwpwwpwwws.w',
    'wwpppppwws.w',
    'wwwpppwwwsww',
    'wwwwpwwwwss.',
    'wwwwwwwwws..',
    'wwwwwwwwws..',
    '.wwwwwwws...',
], {'c': '#FBF3E4', 't': '#7A4A33', 'w': '#F4EADB', 's': '#D2C0A6', 'p': '#F2A0A6'})
shadow(119, 131, 108)

# An open notebook and a pencil at the right.
for y in range(9):
    skew = (8 - y) // 2
    scene.rect(188 + skew, 103 + y, 203, 103 + y, '#FBF3E4')
    scene.rect(205, 103 + y, 221 - skew, 103 + y, '#F4E6CB')
    scene.dot(204, 103 + y, '#CDBCA3')
scene.rect(187, 112, 222, 113, '#C65F63')
for y, a, b in ((105, 194, 201), (107, 193, 200), (109, 192, 201), (105, 208, 215), (107, 208, 213)):
    scene.rect(a, y, b, y, '#B9A78C')
for i in range(14):
    scene.rect(210 + i, 111 - i // 2, 211 + i, 111 - i // 2, '#F0C36A')
scene.rect(208, 112, 209, 112, '#4A3A36')
scene.rect(223, 104, 225, 104, '#F2A0A6')

# The desk lamp: a gold shade on a bent arm, and the pool of light under it.
GOLD, GOLD_HI, GOLD_LO = '#EBC15A', '#FFE59A', '#B98A3C'
scene.rect(270, 108, 286, 110, GOLD_LO)
scene.rect(271, 107, 285, 108, GOLD)
scene.rect(272, 107, 280, 107, GOLD_HI)
shadow(268, 289, 111)
for i in range(22):
    scene.rect(278 + i // 5, 106 - i, 279 + i // 5, 106 - i, GOLD_LO if i % 7 else GOLD)
for i in range(16):
    scene.rect(281 - i, 84 - i // 2, 283 - i, 85 - i // 2, GOLD_LO)
scene.rect(280, 83, 284, 87, GOLD)
for i in range(11):
    scene.rect(261 - i, 74 + i, 267 + i // 2, 74 + i, GOLD)
    scene.dot(261 - i, 74 + i, GOLD_HI)
    scene.dot(262 - i, 74 + i, GOLD_HI)
    scene.dot(267 + i // 2, 74 + i, GOLD_LO)
scene.rect(250, 85, 273, 85, '#FFF6D8')
scene.rect(252, 86, 270, 86, '#FFE9AE')
for y in range(87, 108):
    spread = (y - 87) // 2
    for x in range(250 - spread, 272 + spread // 2 + 1):
        base = scene.at(x, y)
        if sum(base) < 560:
            scene.dot(x, y, mix(base, rgb('#FFE3A0'), 0.26 if y < 97 else 0.18))

# A tomato timer under the lamp, of course.
scene.art(247, 100, [
    '....GG......',
    '..GGgGGG....',
    '..rGrGrr....',
    '.hrrrrrrr...',
    'hhrrrrrrrd..',
    'hrwwwwwrrd..',
    'rrrrwrrrrd..',
    'rrrrrrrrdd..',
    '.rrrrrrdd...',
    '..dddddd....',
], {'G': '#6FA36B', 'g': '#4F7F54', 'r': '#D9595C', 'h': '#F08A80', 'd': '#A83F48', 'w': '#FBF3E4'})
shadow(247, 257, 110)

# --- save -------------------------------------------------------------------------------

flat = scene.image.convert('RGB').quantize(colors=200, dither=Image.Dither.NONE)
flat.save(OUT / 'desk.png', optimize=True)
lights.image.quantize(colors=64, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE).save(OUT / 'desk-lights.png', optimize=True)
for name in ('desk.png', 'desk-lights.png'):
    print(name, (OUT / name).stat().st_size, 'bytes')
