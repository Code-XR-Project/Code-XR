// == codexrCommonRuntime.js | textBox (assembled per manifest.json; see COMPONENTS.md) ==
  // -- A box of the page to write in (#1228) -------------------------------------
  // For a mouse, a phone or a tablet: inside a headset the page is not seen.

  const TEXT_BOX_FIELD = 'font:14px system-ui,sans-serif;padding:7px 9px;border-radius:6px;border:1px solid #475569;background:#0b1220;color:#e2e8f0';
  const TEXT_BOX_BUTTON = 'font:13px system-ui,sans-serif;padding:6px 12px;border-radius:6px;cursor:pointer;';

  function closeTextBox(id) {
    const box = doc()?.getElementById?.(id);
    box?.parentNode?.removeChild(box);
  }

  function textBoxPart(tag, style, text) {
    const el = doc().createElement(tag);
    el.style.cssText = style;
    if (text) { el.textContent = text; }
    return el;
  }

  /**
   * Opens one at the bottom of the page, or null without a page. `options`: { id, title, detail, name, submit, cancel (its
   * words), value, placeholder, maxLength, lines (more than one: Ctrl or Cmd+Enter ends it, with a `hint`), onSubmit }.
   * `onSubmit(text)` returns false to keep it open. Escape closes it.
   */
  function openTextBox(options) {
    if (!doc()?.body) { return null; }
    closeTextBox(options.id);
    const box = textBoxPart('div', 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483646;width:min(420px,calc(100vw - 32px));'
      + 'box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:8px;border:1px solid #334155;'
      + 'background:rgba(15,23,42,0.96);color:#e2e8f0;font:13px system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,0.35)');
    box.id = options.id;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', options.name || options.title);
    const field = textBoxPart(options.lines ? 'textarea' : 'input', TEXT_BOX_FIELD + (options.lines ? ';resize:vertical;min-height:56px' : ''));
    if (options.lines) { field.rows = options.lines; }
    field.setAttribute('aria-label', options.label || options.title);
    field.setAttribute('maxlength', String(options.maxLength));
    field.placeholder = options.placeholder || '';
    field.value = options.value || '';
    const close = function () { closeTextBox(options.id); };
    const submit = function () { if (options.onSubmit(field.value) !== false) { close(); } };
    const row = textBoxPart('div', 'display:flex;gap:8px;justify-content:flex-end;align-items:center');
    const cancel = textBoxPart('button', TEXT_BOX_BUTTON + 'border:1px solid #475569;background:transparent;color:#e2e8f0', options.cancel);
    const send = textBoxPart('button', TEXT_BOX_BUTTON + 'border:0;font-weight:600;background:#3b5b7a;color:#fff', options.submit);
    cancel.type = send.type = 'button';
    cancel.addEventListener('click', close);
    send.addEventListener('click', submit);
    // Enter sends from the field only: on a button it is that button's, and while an input method composes (Japanese, Chinese) it is its own.
    const sends = function (event) {
      return event.key === 'Enter' && event.target === field && !event.isComposing && event.keyCode !== 229
        && (!options.lines || event.ctrlKey || event.metaKey);
    };
    box.addEventListener('keydown', function (event) {
      event.stopPropagation();
      if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); close(); }
      if (sends(event)) { event.preventDefault(); submit(); }
    });
    row.append(textBoxPart('span', 'color:#94a3b8;font-size:12px;margin-right:auto', options.hint), cancel, send);
    box.append(textBoxPart('div', 'font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', options.title),
      textBoxPart('div', 'color:#94a3b8;font-size:12px', options.detail), field, row);
    doc().body.appendChild(box);
    field.focus?.();
    return box;
  }
