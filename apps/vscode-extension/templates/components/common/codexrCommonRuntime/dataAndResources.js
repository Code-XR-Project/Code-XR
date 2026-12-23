// == codexrCommonRuntime.js | dataAndResources (assembled per manifest.json; see COMPONENTS.md) ==
  /**
   * The url of a babia-queryjson value in either form: the parsed object, or
   * the raw declaration string ("url: ./data.json; ...") getAttribute returns
   * before A-Frame initialised the component. Any "url:" prefix that leaked
   * into the url itself is stripped, which also heals a value already corrupted
   * to "url: url: ./data.json".
   */
  function readQueryJsonUrl(value) {
    let raw = '';
    if (typeof value === 'string') {
      const match = /(?:^|;)\s*url\s*:\s*([^;]*)/.exec(value);
      raw = match ? match[1] : '';
    } else if (value && typeof value.url === 'string') {
      raw = value.url;
    }
    raw = raw.trim();
    while (/^url\s*:/i.test(raw)) {
      raw = raw.replace(/^url\s*:\s*/i, '');
    }
    return raw.trim();
  }

  /** Records a three.js resource (geometry, material, texture) on its owner's `disposables`; returns it. */
  function trackResource(owner, resource) {
    if (resource) { owner.disposables.push(resource); }
    return resource;
  }

  /** Disposes every resource tracked on `owner.disposables` and empties the list. */
  function disposeTracked(owner) {
    (owner?.disposables || []).forEach(function (resource) {
      try { resource.dispose?.(); } catch { /* already gone */ }
    });
    if (owner) { owner.disposables = []; }
  }
