import { AVATAR_GALLERY, isAvatarPreviewUri, type AvatarCard } from '../../../core/collaboration/avatarGallery';

/**
 * #548: the "Choose Avatar" panel's page: the core's avatar gallery (the
 * scene's avatar model in each colour, shared with the Code-XR IDE's Settings
 * section) as radio cards. vscode-free, so it is unit-tested;
 * `avatarPickerPanel.ts` shows it and saves what the page posts.
 *
 * CSP: nothing loads from anywhere. Images are the core's own data URIs,
 * the style and the one script carry the panel's nonce.
 */

/** What the page posts when a card is chosen. */
export interface AvatarPickMessage {
    readonly type: 'pick';
    readonly avatarId: string;
}

export function isAvatarPickMessage(value: unknown): value is AvatarPickMessage {
    return typeof value === 'object' && value !== null
        && (value as { type?: unknown }).type === 'pick'
        && typeof (value as { avatarId?: unknown }).avatarId === 'string'
        && AVATAR_GALLERY.some((card) => card.id === (value as { avatarId: string }).avatarId);
}

function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function cardHtml(card: AvatarCard, selectedId: string): string {
    const selected = card.id === selectedId;
    const name = card.color === null ? 'Automatic' : card.label;
    const preview = isAvatarPreviewUri(card.preview) ? `<img class="preview" src="${card.preview}" alt="" width="96" height="96" draggable="false">` : '';
    return `<button type="button" role="radio" class="card${card.color === null ? ' is-auto' : ''}${selected ? ' is-selected' : ''}"
 aria-checked="${selected}" tabindex="${selected ? 0 : -1}" data-avatar="${escapeHtml(card.id)}" aria-label="${escapeHtml(name)} avatar"${card.color === null ? ' title="A free colour"' : ''}>
<span class="stage">${preview}</span>
<span class="caption"><span class="dot" aria-hidden="true"></span><span class="name">${escapeHtml(name)}</span></span>
</button>`;
}

/** Each card's colour as a rule of the nonce'd style block: the CSP refuses style attributes. */
function colourRules(): string {
    return AVATAR_GALLERY
        // Colours from the core's fixed palette, checked anyway before they reach CSS.
        .filter((card) => card.color !== null && /^#[0-9a-f]{6}$/i.test(card.color) && /^[a-z0-9-]+$/.test(card.id))
        .map((card) => `.card[data-avatar="${card.id}"] { --avatar: ${card.color}; }`)
        .join('\n');
}

export function avatarPickerHtml(selectedId: string, nonce: string): string {
    const known = AVATAR_GALLERY.some((card) => card.id === selectedId) ? selectedId : AVATAR_GALLERY[0]?.id ?? '';
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Choose Avatar</title>
<style nonce="${nonce}">
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 16px 24px; max-width: 720px; }
h1 { font-size: 1.3em; font-weight: 600; margin: 0 0 4px; }
p { color: var(--vscode-descriptionForeground); margin: 0 0 16px; }
.gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); gap: 10px; }
.card { display: grid; gap: 6px; padding: 8px 8px 7px; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-radius: 8px; background: var(--vscode-editorWidget-background); color: inherit; font: inherit; cursor: pointer; }
.card:hover { background: var(--vscode-list-hoverBackground); }
.card:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
.card.is-selected { border-color: var(--vscode-focusBorder); box-shadow: inset 0 0 0 1px var(--vscode-focusBorder); background: var(--vscode-list-inactiveSelectionBackground); }
.stage { position: relative; display: block; aspect-ratio: 1; border-radius: 6px; overflow: hidden;
  background: radial-gradient(circle at 50% 78%, color-mix(in srgb, var(--avatar, var(--vscode-descriptionForeground)) 28%, transparent), transparent 70%), var(--vscode-editor-background); }
.card.is-auto .stage { background: repeating-conic-gradient(from 0deg at 50% 78%, color-mix(in srgb, var(--vscode-descriptionForeground) 7%, transparent) 0 30deg, transparent 30deg 60deg), var(--vscode-editor-background); }
.card.is-selected .stage::after { content: '\\2713'; position: absolute; top: 5px; right: 5px; width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 700;
  background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.preview { display: block; width: 100%; height: 100%; object-fit: contain; pointer-events: none; user-select: none; }
.caption { display: flex; align-items: center; justify-content: center; gap: 5px; min-width: 0; }
.dot { flex: none; width: 10px; height: 10px; border-radius: 50%; background: var(--avatar); }
.card.is-auto .dot { background: conic-gradient(#38bdf8, #22c55e, #f59e0b, #fb7185, #a78bfa, #38bdf8); }
.name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
${colourRules()}
</style>
</head>
<body>
<h1 id="title">Choose your avatar</h1>
<p>How the others see you in a collaborative XR room. Automatic picks a colour nobody else is using.</p>
<div class="gallery" role="radiogroup" aria-labelledby="title">
${AVATAR_GALLERY.map((card) => cardHtml(card, known)).join('\n')}
</div>
<script nonce="${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  const cards = Array.from(document.querySelectorAll('.card'));
  function select(card) {
    cards.forEach(function (other) {
      const on = other === card;
      other.classList.toggle('is-selected', on);
      other.setAttribute('aria-checked', String(on));
      other.tabIndex = on ? 0 : -1;
    });
  }
  cards.forEach(function (card, index) {
    card.addEventListener('click', function () {
      select(card);
      vscode.postMessage({ type: 'pick', avatarId: card.dataset.avatar });
    });
    card.addEventListener('keydown', function (event) {
      const count = cards.length;
      const next = { ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1, Home: 0, End: count - 1 }[event.key];
      if (next === undefined) { return; }
      event.preventDefault();
      cards[(next + count) % count].focus();
    });
  });
  window.addEventListener('message', function (event) {
    if (event.data && event.data.type === 'selected') {
      const card = cards.find(function (each) { return each.dataset.avatar === event.data.avatarId; });
      if (card) { select(card); }
    }
  });
})();
</script>
</body>
</html>`;
}
