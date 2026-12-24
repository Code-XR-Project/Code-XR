import type { SettingDefinition } from '../../shared/settings.ts';

/**
 * #711: what the Settings editor knows about the settings that predate its
 * optional fields (`keywords`, `unit`, `requiresReload`, `control` in
 * shared/settings.ts): more words to find them by, the unit of a number, the
 * settings that need a reload. Kept here, beside the editor, so the schema's
 * entries stay as they were written; a field the schema sets itself wins.
 */

interface SettingHint {
    readonly keywords?: readonly string[];
    readonly unit?: string;
    readonly requiresReload?: boolean;
    readonly control?: 'segmented' | 'select';
}

const HINTS: Readonly<Record<string, SettingHint>> = {
    'workbench.colorTheme': { keywords: ['dark', 'light', 'mode', 'appearance', 'color scheme'] },
    'workbench.colorThemeExtension': { keywords: ['appearance', 'theme'] },
    'locale': { keywords: ['language', 'translation', 'english', 'spanish', 'idioma'], requiresReload: true },
    'workbench.welcomeTour': { keywords: ['onboarding', 'first launch', 'guide'] },
    'workbench.startupAnimation': { keywords: ['splash', 'intro', 'motion'] },
    'editor.fontSize': { unit: 'px', keywords: ['text size', 'zoom'] },
    'editor.fontFamily': { keywords: ['typeface', 'monospace'] },
    'editor.lineHeight': { unit: 'px', keywords: ['spacing', 'leading'] },
    'editor.tabSize': { keywords: ['indent', 'indentation', 'spaces'] },
    'editor.insertSpaces': { keywords: ['indent', 'indentation', 'tabs'] },
    'editor.detectIndentation': { keywords: ['indent', 'tabs', 'spaces'] },
    'editor.wordWrap': { keywords: ['wrap', 'long lines'] },
    'editor.minimap.enabled': { keywords: ['overview', 'scrollbar'] },
    'editor.accessibilitySupport': { keywords: ['screen reader', 'a11y', 'accessibility'] },
    'editor.formatOnSave': { keywords: ['prettier', 'formatter', 'save'] },
    'editor.cursorBlinking': { keywords: ['caret'] },
    'editor.smoothScrolling': { keywords: ['animation', 'motion'] },
    'files.autoSave': { keywords: ['save'] },
    'files.autoSaveDelay': { unit: 'ms', keywords: ['save', 'delay'] },
    'files.trimTrailingWhitespace': { keywords: ['spaces', 'save'] },
    'files.insertFinalNewline': { keywords: ['eol', 'save'] },
    'problems.metrics.maxComplexity': { keywords: ['ccn', 'complexity', 'threshold', 'warning'] },
    'problems.metrics.maxFunctionLines': { keywords: ['nloc', 'length', 'threshold', 'warning'] },
    'problems.metrics.maxParameters': { keywords: ['arguments', 'threshold', 'warning'] },
    'problems.metrics.showInEditor': { keywords: ['lens', 'gutter', 'complexity'] },
    'update.checkOnStartup': { keywords: ['updates', 'version', 'release', 'network'] },
    'agents.systemNotifications': { keywords: ['notify', 'alert', 'background'] },
    'agents.claude.remoteControl': { keywords: ['claude code', 'remote control', 'mobile'] },
    'agents.chatSync.claude': { keywords: ['claude code', 'sync', 'resume', 'history', 'sincronizar'] },
    'agents.chatSync.codex': { keywords: ['codex', 'sync', 'resume', 'history', 'sincronizar'] },
    'git.blame.inline': { keywords: ['blame', 'author', 'annotate'] },
    'extensions.gallery.serviceUrl': { keywords: ['open vsx', 'marketplace', 'registry', 'gallery'] },
    'terminal.integrated.fontSize': { unit: 'px', keywords: ['text size'] },
    'run.pythonInterpreter': { keywords: ['python', 'venv', 'path'] },
    'run.nodeInterpreter': { keywords: ['node', 'typescript', 'path'] },
    // #712, #713, #714: the preferences added with the Settings editor.
    'workbench.accentColor': { keywords: ['colour', 'color', 'theme', 'highlight'], control: 'segmented' },
    'workbench.density': { keywords: ['compact', 'spacing', 'padding', 'rows'] },
    'workbench.interfaceSize': { keywords: ['zoom', 'scale', 'font size', 'text size'] },
    'workbench.reduceMotion': { keywords: ['animation', 'transitions', 'accessibility'] },
    'workbench.interfaceFont': { keywords: ['typeface', 'font family', 'ui font'] },
    'chat.fontSize': { unit: 'px', keywords: ['text size', 'messages', 'zoom'] },
    'chat.sendKey': { keywords: ['enter', 'submit', 'keyboard', 'new line', 'shortcut'] },
    'chat.dictationLanguage': { keywords: ['voice', 'microphone', 'speech', 'whisper', 'dictate'] },
    'chat.toolCalls': { keywords: ['tools', 'cards', 'collapse', 'expand', 'fold'] },
    'chat.collapseFinishedTurns': { keywords: ['turn', 'worked for', 'steps', 'collapse', 'fold', 'transcript'] },
    'agents.defaultAgent': { keywords: ['claude', 'codex', 'gemini', 'new chat', 'model'] },
    'notifications.agentSound': { keywords: ['sound', 'chime', 'audio', 'beep'] },
    'notifications.onlyWhenUnfocused': { keywords: ['sound', 'focus', 'background'] },
    'voice.enabled': { keywords: ['microphone', 'speech', 'voice commands'] },
    'voice.language': { keywords: ['speech', 'locale', 'language'] },
    'voice.readAloud': { keywords: ['speech', 'speaker', 'sound', 'mute', 'silence'] },
    'agentFlow.aiFace': { keywords: ['video call', 'avatar', 'robot'] },
    'agentFlow.aiRobot': { keywords: ['video call', 'avatar', 'color'] },
    'agentData.sceneSelection': { keywords: ['claude', 'agent', 'mcp', 'selected', 'click', 'privacy'] },
    'agentData.agentTurns': { keywords: ['claude', 'agent', 'mcp', 'turn', 'changes', 'privacy'] },
    'agentData.metrics': { keywords: ['claude', 'agent', 'mcp', 'hotspots', 'complexity', 'privacy'] },
    'analysis.excludedFolders': { keywords: ['exclude', 'ignore', 'skip', 'directories'] },
};

/** The setting with the editor's hints filled in where the schema leaves them out. */
export function withHints<T extends SettingDefinition>(setting: T): T {
    const hint = HINTS[setting.key];
    if (!hint) {
        return setting;
    }
    const merged: Record<string, unknown> = { ...setting };
    if (hint.keywords && !setting.keywords) { merged['keywords'] = hint.keywords; }
    if (hint.requiresReload !== undefined && setting.requiresReload === undefined) { merged['requiresReload'] = hint.requiresReload; }
    if (hint.unit && setting.type === 'number' && setting.unit === undefined) { merged['unit'] = hint.unit; }
    if (hint.control && setting.type === 'enum' && setting.control === undefined) { merged['control'] = hint.control; }
    return merged as T;
}
