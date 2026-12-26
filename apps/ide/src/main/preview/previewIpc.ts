import { PREVIEW_IPC_CHANNELS } from '../../shared/preview.ts';
import { ownerOf, type IpcHandle } from '../ipcHandle.ts';
import { closePreview, navigatePreview, openPreview, openPreviewExternally, previewAction, setPreviewBounds, setPreviewPicking } from './previewService.ts';

/** #949: the local preview. A call acts on the calling window's previews only, named by their tab's id. */
export function registerPreviewHandlers(handle: IpcHandle): void {
    handle(PREVIEW_IPC_CHANNELS.previewOpen, (event, id, url, bounds) => openPreview(ownerOf(event), id, url, bounds));
    handle(PREVIEW_IPC_CHANNELS.previewNavigate, (event, id, url) => navigatePreview(ownerOf(event), id, url));
    handle(PREVIEW_IPC_CHANNELS.previewAction, (event, id, action) => previewAction(ownerOf(event), id, action));
    handle(PREVIEW_IPC_CHANNELS.previewSetBounds, (event, id, bounds) => setPreviewBounds(ownerOf(event), id, bounds));
    handle(PREVIEW_IPC_CHANNELS.previewSetPicking, (event, id, picking) => setPreviewPicking(ownerOf(event), id, picking));
    handle(PREVIEW_IPC_CHANNELS.previewOpenExternal, (event, id) => openPreviewExternally(ownerOf(event), id));
    handle(PREVIEW_IPC_CHANNELS.previewClose, (event, id) => closePreview(ownerOf(event), id));
}
