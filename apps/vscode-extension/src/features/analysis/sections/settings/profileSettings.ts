import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { type AnalysisConfiguration, DEFAULT_ANALYSIS_CONFIGURATION } from '../../../../core/analysis/configuration/analysisConfiguration';
import type { AnalysisConfigurationStorage } from '../../../../core/analysis/configuration/analysisConfigurationStorage';
import { SessionWatcherManager } from '../../../../core/analysis/watchers/sessionWatcherManager';
import { asRecord } from '../../../../core/common/jsonRecord';
import { type AnalysisSetting, errorText, settingCommand, settingRow, type SettingRowSpec } from './settingModel';

interface StoredProfileItem extends vscode.QuickPickItem {
    profilePath: string;
}

/** The rows under Profile Configuration; each one runs the command of its name. */
const ROWS: readonly SettingRowSpec[] = [
    {
        label: 'Reset to Defaults',
        icon: ['debug-restart', 'charts.red'],
        tooltip: 'Reset all analysis settings to default values',
        description: 'Restore factory defaults',
        contextValue: 'resetToDefaults',
        command: ['codeXR.analysis.resetToDefaults', 'Reset to Default Values'],
    },
    {
        label: 'Save Profile',
        icon: ['save', 'charts.green'],
        tooltip: 'Save current configuration as a named profile',
        description: 'Create new profile',
        contextValue: 'saveProfile',
        command: ['codeXR.analysis.saveProfile', 'Save Current Configuration as Profile'],
    },
    {
        label: 'Load Profile',
        icon: ['folder-opened', 'charts.blue'],
        tooltip: 'Load a previously saved configuration profile',
        description: 'Restore saved profile',
        contextValue: 'loadProfile',
        command: ['codeXR.analysis.loadProfile', 'Load Configuration Profile'],
    },
    {
        label: 'Delete Profile',
        icon: ['trash', 'charts.red'],
        tooltip: 'Delete a previously saved configuration profile',
        description: 'Remove saved profile',
        contextValue: 'deleteProfile',
        command: ['codeXR.analysis.deleteProfile', 'Delete Configuration Profile'],
    },
];

/** The four profile actions; each one asks first and says what it did. */
class ProfileActions {
    constructor(private readonly storage: AnalysisConfigurationStorage, private readonly profilesDir: string) {}

    /** Saves the settings and hands them to the analyses that are running. */
    private async apply(configuration: Partial<AnalysisConfiguration>): Promise<void> {
        await this.storage.updateConfiguration(configuration);
        await SessionWatcherManager.refreshActiveWatcherConfigurations();
    }

    async reset(): Promise<void> {
        const answer = await vscode.window.showWarningMessage(
            'This will reset all analysis settings to their default values. Are you sure?',
            'Reset to Defaults',
            'Cancel',
        );
        if (answer === 'Reset to Defaults') {
            await this.apply(DEFAULT_ANALYSIS_CONFIGURATION);
            void vscode.window.showInformationMessage('Analysis settings reset to default values');
        }
    }

    async save(): Promise<void> {
        const profileName = await vscode.window.showInputBox({
            prompt: 'Enter a name for this configuration profile',
            placeHolder: 'e.g., "My Custom Setup", "Project A Settings"',
            validateInput: (value) => {
                if (!value || value.trim().length === 0) {
                    return 'Profile name cannot be empty';
                }
                return /[/\\:]/.test(value) ? 'Profile name cannot contain special characters (/, \\, :)' : null;
            },
        });
        if (!profileName) {
            return;
        }

        const name = profileName.trim();
        const profilePath = path.join(this.profilesDir, `${name}.json`);
        if (fs.existsSync(profilePath)) {
            const answer = await vscode.window.showWarningMessage(
                `A profile named "${profileName}" already exists. Do you want to overwrite it?`,
                'Overwrite',
                'Cancel',
            );
            if (answer !== 'Overwrite') {
                return;
            }
        }
        fs.mkdirSync(this.profilesDir, { recursive: true });
        fs.writeFileSync(profilePath, JSON.stringify({
            name,
            savedAt: new Date().toISOString(),
            version: '1.0',
            configuration: await this.storage.loadConfiguration(),
        }, null, 2));
        void vscode.window.showInformationMessage(`Configuration profile "${profileName}" saved successfully`);
    }

