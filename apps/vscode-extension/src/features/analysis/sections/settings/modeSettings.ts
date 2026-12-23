import * as vscode from 'vscode';
import type { AnalysisConfigurationStorage } from '../../../../core/analysis/configuration/analysisConfigurationStorage';
import type { AnalysisDirectoryMode, AutoAnalysisDelay, AutoAnalysisDelayConfig } from '../../../../core/analysis/configuration/analysisConfiguration';
import { SessionWatcherManager } from '../../../../core/analysis/watchers/sessionWatcherManager';
import { type AnalysisSetting, errorText, settingCommand, settingRow } from './settingModel';

/** File mode, directory mode, theme, and when an open analysis runs again. */

export function fileModeSetting(storage: AnalysisConfigurationStorage): AnalysisSetting {
    const id = 'codeXR.analysis.toggleAnalysisFileMode';
    return {
        async row() {
            const mode = await storage.getAnalysisFileMode();
            const xr = mode === 'XR';
            return settingRow({
                label: xr ? 'Analysis File with Immersive VR/AR' : 'Analysis File with Standard Experience',
                icon: xr ? ['vr', 'charts.purple'] : ['file-code', 'charts.green'],
                tooltip: `Click to switch between analysis modes. Current: ${xr ? 'Immersive VR/AR experience for detailed analysis' : 'Standard panel for quick review'}`,
                description: mode,
                contextValue: 'analysisFileModeSetting',
                command: [id, 'Toggle Analysis File Mode'],
                type: 'analysis-result',
            });
        },
        commands: (refresh) => [settingCommand({
            id,
            description: 'Toggle analysis file mode between XR and LivePanel',
            errorMessage: 'Failed to toggle analysis file mode',
            failure: (error) => `Failed to toggle analysis file mode: ${error}`,
            async run() {
                const mode = await storage.getAnalysisFileMode() === 'XR' ? 'LivePanel' : 'XR';
                await storage.setAnalysisFileMode(mode);
                void vscode.window.showInformationMessage(`Analysis File mode switched to: ${mode}`, { modal: false });
                refresh();
            },
        })],
    };
}

interface DirectoryModeTexts {
    rowLabel: string;
    current: string;
    /** The quick-pick row, and the mode's name in the confirmation. */
    name: string;
    pickDescription: string;
    pickDetail: string;
}

/** In the order of the quick pick. */
const DIRECTORY_MODES: Readonly<Record<AnalysisDirectoryMode, DirectoryModeTexts>> = {
    LivePanel: {
        rowLabel: 'Analysis Directory with Standard Experience',
        current: 'Standard panel for quick directory review',
        name: 'LivePanel',
        pickDescription: 'Standard Experience',
        pickDetail: 'Quick directory analysis with standard UI panel',
    },
    LivePanelDeep: {
        rowLabel: 'Analysis Directory with Deep Standard Experience',
        current: 'Deep standard panel with recursive directory analysis',
        name: 'LivePanel Deep',
        pickDescription: 'Standard Experience (Recursive)',
        pickDetail: 'Deep recursive directory analysis with standard UI panel',
    },
    XR: {
        rowLabel: 'Analysis Directory with Immersive VR/AR',
        current: 'Immersive VR/AR experience for directory analysis',
        name: 'XR',
        pickDescription: 'Immersive VR/AR',
        pickDetail: 'Immersive VR/AR experience for directory analysis',
    },
    XRDeep: {
        rowLabel: 'Analysis Directory with Deep Immersive VR/AR',
        current: 'Deep immersive VR/AR experience with recursive directory analysis',
        name: 'XR Deep',
        pickDescription: 'Immersive VR/AR (Recursive)',
        pickDetail: 'Deep recursive directory analysis with immersive VR/AR experience',
    },
};

