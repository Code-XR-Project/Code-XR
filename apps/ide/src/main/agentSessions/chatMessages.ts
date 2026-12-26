import { PAGE_ELEMENT_MAX_ELEMENTS, pageElementLabel, pageElementsPrompt, toPageElementInput, type PageElementInput } from '@codexr/core/agent-prompts/pageElements';
import { SCENE_NOTE_MAX_NOTES, sceneNoteLabel, sceneNotesPrompt, toSceneNoteInput, type SceneNoteInput } from '@codexr/core/agent-prompts/sceneNotes';
import fs from 'node:fs';
import path from 'node:path';
import type { MessageImageView } from '../../shared/agentSession.ts';
import { isSameOrInside } from '../trust/trustModel.ts';
import { attachmentLabel, type ResolvedAttachment } from './acpMapping.ts';
import { checkPromptImage, findContextMentions, fitContextBlocks, isContextMentionKind, isImageThumbnail, MAX_PROMPT_IMAGES, normalizeMentionPath } from '@codexr/core/agent-prompts/contextMentions';
import type { PromptTemplate } from '@codexr/core/agent-prompts/promptLibrary';
import { expandLibraryCommand, readPromptLibrary, resolveContext, type ContextRequest, type PlaceholderSnapshots } from './promptContext.ts';
import type { AgentSessionServiceOptions } from './agentSessionPorts.ts';
import type { ChatHost, Live } from './liveChat.ts';

export const MAX_PROMPT_LENGTH = 200_000;
const MAX_ATTACHMENTS = 50;
const MAX_EMBEDDED_FILE = 256 * 1024;

/** #522: the renderer's attachments, checked and sorted by what they become. */
interface ParsedAttachments {
    readonly resolved: ResolvedAttachment[];
    readonly labels: string[];
    readonly contexts: ContextRequest[];
    readonly images: { readonly mimeType: string; readonly data: string }[];
    readonly imageViews: MessageImageView[];
    readonly snapshots: { -readonly [K in keyof PlaceholderSnapshots]: PlaceholderSnapshots[K] };
    /** #591: notes pinned on scene nodes, checked; they become one text block. */
    readonly sceneNotes: SceneNoteInput[];
    /** #949: elements picked in the local preview, checked; they become one text block, their screenshots images. */
    readonly pageElements: { readonly element: PageElementInput; readonly screenshot?: { readonly mimeType: string; readonly data: string } }[];
}

/** #522/#528: what `prompt` sends and records. */
export interface PreparedMessage {
    /** What the agent receives (a library command expanded). */
    readonly text: string;
    readonly resolved: readonly ResolvedAttachment[];
    readonly labels: readonly string[];
    readonly contexts: readonly { readonly label: string; readonly text: string }[];
    readonly images: readonly { readonly mimeType: string; readonly data: string }[];
    readonly imageViews: readonly MessageImageView[];
    /** #949: picked page elements; their block is written once the agent says whether it takes images (`withPageElements`). */
    readonly pageElements: ParsedAttachments['pageElements'];
}

/**
 * #949: the message's picked elements as one more context block, after the
 * rest; a screenshot goes as an image only to an agent that accepts images.
 */
export function withPageElements(message: PreparedMessage, acceptsImages: boolean): { contexts: PreparedMessage['contexts']; images: PreparedMessage['images'] } {
    if (message.pageElements.length === 0) {
        return { contexts: message.contexts, images: message.images };
    }
    const images = [...message.images];
    const shots = message.pageElements.map((entry) => acceptsImages && entry.screenshot !== undefined && images.length < MAX_PROMPT_IMAGES && images.push(entry.screenshot) > 0);
    return { contexts: [...message.contexts, { label: 'picked elements', text: pageElementsPrompt(message.pageElements.map((entry) => entry.element), shots) }], images };
}

/** What a person sends to a chat's agent, checked and resolved (#522, #528, #591, #949). */
export class ChatMessages {
    private readonly options: AgentSessionServiceOptions;
    private readonly host: Pick<ChatHost, 'workRoot'>;
    private readonly platform: NodeJS.Platform;

    constructor(options: AgentSessionServiceOptions, host: Pick<ChatHost, 'workRoot'>) {
        this.options = options;
        this.host = host;
        this.platform = options.platform ?? process.platform;
    }

