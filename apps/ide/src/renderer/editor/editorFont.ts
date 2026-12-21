/**
 * The editor's default font (settings may change the size). Shared by every editor and by the
 * start-up warm-up (editorWarmUp.ts, O30 #533): Monaco measures a font once per family and size
 * and keeps the result, so the warm-up's measurement is the one the first real editor reuses.
 */
export const EDITOR_FONT_FAMILY = "ui-monospace, 'Cascadia Code', Menlo, Consolas, monospace";
export const EDITOR_FONT_SIZE = 13;
