import path from 'node:path';
import type { TranscriptMarkdownLabels, TranscriptMarkdownOptions } from '@codexr/core/agent-transcript/transcriptMarkdown';
import { getLocale, t } from '../../shared/i18n/i18n.ts';

/**
 * #538: the IDE's half of "Export chat as Markdown". The document itself is
 * `core/agent-transcript` (shared with the extension); this gives it the
 * window's language (its labels and dates) and decides the file the save
 * dialog's answer becomes.
 */

/** The document's labels in the IDE's display language. */
export function exportLabels(): TranscriptMarkdownLabels {
    return {
        agent: t('chatExport.agent'),
        started: t('chatExport.started'),
        lastActivity: t('chatExport.lastActivity'),
        you: t('chatExport.you'),
        attached: t('chatExport.attached'),
        // The core replaces `{count}` itself.
        images: t('chatExport.images', { count: '{count}' }),
        editedFiles: t('chatExport.editedFiles'),
        noEditedFiles: t('chatExport.noEditedFiles'),
        approval: t('chatExport.approval'),
        toolPending: t('chatExport.toolPending'),
        toolRunning: t('chatExport.toolRunning'),
        toolFailed: t('chatExport.toolFailed'),
        turnEnded: t('chatExport.turnEnded', { reason: '{reason}' }),
        stopReasons: {
            max_tokens: t('chatExport.stop.maxTokens'),
            max_turn_requests: t('chatExport.stop.maxTurnRequests'),
            refusal: t('chatExport.stop.refusal'),
            cancelled: t('chatExport.stop.cancelled'),
            error: t('chatExport.stop.error'),
        },
        exportedBy: t('chatExport.exportedBy'),
        // #952: the "Worked for" line under each turn, in the same words as the chat's turn header.
        turnSummary: {
            workedFor: t('turnSummary.workedFor', { duration: '{duration}' }),
            stepOne: t('turnSummary.stepOne'),
            stepMany: t('turnSummary.stepMany', { count: '{count}' }),
            fileOne: t('turnSummary.fileOne'),
            fileMany: t('turnSummary.fileMany', { count: '{count}' }),
            units: { hours: t('turnSummary.hours'), minutes: t('turnSummary.minutes'), seconds: t('turnSummary.seconds') },
        },
    };
}

/** A time as the person reads it in their language, with the time zone, so a shared file is not ambiguous. */
export function formatExportDate(iso: string, locale: string = getLocale()): string {
    const time = Date.parse(iso);
    if (!Number.isFinite(time)) {
        return iso;
    }
    try {
        return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZoneName: 'short' }).format(time);
    } catch {
        return new Date(time).toISOString();
    }
}

export function exportOptions(): TranscriptMarkdownOptions {
    return { labels: exportLabels(), formatDate: (iso) => formatExportDate(iso) };
}

/**
 * The file to write for the save dialog's answer: a name typed without an
 * extension gets `.md`, unless that file exists (the dialog asked about
 * overwriting the name as typed, not that one).
 */
export function exportTarget(chosen: string, exists: (file: string) => boolean): string {
    if (path.extname(chosen) !== '') {
        return chosen;
    }
    const withExtension = `${chosen}.md`;
    return exists(withExtension) ? chosen : withExtension;
}
