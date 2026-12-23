// == codexrCollaborationRuntime.js | disconnectScreen (assembled per manifest.json; see COMPONENTS.md) ==
    const DISCONNECT_SCREEN_COPY = {
      'host-closed': {
        title: 'Session ended',
        message: 'The host closed the session.',
      },
      removed: {
        title: 'Removed from session',
        message: 'The room host removed you from this session.',
      },
    };

    function showDisconnectScreen(reason) {
      const doc = getDocument();
      if (!doc?.body || doc.getElementById('codexrDisconnectScreen')) {
        return;
      }
      // A headset user cannot see the page while immersed.
      try {
        getScene()?.exitVR?.();
      } catch (_error) {
        // Not in VR, or the scene is already gone.
      }

      const copy = DISCONNECT_SCREEN_COPY[reason] || DISCONNECT_SCREEN_COPY['host-closed'];
      const screen = doc.createElement('div');
      screen.id = 'codexrDisconnectScreen';
      Object.assign(screen.style, {
        position: 'fixed',
        inset: '0',
        zIndex: '2147483647',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '12px',
        padding: '24px',
        textAlign: 'center',
        background: 'radial-gradient(circle at 50% 30%, #16233c 0%, #0b1220 65%)',
        color: '#e2e8f0',
        fontFamily: "'Segoe UI', system-ui, -apple-system, sans-serif",
      });

      const badge = doc.createElement('div');
      badge.textContent = 'Code-XR';
      Object.assign(badge.style, {
        fontSize: '13px',
        fontWeight: '600',
        letterSpacing: '0.18em',
        textTransform: 'uppercase',
        color: '#38bdf8',
      });

      const title = doc.createElement('div');
      title.textContent = copy.title;
      Object.assign(title.style, {
        fontSize: '32px',
        fontWeight: '700',
      });

      const message = doc.createElement('div');
      message.textContent = copy.message;
      Object.assign(message.style, {
        fontSize: '17px',
        color: '#94a3b8',
      });

      const hint = doc.createElement('div');
      hint.textContent = 'The connection was closed. You can close this tab.';
      Object.assign(hint.style, {
        marginTop: '8px',
        fontSize: '14px',
        color: '#64748b',
      });

      screen.appendChild(badge);
      screen.appendChild(title);
      screen.appendChild(message);
      screen.appendChild(hint);
      doc.body.appendChild(screen);
    }

    // Errors a person must see, not only the console: a refused host-only
    // action and a session that cannot be reached any more (COLLAB-ROOM-10).
    function isNoticeError(code) {
      return code === 'forbidden' || code === 'forbidden-entity' || code === 'session-unreachable';
    }

    /**
     * `passing`: what somebody did on the table; it never covers a notice the person has to read.
     * `code`: what a guest has to be given (#1199); a button copies it.
     */
    function showNotice(message, shownMs, passing, code) {
      const doc = getDocument();
      if (!doc?.body || !message || (passing && shared.noticeTimer && !shared.noticePassing)) {
        return;
      }
      shared.noticePassing = passing === true;
      let notice = doc.getElementById('codexrCollaborationNotice');
      if (!notice) {
        notice = doc.createElement('div');
        notice.id = 'codexrCollaborationNotice';
        notice.setAttribute('role', 'status');
        Object.assign(notice.style, {
          position: 'fixed',
          left: '50%',
          bottom: '24px',
          transform: 'translateX(-50%)',
          zIndex: '2147483646',
          maxWidth: 'min(90vw, 520px)',
          padding: '10px 16px',
          borderRadius: '10px',
          background: 'rgba(11, 18, 32, 0.92)',
          color: '#e2e8f0',
          font: "14px 'Segoe UI', system-ui, -apple-system, sans-serif",
          textAlign: 'center',
          pointerEvents: 'none',
        });
        doc.body.appendChild(notice);
      }
      notice.textContent = String(message);
      // Only a button takes clicks: the rest lets them through to the scene.
      if (code) {
        notice.appendChild(createCopyButton(doc, String(code)));
      }
      notice.style.display = 'block';
      const vrNotice = showVrNotice(String(message));
      if (shared.noticeTimer) {
        win.clearTimeout(shared.noticeTimer);
      }
      shared.noticeTimer = win.setTimeout(function () {
        notice.style.display = 'none';
        vrNotice?.setAttribute('visible', 'false');
        shared.noticeTimer = null;
      }, shownMs || 6000);
    }

    function createCopyButton(doc, code) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = 'Copy code';
      Object.assign(button.style, {
        marginLeft: '12px',
        padding: '6px 12px',
        border: '0',
        borderRadius: '8px',
        background: '#2563eb',
        color: '#ffffff',
        font: 'inherit',
        fontWeight: '600',
        cursor: 'pointer',
        pointerEvents: 'auto',
      });
      button.addEventListener('click', function () {
        // The page of this computer is on localhost, where the clipboard is allowed.
        const copying = win.navigator?.clipboard?.writeText(code) || Promise.reject(new Error('no clipboard'));
        copying.then(function () { button.textContent = 'Copied'; }, function () { button.textContent = 'Not copied: type it'; });
      });
      return button;
    }

    // Text for the in-headset mirror: the scene font (CodeXRTextFont,
    // codexr/text-font) prints Latin-1 and Latin Extended-A; without it the
    // A-Frame default is ASCII only, so fold to that (same rule as the
    // forecast labels).
    function noticeSceneText(value) {
      const font = global.CodeXRTextFont;
      if (font && typeof font.displayText === 'function' && (!font.isInstalled || font.isInstalled())) {
        return font.displayText(value);
      }
      let text = String(value == null ? '' : value);
      if (text.normalize) {
        text = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      }
      return text.replace(/[\u00bf\u00a1]/g, '').replace(/[\u00ab\u00bb\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/[^\x09\x0a\x20-\x7e]/g, '?');
    }

    // A fixed DOM toast is not drawn inside a headset, so a guest in VR never
    // learnt why their action was refused (PNL-4). In a session the notice is
    // mirrored on a small panel hung from the camera, the way the voice
    // runtime mirrors its caption, above the caption so the two never overlap.
    function showVrNotice(message) {
      const doc = getDocument();
      const existing = doc?.getElementById?.('codexrCollaborationNoticeVr') || null;
      if (!isImmersiveView()) {
        existing?.setAttribute('visible', 'false');
        return existing;
      }
      let panel = existing;
      if (!panel) {
        const head = getHeadEntity();
        if (!head?.appendChild || !doc?.createElement) {
          return null;
        }
        panel = doc.createElement('a-entity');
        panel.id = 'codexrCollaborationNoticeVr';
        panel.setAttribute('position', '0 0.3 -1.15');
        const plane = doc.createElement('a-plane');
        plane.setAttribute('width', '0.86');
        plane.setAttribute('height', '0.2');
        plane.setAttribute('material', 'color: #0b1220; opacity: 0.86; shader: flat; transparent: true');
        const text = doc.createElement('a-text');
        text.setAttribute('align', 'center');
        text.setAttribute('width', '0.8');
        text.setAttribute('color', '#e2e8f0');
        text.setAttribute('wrap-count', '40');
        text.setAttribute('baseline', 'center');
        text.setAttribute('position', '0 0 0.002');
        panel.appendChild(plane);
        panel.appendChild(text);
        panel.noticeTextEl = text;
        head.appendChild(panel);
      }
      const textEl = panel.noticeTextEl || panel.querySelector?.('a-text');
      textEl?.setAttribute('value', noticeSceneText(message));
      panel.setAttribute('visible', 'true');
      return panel;
    }
