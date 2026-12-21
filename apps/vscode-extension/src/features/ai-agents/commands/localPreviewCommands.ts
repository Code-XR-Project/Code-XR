import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { normalizePreviewAddress, pageElementLabel, pageElementsPrompt, toPageElementInput } from '../../../core/agent-prompts/pageElements';
import { PICKER_MESSAGE, startLocalPreviewProxy, targetUrlOf, type LocalPreviewProxy } from '../preview/localPreviewProxy';

/**
 * #949 (M9): "Code-XR: Open Local Preview with Element Picker". The Code-XR
 * IDE has a preview tab whose picked elements go to its agent chat; the
 * extension has no agent chat yet (#216), so here the same element becomes
 * the same prompt text (core/agent-prompts/pageElements.ts) on the
 * clipboard, ready to paste into any agent.
 *
 * The page shows in a webview panel's <iframe> through a loopback proxy that
 * injects the shared picker (../preview/localPreviewProxy.ts): a webview
 * cannot script a cross-origin frame. The page sees no VS Code API; the
 * picker posts to the panel, which checks what it gets.
 */

export const OPEN_LOCAL_PREVIEW_COMMAND = 'codeXR.agents.openLocalPreview';

const LAST_ADDRESS_KEY = 'codeXR.localPreview.lastAddress';

