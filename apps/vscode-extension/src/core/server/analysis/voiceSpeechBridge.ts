import { Buffer } from 'buffer';
import { getHost } from '../../host/hostRegistry';
import { getLogger } from '../../../platform/logging/sink';
import { LiveTranscript } from '../../voice/liveTranscript';
import { localSpeechFor, type LocalSpeechService, type SpeechStatus } from '../../voice/localSpeech';
import {
    SPEECH_MAX_BYTES,
    VOICE_SPEECH_STATUS_MESSAGE,
    VOICE_STREAM_TEXT_MESSAGE,
    echoRequestId,
    parseSpeechRequest,
    parseStreamPiece,
    pcm16ToFloat32,
    type StreamPiece,
} from '../../voice/speechProtocol';

const logger = getLogger('VOICE_SPEECH');
/** #1173: a final text that takes longer than this after the release is in the log even without verbose logging. */
const SLOW_FINAL_MS = 5_000;

/**
 * #687, #1175: the scene's (and dictation's) local speech-to-text over the collaboration room, shared by every host
 * like the agent bridge beside it (agentVoiceBridge.ts): `voice-speech` asks for the model's status or starts its
 * download, `voice-stream` carries the audio being recorded, piece by piece, and is answered with the text so far
 * (`voice-stream-text`, `final: false`) and, after the last piece, the final text (`final: true`). Only a peer on
 * this machine may use either (never a guest through a tunnel or the LAN): the download is the person's own
 * consented action, and the audio never leaves the machine. Replies go to the asking peer only.
 */

export interface VoiceSpeechSender {
    readonly peerId: string;
    readonly local: boolean;
    send(payload: Record<string, unknown>): void;
}

/** The service that transcribes on this machine (tests pass their own). */
export type SpeechServiceFor = () => LocalSpeechService;

const speechService: SpeechServiceFor = () => localSpeechFor(getHost().paths);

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
    const speech = service();
    if (request.action === 'status') {
        sendStatus(sender, request.requestId, speech.status());
        // #692: the scene asks when a chat appears and on the first press, so the engine loads before the words do.
        speech.warm();
        return true;
    }
    logger.info('Downloading the speech model at the scene\'s request (the person accepted its consent card)');
    const progress = (status: SpeechStatus) => sendStatus(sender, request.requestId, status);
    const pending = speech.download(progress);
    progress(speech.status());
    const final = await pending;
    if (final.state === 'failed') {
        logger.warn(`Speech model download failed: ${final.detail ?? ''}`);
    }
    sendStatus(sender, request.requestId, final);
    return true;
}

// ---- #1175: the press being recorded, transcribed as it arrives ------------------

interface LiveStream {
    readonly requestId: string;
    readonly transcript: LiveTranscript;
    nextSeq: number;
    bytes: number;
    ended: boolean;
}

const streamsByPeer = new Map<string, LiveStream>();
/** The press each peer opened while the model could not transcribe: already answered, so its later pieces are not. */
const refusedByPeer = new Map<string, string>();

function replyText(sender: VoiceSpeechSender, requestId: string, payload: Record<string, unknown>): void {
    sender.send({ type: VOICE_STREAM_TEXT_MESSAGE, payload: { requestId, ...payload } });
}

function replyFinalFailure(sender: VoiceSpeechSender, requestId: string, reason: string, detail?: string): void {
    replyText(sender, requestId, { final: true, ok: false, text: '', reason, ...(detail ? { detail } : {}) });
}

/**
 * One piece of the audio being recorded. Piece 0 opens the press (a press still open for the same peer is
 * dropped: its key was released on a socket that closed); pieces must come in order. Each piece feeds the press's
 * LiveTranscript, whose new text goes back at once; the `end` piece is answered with the final text. Always true.
 */
export async function handleVoiceStreamMessage(sender: VoiceSpeechSender, payload: unknown, service: SpeechServiceFor = speechService): Promise<boolean> {
    if (!sender.local) {
        logger.warn('voice-stream refused: the sender is not on this machine');
        replyFinalFailure(sender, echoRequestId(payload), 'refused');
        return true;
    }
    const piece = parseStreamPiece(payload);
    if (!piece) {
        dropStream(sender.peerId);
        replyFinalFailure(sender, echoRequestId(payload), 'failed', 'malformed audio');
        return true;
    }
    if (piece.seq === 0 && !openStream(sender, piece, service())) {
        return true;
    }
    const stream = streamsByPeer.get(sender.peerId);
    if (!stream || !isNextPiece(stream, piece)) {
        answerStrayPiece(sender, piece);
        return true;
    }
    stream.nextSeq += 1;
    const accepted = addAudio(stream, piece);
    if (piece.end || !accepted) {
        await finishStream(sender, stream, accepted ? null : 'too-long');
    }
    return true;
}

