// @ts-check
/**
 * Experiment mode: the host-side controller both hosts run (the IDE in its
 * main process, the extension in its extension host). It owns the active
 * protocol, the session in progress and the researcher's list of sessions;
 * it answers the view's messages and the host's environment events, and it
 * saves through the storage the host gives it. The host supplies only what
 * is its own: where files live, the file pickers, and how the view, the
 * recording indicator and the turned-off features are shown.
 *
 * A session reaches storage only after consent (`shouldPersist`), is saved
 * after every change, and is deleted from storage the moment the
 * participant withdraws.
 */

import { nextGroup, studyGroups, suggestParticipantId, participantIdProblem } from './counterbalance.js';
import { exampleProtocol } from './exampleProtocol.js';
import { exportBundle } from './export.js';
import { parseProtocol } from './protocol.js';
import { createSession, featureAllowed, isRecording, reduceSession, shouldPersist } from './session.js';
import { participantViewModel, sessionSummary, setupViewModel } from './viewModel.js';

/** @typedef {import('./controller').ExperimentControllerOptions} ExperimentControllerOptions */
/** @typedef {import('./controller').ExperimentStatus} ExperimentStatus */
/** @typedef {import('./session').SessionState} SessionState */
/** @typedef {import('./session').EnvKind} EnvKind */
/** @typedef {import('./protocol').ExperimentProtocol} ExperimentProtocol */
/** @typedef {import('./viewModel').ExperimentViewMessage} ExperimentViewMessage */
/** @typedef {import('./viewModel').ExperimentViewModel} ExperimentViewModel */

/**
 * A session id: the protocol, the participant and a random suffix (no time of day).
 * @param {string} protocolId
 * @param {string} participantId
 * @param {() => number} random
 */
function sessionId(protocolId, participantId, random) {
    const suffix = Math.floor(random() * 0xffffffff).toString(36).padStart(7, '0');
    return `${protocolId}-${participantId}-${suffix}`.replace(/[^A-Za-z0-9._-]/g, '_');
}

/**
 * @param {ExperimentControllerOptions} options
 */