export function directoryModeSetting(storage: AnalysisConfigurationStorage): AnalysisSetting {
    const id = 'codeXR.analysis.selectAnalysisDirectoryMode';
    return {
        async row() {
            const mode = await storage.getAnalysisDirectoryMode();
            const texts: DirectoryModeTexts | undefined = DIRECTORY_MODES[mode];
            return settingRow({
                label: texts?.rowLabel ?? 'Analysis Directory with Unknown Mode',
                icon: mode.startsWith('LivePanel') ? ['folder', 'charts.green'] : ['vr', 'charts.purple'],
                tooltip: `Click to select directory analysis mode. Current: ${texts?.current ?? 'Unknown analysis mode'}`,
                description: mode,
                contextValue: 'analysisDirectoryModeSetting',
                command: [id, 'Select Analysis Directory Mode'],
                type: 'analysis-result',
            });
        },
        commands: (refresh) => [settingCommand({
            id,
            description: 'Select between LivePanel, LivePanelDeep, XR, and XRDeep modes for directory analysis',
            failure: (error) => `Failed to select directory analysis mode: ${errorText(error)}`,
            async run() {
                const modes = Object.entries(DIRECTORY_MODES) as [AnalysisDirectoryMode, DirectoryModeTexts][];
                const picked = await vscode.window.showQuickPick(modes.map(([mode, texts]) => ({
                    label: ` ${texts.name}`,
                    description: texts.pickDescription,
                    detail: texts.pickDetail,
                    mode,
                })), {
                    title: 'Select Directory Analysis Mode',
                    placeHolder: 'Choose how to analyze directories...',
                    matchOnDescription: true,
                    matchOnDetail: true,
                });
                if (!picked) {
                    return;
                }
                await storage.setAnalysisDirectoryMode(picked.mode);
                void vscode.window.showInformationMessage(`Directory analysis mode set to: ${DIRECTORY_MODES[picked.mode].name}`, 'OK');
                refresh();
            },
        })],
    };
}

export function viewThemeSetting(storage: AnalysisConfigurationStorage): AnalysisSetting {
    const id = 'codeXR.analysis.toggleViewTheme';
    return {
        async row() {
            const theme = await storage.getViewTheme();
            const dark = theme === 'Dark';
            return settingRow({
                label: `Visual Theme: ${dark ? 'Dark' : 'Light'} Mode`,
                icon: ['color-mode', dark ? 'charts.blue' : 'charts.yellow'],
                tooltip: `Click to switch between dark and light visual themes. Current: ${theme} mode for better ${dark ? 'night coding' : 'daylight visibility'}`,
                description: theme,
                contextValue: 'viewThemeSetting',
                command: [id, 'Toggle View Theme'],
                type: 'analysis-result',
            });
        },
        commands: (refresh) => [settingCommand({
            id,
            description: 'Toggle View Theme between Dark and Light',
            failure: (error) => `Failed to toggle view theme: ${error}`,
            async run() {
                const theme = await storage.getViewTheme() === 'Dark' ? 'Light' : 'Dark';
                await storage.setViewTheme(theme);
                void vscode.window.showInformationMessage(`View theme switched to: ${theme}`, { modal: false });
                refresh();
            },
        })],
    };
}

export function autoAnalysisEnabledSetting(storage: AnalysisConfigurationStorage, context: vscode.ExtensionContext): AnalysisSetting {
    const id = 'codeXR.analysis.toggleAutoAnalysisEnabled';
    return {
        async row() {
            const enabled = await storage.getAutoAnalysisEnabled();
            const state = enabled ? 'Enabled' : 'Disabled';
            return settingRow({
                label: `Auto-Analysis: ${state}`,
                icon: enabled ? ['play', 'charts.green'] : ['debug-pause', 'charts.orange'],
                tooltip: `Click to ${enabled ? 'disable' : 'enable'} auto-analysis (watchers and debounce time). Current: ${state}`,
                description: state,
                contextValue: 'autoAnalysisEnabledSetting',
                command: [id, 'Toggle Auto-Analysis'],
                type: 'analysis-result',
            });
        },
        commands: (refresh) => [settingCommand({
            id,
            description: 'Toggle Auto-Analysis Enabled/Disabled state',
            failure: (error) => `Failed to toggle auto-analysis state: ${error}`,
            async run() {
                const enabled = !await storage.getAutoAnalysisEnabled();
                await storage.setAutoAnalysisEnabled(enabled);
                void vscode.window.showInformationMessage(enabled
                    ? 'Auto-Analysis enabled - watchers and debounce time are now active'
                    : 'Auto-Analysis disabled - watchers and debounce time are paused');
                await SessionWatcherManager.refreshActiveWatcherConfigurations(context);
                refresh();
            },
        })],
    };
}

const MAX_CUSTOM_DELAY_MS = 20000;

