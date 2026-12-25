// Exports the site's pixel art with the app's own composers, so every pet,
// crew crest and badge on the site is the app's, pixel for pixel:
//
//   node --experimental-transform-types site/_pixel_art.mjs
//
// It runs the Windows port's TypeScript (windows/src/core), which reads the
// Mac app's PetArt files and is pinned to the Mac's frames by
// shared/fixtures, so no Swift build is needed and nothing is installed.
// It writes into site/img/demo:
//
//   pet-<look>.png and pets.json   the animated looks: one atlas per look,
//                                  one row per animation, frames left to
//                                  right, 32 px each; pets.json says where
//                                  each row is and how long a frame lasts
//   parade.png                     still pets for the outfit shelf, 32 px each
//   crests.png                     the podium's three crew crests, 32 px each
//   badges.png                     Goals badges, 28 px each
//
// Everything is drawn at 1 px per sprite pixel; the page scales it up by
// whole numbers with `image-rendering: pixelated`.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = new URL('../', import.meta.url);
const OUT = new URL('img/demo/', import.meta.url);

// The Windows app is built by Vite, which resolves its path aliases, its
// imports without an extension and its JSON files. These hooks do the same.
const ALIASES = { '@mac/': 'Sources/TabbiKitCore/', '@shared/': 'shared/' };
registerHooks({
  resolve(specifier, context, next) {
    for (const [alias, folder] of Object.entries(ALIASES)) {
      if (specifier.startsWith(alias)) return next(new URL(folder + specifier.slice(alias.length), ROOT).href, context);
    }
    if (specifier.startsWith('.') && context.parentURL) {
      const file = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(file))) return next(file.href, context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.endsWith('.json')) return next(url, context);
    return { format: 'module', shortCircuit: true, source: `export default ${readFileSync(fileURLToPath(url), 'utf8')};` };
  },
});

const core = (path) => import(new URL(`windows/src/core/${path}.ts`, ROOT).href);
const { composeClip } = await core('pets/petClip');
const { sitting } = await core('pets/petComposer');
const { PetProfile } = await core('pets/petProfile');
const { renderPet } = await core('pets/petRenderer');
const { crewCrestBitmap } = await core('crews/crewCrestArt');
const { badgeBitmap } = await core('progression/badgeArt');

const FRAME = 32;
const ANIMATIONS = ['idle', 'blink', 'celebrate', 'typing'];
const MOCHI = 'britishShorthair';

// The demo's animated looks. "cozy" is the demo's own look, the Cozy Hoodie
// and the Beanie; Maya, Priya and Leo are Party's friends, dressed as the
// app's PartyDemo dresses them.
const LOOKS = {
  plain: {},
  cozy: { outfit: 'cozyHoodie', accessories: ['beanie'] },
  crown: { accessories: ['tinyCrown'] },
  wizard: { outfit: 'wizardRobe', accessories: ['wizardHat'] },
  scholar: { accessories: ['scarf', 'roundGlasses'] },
  dino: { outfit: 'dinosaurHoodie' },
  flame: { accessories: ['flameHeadband'], flickers: true },
  laurel: { accessories: ['goldenLaurel'] },
  cap: { accessories: ['backwardsCap'] },
  medal: { accessories: ['teamMedal'] },
  maya: { breed: 'goldenRetriever', accessories: ['roundGlasses'] },
  priya: { breed: 'siamese', outfit: 'scrubs' },
  leo: { breed: 'corgi', accessories: ['beanie'] },
};

// The outfit shelf on the home page, left to right: things from the shop,
// the Heirloom shelf and Goals, on a few of the breeds.
const PARADE = [
  { breed: MOCHI, accessories: ['strawberryCap'] },
  { breed: 'corgi', outfit: 'varsityJacket' },
  { breed: 'orangeTabby', outfit: 'koiYukata' },
  { breed: 'calico', outfit: 'sushiChef' },
  { breed: 'blackCat', accessories: ['mushroomCap'] },
  { breed: 'siamese', outfit: 'snowDayPuffer' },
  { breed: 'goldenRetriever', outfit: 'astronautSuit' },
];

// The top three of a made-up week, first place first.
const CRESTS = [
  [{ frame: 'shield', emblem: 'moon', color: 'indigo' }, 'gold'],
  [{ frame: 'seal', emblem: 'mushroom', color: 'mint' }, 'silver'],
  [{ frame: 'hexagon', emblem: 'mug', color: 'coral' }, 'bronze'],
];

// Goals badges: four for the demo's Closet, then the three the outfit card wears.
const BADGES = [
  ['focusHours', 'bronze'], ['cards', 'silver'], ['tasks', 'bronze'], ['party', 'bronze'],
  ['focusHours', 'gold'], ['gentleStreak', 'starlight'], ['cards', 'gold'],
];

/** A bitmap of `width` x `height` to draw others into. */
function sheet(width, height) {
  const data = new Uint8ClampedArray(width * height * 4);
  return {
    width, height, data,
    draw(bitmap, x, y) {
      for (let row = 0; row < bitmap.height; row += 1) {
        data.set(bitmap.data.subarray(row * bitmap.width * 4, (row + 1) * bitmap.width * 4), ((y + row) * width + x) * 4);
      }
    },
  };
}

