import { createMicrophoneAudio, type AudioPage } from '@codexr/core/voice/dictationCapture';
import { createDictationSession, type DictationAudio, type DictationSession, type DictationSnapshot } from '@codexr/core/voice/dictationSession';
import { dictationLanguage, insertDictatedText } from '@codexr/core/voice/dictationText';
import type { DictationApi } from '../../shared/dictation.ts';
import { getLocale, t, type MessageKey } from '../../shared/i18n/i18n.ts';
import { el, icon } from '../dom.ts';
import { currentChatPreferences } from '../preferences/applyPreferences.ts';
import './composerDictation.css';

/**
 * #951: dictation in a chat's composer. The microphone button (and the
 * `chat.dictate` key, Ctrl/Cmd+Shift+Space) starts and stops it; Esc
 * discards. The words heard so far show under the message box while you
 * speak, and the final text goes in at the caret (or over the selection) when
 * it stops. Speech is transcribed on this computer by the local Whisper model
 * of the voice commands, through the shared session
 * (`@codexr/core/voice/dictationSession`) and the main process's speech host;
 * when the model is missing the panel shows the same consent the scene asks
 * (size and source) before anything is downloaded.
 *
 * The page asks for the microphone only when dictation starts, right after
 * `dictation.arm()` (the main process grants it to this window for a few
 * seconds after that call only).
 */

export interface ComposerDictationDeps {
    readonly api: DictationApi;
    readonly input: HTMLTextAreaElement;
    /** The key of `chat.dictate` as the person reads it ("Ctrl+Shift+Space"); '' without one. */
    keyLabel(): string;
    /** The composer's value changed (resize it, refresh Send). */
    onInput(): void;
    /** Speaks a transition (started, inserted, discarded, an error) to screen readers. */
    announce(text: string): void;
    /** Tests and the acceptance run: the audio source (default: this page's microphone). */
    readonly audio?: DictationAudio;
}

export interface ComposerDictation {
    readonly button: HTMLButtonElement;
    readonly panel: HTMLElement;
    /** Listens for Esc (while dictating) on the composer, before its own keys. */
    attach(composer: HTMLElement): void;
    toggle(): void;
    dispose(): void;
}

const MIC = 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6';
const NOTICE_MS = 6000;

function problemText(snapshot: DictationSnapshot): string {
    const key = `dictation.error.${snapshot.problem ?? 'failed'}` as MessageKey;
    return t(key, { detail: snapshot.detail || '—' });
}

