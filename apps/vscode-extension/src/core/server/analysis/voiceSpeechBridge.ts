import { Buffer } from 'buffer';
import { getHost } from '../../host/hostRegistry';
import { getLogger } from '../../../platform/logging/sink';
import { localSpeechFor, speechForTranscribing, type LocalSpeechService, type SpeechStatus } from '../../voice/localSpeech';
import {
    SPEECH_MAX_BYTES,
    VOICE_TRANSCRIBE_PARTIAL_RESULT_MESSAGE,
    VOICE_SPEECH_STATUS_MESSAGE,
    VOICE_TRANSCRIBE_RESULT_MESSAGE,
    cleanTranscript,
    echoRequestId,
    parseSpeechRequest,
    parsePartialPiece,
    parseTranscribeChunk,
    pcm16ToFloat32,
    prepareSpeechAudio,
    SPEECH_MODELS,
    type SpeechModelKey,
    type TranscribeChunk,
} from '../../voice/speechProtocol';

const logger = getLogger('VOICE_SPEECH');
const SLOW_TRANSCRIPTION_MS = 15_000;
/**
 * #1173: a live transcript that takes longer than this cannot keep up with the speaker; the press stops making
 * them, so the final transcription (which waits for the one in flight) is not held up by more of them.
 */
const PARTIAL_TOO_SLOW_MS = 2_500;

/**
 * #687: the scene's local speech-to-text over the collaboration room, shared
 * by every host like the agent bridge beside it (agentVoiceBridge.ts):
 * `voice-speech` asks for the model's status or starts its download,
 * `voice-transcribe` carries the push-to-talk audio in chunks. Only a peer on
 * this machine may use either (never a guest through a tunnel or the LAN):
 * the download is the person's own consented action, and the audio never
 * leaves the machine. Replies go to the asking peer only.
 */

export interface VoiceSpeechSender {
    readonly peerId: string;
    readonly local: boolean;
    send(payload: Record<string, unknown>): void;
}

/**
 * #1164: the service of one model ('accurate' = large-v3-turbo, 'fast' = small). `forUse` is true when it is about to
 * run (transcribe or warm up): the other model's loaded engine is released first.
 */
export type SpeechServiceFor = (model: SpeechModelKey, forUse?: boolean) => LocalSpeechService;

const speechService: SpeechServiceFor = (model, forUse) => (forUse ? speechForTranscribing(getHost().paths, model) : localSpeechFor(getHost().paths, model));

/** #1164: both models' states, for the download card's two choices. */
function choicesOf(service: SpeechServiceFor): Record<SpeechModelKey, { state: string; label: string; megabytes: number }> {
    const choice = (key: SpeechModelKey) => ({ state: service(key).status().state, label: SPEECH_MODELS[key].label, megabytes: SPEECH_MODELS[key].approxMegabytes });
    return { accurate: choice('accurate'), fast: choice('fast') };
}

function sendStatus(sender: VoiceSpeechSender, requestId: string, status: SpeechStatus | Record<string, unknown>): void {
    sender.send({ type: VOICE_SPEECH_STATUS_MESSAGE, payload: { requestId, ...status } });
}

/** Answers one `voice-speech` message. Always returns true: the message is ours. */
export async function handleVoiceSpeechMessage(sender: VoiceSpeechSender, payload: unknown, service: SpeechServiceFor = speechService): Promise<boolean> {
    if (!sender.local) {
        logger.warn('voice-speech refused: the sender is not on this machine');
        sendStatus(sender, echoRequestId(payload), { state: 'refused' });
        return true;
    }
    const request = parseSpeechRequest(payload);
    if (!request) {
        sendStatus(sender, echoRequestId(payload), { state: 'failed', detail: 'malformed request' });
        return true;
    }
    const speech = service(request.model);
    if (request.action === 'status') {
        sendStatus(sender, request.requestId, { ...speech.status(), key: request.model, choices: choicesOf(service) });
        // #692: the scene asks on the first press, so the engine loads while the person speaks.
        service(request.model, true).warm();
        return true;
    }
    logger.info(`Downloading the ${request.model} speech model at the scene's request (the person accepted its consent card)`);
    const progress = (status: SpeechStatus) => sendStatus(sender, request.requestId, { ...status, key: request.model });
    const pending = speech.download(progress);
    progress(speech.status());
    const final = await pending;
    if (final.state === 'failed') {
        logger.warn(`Speech model download failed: ${final.detail ?? ''}`);
    }
    sendStatus(sender, request.requestId, { ...final, key: request.model, choices: choicesOf(service) });
    return true;
}

