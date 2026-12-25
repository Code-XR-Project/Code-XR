import type { editor as MonacoEditor } from 'monaco-editor';
import { t } from '../../shared/i18n/i18n.ts';
import { monaco } from '../editor/monaco.ts';

/**
 * The Monaco side-by-side diff of the Changes tab (AF5, #270): read-only,
 * the file at its review base on the left and on disk on the right. Imported
 * lazily by changesView.ts, in the editor's chunk (the tab only exists inside
 * the editor group, which has already loaded Monaco). The models' URIs carry
 * the file's path so Monaco picks the language from its extension.
 *
 * #521: line comments on the disk side. Hovering a line shows a comment
 * glyph in its gutter; clicking it (or "Comment on This Line" in the context
 * menu, for the keyboard) asks the view for a comment box, which shows inline
 * under the line: a view zone keeps the room and an overlay widget, placed
 * over it, holds the box, so the editor never takes the box's clicks or keys
 * (the same split VS Code's own inline widgets use).
 */

export interface CommentZone {
    /** 1-based line of the disk side the comment is under. */
    readonly line: number;
    readonly text: string;
    /** A box to type in (else the saved comment, with Edit and Delete). */
    readonly editing: boolean;
}

export interface CommentZoneHandlers {
    /** What is in the box, at each key: a box drawn again starts from it. */
    typing(line: number, text: string): void;
    save(line: number, text: string): void;
    cancel(line: number): void;
    edit(line: number): void;
    remove(line: number): void;
    /** Whether a key press in the box saves it (per-OS modifier). */
    isSaveKey(event: KeyboardEvent): boolean;
    /** The save shortcut as the person types it, for the hint. */
    readonly saveKeyLabel: string;
}

export interface ChangesDiffHooks {
    /** The person asked to comment on a line of the disk side (gutter glyph or context menu). */
    onCommentRequest(line: number): void;
}

export interface ChangesDiff {
    show(path: string, oldText: string, newText: string): void;
    /** Scrolls both sides to a disk line (a hunk picked in the list). */
    reveal(line: number): void;
    /** #540: puts the keyboard focus on a disk line (a comment box closed: the focus was in it). */
    focusLine(line: number): void;
    /** Shows these comments under their lines, replacing the previous ones. */
    setComments(zones: readonly CommentZone[], handlers: CommentZoneHandlers): void;
    clear(): void;
    dispose(): void;
}

let sequence = 0;
const ZONE_GAP_PX = 8;
const FALLBACK_BOX_PX = 96;

interface ShownZone {
    readonly zoneId: string;
    readonly widget: MonacoEditor.IOverlayWidget;
    readonly box: HTMLElement;
}