/** Whether the piece is the next one of this open press. */
function isNextPiece(stream: LiveStream, piece: StreamPiece): boolean {
    return !stream.ended && stream.requestId === piece.requestId && stream.nextSeq === piece.seq;
}

/**
 * A piece of a press this host does not follow. A press refused when it opened was already answered, so its pieces
 * are not; otherwise only the end is answered (the scene waits for that one).
 */
function answerStrayPiece(sender: VoiceSpeechSender, piece: StreamPiece): void {
    if (refusedByPeer.get(sender.peerId) === piece.requestId) {
        if (piece.end) {
            refusedByPeer.delete(sender.peerId);
        }
        return;
    }
    if (piece.end) {
        replyFinalFailure(sender, piece.requestId, 'failed', 'out-of-order');
    }
}

function dropStream(peerId: string): void {
    streamsByPeer.get(peerId)?.transcript.cancel();
    streamsByPeer.delete(peerId);
}

/** A new press, or null (answered) when the model cannot transcribe. */
function openStream(sender: VoiceSpeechSender, piece: StreamPiece, speech: LocalSpeechService): LiveStream | null {
    dropStream(sender.peerId);
    refusedByPeer.delete(sender.peerId);
    const state = speech.status().state;
    if (state !== 'ready') {
        if (!piece.end) {
            refusedByPeer.set(sender.peerId, piece.requestId);
        }
        replyFinalFailure(sender, piece.requestId, state === 'unavailable' ? 'unavailable' : 'model-missing');
        return null;
    }
    const stream: LiveStream = {
        requestId: piece.requestId,
        nextSeq: 0,
        bytes: 0,
        ended: false,
        transcript: new LiveTranscript({
            transcribe: (audio) => speech.transcribe(audio, piece.lang),
            onText: (text) => {
                if (!stream.ended) {
                    replyText(sender, piece.requestId, { final: false, text });
                }
            },
        }),
    };
    streamsByPeer.set(sender.peerId, stream);
    return stream;
}

/** The piece's audio into the press; false when it would pass the two-minute limit. */
function addAudio(stream: LiveStream, piece: StreamPiece): boolean {
    if (!piece.pcm) {
        return true;
    }
    const bytes = Buffer.from(piece.pcm, 'base64');
    if (stream.bytes + bytes.length > SPEECH_MAX_BYTES) {
        return false;
    }
    const samples = pcm16ToFloat32(bytes);
    if (!samples) {
        return true;
    }
    stream.bytes += bytes.length;
    stream.transcript.push(samples);
    return true;
}

async function finishStream(sender: VoiceSpeechSender, stream: LiveStream, refusal: string | null): Promise<void> {
    stream.ended = true;
    if (streamsByPeer.get(sender.peerId) === stream) {
        streamsByPeer.delete(sender.peerId);
    }
    const releasedAt = Date.now();
    try {
        const text = await stream.transcript.finish();
        logFinal(Date.now() - releasedAt, stream.transcript.seconds, text);
        if (refusal) {
            replyText(sender, stream.requestId, { final: true, ok: false, text, reason: refusal });
        } else {
            replyText(sender, stream.requestId, text ? { final: true, ok: true, text } : { final: true, ok: false, text: '', reason: 'empty' });
        }
    } catch (error) {
        logger.warn('Local transcription failed:', error);
        replyFinalFailure(sender, stream.requestId, 'failed', (error instanceof Error ? error.message : String(error)).slice(0, 160));
    }
}

/** How long the final text took after the release; slow ones are in the log even without verbose logging. */
function logFinal(afterRelease: number, seconds: number, text: string): void {
    const line = `Transcribed ${seconds.toFixed(1)} s of speech, final text ${afterRelease} ms after the release (${text ? `${text.length} characters` : 'no text'})`;
    if (afterRelease > SLOW_FINAL_MS) {
        logger.warn(`${line}: slow`);
    } else {
        logger.info(line);
    }
}

/** Tests: forget every press in progress. */
export function resetVoiceSpeechBridgeForTests(): void {
    for (const peerId of [...streamsByPeer.keys()]) {
        dropStream(peerId);
    }
    refusedByPeer.clear();
}