interface PendingAudio {
    readonly requestId: string;
    readonly model: SpeechModelKey;
    readonly lang: TranscribeChunk['lang'];
    readonly total: number;
    readonly parts: Buffer[];
    bytes: number;
}

const pendingByPeer = new Map<string, PendingAudio>();
const transcribing = new Set<string>();

function replyTranscript(sender: VoiceSpeechSender, requestId: string, payload: Record<string, unknown>): void {
    sender.send({ type: VOICE_TRANSCRIBE_RESULT_MESSAGE, payload: { requestId, ...payload } });
}

/** Adds one chunk; the complete audio once the last one is in, a refusal reason, or null while chunks are missing. */
function collect(peerId: string, chunk: TranscribeChunk): PendingAudio | string | null {
    let pending = pendingByPeer.get(peerId);
    if (chunk.index === 0) {
        pending = { requestId: chunk.requestId, model: chunk.model, lang: chunk.lang, total: chunk.total, parts: [], bytes: 0 };
        pendingByPeer.set(peerId, pending);
    }
    if (!pending || pending.requestId !== chunk.requestId || pending.parts.length !== chunk.index || pending.total !== chunk.total) {
        pendingByPeer.delete(peerId);
        return 'out-of-order';
    }
    const part = Buffer.from(chunk.pcm, 'base64');
    pending.bytes += part.length;
    if (pending.bytes > SPEECH_MAX_BYTES) {
        pendingByPeer.delete(peerId);
        return 'too-long';
    }
    pending.parts.push(part);
    if (pending.parts.length < pending.total) {
        return null;
    }
    pendingByPeer.delete(peerId);
    return pending;
}

/** Answers one `voice-transcribe` chunk; the last one is transcribed. Always returns true. */
export async function handleVoiceTranscribeMessage(sender: VoiceSpeechSender, payload: unknown, service: SpeechServiceFor = speechService): Promise<boolean> {
    if (!sender.local) {
        logger.warn('voice-transcribe refused: the sender is not on this machine');
        replyTranscript(sender, echoRequestId(payload), { ok: false, reason: 'refused' });
        return true;
    }
    const chunk = parseTranscribeChunk(payload);
    if (!chunk) {
        pendingByPeer.delete(sender.peerId);
        replyTranscript(sender, echoRequestId(payload), { ok: false, reason: 'failed', detail: 'malformed audio' });
        return true;
    }
    const collected = collect(sender.peerId, chunk);
    if (collected === null) {
        return true;
    }
    if (typeof collected === 'string') {
        replyTranscript(sender, chunk.requestId, { ok: false, reason: collected === 'too-long' ? 'too-long' : 'failed', detail: collected });
        return true;
    }
    await transcribeCollected(sender, collected, service(collected.model, true));
    return true;
}

/** A slow transcription is in the log even without verbose logging. */
function logTranscribed(took: number, text: string): void {
    const line = `Transcribed in ${took} ms (${text ? `${text.length} characters` : 'no text'})`;
    if (took > SLOW_TRANSCRIPTION_MS) {
        logger.warn(`${line}: slow`);
    } else {
        logger.info(line);
    }
}

async function transcribeCollected(sender: VoiceSpeechSender, audio: PendingAudio, speech: LocalSpeechService): Promise<void> {
    // #697: the key is released, the live transcript of this press ends here.
    liveByPeer.delete(sender.peerId);
    const state = speech.status().state;
    if (state !== 'ready') {
        replyTranscript(sender, audio.requestId, { ok: false, reason: state === 'unavailable' ? 'unavailable' : 'model-missing', state });
        return;
    }
    if (transcribing.has(sender.peerId)) {
        replyTranscript(sender, audio.requestId, { ok: false, reason: 'busy' });
        return;
    }
    const samples = pcm16ToFloat32(Buffer.concat(audio.parts));
    if (!samples) {
        replyTranscript(sender, audio.requestId, { ok: false, reason: 'failed', detail: 'odd byte count' });
        return;
    }
    // #692: silence cut and gain set before the model; no speech at all never reaches it.
    const speechOnly = prepareSpeechAudio(samples);
    if (!speechOnly) {
        replyTranscript(sender, audio.requestId, { ok: false, reason: 'empty' });
        return;
    }
    transcribing.add(sender.peerId);
    const startedAt = Date.now();
    // #1164: in the log, so a slow or stuck transcription can be told from a lost answer.
    logger.info(`Transcribing ${(speechOnly.length / 16_000).toFixed(1)} s of audio (${audio.lang}, ${audio.model} model)`);
    try {
        const text = cleanTranscript(await speech.transcribe(speechOnly, audio.lang));
        logTranscribed(Date.now() - startedAt, text);
        replyTranscript(sender, audio.requestId, text ? { ok: true, text } : { ok: false, reason: 'empty' });
    } catch (error) {
        logger.warn('Local transcription failed:', error);
        replyTranscript(sender, audio.requestId, { ok: false, reason: 'failed', detail: (error instanceof Error ? error.message : String(error)).slice(0, 160) });
    } finally {
        transcribing.delete(sender.peerId);
    }
}