function panelHtml(frameOrigin: string, frameUrl: string, address: string, nonce: string): string {
    const csp = [`default-src 'none'`, `frame-src ${frameOrigin}`, `style-src 'nonce-${nonce}'`, `script-src 'nonce-${nonce}'`].join('; ');
    const escape = (text: string): string => text.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch);
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style nonce="${nonce}">
  html, body { height: 100%; margin: 0; padding: 0; }
  body { display: flex; flex-direction: column; font: var(--vscode-font-size) var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); }
  .bar { display: flex; align-items: center; gap: 6px; padding: 4px 8px; border-bottom: 1px solid var(--vscode-panel-border); }
  .address { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--vscode-editor-font-family); color: var(--vscode-descriptionForeground); }
  button { height: 24px; padding: 0 10px; border: 1px solid var(--vscode-button-border, transparent); border-radius: 2px; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); font: inherit; cursor: pointer; }
  button[aria-pressed="true"] { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .notice { padding: 4px 8px; color: var(--vscode-descriptionForeground); border-bottom: 1px solid var(--vscode-panel-border); }
  .notice[hidden] { display: none; }
  iframe { flex: 1; width: 100%; border: 0; background: #fff; }
</style></head><body>
<div class="bar" role="toolbar" aria-label="Local preview">
  <button id="reload" type="button" title="Reload">Reload</button>
  <span class="address" title="${escape(address)}">${escape(address)}</span>
  <button id="pick" type="button" aria-pressed="false" title="Click an element of the page to copy it as a prompt (Esc to stop)">Pick element</button>
  <button id="external" type="button" title="Open in the system browser">Open in browser</button>
</div>
<div id="notice" class="notice" role="status" hidden></div>
<iframe id="page" src="${escape(frameUrl)}" title="${escape(address)}"></iframe>
<script nonce="${nonce}">
(() => {
  const vscode = acquireVsCodeApi();
  const frame = document.getElementById('page');
  const pick = document.getElementById('pick');
  const notice = document.getElementById('notice');
  let picking = false;
  const setPicking = (next) => {
    picking = next;
    pick.setAttribute('aria-pressed', String(next));
    notice.hidden = !next;
    notice.textContent = next ? 'Click an element of the page to copy it as a prompt. Esc stops.' : '';
    frame.contentWindow && frame.contentWindow.postMessage({ type: ${JSON.stringify(PICKER_MESSAGE)}, command: next ? 'arm' : 'disarm' }, '*');
  };
  pick.addEventListener('click', () => { setPicking(!picking); if (picking) { frame.focus(); } });
  document.getElementById('reload').addEventListener('click', () => { setPicking(false); frame.src = frame.src; });
  document.getElementById('external').addEventListener('click', () => vscode.postMessage({ type: 'open-external' }));
  window.addEventListener('keydown', (event) => { if (event.key === 'Escape' && picking) { setPicking(false); } });
  window.addEventListener('message', (event) => {
    if (event.source !== frame.contentWindow || !event.data || event.data.type !== ${JSON.stringify(PICKER_MESSAGE)}) { return; }
    const message = event.data.message;
    if (!message || (message.type !== 'pick' && message.type !== 'cancel')) { return; }
    const wasPicking = picking;
    setPicking(false);
    if (message.type === 'pick' && wasPicking) { vscode.postMessage({ type: 'picked', element: message.element }); }
  });
})();
</script></body></html>`;
}

async function askAddress(context: vscode.ExtensionContext): Promise<string | null> {
    const last = context.workspaceState.get<string>(LAST_ADDRESS_KEY) ?? 'http://localhost:5173/';
    const typed = await vscode.window.showInputBox({
        title: 'Open Local Preview with Element Picker',
        prompt: 'Address of your dev server on this computer (localhost, 127.0.0.1 or [::1], any port). A port alone is enough: 5173.',
        value: last,
        validateInput: (value) => {
            const address = normalizePreviewAddress(value);
            return address.ok ? null : address.problem === 'not-local' ? 'Only pages on this computer can be previewed (localhost, 127.0.0.1, [::1]).' : 'Type an address like localhost:5173.';
        },
    });
    if (typed === undefined) {
        return null;
    }
    const address = normalizePreviewAddress(typed);
    if (!address.ok) {
        return null;
    }
    await context.workspaceState.update(LAST_ADDRESS_KEY, address.url);
    return address.url;
}

async function copyPicked(raw: unknown, proxy: LocalPreviewProxy): Promise<void> {
    const record = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    // The page names its address through the proxy: the prompt names the dev server's.
    const url = typeof record['url'] === 'string' ? targetUrlOf(record['url'], proxy.target) : null;
    const element = url ? toPageElementInput({ ...record, url }) : null;
    if (!element) {
        void vscode.window.showWarningMessage('The picked element could not be read.');
        return;
    }
    await vscode.env.clipboard.writeText(pageElementsPrompt([element]));
    void vscode.window.showInformationMessage(`Copied ${pageElementLabel(element)} as a prompt. Paste it into your agent.`);
}

async function openLocalPreview(context: vscode.ExtensionContext): Promise<void> {
    const address = await askAddress(context);
    if (!address) {
        return;
    }
    const proxy = await startLocalPreviewProxy(address);
    const target = new URL(address);
    const frameUri = await vscode.env.asExternalUri(vscode.Uri.parse(`${proxy.origin}${target.pathname}${target.search}`));
    const frameUrl = frameUri.toString(true);
    const panel = vscode.window.createWebviewPanel('codeXR.localPreview', `Preview: ${target.host}`, vscode.ViewColumn.Beside, { enableScripts: true, retainContextWhenHidden: true });
    panel.webview.html = panelHtml(new URL(frameUrl).origin, frameUrl, address, crypto.randomBytes(16).toString('base64'));
    panel.webview.onDidReceiveMessage((message: { type?: unknown; element?: unknown }) => {
        if (message?.type === 'picked') {
            void copyPicked(message.element, proxy);
        } else if (message?.type === 'open-external') {
            void vscode.env.openExternal(vscode.Uri.parse(address));
        }
    }, undefined, context.subscriptions);
    panel.onDidDispose(() => void proxy.close(), undefined, context.subscriptions);
}

export function getLocalPreviewCommandRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
    return [
        {
            id: OPEN_LOCAL_PREVIEW_COMMAND,
            module: 'AI_AGENTS',
            description: 'Open a dev server on this computer in a panel and copy any element of the page as a prompt for an agent',
            handler: () => openLocalPreview(context),
            errorMessage: 'The local preview could not be opened',
        },
    ];
}
