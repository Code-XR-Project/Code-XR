import * as path from 'path';
import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { ExtensionCommandRegistration } from '../../../platform/commands/commandRegistry';
import { handleDictationMessage } from '../../../core/server/analysis/dictationHost';
import { getLogger } from '../../../platform/logging/sink';

/**
 * #951: "Code-XR: Dictate Prompt". A small webview records through the same
 * local speech model as the scene's microphone and the Code-XR IDE's
 * chat dictation: the page runs the shared session (core/voice/
 * dictationSession.ts, bundled as dist/webview/dictation.js) and each of its
 * speech messages goes to the shared host (core/server/analysis/dictationHost.ts), which
 * answers with the scene's own handlers (model status, consented download,
 * audio preparation, live partials, transcript cleaning). The final text goes
 * in at the cursor of the editor that was active when the command ran, or to
 * the clipboard when there was none.
 *
 * Where VS Code does not give the webview the microphone (its webviews
 * refuse media permissions on most builds), the page says so and offers
 * "Transcribe a WAV file", which plays a recording through the same pipeline.
 */

export const DICTATE_PROMPT_COMMAND = 'codeXR.agents.dictatePrompt';
const logger = getLogger('AI_AGENTS');

const STRINGS = {
    en: {
        title: 'Dictate Prompt',
        intro: 'Speak your prompt. It is transcribed on this computer with the local speech model of the scene microphone, then inserted at the cursor (or copied when no editor is open).',
        start: 'Start dictating', stop: 'Stop and insert', discard: 'Discard', wav: 'Transcribe a WAV file...',
        checking: 'Preparing the speech model...', listening: 'Listening... speak now', transcribing: 'Transcribing...',
        modelTitle: 'Download the speech model?',
        modelBody: 'Dictation runs on this computer with {model}. It is about {size} MB, downloaded once from {source}. After that, nothing you say leaves this computer.',
        download: 'Download', notNow: 'Not now', downloading: 'Downloading... {percent} %', ready: 'The speech model is ready. Start dictating.',
        hint: 'Esc discards.',
        errors: {
            unavailable: 'This build has no speech engine.', 'no-connection': 'The speech service did not answer.',
            'not-allowed': 'VS Code did not give this panel the microphone. Use "Transcribe a WAV file", or dictate in the Code-XR IDE.',
            'no-microphone': 'No microphone was found.', 'no-capture': 'This panel cannot record audio here. Use "Transcribe a WAV file".',
            'no-speech': 'No speech was heard.', 'too-long': 'The dictation was longer than 30 seconds.', busy: 'The speech model is busy.',
            timeout: 'The transcription took too long.', 'download-failed': 'The download failed: {detail}', failed: 'Dictation failed: {detail}',
            'bad-wav': 'That file is not a WAV recording this panel can read.',
        },
    },
    es: {
        title: 'Dictar prompt',
        intro: 'Di tu prompt. Se transcribe en este ordenador con el modelo de voz local del micrófono de la escena y se inserta en el cursor (o se copia si no hay ningún editor abierto).',
        start: 'Empezar a dictar', stop: 'Detener e insertar', discard: 'Descartar', wav: 'Transcribir un archivo WAV...',
        checking: 'Preparando el modelo de voz...', listening: 'Escuchando... habla ahora', transcribing: 'Transcribiendo...',
        modelTitle: '¿Descargar el modelo de voz?',
        modelBody: 'El dictado se hace en este ordenador con {model}. Ocupa unos {size} MB y se descarga una sola vez de {source}. Después, nada de lo que digas sale de este ordenador.',
        download: 'Descargar', notNow: 'Ahora no', downloading: 'Descargando... {percent} %', ready: 'El modelo de voz está listo. Empieza a dictar.',
        hint: 'Esc descarta.',
        errors: {
            unavailable: 'Esta versión no incluye el motor de voz.', 'no-connection': 'El servicio de voz no ha respondido.',
            'not-allowed': 'VS Code no ha dado el micrófono a este panel. Usa «Transcribir un archivo WAV» o dicta en Code-XR IDE.',
            'no-microphone': 'No se ha encontrado ningún micrófono.', 'no-capture': 'Este panel no puede grabar audio aquí. Usa «Transcribir un archivo WAV».',
            'no-speech': 'No se ha oído ninguna voz.', 'too-long': 'El dictado ha durado más de 30 segundos.', busy: 'El modelo de voz está ocupado.',
            timeout: 'La transcripción ha tardado demasiado.', 'download-failed': 'La descarga ha fallado: {detail}', failed: 'El dictado ha fallado: {detail}',
            'bad-wav': 'Ese archivo no es una grabación WAV que este panel pueda leer.',
        },
    },
} as const;