// ---- #697: live (partial) transcript while the key is held ------------------

interface LiveAudio {
    readonly requestId: string;
    readonly lang: TranscribeChunk['lang'];
    readonly parts: Buffer[];
    bytes: number;
    /** A transcription of this stream is running. */
    running: boolean;
    /** Audio arrived while it ran: transcribe again when it ends. */
    dirty: boolean;
    /** #1173: a run took longer than PARTIAL_TOO_SLOW_MS: no more live transcripts for this press. */
    tooSlow: boolean;
    lastText: string;
}

const liveByPeer = new Map<string, LiveAudio>();

function replyPartial(sender: VoiceSpeechSender, requestId: string, text: string): void {
    sender.send({ type: VOICE_TRANSCRIBE_PARTIAL_RESULT_MESSAGE, payload: { requestId, text } });
}

/**
 * One piece of the audio being recorded. Pieces come in order; the host
 * keeps one transcription of the audio so far in flight per peer (Whisper
 * is far slower than real time on a laptop CPU, so a piece that lands
 * while one runs only marks the stream dirty) and answers each new text.
 * Errors are silent: the final transcript on release still says what went
 * wrong. Always returns true.
 */
export async function handleVoicePartialMessage(sender: VoiceSpeechSender, payload: unknown, service: SpeechServiceFor = speechService): Promise<boolean> {
    if (!sender.local) {
        return true;
    }
    const piece = parsePartialPiece(payload);
    // #1164: the accurate model takes several times the sentence's length: no live transcript with it.
    if (!piece || piece.model === 'accurate') {
        liveByPeer.delete(sender.peerId);
        return true;
    }
    const live = liveStreamFor(sender.peerId, piece);
    if (!live) {
        return true;
    }
    const part = Buffer.from(piece.pcm, 'base64');
    if (live.bytes + part.length > SPEECH_MAX_BYTES) {
        return true;
    }
    live.parts.push(part);
    live.bytes += part.length;
    if (live.running || live.tooSlow) {
        live.dirty = !live.tooSlow;
        return true;
    }
    await runPartial(sender, live, service('fast', true));
    return true;
}

/** The live stream this piece continues (a new one for piece 0), or null when it is out of order. */
function liveStreamFor(peerId: string, piece: { requestId: string; lang: TranscribeChunk['lang']; seq: number }): LiveAudio | null {
    let live = liveByPeer.get(peerId);
    if (piece.seq === 0) {
        live = { requestId: piece.requestId, lang: piece.lang, parts: [], bytes: 0, running: false, dirty: false, tooSlow: false, lastText: '' };
        liveByPeer.set(peerId, live);
    }
    if (!live || live.requestId !== piece.requestId || live.parts.length !== piece.seq) {
        liveByPeer.delete(peerId);
        return null;
    }
    return live;
}

/** The live audio so far, transcribed once; '' when it holds no speech. Marks the stream too slow to keep up. */
async function transcribeLive(live: LiveAudio, speech: LocalSpeechService): Promise<string> {
    const samples = pcm16ToFloat32(Buffer.concat(live.parts));
    const speechOnly = samples ? prepareSpeechAudio(samples) : null;
    if (!speechOnly) {
        return '';
    }
    const startedAt = Date.now();
    const text = cleanTranscript(await speech.transcribe(speechOnly, live.lang));
    if (Date.now() - startedAt > PARTIAL_TOO_SLOW_MS) {
        live.tooSlow = true;
        live.dirty = false;
    }
    return text;
}

async function runPartial(sender: VoiceSpeechSender, live: LiveAudio, speech: LocalSpeechService): Promise<void> {
    const isCurrent = (): boolean => liveByPeer.get(sender.peerId) === live;
    if (speech.status().state !== 'ready') {
        return;
    }
    live.running = true;
    try {
        do {
            live.dirty = false;
            const text = await transcribeLive(live, speech);
            if (isCurrent() && text && text !== live.lastText) {
                live.lastText = text;
                replyPartial(sender, live.requestId, text);
            }
        } while (live.dirty && isCurrent());
    } catch (error) {
        logger.debug('Live transcription skipped:', error);
    } finally {
        live.running = false;
    }
}

/** Tests: forget half-received audio. */
export function resetVoiceSpeechBridgeForTests(): void {
    pendingByPeer.clear();
    transcribing.clear();
    liveByPeer.clear();
}