export function createExperimentController(options) {
    const now = options.now ?? (() => Date.now());
    const random = options.random ?? Math.random;
    /** @type {ExperimentProtocol | null} */
    let protocol = null;
    /** @type {string | null} */
    let protocolSource = null;
    /** @type {readonly string[]} */
    let protocolErrors = [];
    /** @type {'en' | 'es'} */
    let exampleLanguage = options.language;
    /** @type {SessionState | null} */
    let session = null;
    /** @type {SessionState[]} */
    let stored = [];
    /**
     * One writer at a time, and only the newest state: states only move forward,
     * so when several actions arrive during a write (a burst of opened files),
     * the next write takes the last of them and the ones in between are skipped.
     * Keyed by session, so a withdrawal is never skipped for the next participant's start.
     * @type {Map<string, SessionState>}
     */
    const pending = new Map();
    /** @type {Promise<void>} */
    let saving = Promise.resolve();
    let writing = false;

    /**
     * Files the host attaches to the export (#1129: the process metrics of the
     * Agent Flow sessions open in its scenes). A failing provider attaches
     * nothing: the study's own files are always exported. The bundle's own
     * names win over a provider's.
     * @returns {Promise<Record<string, string>>}
     */
    const extraExportFiles = async () => {
        if (!options.exportAttachments) {
            return {};
        }
        try {
            const files = await options.exportAttachments();
            /** @type {Record<string, string>} */
            const out = {};
            for (const [name, content] of Object.entries(files ?? {})) {
                if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(name) && typeof content === 'string') {
                    out[name] = content;
                }
            }
            return out;
        } catch (error) {
            options.onError?.(error);
            return {};
        }
    };

    /** @returns {ExperimentStatus} */
    const status = () => ({
        recording: session !== null && isRecording(session),
        paused: session?.paused != null,
        participantId: session?.participantId ?? null,
        phase: session?.phase ?? null,
        sceneAllowed: session === null ? true : featureAllowed(session, 'scene'),
        agentAllowed: session === null ? true : featureAllowed(session, 'agent'),
        conditionId: session === null ? null : session.blocks[session.cursor.block]?.conditionId ?? null,
    });

    /** @returns {ExperimentViewModel} */
    const model = () => {
        if (session) {
            return participantViewModel(session, now());
        }
        const forProtocol = protocol ? stored.filter((s) => s.protocol.id === protocol?.id && s.protocol.version === protocol.version) : [];
        return setupViewModel({
            language: options.language,
            protocol,
            protocolSource,
            protocolErrors,
            sessions: stored.map(sessionSummary),
            suggestedId: suggestParticipantId(forProtocol.map((s) => s.participantId)),
            nextGroupIndex: protocol ? nextGroup(protocol, forProtocol.map((s) => s.group.index)).index : null,
            exampleLanguage,
        });
    };

    let lastStatus = JSON.stringify(status());
    const publish = () => {
        options.onModel(model());
        const next = status();
        const text = JSON.stringify(next);
        if (text !== lastStatus) {
            lastStatus = text;
            options.onStatus(next);
        }
    };

    /** @param {SessionState} state */
    const persist = (state) => {
        pending.delete(state.id);
        pending.set(state.id, state);
        if (!writing) {
            writing = true;
            saving = (async () => {
                while (pending.size > 0) {
                    const [id, snapshot] = /** @type {[string, SessionState]} */ (pending.entries().next().value);
                    pending.delete(id);
                    try {
                        if (snapshot.phase === 'withdrawn') {
                            await options.storage.remove(snapshot.id);
                        } else if (shouldPersist(snapshot)) {
                            await options.storage.save(snapshot);
                        }
                    } catch (error) {
                        options.onError?.(error);
                    }
                }
                writing = false;
            })();
        }
        return saving;
    };

    /** @param {SessionState} next */
    const apply = async (next) => {
        const previous = session;
        session = next;
        if (next !== previous) {
            await persist(next);
            if (next.phase === 'withdrawn' || next.phase === 'declined' || next.phase === 'done') {
                stored = await options.storage.list();
            }
        }
        publish();
    };

    /** @param {ExperimentProtocol} chosen @param {string} source */
    const useProtocol = async (chosen, source) => {
        protocol = chosen;
        protocolSource = source;
        protocolErrors = [];
        await options.protocolStore?.save(JSON.stringify(chosen));
        publish();
    };

    /** @param {number | null} groupIndex @param {string} participantId */
    const start = async (participantId, groupIndex) => {
        if (!protocol || session) {
            return;
        }
        const forProtocol = stored.filter((s) => s.protocol.id === protocol?.id && s.protocol.version === protocol.version);
        if (participantIdProblem(participantId, forProtocol.map((s) => s.participantId)) !== null) {
            return;
        }
        const groups = studyGroups(protocol);
        const group = groupIndex !== null && groups[groupIndex] ? groups[groupIndex] : nextGroup(protocol, forProtocol.map((s) => s.group.index));
        session = createSession({ id: sessionId(protocol.id, participantId.trim(), random), protocol, participantId, group, host: options.host, hostVersion: options.hostVersion, now: now() });
        publish();
    };

    /** @param {ExperimentViewMessage} message */
    const handle = async (message) => {
        switch (message.type) {
            case 'action':
                if (session) {
                    await apply(reduceSession(session, message.action, now()));
                }
                return;
            case 'close':
                if (session && !isRecording(session)) {
                    session = null;
                    publish();
                }
                return;
            case 'start':
                await start(message.participantId, message.groupIndex);
                return;
            case 'useExample':
                exampleLanguage = message.language;
                await useProtocol(exampleProtocol(message.language), `example (${message.language})`);
                return;
            case 'loadProtocol': {
                const picked = await options.pickers.openProtocol();
                if (!picked) {
                    return;
                }
                const parsed = parseProtocol(picked.text);
                if (parsed.ok) {
                    await useProtocol(parsed.protocol, picked.source);
                } else {
                    protocol = null;
                    protocolSource = picked.source;
                    protocolErrors = parsed.errors;
                    publish();
                }
                return;
            }
            case 'saveProtocol':
                if (protocol) {
                    await options.pickers.saveProtocol(`${JSON.stringify(protocol, null, 2)}\n`, `${protocol.id}.protocol.json`);
                }
                return;
            case 'export': {
                const where = await options.pickers.saveExport({ ...await extraExportFiles(), ...exportBundle(stored) });
                if (where) {
                    options.onNotice?.('exported', where);
                }
                return;
            }
            case 'deleteSession':
                if (session?.id !== message.id) {
                    await options.storage.remove(message.id);
                    stored = await options.storage.list();
                    publish();
                }
                return;
            default:
                return;
        }
    };

    return {
        /** Loads the stored sessions and the last protocol, then publishes the first model. */
        async init() {
            stored = await options.storage.list();
            const saved = await options.protocolStore?.load();
            if (saved) {
                const parsed = parseProtocol(saved);
                if (parsed.ok) {
                    protocol = parsed.protocol;
                    protocolSource = 'last used';
                }
            }
            // A session left mid-way (the window closed) is resumed where it stopped.
            const unfinished = stored.find((s) => isRecording(s));
            if (unfinished) {
                session = reduceSession(unfinished, { type: 'pause' }, now());
                await persist(session);
            }
            publish();
        },
        handle,
        /**
         * An environment event from the host (agent prompt, scene, file...).
         * @param {EnvKind} kind
         * @param {Readonly<Record<string, unknown>>} [data]
         */
        async record(kind, data) {
            if (session && isRecording(session)) {
                const next = reduceSession(session, { type: 'env', kind, data }, now());
                if (next !== session) {
                    session = next;
                    await persist(next);
                    publish();
                }
            }
        },
        model,
        status,
        /** All stored sessions (for tests and the host's own export command). */
        sessions: () => [...stored],
        /** Waits for pending saves (tests, shutdown). */
        flush: () => saving,
    };
}