/** The panel's language: VS Code's display language (Spanish for es-*, else English). */
export function dictationPanelLocale(language: string): 'en' | 'es' {
    return /^es\b/i.test(language) ? 'es' : 'en';
}

let panel: vscode.WebviewPanel | undefined;
let target: vscode.TextEditor | undefined;
let pageCount = 0;

/** The text goes in at the target editor's selections, else to the clipboard. */
async function deliver(text: string, locale: 'en' | 'es'): Promise<void> {
    const editor = target && vscode.window.visibleTextEditors.includes(target) ? target : vscode.window.activeTextEditor;
    if (editor) {
        const ok = await editor.edit((edit) => editor.selections.forEach((selection) => edit.replace(selection, text)));
        if (ok) {
            await vscode.window.showTextDocument(editor.document, editor.viewColumn);
            return;
        }
    }
    await vscode.env.clipboard.writeText(text);
    void vscode.window.showInformationMessage(locale === 'es' ? 'Texto dictado copiado al portapapeles.' : 'Dictated text copied to the clipboard.');
}

function pageHtml(webview: vscode.Webview, extensionUri: vscode.Uri, locale: 'en' | 'es'): string {
    const nonce = randomBytes(16).toString('base64');
    const bundle = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'webview', 'dictation.js'));
    const page = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'templates', 'dictation', 'dictationPage.js'));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'templates', 'dictation', 'dictationPage.css'));
    const strings = JSON.stringify(STRINGS[locale]).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="${locale}">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
<title>${STRINGS[locale].title}</title>
</head>
<body>
<main id="app" data-lang="${locale}"></main>
<script nonce="${nonce}" id="strings" type="application/json">${strings}</script>
<script nonce="${nonce}" src="${bundle}"></script>
<script nonce="${nonce}" src="${page}"></script>
</body>
</html>`;
}

export async function dictatePrompt(context: vscode.ExtensionContext): Promise<void> {
    target = vscode.window.activeTextEditor;
    const locale = dictationPanelLocale(vscode.env.language);
    if (panel) {
        panel.reveal(vscode.ViewColumn.Beside, true);
        void panel.webview.postMessage({ kind: 'start' });
        return;
    }
    const roots = [vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview'), vscode.Uri.joinPath(context.extensionUri, 'templates', 'dictation')];
    const created = vscode.window.createWebviewPanel('codeXR.dictatePrompt', STRINGS[locale].title, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false }, {
        enableScripts: true,
        localResourceRoots: roots,
        retainContextWhenHidden: true,
    });
    panel = created;
    pageCount += 1;
    const page = { id: `vscode-panel-${pageCount}`, send: (message: unknown) => void created.webview.postMessage({ kind: 'speech', message }) };
    created.webview.html = pageHtml(created.webview, context.extensionUri, locale);
    created.onDidDispose(() => {
        if (panel === created) {
            panel = undefined;
        }
    });
    created.webview.onDidReceiveMessage(async (raw: unknown) => {
        const message = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
        if (message['kind'] === 'speech') {
            void handleDictationMessage(page, message['message']).catch((error: unknown) => logger.warn('Dictation: the speech host failed:', error));
        } else if (message['kind'] === 'text' && typeof message['text'] === 'string' && message['text'].trim()) {
            await deliver(message['text'].trim(), locale);
        } else if (message['kind'] === 'pickWav') {
            const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { WAV: ['wav'] } });
            const file = picked?.[0];
            if (file) {
                const bytes = await vscode.workspace.fs.readFile(file);
                void created.webview.postMessage({ kind: 'wav', name: path.basename(file.fsPath), base64: Buffer.from(bytes).toString('base64') });
            }
        }
    });
}

export function getDictatePromptCommandRegistrations(context: vscode.ExtensionContext): ExtensionCommandRegistration[] {
    return [
        {
            id: DICTATE_PROMPT_COMMAND,
            module: 'AI_AGENTS',
            description: 'Dictate a prompt with the local speech model and insert it at the cursor (or copy it)',
            handler: () => dictatePrompt(context),
            errorMessage: 'Dictation could not start',
        },
    ];
}
