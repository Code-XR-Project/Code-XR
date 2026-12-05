import { startupMark } from '../startup/startupMarks.ts';

/**
 * #499: a module of its own, imported by monaco.ts right before `monaco-editor`, so it is evaluated
 * once Monaco's chunks are downloaded and parsed and just before Monaco's own modules run. Monaco's
 * deep imports elsewhere (analysisEditorMenu.ts) may run some of its modules earlier; the mark is
 * then late by those, never early.
 */
startupMark('monaco-eval-start');
