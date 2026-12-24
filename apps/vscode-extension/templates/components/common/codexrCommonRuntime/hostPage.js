// == codexrCommonRuntime.js | hostPage (assembled per manifest.json; see COMPONENTS.md) ==
  // -- What only the computer that runs Code-XR may do (#16, #178) -------------
  // Its editor, its notes, its AI chat. The IDE embeds the scene and exposes
  // CodeXRHostBridge; anywhere else, a page of this machine (loopback) asks the
  // analysis server over the room. A guest through a tunnel or the LAN and an
  // offline export get nothing, and the server would refuse them anyway.

  /** The page is open on the computer that runs Code-XR, not on a guest's. */
  function isHostComputerPage() {
    const host = String(root.location?.hostname || '');
    return host === 'localhost' || host === '[::1]' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
  }

  /** How this page reaches the host for one of those: 'bridge', 'room' or null (its button is not drawn). */
  function hostRoute(bridgeMethod) {
    if (typeof root.CodeXRHostBridge?.[bridgeMethod] === 'function') { return 'bridge'; }
    const connection = root.CodeXRCollaborationRuntime?.getClient?.(root);
    return isHostComputerPage() && typeof connection?.sendMessage === 'function' && !connection.isOfflineExport?.() ? 'room' : null;
  }

  /** Asks the host: false when nobody could be asked (the room is down, or this page may not). */
  function askHost(bridgeMethod, messageType, payload) {
    const route = hostRoute(bridgeMethod);
    if (route === 'bridge') {
      root.CodeXRHostBridge[bridgeMethod](payload);
      return true;
    }
    return route === 'room' && root.CodeXRCollaborationRuntime.getClient(root).sendMessage(messageType, payload) !== false;
  }

  function canOpenInEditor() { return hostRoute('openInEditor') !== null; }

  /** { path, line? }, the path relative to the analysed root. */
  function openInEditor(target) { return askHost('openInEditor', 'open-in-editor', target); }
