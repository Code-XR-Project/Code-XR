// #949 (M9): the local preview in the IDE: the picker's messages as the core
// forwards them, the scripts the IDE runs in the page, the tab's ids and
// title, the chip's attachment, and the main process's preview service (one
// pick per arming, the page's address from the core, never from the page).
// The shared core (local addresses, dev-server detection, the element's
// checks, the prompt, the picker) is tested in the extension
// (test/agent_prompts/pageElements.test.cjs); the agent's block is in
// agentSessions.test.ts; the Rust core's rules in src-tauri/src/preview.rs.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PREVIEW_IPC_CHANNELS, PREVIEW_IPC_EVENTS, isPreviewId, previewScript, toPreviewPageMessage, type PreviewEvent } from '../src/shared/preview.ts';
import { ALLOWED_IPC_CHANNELS } from '../src/shared/api.ts';
import { isPreviewTabId, previewTitle, PREVIEW_OVERLAYS } from '../src/renderer/preview/previewModel.ts';
import { attachmentLabel, promptAttachmentsFor, type ComposerSnapshots } from '../src/renderer/agentFirst/chatModel.ts';
import { defaultKeybindings } from '../src/shared/defaultKeybindings.ts';
import { en } from '../src/shared/i18n/messages.en.ts';
import { es } from '../src/shared/i18n/messages.es.ts';
import { attachCore } from '../src/sidecar/tauriHost.ts';
import { closePreview, handlePreviewMessage, openPreview, openPreviews, previewAction, setPreviewPicking } from '../src/main/preview/previewService.ts';

const element = { url: 'http://localhost:5173/', selector: '#app > button.primary', tag: 'button', text: 'Save', attributes: ['class=primary'], box: { x: 1, y: 2, width: 3, height: 4 }, viewport: { width: 800, height: 600 } };

describe('Local preview: shared rules (#949)', () => {
    it('takes the picker\'s and the core\'s messages, nothing else', () => {
        assert.deepEqual(toPreviewPageMessage({ type: 'pick', element: { a: 1 } }), { type: 'pick', element: { a: 1 } });
        assert.deepEqual(toPreviewPageMessage({ type: 'cancel', extra: 1 }), { type: 'cancel' });
        assert.deepEqual(toPreviewPageMessage({ type: 'loaded' }), { type: 'loaded' });
        assert.equal(toPreviewPageMessage({ type: 'pick' }), null);
        assert.equal(toPreviewPageMessage({ type: 'open-in-editor' }), null);
        assert.equal(toPreviewPageMessage('pick'), null);
    });

    it('runs only its own fixed scripts in the page', () => {
        assert.equal(previewScript('back'), 'history.back()');
        assert.equal(previewScript('reload'), 'location.reload()');
        assert.match(previewScript('arm'), /__codexrPagePicker\.arm\(\)$/);
        assert.match(previewScript('disarm'), /__codexrPagePicker\.disarm\(\)$/);
    });

    it('names preview tabs and titles them by host; its channels are allowed IPC', () => {
        assert.equal(isPreviewTabId('preview:abc12'), true);
        assert.equal(isPreviewTabId('chat:abc'), false);
        assert.equal(isPreviewTabId('preview:../x'), false);
        assert.equal(isPreviewId('preview:abc'), true);
        assert.equal(isPreviewId('a b'), false);
        assert.equal(previewTitle(null), 'Preview');
        assert.equal(previewTitle('http://localhost:5173/x'), 'Preview: localhost:5173');
        assert.match(PREVIEW_OVERLAYS, /quick-input-layer/);
        for (const channel of Object.values(PREVIEW_IPC_CHANNELS)) {
            assert.ok(ALLOWED_IPC_CHANNELS.has(channel), channel);
        }
        assert.deepEqual(defaultKeybindings('preview.pickElement', 'linux'), ['CmdOrCtrl+Alt+P']);
        assert.deepEqual(defaultKeybindings('preview.open', 'darwin'), ['CmdOrCtrl+K CmdOrCtrl+P']);
    });

    it('has every preview string in Spanish too, with the same placeholders', () => {
        for (const key of Object.keys(en).filter((name) => name.startsWith('preview.'))) {
            const english = en[key as keyof typeof en];
            const spanish = es[key as keyof typeof es];
            assert.ok(spanish && spanish !== '', key);
            assert.deepEqual(spanish.match(/\{\w+\}/g) ?? [], english.match(/\{\w+\}/g) ?? [], key);
        }
    });

    it('sends a picked element\'s chip as a page-element attachment, screenshot without its thumbnail', () => {
        const snapshots: ComposerSnapshots = { selection: () => null, activeFile: () => null, problems: () => '', terminal: () => '' };
        const out = promptAttachmentsFor('fix', [{ kind: 'page-element', element, screenshot: { mimeType: 'image/png', data: 'AAAA', thumbnail: 'data:image/png;base64,AA' } }], snapshots, [], []);
        assert.deepEqual(out, [{ kind: 'page-element', element, screenshot: { mimeType: 'image/png', data: 'AAAA' } }]);
        assert.equal(attachmentLabel(out[0]!), 'Element: button.primary');
    });
});

