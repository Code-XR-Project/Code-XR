// == codexrCommonRuntime.js | sceneBasics (assembled per manifest.json; see COMPONENTS.md) ==
(function registerCodeXRCommonRuntime(root) {
  'use strict';

  function doc() {
    return root.document || null;
  }

  function createEntity(tag, attributes) {
    const document = doc();
    if (!document || !document.createElement) {
      return null;
    }
    const el = document.createElement(tag);
    Object.keys(attributes || {}).forEach(function (key) {
      el.setAttribute(key, attributes[key]);
    });
    return el;
  }

  function truncateText(value, maxLength) {
    const text = String(value == null ? '' : value);
    const limit = Math.max(1, Number(maxLength) || 80);
    return text.length > limit ? text.slice(0, Math.max(0, limit - 3)) + '...' : text;
  }

  /**
   * Text for the 3D labels (#664): the scene's text font (CodeXRTextFont,
   * codexr/text-font) prints Latin-1 and Latin Extended-A, so accented names
   * stay as written and only characters outside it are folded or replaced
   * instead of silently dropped. Without that runtime (an older scene, a bare
   * harness) the A-Frame default is ASCII only: fold accents and typographic
   * marks. Used by Agent Flow and the forecast.
   */
  function sceneText(value) {
    const font = root.CodeXRTextFont;
    if (font && typeof font.displayText === 'function' && (!font.isInstalled || font.isInstalled())) { return font.displayText(value); }
    let plain = String(value == null ? '' : value);
    if (plain.normalize) { plain = plain.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
    return plain.replace(/[\u00bf\u00a1]/g, '').replace(/[\u00ab\u00bb\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/[^\x09\x0a\x20-\x7e]/g, '?');
  }

  /**
   * Shows or hides an entity at once: the object3D flag (what the renderer
   * reads this frame) and the `visible` attribute (what A-Frame and the
   * harnesses read). Unlike setVisible, it does not wait for the attribute
   * update to reach the object.
   */
  function setNodeVisible(node, visible) {
    if (!node) { return; }
    if (node.object3D) { node.object3D.visible = !!visible; }
    node.setAttribute?.('visible', visible ? 'true' : 'false');
  }

  /**
   * Makes a plane something a person presses: any pointer (mouse, touch,
   * laser, hand) reaches it, and the press stays in it. `className` is the
   * marker class its runtime looks for (docs/collaboration/interaction-audit.md).
   */
  function pressable(el, onPress, className) {
    el.setAttribute('class', 'babiaxraycasterclass' + (className ? ' ' + className : ''));
    el.setAttribute('data-codexr-interactive', 'true');
    el.addEventListener('click', function (event) {
      event?.stopPropagation?.();
      onPress(event);
    });
    return el;
  }

  /** True when a key event's target is a text field (input, textarea, select, contenteditable): page shortcuts must leave it alone. */
  function isEditableTarget(target) {
    const tag = String(target?.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || !!target?.isContentEditable;
  }
