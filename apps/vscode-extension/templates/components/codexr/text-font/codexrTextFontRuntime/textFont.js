// == codexrTextFontRuntime.js | textFont (assembled per manifest.json; see COMPONENTS.md) ==
  // The one text font of every Code-XR scene (#664): an MSDF Roboto with
  // ASCII, Latin-1 and Latin Extended-A, so Spanish (accents, the n with a
  // tilde, the opening question and exclamation marks) and most European
  // names print as written. A-Frame's own default ("roboto", fetched from
  // cdn.aframe.io) has ASCII only. (This file stays ASCII on purpose.)
  //
  // The one shared setting: this runtime loads first and makes the font the
  // DEFAULT of A-Frame's `text` component (so `a-text` and every
  // `text="..."` without a `font` use it, with no change in the runtimes),
  // served from in-memory blob URLs: no network, and it works in exported
  // folders and over file:// too. An entity that names a font keeps it.
  //
  // window.CodeXRTextFont.displayText(value) is the fallback for characters
  // outside the set: covered characters stay, others lose their accents if
  // that helps, else become "?" (three-bmfont-text would drop them silently).

  var FONT_FILE = 'codexr-latin-msdf.json';
  var IMAGE_FILE = 'codexr-latin-msdf.png';
  var REPLACEMENT = '?';

  /** The glyph ids the atlas holds (pure). */
  function coveredCodes(atlas) {
    var covered = {};
    for (var i = 0; i < atlas.chars.length; i += 8) { covered[atlas.chars[i]] = true; }
    return covered;
  }

  /** The BMFont JSON three-bmfont-text reads (pure): the atlas' flat rows expanded. */
  function bmfontOf(atlas) {
    var chars = [];
    for (var i = 0; i < atlas.chars.length; i += 8) {
      var row = atlas.chars;
      chars.push({
        id: row[i], x: row[i + 1], y: row[i + 2], width: row[i + 3], height: row[i + 4],
        xoffset: row[i + 5], yoffset: row[i + 6], xadvance: row[i + 7], page: 0, chnl: 15
      });
    }
    var kernings = [];
    for (var k = 0; k < atlas.kernings.length; k += 3) {
      kernings.push({ first: atlas.kernings[k], second: atlas.kernings[k + 1], amount: atlas.kernings[k + 2] });
    }
    return {
      pages: [IMAGE_FILE],
      chars: chars,
      kernings: kernings,
      info: { face: atlas.face, size: atlas.size, bold: 0, italic: 0, unicode: 1, stretchH: 100, smooth: 1, aa: 1, padding: [0, 0, 0, 0], spacing: [0, 0] },
      common: { lineHeight: atlas.lineHeight, base: atlas.base, scaleW: atlas.scaleW, scaleH: atlas.scaleH, pages: 1, packed: 0 },
      distanceField: { fieldType: 'msdf', distanceRange: atlas.distanceRange }
    };
  }

  var COVERED = coveredCodes(FONT_ATLAS);

  function supports(character) {
    var code = String(character).codePointAt(0);
    return code === 10 || code === 9 || !!COVERED[code];
  }

  /** `value` with every character the font has, the rest folded or replaced (pure). */
  function displayText(value) {
    var text = String(value == null ? '' : value);
    var out = '';
    for (var i = 0; i < text.length; i += 1) {
      var character = text.charAt(i);
      var code = text.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
        character = text.slice(i, i + 2);
        i += 1;
      }
      if (supports(character)) { out += character; continue; }
      var folded = character.normalize ? character.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : '';
      out += folded && Array.prototype.every.call(folded, supports) ? folded : REPLACEMENT;
    }
    return out;
  }

  function base64Bytes(base64) {
    var binary = root.atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) { bytes[i] = binary.charCodeAt(i); }
    return bytes;
  }

  var installed = null;

  /**
   * Makes the font A-Frame's text default. Idempotent; false without A-Frame
   * or blob URLs (a bare vm in the unit tests), where nothing changes.
   */
  // three-bmfont-text's computeBoundingBox/computeBoundingSphere read
  // attributes.position.array unguarded, and a text with no value joins the scene
  // (initMesh, once its font loads) before it has any position attribute. Any
  // Box3.setFromObject over a subtree holding it then throws. With the font now
  // loading at once instead of from the CDN, the analysis table's bounds pass
  // meets such a text on its first measure. An empty geometry has an empty box.
  function guardEmptyBounds(geometry) {
    if (!geometry || geometry.__codexrEmptyBoundsGuard) { return; }
    var three = root.AFRAME && root.AFRAME.THREE;
    var ownBox = geometry.computeBoundingBox;
    var ownSphere = geometry.computeBoundingSphere;
    function hasPositions(g) { return !!(g.attributes && g.attributes.position && g.attributes.position.array); }
    if (typeof ownBox === 'function') {
      geometry.computeBoundingBox = function computeBoundingBox() {
        if (hasPositions(this)) { return ownBox.call(this); }
        if (!this.boundingBox && three && three.Box3) { this.boundingBox = new three.Box3(); }
        if (this.boundingBox && typeof this.boundingBox.makeEmpty === 'function') { this.boundingBox.makeEmpty(); }
      };
    }
    if (typeof ownSphere === 'function') {
      geometry.computeBoundingSphere = function computeBoundingSphere() {
        if (hasPositions(this)) { return ownSphere.call(this); }
        if (!this.boundingSphere && three && three.Sphere) { this.boundingSphere = new three.Sphere(); }
        if (this.boundingSphere) { this.boundingSphere.radius = 0; }
      };
    }
    geometry.__codexrEmptyBoundsGuard = true;
  }

  function install() {
    if (installed) { return true; }
    var aframe = root.AFRAME;
    var text = aframe && aframe.components && aframe.components.text;
    var urls = root.URL;
    if (!text || !text.schema || !text.schema.font || !text.Component || typeof root.Blob !== 'function' || !urls || typeof urls.createObjectURL !== 'function' || typeof root.atob !== 'function') {
      return false;
    }
    // The fragment is for A-Frame, not the loader: a font URL holding "-msdf." gets
    // the msdf shader (A-Frame's createOrUpdateMaterial); XHR ignores fragments.
    var fontUrl = urls.createObjectURL(new root.Blob([JSON.stringify(bmfontOf(FONT_ATLAS))], { type: 'application/json' })) + '#' + FONT_FILE;
    var imageUrl = urls.createObjectURL(new root.Blob([base64Bytes(FONT_ATLAS.png)], { type: 'image/png' }));
    var proto = text.Component.prototype;
    var ownImageSrc = proto.getFontImageSrc;
    // A blob URL has no folder for the atlas page to sit in: name the image outright.
    proto.getFontImageSrc = function getFontImageSrc() {
      if (!this.data.fontImage && this.data.font === fontUrl) { return imageUrl; }
      return ownImageSrc.call(this);
    };
    var ownInitMesh = proto.initMesh;
    if (typeof ownInitMesh === 'function') {
      proto.initMesh = function initMesh() {
        guardEmptyBounds(this.geometry);
        return ownInitMesh.apply(this, arguments);
      };
    }
    // Every text in this font goes through displayText as it is laid out, so a
    // character the atlas lacks (a CJK file name, a gitmoji in a commit subject)
    // prints as its folded form or "?" instead of vanishing: three-bmfont-text
    // drops it silently, and a fully CJK label rendered blank. Done here, once,
    // because the runtimes set `value` in hundreds of places and only forecast
    // called displayText itself. The entity keeps its own value; only the
    // geometry sees the substituted string. Other fonts are left alone.
    var ownUpdateGeometry = proto.updateGeometry;
    if (typeof ownUpdateGeometry === 'function') {
      proto.updateGeometry = function updateGeometry() {
        var data = this.data;
        var own = data && data.font === fontUrl ? data.value : null;
        var shown = typeof own === 'string' ? displayText(own) : own;
        if (shown === own) { return ownUpdateGeometry.apply(this, arguments); }
        data.value = shown;
        try { return ownUpdateGeometry.apply(this, arguments); } finally { data.value = own; }
      };
    }
    text.schema.font.default = fontUrl;
    installed = { fontUrl: fontUrl, imageUrl: imageUrl };
    return true;
  }

  install();

  root.CodeXRTextFont = {
    FONT_FILE: FONT_FILE,
    supports: supports,
    displayText: displayText,
    install: install,
    isInstalled: function () { return !!installed; },
    fontUrl: function () { return installed ? installed.fontUrl : null; },
    __testing: {
      atlas: FONT_ATLAS,
      guardEmptyBounds: guardEmptyBounds,
      bmfontOf: bmfontOf,
      coveredCodes: coveredCodes
    }
  };
})(typeof window !== 'undefined' ? window : this);
