/**
 * #949: the local preview's words in English, in their own module (as mcp.en.ts)
 * so the preview's keys do not edit the same lines as every other view.
 */
export const previewEn = {
    'preview.tabTitle': 'Preview',
    'preview.tabTitleOf': 'Preview: {host}',
    'preview.back': 'Back',
    'preview.forward': 'Forward',
    'preview.reload': 'Reload',
    'preview.address': 'Address of a page on this computer',
    'preview.addressPlaceholder': 'localhost:5173',
    'preview.go': 'Go',
    'preview.pick': 'Pick element',
    'preview.pickTitle': 'Click an element of the page to add it to the active chat (Esc to stop)',
    'preview.picking': 'Click an element of the page to add it to the chat. Esc stops.',
    'preview.openExternal': 'Open in the system browser',
    'preview.suggestions': 'Dev servers from your terminals',
    'preview.empty.title': 'Preview a page of your dev server',
    'preview.empty.text': 'Type a local address (localhost, 127.0.0.1 or [::1], any port) and press Enter. Pick element sends any element of the page to the active chat.',
    'preview.empty.detected': 'Found in your terminals:',
    'preview.refused.notLocal': 'Only pages on this computer open here (localhost, 127.0.0.1, [::1]). Use the system browser for {url}.',
    'preview.refused.invalid': 'That is not an address the preview can open.',
    'preview.blocked': 'The page tried to open {url}, which is not on this computer: it was blocked.',
    'preview.loading': 'Loading {url}',
    'preview.picked': '{label} added to the chat.',
    'preview.pickedNoChat': 'Open a chat to send {label}.',
    'preview.error': 'The preview failed: {message}',
    'preview.chip.screenshotAlt': 'Screenshot of the picked element',
    'preview.command.open': 'Open Local Preview',
    'preview.command.pick': 'Preview: Pick Element for the Chat',
} as const;