    /** Asks for a profile and for a confirmation; undefined when there is none or the person cancels. */
    private async pickProfile(
        texts: { placeHolder: string; title: string; confirm: string; question(label: string): string },
    ): Promise<StoredProfileItem | undefined> {
        const profiles = listProfiles(this.profilesDir);
        if (profiles.length === 0) {
            void vscode.window.showInformationMessage('No saved profiles found');
            return undefined;
        }
        const picked = await vscode.window.showQuickPick(profiles, { placeHolder: texts.placeHolder, title: texts.title });
        if (!picked) {
            return undefined;
        }
        const answer = await vscode.window.showWarningMessage(texts.question(picked.label), texts.confirm, 'Cancel');
        return answer === texts.confirm ? picked : undefined;
    }

    async load(): Promise<void> {
        const picked = await this.pickProfile({
            placeHolder: 'Select a configuration profile to load',
            title: 'Load Configuration Profile',
            confirm: 'Load Profile',
            question: (label) => `This will replace your current configuration with "${label}". Are you sure?`,
        });
        if (picked) {
            const configuration = asRecord(JSON.parse(fs.readFileSync(picked.profilePath, 'utf8'))?.configuration);
            if (!configuration) {
                throw new Error(`"${picked.label}" holds no configuration`);
            }
            await this.apply(configuration);
            void vscode.window.showInformationMessage(`Configuration profile "${picked.label}" loaded successfully`);
        }
    }

    async remove(): Promise<void> {
        const picked = await this.pickProfile({
            placeHolder: 'Select a configuration profile to delete',
            title: 'Delete Configuration Profile',
            confirm: 'Delete Profile',
            question: (label) => `Are you sure you want to delete the profile "${label}"? This action cannot be undone.`,
        });
        if (picked) {
            fs.unlinkSync(picked.profilePath);
            void vscode.window.showInformationMessage(`Configuration profile "${picked.label}" deleted successfully`);
        }
    }
}

/** Reset the analysis settings, or keep them in named profiles (one JSON file each in the global storage). */
export function profileSetting(storage: AnalysisConfigurationStorage, context: Pick<vscode.ExtensionContext, 'globalStorageUri'>): AnalysisSetting {
    const actions = new ProfileActions(storage, path.join(context.globalStorageUri.fsPath, 'analysis_settings'));

    return {
        row: () => settingRow({
            label: 'Profile Configuration',
            icon: ['account', 'charts.blue'],
            tooltip: 'Manage analysis configuration profiles',
            description: 'Save, load, reset, and delete configuration profiles',
            contextValue: 'profileConfigurationSetting',
            opens: true,
        }),
        children: {
            of: 'profileConfigurationSetting',
            rows: async () => ROWS.map(settingRow),
        },
        commands: (refresh) => ([
            ['codeXR.analysis.resetToDefaults', 'Reset analysis settings to default values', 'reset to defaults', () => actions.reset()],
            ['codeXR.analysis.saveProfile', 'Save current configuration as a named profile', 'save profile', () => actions.save()],
            ['codeXR.analysis.loadProfile', 'Load a previously saved configuration profile', 'load profile', () => actions.load()],
            ['codeXR.analysis.deleteProfile', 'Delete a previously saved configuration profile', 'delete profile', () => actions.remove()],
        ] as const).map(([id, description, action, run]) => settingCommand({
            id,
            description,
            failure: (error) => `Failed to ${action}: ${errorText(error)}`,
            run: () => run().finally(refresh),
        })),
    };
}

/** The saved profiles; a corrupt file is listed as such. */
function listProfiles(profilesDir: string): StoredProfileItem[] {
    if (!fs.existsSync(profilesDir)) {
        return [];
    }
    return fs.readdirSync(profilesDir).filter((file) => file.endsWith('.json')).map((file) => {
        const profilePath = path.join(profilesDir, file);
        const fileName = file.replace('.json', '');
        try {
            const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
            return {
                label: profile.name || fileName,
                description: `Saved: ${new Date(profile.savedAt).toLocaleString()}`,
                detail: `Version: ${profile.version || 'Unknown'}`,
                profilePath,
            };
        } catch {
            return { label: fileName, description: 'Invalid profile data', detail: 'This profile may be corrupted', profilePath };
        }
    });
}
