(function (factory) {
  const root = typeof globalThis !== 'undefined'
    ? globalThis
    : typeof self !== 'undefined'
      ? self
      : typeof window !== 'undefined'
        ? window
        : this;

  const runtime = factory(root);

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = runtime;
  }

  root.CodeXRDomSceneCollaborationRuntime = runtime;

  if (root.document) {
    if (root.document.readyState === 'loading') {
      root.document.addEventListener('DOMContentLoaded', function () {
        runtime.autoInit();
      }, { once: true });
    } else {
      runtime.autoInit();
    }
  }
})(function (root) {
  'use strict';

  const ENTITY_KIND = 'dom-scene-control';
  const ENTITY_ID = 'htmlDOM';

  const state = {
    initialized: false,
    suppressPublish: false,
    // What the person or the room last chose: the component itself is off the
    // element while its model is drawn again.
    distanceLevels: null,
  };

  const refs = {
    htmlDom: null,
  };

  // The boxes whose HTML a person clicked open, for everyone in the room (#1177).
  let sharedBoxes = null;

  function getDocument() {
    return root.document || null;
  }

  function getHtmlDom() {
    refs.htmlDom = refs.htmlDom || getDocument()?.querySelector('#htmlDOM') || null;
    return refs.htmlDom;
  }

  function getCollaborationClient() {
    const collaborationRuntime = root.CodeXRCollaborationRuntime;
    if (!collaborationRuntime || typeof collaborationRuntime.getClient !== 'function') {
      return null;
    }
    return collaborationRuntime.getClient(root);
  }

  function getHelpers() {
    return root.CodeXRDomCollaborationHelpers || null;
  }

  // A-Frame reads an angle back from radians (990.0000000000001): unrounded, a
  // collapse would travel with a turn nobody made, over somebody else's.
  function round(number) {
    return Math.round((Number(number) || 0) * 1e6) / 1e6;
  }

  function cloneVector(vector) {
    return { x: round(vector?.x), y: round(vector?.y), z: round(vector?.z) };
  }

  function getBabiaHtmlState() {
    const helpers = getHelpers();
    if (helpers && typeof helpers.getCurrentBabiaHtmlState === 'function') {
      return helpers.getCurrentBabiaHtmlState() || {};
    }

    const entity = getHtmlDom();
    const config = entity ? entity.getAttribute('babia-html') : null;
    return {
      entity,
      distanceLevels: config && typeof config.distanceLevels === 'number' ? config.distanceLevels : 0.7,
      html: config && typeof config.html === 'string' ? config.html : '',
    };
  }

  function applyBabiaHtml(distanceLevels, htmlContent) {
    const helpers = getHelpers();
    if (helpers && typeof helpers.applyBabiaHtml === 'function') {
      helpers.applyBabiaHtml(distanceLevels, htmlContent);
      return;
    }

    const current = getBabiaHtmlState();
    if (!current.entity) {
      return;
    }

    current.entity.removeAttribute('babia-html');
    // The page helper waits for the scene's frame (also inside a headset,
    // where window.requestAnimationFrame stops); without it, a timer.
    const afterFrame = typeof helpers?.afterSceneFrame === 'function'
      ? helpers.afterSceneFrame
      : function (callback) { root.setTimeout(callback, 16); };
    afterFrame(function () {
      current.entity.setAttribute('babia-html', {
        renderHTML: true,
        renderHTMLOnlyLeafs: true,
        html: htmlContent || current.html || '',
        distanceLevels: distanceLevels,
      });
    });
  }

  /** The boxes of the model, one per HTML element, in the order of the document. */
  function getBoxes() {
    return Array.from(getHtmlDom()?.children || []).filter(isBox);
  }

  function isBox(el) {
    return String(el.tagName).toLowerCase() === 'a-box';
  }

  function isOpen(box) {
    return box.classList.contains('clicked');
  }

  function openBoxes() {
    const items = {};
    getBoxes().forEach(function (box, index) {
      if (isOpen(box)) {
        items['box-' + index] = 1;
      }
    });
    return items;
  }

  /** Which document is on the table: how many tags it has. Its text may differ, a guest's page hides folders. */
  function boxesContext() {
    return 'dom@' + String(getBabiaHtmlState().html || '').split('<').length;
  }

  function applyOpenBoxes(entry) {
    const boxes = getBoxes();
    if (!boxes.length) {
      return false;
    }
    boxes.forEach(function (box, index) {
      if (isOpen(box) !== !!entry.items?.['box-' + index]) {
        box.emit('click', {}, false);
      }
    });
    return true;
  }

  // In the capture phase: BabiaXR's own handler stops the click and runs after this.
  function handleBoxClick(event) {
    const index = getBoxes().indexOf(event?.target);
    if (index >= 0) {
      sharedBoxes?.shareItem('box-' + index, isOpen(event.target) ? null : 1);
    }
  }

  function shareBoxes() {
    sharedBoxes = getCollaborationClient()?.createSharedInteraction?.({
      facet: 'dom:open-boxes',
      context: boxesContext,
      items: openBoxes,
      apply: applyOpenBoxes,
      describe() { return 'changed the open HTML cards'; },
    }) || null;
    if (sharedBoxes) {
      getDocument().addEventListener('click', handleBoxClick, true);
      // Collapse, expand and a saved file draw the model again, with every box closed.
      if (root.MutationObserver) {
        new root.MutationObserver(function (changes) {
          if (changes.some(function (change) { return Array.from(change.addedNodes).some(isBox); })) {
            sharedBoxes.reapply();
          }
        }).observe(getHtmlDom(), { childList: true });
      }
    }
  }

  function buildSharedState() {
    const entity = getHtmlDom();
    if (!entity) {
      return null;
    }
    const babiaState = getBabiaHtmlState();
    return {
      entityKind: ENTITY_KIND,
      entityId: ENTITY_ID,
      rotation: cloneVector(entity.getAttribute('rotation')),
      position: cloneVector(entity.getAttribute('position')),
      scale: cloneVector(entity.getAttribute('scale')),
      distanceLevels: state.distanceLevels ?? (Number(babiaState.distanceLevels) || 0.7),
    };
  }

  function publishSharedState(eventType) {
    if (state.suppressPublish) {
      return false;
    }
    const client = getCollaborationClient();
    const snapshot = buildSharedState();
    if (!client || !snapshot) {
      return false;
    }
    return client.sendEntityState(snapshot, eventType || 'entity-updated');
  }

  function publishInitialSharedState() {
    return publishSharedState('entity-added');
  }

  function applySharedState(snapshot) {
    const entity = getHtmlDom();
    if (!entity || !snapshot || typeof snapshot !== 'object') {
      return false;
    }

    state.suppressPublish = true;
    try {
      if (snapshot.rotation) {
        entity.setAttribute('rotation', cloneVector(snapshot.rotation));
      }
      if (snapshot.position) {
        entity.setAttribute('position', cloneVector(snapshot.position));
      }
      if (snapshot.scale) {
        entity.setAttribute('scale', cloneVector(snapshot.scale));
      }
      if (typeof snapshot.distanceLevels === 'number' && snapshot.distanceLevels !== buildSharedState().distanceLevels) {
        state.distanceLevels = snapshot.distanceLevels;
        applyBabiaHtml(snapshot.distanceLevels);
      }
      return true;
    } finally {
      state.suppressPublish = false;
    }
  }

  function rotate(axis) {
    const entity = getHtmlDom();
    if (!entity) {
      return;
    }
    const rotation = cloneVector(entity.getAttribute('rotation'));
    rotation[axis] += 90;
    entity.setAttribute('rotation', rotation);
    publishSharedState();
  }

  function setDistanceLevels(distanceLevels) {
    state.distanceLevels = distanceLevels;
    applyBabiaHtml(distanceLevels);
    publishSharedState();
  }

  function bindButton(buttonId, handler) {
    const button = getDocument()?.querySelector(`#${buttonId}`);
    if (!button) {
      return;
    }
    button.addEventListener('click', handler);
  }

  function init() {
    if (state.initialized) {
      return runtime;
    }

    if (!getHtmlDom()) {
      return runtime;
    }

    bindButton('rotateX', function () { rotate('x'); });
    bindButton('rotateY', function () { rotate('y'); });
    bindButton('rotateZ', function () { rotate('z'); });
    bindButton('collapse', function () { setDistanceLevels(0.01); });
    bindButton('expand', function () { setDistanceLevels(0.7); });

    getCollaborationClient()?.registerEntityRuntime?.({
      entityKind: ENTITY_KIND,
      entityId: ENTITY_ID,
      applySharedState,
      publishInitialSharedState,
    });

    shareBoxes();
    state.initialized = true;
    return runtime;
  }

  function autoInit() {
    init();
  }

  const runtime = {
    init,
    autoInit,
    applySharedState,
    publishInitialSharedState,
    getSharedState: buildSharedState,
  };

  return runtime;
});