export function createComposerDictation(deps: ComposerDictationDeps): ComposerDictation {
    const microphone = deps.audio ?? createMicrophoneAudio(window as unknown as AudioPage);
    const audio: DictationAudio = {
        // The main process lets this window ask for the microphone only right after this press.
        start: async (onPiece) => {
            await deps.api.arm();
            await microphone.start(onPiece);
        },
        stop: () => microphone.stop(),
        abort: () => microphone.abort(),
    };

    const button = el('button', {
        className: 'icon-button af-dictate',
        attrs: { type: 'button', 'aria-pressed': 'false', 'data-testid': 'af-dictate' },
    }, [icon(MIC)]);
    const status = el('span', { className: 'af-dictation-status' });
    const partial = el('span', { className: 'af-dictation-partial', attrs: { 'data-testid': 'af-dictation-partial' } });
    const hint = el('span', { className: 'af-dictation-hint muted' });
    const line = el('div', { className: 'af-dictation-line' }, [status, partial, hint]);
    const cardTitle = el('p', { className: 'af-dictation-card-title' });
    const cardBody = el('p', { className: 'af-dictation-card-body muted' });
    const download = el('button', { className: 'ui-button is-primary is-sm', text: t('dictation.modelDownload'), attrs: { type: 'button', 'data-testid': 'af-dictation-download' } });
    const notNow = el('button', { className: 'ui-button is-ghost is-sm', text: t('dictation.modelNotNow'), attrs: { type: 'button' } });
    const card = el('div', { className: 'af-dictation-card', attrs: { role: 'group', hidden: '', 'data-testid': 'af-dictation-consent' } }, [
        cardTitle, cardBody, el('div', { className: 'af-dictation-card-actions' }, [download, notNow]),
    ]);
    const panel = el('div', { className: 'af-dictation', attrs: { hidden: '', 'data-testid': 'af-dictation' } }, [line, card]);

    let notice = '';
    let noticeTimer = 0;
    // Where the text goes: the selection when dictation started (the button takes the focus).
    let selection = { start: 0, end: 0 };
    let previous: DictationSnapshot['phase'] = 'idle';

    const session: DictationSession = createDictationSession({
        transport: { send: (message) => void deps.api.send(message).catch(() => undefined), onMessage: (listener) => deps.api.onMessage(listener) },
        audio,
        lang: () => dictationLanguage(currentChatPreferences().dictationLanguage, getLocale()),
        onChange: render,
        onText: insert,
    });

    function showNotice(text: string): void {
        notice = text;
        window.clearTimeout(noticeTimer);
        noticeTimer = window.setTimeout(() => {
            notice = '';
            render(session.snapshot);
        }, NOTICE_MS);
    }

    function insert(text: string): void {
        const result = insertDictatedText(deps.input.value, selection.start, selection.end, text);
        deps.input.value = result.value;
        deps.input.focus();
        deps.input.setSelectionRange(result.caret, result.caret);
        deps.onInput();
        deps.announce(t('dictation.inserted'));
    }

    function render(snapshot: DictationSnapshot): void {
        const { phase } = snapshot;
        const recording = phase === 'recording';
        const key = deps.keyLabel();
        button.setAttribute('aria-pressed', String(recording));
        button.dataset['state'] = phase;
        button.setAttribute('aria-label', recording ? t('dictation.stop') : t('dictation.start'));
        button.title = recording ? t('dictation.titleStop', { key: key || 'Esc' }) : t('dictation.title', { key: key || '—' });
        button.disabled = phase === 'checking' || phase === 'transcribing';

        if (phase !== previous) {
            if (recording) {
                deps.announce(t('dictation.started'));
            }
            if (phase === 'idle' && snapshot.problem) {
                showNotice(problemText(snapshot));
                deps.announce(problemText(snapshot));
            } else if (phase === 'idle' && snapshot.modelJustReady) {
                showNotice(t('dictation.modelReady'));
                deps.announce(t('dictation.modelReady'));
            } else if (phase !== 'idle') {
                notice = '';
            }
            previous = phase;
        }

        const model = snapshot.model;
        card.hidden = phase !== 'needs-model' && phase !== 'downloading';
        if (!card.hidden) {
            cardTitle.textContent = t('dictation.modelTitle');
            const body = t('dictation.modelBody', { model: model?.label ?? 'Whisper', size: String(model?.megabytes ?? '—'), source: model?.source ?? 'huggingface.co' });
            cardBody.textContent = snapshot.problem === 'download-failed' ? `${problemText(snapshot)} ${body}` : body;
            const progress = snapshot.download;
            const percent = progress && progress.total > 0 ? Math.min(99, Math.floor((progress.received / progress.total) * 100)) : 0;
            download.textContent = phase === 'downloading' ? t('dictation.downloading', { percent: String(percent) }) : t('dictation.modelDownload');
            download.disabled = phase === 'downloading';
        }

        line.hidden = !card.hidden && !recording;
        panel.dataset['phase'] = phase;
        partial.textContent = recording ? snapshot.partial : '';
        if (recording) {
            status.replaceChildren(el('span', { className: 'ui-dot is-crit af-dictation-dot', attrs: { 'aria-hidden': 'true' } }), document.createTextNode(snapshot.partial ? '' : t('dictation.listening')));
            hint.textContent = t('dictation.listeningHint', { key: key || '—' });
        } else if (phase === 'checking' || phase === 'transcribing') {
            status.replaceChildren(el('span', { className: 'ui-spinner', attrs: { 'aria-hidden': 'true' } }), document.createTextNode(t(phase === 'checking' ? 'dictation.checking' : 'dictation.transcribing')));
            hint.textContent = '';
        } else {
            status.textContent = notice;
            hint.textContent = '';
        }
        panel.hidden = phase === 'idle' && !notice;
    }

    function toggle(): void {
        const phase = session.snapshot.phase;
        if (phase === 'idle') {
            selection = { start: deps.input.selectionStart, end: deps.input.selectionEnd };
            notice = '';
        }
        if (phase === 'needs-model') {
            download.focus();
            return;
        }
        session.toggle();
    }

    function onKey(event: KeyboardEvent): void {
        const phase = session.snapshot.phase;
        if (event.key !== 'Escape' || event.isComposing || phase === 'idle' || phase === 'downloading') {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        session.discard();
        deps.input.focus();
        deps.announce(t('dictation.discarded'));
    }

    button.addEventListener('click', toggle);
    download.addEventListener('click', () => session.acceptDownload());
    notNow.addEventListener('click', () => {
        session.discard();
        deps.input.focus();
    });
    let attached: HTMLElement | null = null;
    render(session.snapshot);

    return {
        button,
        panel,
        attach(composer) {
            attached = composer;
            composer.addEventListener('keydown', onKey, true);
        },
        toggle,
        dispose() {
            window.clearTimeout(noticeTimer);
            attached?.removeEventListener('keydown', onKey, true);
            session.dispose();
        },
    };
}
