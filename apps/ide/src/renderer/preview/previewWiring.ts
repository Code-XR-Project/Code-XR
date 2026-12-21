import { t } from '../../shared/i18n/i18n.ts';
import type { CommandDefinition } from '../commands/commandRegistry.ts';
import type { CustomEditorResolver } from '../editor/customEditor.ts';
import type { EditorGroup } from '../editor/editorGroup.ts';
import { isPreviewTabId } from './previewModel.ts';
import { newPreviewId, previewInput, togglePreviewPick, type PreviewTabDeps } from './previewTab.ts';

/**
 * #949: what main.ts wires for the local preview: the resolver of restored
 * preview tabs and the two commands (Open Local Preview, Pick Element).
 */
export interface PreviewWiringDeps extends PreviewTabDeps {
    editorGroup(): Promise<EditorGroup>;
    activeTabId(): string | null;
}

export interface PreviewWiring {
    readonly resolver: CustomEditorResolver;
    readonly commands: readonly CommandDefinition[];
    /** Opens a new preview tab, on `url` when given. */
    open(url?: string): Promise<void>;
}

export function createPreviewWiring(deps: PreviewWiringDeps): PreviewWiring {
    const open = async (url?: string): Promise<void> => {
        const group = await deps.editorGroup();
        group.openCustom(previewInput(newPreviewId(), deps, url ?? null), { preview: false });
    };
    const isPreviewActive = (): boolean => {
        const id = deps.activeTabId();
        return id !== null && isPreviewTabId(id);
    };
    return {
        // A restored tab opens on its address bar and the detected dev servers (the page itself is not kept).
        resolver: (id) => (isPreviewTabId(id) ? previewInput(id, deps) : null),
        open,
        commands: [
            { id: 'preview.open', category: t('category.view'), title: t('preview.command.open'), run: () => open() },
            { id: 'preview.pickElement', category: t('category.view'), title: t('preview.command.pick'), enabled: isPreviewActive, run: () => void togglePreviewPick(deps.activeTabId()) },
        ],
    };
}