    /** The project's prompt library and the built-in prompts. */
    loadPromptLibrary(root: string): Promise<PromptTemplate[]> {
        return (this.options.promptLibrary ?? readPromptLibrary)(root);
    }

    /**
     * The message as the agent gets it (#522, #528): files and selections
     * resolved inside the folder, context mentions (chips, and any typed in the
     * text) resolved and capped, images checked, and a library command
     * expanded with live values. The person's own text is what the transcript keeps.
     */
    async prepare(live: Live, text: string, input: unknown): Promise<PreparedMessage> {
        const workRoot = this.host.workRoot(live);
        const parsed = await this.resolveAttachments(workRoot, input);
        if (parsed.images.length && live.state.promptImages === false) {
            throw new Error(`${live.state.agentName} does not accept images.`);
        }
        const roots = { root: live.root, workRoot };
        const requests = [...parsed.contexts];
        const labels = [...parsed.labels];
        for (const mention of findContextMentions(text)) {
            const request: ContextRequest = mention.kind === 'metrics' ? { context: 'metrics', path: mention.argument ?? '' } : { context: mention.kind };
            if (!requests.some((existing) => existing.context === request.context && (existing.path ?? '') === (request.path ?? ''))) {
                requests.push(request);
            }
        }
        const entries = await Promise.all(requests.map((request) => resolveContext(request, roots, this.options.contextSources)));
        for (const entry of entries) {
            if (!labels.includes(entry.label)) {
                labels.push(entry.label);
            }
        }
        let outgoing = text;
        if (text.trimStart().startsWith('/')) {
            const prompts = await this.loadPromptLibrary(live.root).catch((): PromptTemplate[] => []);
            const expanded = await expandLibraryCommand(text, prompts, live.state.commands.map((command) => command.name), roots, this.options.contextSources, parsed.snapshots);
            outgoing = expanded.text;
        }
        // #591: the scene notes follow the context mentions, as one block (the shared core's text, as the extension copies it).
        const notes = parsed.sceneNotes.length ? [{ label: 'scene notes', text: sceneNotesPrompt(parsed.sceneNotes) }] : [];
        return { text: outgoing, resolved: parsed.resolved, labels, contexts: [...fitContextBlocks(entries), ...notes], images: parsed.images, imageViews: parsed.imageViews, pageElements: parsed.pageElements };
    }