const DELAYS: readonly (vscode.QuickPickItem & { value: AutoAnalysisDelay })[] = [
    { label: 'Real Time (0s)', description: 'Instant analysis as you type', detail: 'No delay - immediate response', value: 'RealTime' },
    { label: '1 Second', description: 'Short delay for quick feedback', detail: '1000ms delay', value: '1s' },
    { label: '3 Seconds', description: 'Balanced delay for most users', detail: '3000ms delay', value: '3s' },
    { label: '5 Seconds', description: 'Longer delay for complex analysis', detail: '5000ms delay', value: '5s' },
    { label: '10 Seconds', description: 'Maximum predefined delay', detail: '10000ms delay', value: '10s' },
    { label: 'Custom Value...', description: 'Set your own delay (0-20000ms)', detail: 'Enter custom milliseconds', value: 'Custom' },
];

function delayText(delay: AutoAnalysisDelayConfig): string {
    return delay.type === 'Custom' ? `Custom: ${delay.customMs || 0}ms` : delay.type;
}

function delayIcon(type: AutoAnalysisDelay): [string, string] {
    switch (type) {
        case 'RealTime': return ['zap', 'charts.green'];
        case 'Custom': return ['settings', 'charts.purple'];
        default: return ['clock', 'charts.blue'];
    }
}

/** The delay typed by the person, or undefined when they cancel. */
async function askCustomDelay(): Promise<number | undefined> {
    const input = await vscode.window.showInputBox({
        prompt: 'Enter custom auto-analysis delay in milliseconds (0-20000)',
        placeHolder: '1000',
        validateInput: (value) => {
            const milliseconds = parseInt(value);
            if (isNaN(milliseconds)) {
                return 'Please enter a valid number';
            }
            return milliseconds < 0 || milliseconds > MAX_CUSTOM_DELAY_MS
                ? 'Delay must be between 0 and 20000 milliseconds (20 seconds)'
                : null;
        },
    });
    return input === undefined ? undefined : parseInt(input);
}

export function autoAnalysisDelaySetting(storage: AnalysisConfigurationStorage, context: vscode.ExtensionContext): AnalysisSetting {
    const id = 'codeXR.analysis.selectAutoAnalysisDelay';

    async function save(delay: Omit<AutoAnalysisDelayConfig, 'autoAnalysisEnabled'>, failed: string): Promise<boolean> {
        try {
            await storage.setAutoAnalysisDelay({ ...delay, autoAnalysisEnabled: await storage.getAutoAnalysisEnabled() });
            await SessionWatcherManager.refreshActiveWatcherConfigurations(context);
            return true;
        } catch (error) {
            void vscode.window.showErrorMessage(`${failed}: ${error}`);
            return false;
        }
    }

    return {
        async row() {
            const delay = await storage.getAutoAnalysisDelay();
            const text = delayText(delay);
            return settingRow({
                label: `Debounce Time: ${text}`,
                icon: delayIcon(delay.type),
                tooltip: `Click to select delay between code changes and analysis trigger. Current: ${text}`,
                description: text,
                contextValue: 'autoAnalysisDelaySetting',
                command: [id, 'Select Debounce Time'],
                type: 'analysis-result',
            });
        },
        commands: (refresh) => [settingCommand({
            id,
            description: 'Select Auto-Analysis Delay from options',
            failure: (error) => `Failed to select auto-analysis delay: ${error}`,
            async run() {
                const picked = await vscode.window.showQuickPick(DELAYS, {
                    placeHolder: 'Select auto-analysis delay timing',
                    title: 'Auto-Analysis Delay Configuration',
                    matchOnDescription: true,
                    matchOnDetail: true,
                });
                if (!picked) {
                    return;
                }
                const customMs = picked.value === 'Custom' ? await askCustomDelay() : undefined;
                if (picked.value === 'Custom' && customMs === undefined) {
                    return;
                }
                const saved = await save({ type: picked.value, customMs }, customMs === undefined
                    ? `Failed to set auto-analysis delay to ${picked.value}`
                    : 'Failed to set custom auto-analysis delay');
                if (!saved) {
                    return;
                }
                void vscode.window.showInformationMessage(customMs === undefined
                    ? `Auto-analysis delay set to: ${picked.value}`
                    : `Auto-analysis delay set to custom: ${customMs}ms`, { modal: false });
                refresh();
            },
        })],
    };
}