describe('Local preview: the main process\'s service (#949)', () => {
    const requests: Array<{ op: string; params: Record<string, unknown> }> = [];
    let capture: unknown = { mimeType: 'image/png', data: 'AAAA' };
    attachCore({
        request: async (op: string, params: Record<string, unknown>) => {
            requests.push({ op, params });
            if (op === 'host.preview.capture') {
                if (capture instanceof Error) { throw capture; }
                return capture;
            }
            return null;
        },
        notify: () => undefined,
    } as never);
    const last = (win: FakeWindow): PreviewEvent | undefined => win.sent[win.sent.length - 1];
    class FakeWindow extends EventEmitter {
        readonly label = 'main';
        readonly sent: PreviewEvent[] = [];
        readonly webContents = { send: (channel: string, event: PreviewEvent) => { assert.equal(channel, PREVIEW_IPC_EVENTS.previewEvent); this.sent.push(event); } };
        isDestroyed(): boolean { return false; }
    }

    it('opens only local pages, in a preview webview of the window', async () => {
        const win = new FakeWindow();
        await assert.rejects(openPreview(win as never, 'preview:a', 'https://example.org/', null), /pages on this computer only/);
        await assert.rejects(openPreview(win as never, '../bad', 'http://localhost:3000/', null), /Not a preview tab/);
        await openPreview(win as never, 'preview:a', 'http://localhost:3000/', { x: 0, y: 30, width: 400, height: 300 });
        const create = requests.find((request) => request.op === 'host.preview.create');
        assert.ok(create);
        assert.equal(create.params['window'], 'main');
        assert.match(String(create.params['webview']), /^preview-\d+$/);
        assert.deepEqual(create.params['bounds'], { x: 0, y: 30, width: 400, height: 300 });
        await assert.rejects(previewAction(win as never, 'preview:a', 'eval'), /Unknown preview action/);
        await previewAction(win as never, 'preview:a', 'back');
        assert.equal(requests.at(-1)?.params['script'], 'history.back()');
        await closePreview(win as never, 'preview:a');
    });

    it('takes one pick per arming, with the core\'s address and a screenshot when there is one', async () => {
        const win = new FakeWindow();
        await openPreview(win as never, 'preview:b', 'http://127.0.0.1:8000/', null);
        const label = openPreviews().find((preview) => preview.id === 'preview:b')!.label;
        await handlePreviewMessage({ webview: label, url: 'http://127.0.0.1:8000/', message: { type: 'pick', element } });
        assert.equal(win.sent.length, 0, 'a pick nobody asked for is dropped');

        await setPreviewPicking(win as never, 'preview:b', true);
        assert.match(String(requests.at(-1)?.params['script']), /arm\(\)$/);
        await handlePreviewMessage({ webview: label, url: 'http://127.0.0.1:8000/page', message: { type: 'pick', element } });
        const picked = last(win);
        assert.ok(picked?.type === 'picked');
        assert.equal(picked.element.url, 'http://127.0.0.1:8000/page', 'the address is the core\'s, not the page\'s');
        assert.deepEqual(picked.screenshot, { mimeType: 'image/png', data: 'AAAA' });
        const count = win.sent.length;
        await handlePreviewMessage({ webview: label, url: 'http://127.0.0.1:8000/', message: { type: 'pick', element } });
        assert.equal(win.sent.length, count, 'the second pick of one arming is dropped');

        capture = new Error('This system webview offers no snapshot to the IDE.');
        await setPreviewPicking(win as never, 'preview:b', true);
        await handlePreviewMessage({ webview: label, url: 'http://127.0.0.1:8000/', message: { type: 'pick', element } });
        const plain = last(win);
        assert.ok(plain?.type === 'picked' && plain.screenshot === undefined, 'no snapshot: the element goes alone');

        await setPreviewPicking(win as never, 'preview:b', true);
        await handlePreviewMessage({ webview: label, url: 'http://127.0.0.1:8000/', message: { type: 'cancel' } });
        assert.deepEqual(last(win), { id: 'preview:b', type: 'pick-cancelled' });
        await handlePreviewMessage({ webview: label, url: 'https://example.org/', message: { type: 'blocked' } });
        assert.deepEqual(last(win), { id: 'preview:b', type: 'blocked', url: 'https://example.org/' });
        await handlePreviewMessage({ webview: 'scene-1', url: 'http://127.0.0.1:8000/', message: { type: 'pick', element } });
        await closePreview(win as never, 'preview:b');
    });
});