    private async resolveAttachments(root: string, input: unknown): Promise<ParsedAttachments> {
        const parsed: ParsedAttachments = { resolved: [], labels: [], contexts: [], images: [], imageViews: [], snapshots: {}, sceneNotes: [], pageElements: [] };
        if (input === undefined || input === null) {
            return parsed;
        }
        if (!Array.isArray(input) || input.length > MAX_ATTACHMENTS) {
            throw new Error(`At most ${MAX_ATTACHMENTS} attachments.`);
        }
        const { resolved, labels, contexts, images, imageViews, snapshots, sceneNotes, pageElements } = parsed;
        for (const raw of input as unknown[]) {
            const attachment = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
            if (attachment?.['kind'] === 'image') {
                const problem = checkPromptImage(attachment['mimeType'], attachment['data']);
                if (problem) {
                    throw new Error(problem === 'size' ? 'An image is larger than 5 MB.' : problem === 'type' ? 'Only PNG, JPEG, WebP and GIF images can be sent.' : 'Invalid image.');
                }
                if (images.length >= MAX_PROMPT_IMAGES) {
                    throw new Error(`At most ${MAX_PROMPT_IMAGES} images per message.`);
                }
                images.push({ mimeType: attachment['mimeType'] as string, data: attachment['data'] as string });
                const rawName = attachment['name'];
                const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim().slice(0, 200) : `image ${images.length}`;
                const thumbnail = attachment['thumbnail'];
                imageViews.push({ name, ...(isImageThumbnail(thumbnail) ? { thumbnail } : {}) });
                continue;
            }
            if (attachment?.['kind'] === 'scene-note') {
                // #591: the node's path is workspace-relative, checked again here like a file's.
                const note = toSceneNoteInput(attachment['note']);
                const api = this.platform === 'win32' ? path.win32 : path.posix;
                if (!note || api.isAbsolute(note.path) || !isSameOrInside(root, api.resolve(root, note.path), this.platform) || sceneNotes.length >= SCENE_NOTE_MAX_NOTES) {
                    throw new Error('Invalid scene note.');
                }
                sceneNotes.push(note);
                labels.push(sceneNoteLabel(note));
                continue;
            }
            if (attachment?.['kind'] === 'page-element') {
                // #949: checked again here (a local page, a sane selector and box); a bad screenshot is refused like any image.
                const element = toPageElementInput(attachment['element']);
                if (!element || pageElements.length >= PAGE_ELEMENT_MAX_ELEMENTS) {
                    throw new Error('Invalid page element.');
                }
                const shot = attachment['screenshot'] as Record<string, unknown> | undefined;
                if (shot !== undefined && (typeof shot !== 'object' || shot === null || checkPromptImage(shot['mimeType'], shot['data']) !== null)) {
                    throw new Error('Invalid page element screenshot.');
                }
                pageElements.push({ element, ...(shot ? { screenshot: { mimeType: shot['mimeType'] as string, data: shot['data'] as string } } : {}) });
                labels.push(pageElementLabel(element));
                continue;
            }
            if (attachment?.['kind'] === 'context') {
                const context = attachment['context'];
                const snapshot = attachment['text'];
                if (!isContextMentionKind(context) || (snapshot !== undefined && (typeof snapshot !== 'string' || snapshot.length > MAX_PROMPT_LENGTH))) {
                    throw new Error('Invalid context attachment.');
                }
                if (attachment['inline'] === true) {
                    if (context === 'problems' && typeof snapshot === 'string') {
                        snapshots.problems = snapshot;
                    }
                    continue;
                }
                if (context === 'metrics') {
                    const file = typeof attachment['path'] === 'string' ? normalizeMentionPath(attachment['path']) : '';
                    if (!file || file.length > 4096 || file.split('/').includes('..')) {
                        throw new Error('Invalid context attachment.');
                    }
                    contexts.push({ context, path: file });
                } else {
                    contexts.push({ context, ...(typeof snapshot === 'string' ? { text: snapshot } : {}) });
                }
                continue;
            }
            const kind = attachment?.['kind'];
            const relative = attachment?.['path'];
            if (!attachment || (kind !== 'file' && kind !== 'selection') || typeof relative !== 'string' || !relative || relative.length > 4096) {
                throw new Error('Invalid attachment.');
            }
            const api = this.platform === 'win32' ? path.win32 : path.posix;
            const absolutePath = api.resolve(root, relative);
            if (!isSameOrInside(root, absolutePath, this.platform)) {
                throw new Error(`${relative} is outside the project folder.`);
            }
            const lineOf = (value: unknown): number | undefined => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined);
            const startLine = lineOf(attachment['startLine']);
            const endLine = lineOf(attachment['endLine']);
            const inline = attachment['inline'] === true;
            if (kind === 'selection') {
                const selected = attachment['text'];
                if (typeof selected !== 'string' || selected.length > MAX_PROMPT_LENGTH) {
                    throw new Error('A selection needs its text.');
                }
                if (inline) {
                    const lines = startLine !== undefined ? ` (lines ${startLine}-${endLine ?? startLine})` : '';
                    snapshots.selection = `${relative}${lines}:\n\`\`\`\n${selected}\n\`\`\``;
                    continue;
                }
                labels.push(attachmentLabel({ kind, path: relative, ...(startLine !== undefined ? { startLine } : {}), ...(endLine !== undefined ? { endLine } : {}) }));
                resolved.push({ kind: 'selection', absolutePath, relativePath: relative, text: selected, ...(startLine !== undefined ? { startLine } : {}), ...(endLine !== undefined ? { endLine } : {}) });
                continue;
            }
            let text: string | null = null;
            const stat = await fs.promises.stat(absolutePath).catch(() => null);
            if (stat?.isFile() && stat.size <= MAX_EMBEDDED_FILE) {
                text = await this.options.readText(absolutePath).catch(() => null);
            }
            if (inline) {
                snapshots.file = text === null ? `${relative} (could not be read, or larger than 256 KB)` : `${relative}:\n\`\`\`\n${text}\n\`\`\``;
                continue;
            }
            labels.push(attachmentLabel({ kind, path: relative }));
            resolved.push({ kind: 'file', absolutePath, relativePath: relative, text });
        }
        return parsed;
    }
}
