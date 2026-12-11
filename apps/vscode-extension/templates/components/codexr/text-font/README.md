# Code-XR scene text font (#664)

`codexrTextFontRuntime/` is the font every A-Frame text in a Code-XR scene
uses: Roboto Regular as a multi-channel signed distance field (MSDF) atlas
with 327 glyphs: ASCII, Latin-1 (U+00A1-U+00FF), Latin Extended-A
(U+0100-U+017F) and the marks the runtimes print (– — ‘ ’ “ ” … € • →). A-Frame's own
default ("roboto" from cdn.aframe.io) is ASCII only and needs the network.

- `fontAtlas.js` is GENERATED: the glyph metrics, the kerning pairs and the
  PNG atlas inlined as base64. Do not edit it by hand.
- `textFont.js` makes it A-Frame's default `text` font through in-memory blob
  URLs, and publishes `window.CodeXRTextFont` (`supports`, `displayText`).
- `OFL.txt` is the font's licence: Roboto, Copyright 2011 The Roboto Project
  Authors, SIL Open Font License 1.1, no Reserved Font Name. The atlas is a
  derivative of the font and stays under the OFL; the code around it is
  Code-XR's (GPL-3.0).

## How it was generated (once, at development time)

Nothing here is a project dependency; the tools run through `npx` in a scratch
folder.

1. The font: `Roboto_400Regular.ttf` from the npm package
   `@expo-google-fonts/roboto@0.4.3` (Google Fonts' Roboto, OFL; its
   `LICENSE_FONT` is `OFL.txt` here).
2. The charset file `charset.txt`: U+0020-U+007E, U+00A1-U+017F without the
   soft hyphen U+00AD, and U+2013 U+2014 U+2018 U+2019 U+201C U+201D U+2026
   U+20AC U+2022 U+2192.
3. The atlas, at the size, field and spacing of A-Frame's own Roboto-msdf:

   ```bash
   npx -y msdf-bmfont-xml@2.8.0 -f json -o codexr-latin -s 42 -r 4 -m 1024,1024 -t msdf -i charset.txt Roboto_400Regular.ttf
   ```

   (writes `Roboto_400Regular.json` and `codexr-latin.png`, 538x557).
4. From `apps/vscode-extension`:

   ```bash
   node scripts/fonts/build-text-font-atlas.mjs <path>/Roboto_400Regular.json <path>/codexr-latin.png
   ```

   It keeps the metrics as integer rows and the kerning pairs of 1 px or
   more, inverts the atlas' RGB (A-Frame's msdf shader defaults to
   `negate: true`, the polarity of its own atlas), drops the always-opaque
   alpha, re-encodes the PNG and writes `codexrTextFontRuntime/fontAtlas.js`.

The glyph metrics come out on the same baseline and scale as A-Frame's
Roboto-msdf, so swapping the font moves no label (checked side by side).

## Size

The PNG goes from 335,640 bytes (msdf-bmfont-xml) to 253,255 (RGB, filtered);
inlined as base64 with the metrics, `fontAtlas.js` is about 377 KB, and the
assembled `codexrTextFontRuntime.js` adds that to every generated scene (one
more local file; A-Frame itself is 1.28 MB from its CDN). In return the scene
no longer fetches `Roboto-msdf.json` + `.png` (about 112 KB) from
cdn.aframe.io: text now renders offline.