export function createChangesDiff(host: HTMLElement, hooks?: ChangesDiffHooks): ChangesDiff {
    const editor = monaco.editor.createDiffEditor(host, {
        automaticLayout: true,
        readOnly: true,
        originalEditable: false,
        renderSideBySide: true,
        fontFamily: "ui-monospace, 'Cascadia Code', Menlo, Consolas, monospace",
        fontSize: 13,
        scrollBeyondLastLine: false,
    });
    const modified = editor.getModifiedEditor();
    let models: { original: ReturnType<typeof monaco.editor.createModel>; modified: ReturnType<typeof monaco.editor.createModel> } | null = null;
    let zones: ShownZone[] = [];
    const hover = modified.createDecorationsCollection();
    const marks = modified.createDecorationsCollection();
    const subscriptions: { dispose(): void }[] = [];

    if (hooks) {
        modified.updateOptions({ glyphMargin: true });
        const glyphTypes = new Set<number>([
            monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN,
            monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS,
            monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS,
            monaco.editor.MouseTargetType.CONTENT_TEXT,
            monaco.editor.MouseTargetType.CONTENT_EMPTY,
        ]);
        subscriptions.push(
            modified.onMouseMove((event) => {
                const line = event.target.position?.lineNumber;
                if (!models || line === undefined || !glyphTypes.has(event.target.type)) {
                    hover.clear();
                    return;
                }
                hover.set([{ range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: 'af-comment-glyph', glyphMarginHoverMessage: { value: t('changes.comment.add') } } }]);
            }),
            modified.onMouseLeave(() => hover.clear()),
            modified.onMouseDown((event) => {
                const line = event.target.position?.lineNumber;
                if (models && line !== undefined && event.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) {
                    hooks.onCommentRequest(line);
                }
            }),
            modified.addAction({
                id: 'codexr.changes.commentOnLine',
                label: t('changes.comment.add'),
                contextMenuGroupId: 'navigation',
                contextMenuOrder: 0,
                run: (target) => {
                    const line = target.getPosition()?.lineNumber;
                    if (models && line !== undefined) {
                        hooks.onCommentRequest(line);
                    }
                },
            }),
            modified.onDidLayoutChange(() => {
                for (const zone of zones) {
                    sizeBox(zone.box);
                    modified.layoutOverlayWidget(zone.widget);
                }
            }),
        );
    }

    function sizeBox(box: HTMLElement): void {
        const layout = modified.getLayoutInfo();
        box.style.width = `${Math.max(160, layout.contentWidth - layout.verticalScrollbarWidth - 2 * ZONE_GAP_PX)}px`;
    }

    function clearZones(): void {
        if (zones.length === 0) {
            return;
        }
        const removed = zones;
        zones = [];
        modified.changeViewZones((accessor) => {
            for (const zone of removed) {
                accessor.removeZone(zone.zoneId);
            }
        });
        for (const zone of removed) {
            modified.removeOverlayWidget(zone.widget);
        }
    }

    function addZone(line: number, box: HTMLElement): void {
        let top = -1e6;
        const id = `codexr.changes.comment.${++sequence}`;
        const widget: MonacoEditor.IOverlayWidget = {
            getId: () => id,
            getDomNode: () => box,
            getPosition: () => ({ preference: { top, left: modified.getLayoutInfo().contentLeft + ZONE_GAP_PX } }),
        };
        sizeBox(box);
        modified.addOverlayWidget(widget);
        const height = (box.offsetHeight || FALLBACK_BOX_PX) + ZONE_GAP_PX;
        let zoneId = '';
        modified.changeViewZones((accessor) => {
            zoneId = accessor.addZone({
                afterLineNumber: line,
                heightInPx: height,
                domNode: document.createElement('div'),
                onDomNodeTop: (value) => {
                    top = value + ZONE_GAP_PX / 2;
                    modified.layoutOverlayWidget(widget);
                },
            });
        });
        zones.push({ zoneId, widget, box });
    }

    function commentBox(zone: CommentZone, handlers: CommentZoneHandlers): HTMLElement {
        const box = document.createElement('div');
        box.className = 'af-comment-box';
        box.dataset['line'] = String(zone.line);
        box.setAttribute('role', 'group');
        box.setAttribute('aria-label', t('changes.comment.label', { line: zone.line }));
        // The editor's keybindings listen on the document: keys typed here stay here.
        box.addEventListener('keydown', (event) => event.stopPropagation());
        const button = (text: string, action: string, run: () => void, danger = false): HTMLButtonElement => {
            const element = document.createElement('button');
            element.type = 'button';
            element.className = `af-link-button${danger ? ' is-danger' : ''}`;
            element.textContent = text;
            element.dataset['action'] = action;
            element.addEventListener('click', run);
            return element;
        };
        const actions = document.createElement('div');
        actions.className = 'af-comment-actions';
        if (zone.editing) {
            const input = document.createElement('textarea');
            input.className = 'af-comment-input';
            input.rows = 3;
            input.value = zone.text;
            input.placeholder = t('changes.comment.placeholder', { line: zone.line });
            input.setAttribute('aria-label', t('changes.comment.label', { line: zone.line }));
            const save = (): void => {
                if (input.value.trim() === '') {
                    handlers.cancel(zone.line);
                } else {
                    handlers.save(zone.line, input.value);
                }
            };
            input.addEventListener('input', () => handlers.typing(zone.line, input.value));
            input.addEventListener('keydown', (event) => {
                if (handlers.isSaveKey(event)) {
                    event.preventDefault();
                    save();
                } else if (event.key === 'Escape') {
                    event.preventDefault();
                    handlers.cancel(zone.line);
                }
            });
            const hint = document.createElement('span');
            hint.className = 'af-comment-hint muted';
            hint.textContent = t('changes.comment.hint', { key: handlers.saveKeyLabel });
            actions.append(hint, button(t('changes.comment.cancel'), 'cancel', () => handlers.cancel(zone.line)), button(t('changes.comment.save'), 'save', save));
            box.append(input, actions);
            queueMicrotask(() => input.focus());
        } else {
            const text = document.createElement('p');
            text.className = 'af-comment-text';
            text.textContent = zone.text;
            actions.append(button(t('changes.comment.edit'), 'edit', () => handlers.edit(zone.line)), button(t('changes.comment.delete'), 'delete', () => handlers.remove(zone.line), true));
            box.append(text, actions);
        }
        return box;
    }

    function release(): void {
        clearZones();
        hover.clear();
        marks.clear();
        editor.setModel(null);
        models?.original.dispose();
        models?.modified.dispose();
        models = null;
    }

    return {
        show(path, oldText, newText) {
            const id = ++sequence;
            const next = {
                original: monaco.editor.createModel(oldText, undefined, monaco.Uri.from({ scheme: 'codexr-review-base', path: `/${id}/${path}` })),
                modified: monaco.editor.createModel(newText, undefined, monaco.Uri.from({ scheme: 'codexr-review-disk', path: `/${id}/${path}` })),
            };
            release();
            models = next;
            editor.setModel(next);
        },
        reveal(line) {
            modified.revealLineInCenter(Math.max(1, line));
            modified.setPosition({ lineNumber: Math.max(1, line), column: 1 });
        },
        focusLine(line) {
            if (!models) {
                return;
            }
            modified.setPosition({ lineNumber: Math.max(1, Math.min(line, models.modified.getLineCount())), column: 1 });
            modified.focus();
        },
        setComments(list, handlers) {
            clearZones();
            if (!models) {
                return;
            }
            const lineCount = models.modified.getLineCount();
            const shown = list.filter((zone) => zone.line >= 1 && zone.line <= lineCount);
            marks.set(shown.filter((zone) => !zone.editing).map((zone) => ({
                range: new monaco.Range(zone.line, 1, zone.line, 1),
                options: { glyphMarginClassName: 'af-comment-glyph has-comment', glyphMarginHoverMessage: { value: t('changes.comment.label', { line: zone.line }) } },
            })));
            for (const zone of shown) {
                addZone(zone.line, commentBox(zone, handlers));
            }
        },
        clear: release,
        dispose() {
            release();
            for (const subscription of subscriptions) {
                subscription.dispose();
            }
            editor.dispose();
        },
    };
}