/** `bitmap` as an 8-bit indexed PNG: a pet uses a few dozen exact colors,
    so this is lossless and about a fifth of the size of plain RGBA. */
function indexedPNG({ width, height, data }) {
  const colors = new Map();
  const rows = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4);
      // Every fully transparent pixel is the same color.
      const key = a === 0 ? '0,0,0,0' : `${r},${g},${b},${a}`;
      if (!colors.has(key)) colors.set(key, colors.size);
      rows[y * (width + 1) + 1 + x] = colors.get(key);
    }
  }
  if (colors.size > 256) throw new Error('over 256 colors');
  const palette = [...colors.keys()].map((key) => key.split(',').map(Number));
  const chunk = (type, body) => {
    const typed = Buffer.concat([Buffer.from(type), body]);
    const out = Buffer.alloc(typed.length + 8);
    out.writeUInt32BE(body.length, 0);
    typed.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(typed), typed.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 3, 0, 0, 0], 8); // 8-bit, indexed, deflate, no filter, no interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('PLTE', Buffer.from(palette.flatMap(([r, g, b]) => [r, g, b]))),
    chunk('tRNS', Buffer.from(palette.map(([, , , a]) => a))),
    chunk('IDAT', zlib.deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function save(name, bitmap) {
  const png = indexedPNG(bitmap);
  writeFileSync(new URL(name, OUT), png);
  console.log(`wrote ${name} (${png.length} bytes)`);
}

// The app names an effect for the flame headband that its renderer does not
// draw yet (PetItemEffect.flicker). The demo shows it by splitting each
// frame into short steps that trade the flame's gold and red pixels.
const FLICKER_STEP = 0.16;

/** The flame's pixels with gold and red traded. Only pixels the bare pet does not have change. */
function flickered(bitmap, bare, gold, red) {
  const data = new Uint8ClampedArray(bitmap.data);
  const same = (offset, color) => data[offset] === color.red && data[offset + 1] === color.green && data[offset + 2] === color.blue;
  for (let offset = 0; offset < data.length; offset += 4) {
    if ([0, 1, 2, 3].every((i) => data[offset + i] === bare.data[offset + i])) continue;
    const swap = same(offset, gold) ? red : same(offset, red) ? gold : null;
    if (swap) data.set([swap.red, swap.green, swap.blue], offset);
  }
  return { ...bitmap, data };
}

/** A look's clip as [bitmap, seconds] steps. */
function steps(animation, { breed = MOCHI, outfit = 'none', accessories = [], flickers = false }) {
  const { palette } = new PetProfile('Mochi', breed, { outfit, accessories });
  const frames = composeClip(animation, breed, { outfit, accessories }).frames
    .map((frame) => [renderPet(frame.canvas, palette), frame.duration]);
  if (!flickers) return frames;
  const bare = composeClip(animation, breed).frames.map((frame) => renderPet(frame.canvas, palette));
  const [gold, red] = [palette.color('gold'), palette.color('heart')];
  let lit = false;
  return frames.flatMap(([bitmap, duration], i) => {
    const count = Math.max(1, Math.round(duration / FLICKER_STEP));
    return Array.from({ length: count }, () => {
      const shown = lit ? flickered(bitmap, bare[i], gold, red) : bitmap;
      lit = !lit;
      return [shown, duration / count];
    });
  });
}

mkdirSync(OUT, { recursive: true });

const looks = {};
for (const [id, look] of Object.entries(LOOKS)) {
  const rows = ANIMATIONS.map((animation) => steps(animation, look));
  const atlas = sheet(FRAME * Math.max(...rows.map((row) => row.length)), FRAME * rows.length);
  const clips = {};
  rows.forEach((row, y) => {
    row.forEach(([bitmap], x) => atlas.draw(bitmap, x * FRAME, y * FRAME));
    clips[ANIMATIONS[y]] = {
      durations: row.map(([, seconds]) => Math.round(seconds * 1000)),
      loops: composeClip(ANIMATIONS[y], MOCHI).loops,
      row: y,
    };
  });
  save(`pet-${id}.png`, atlas);
  looks[id] = { clips, file: `pet-${id}.png` };
}
writeFileSync(new URL('pets.json', OUT), `${JSON.stringify({ frame: FRAME, looks, scale: 1 }, null, 2)}\n`);
console.log('wrote pets.json');

const parade = sheet(FRAME * PARADE.length, FRAME);
PARADE.forEach(({ breed, outfit = 'none', accessories = [] }, i) => {
  const { palette } = new PetProfile('Mochi', breed, { outfit, accessories });
  parade.draw(renderPet(sitting(breed, { outfit, accessories }), palette), i * FRAME, 0);
});
save('parade.png', parade);

const crests = CRESTS.map(([crest, laurel]) => crewCrestBitmap(crest, laurel, 0, 1));
const crestSheet = sheet(crests[0].width * crests.length, crests[0].height);
crests.forEach((crest, i) => crestSheet.draw(crest, i * crest.width, 0));
save('crests.png', crestSheet);

const badges = BADGES.map(([track, tier]) => badgeBitmap(track, tier, false, 1));
const badgeSheet = sheet(badges[0].width * badges.length, badges[0].height);
badges.forEach((badge, i) => badgeSheet.draw(badge, i * badge.width, 0));
save('badges.png', badgeSheet);
