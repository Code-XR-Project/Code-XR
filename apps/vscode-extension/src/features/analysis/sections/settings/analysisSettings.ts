import type * as vscode from 'vscode';
import { AnalysisConfigurationStorage } from '../../../../core/analysis/configuration/analysisConfigurationStorage';
import { XRFieldSchemaService } from '../../../../core/analysis/python/xrFieldSchemaService';
import type { ExtensionCommandRegistration } from '../../../../platform/commands/commandRegistry';
import { chartTypeSetting } from './chartTypeSettings';
import { dimensionMappingSetting } from './dimensionMappingSettings';
import { filesByLanguageSortingSetting } from './filesByLanguageSortingSetting';
import { createFirstViewItem } from './first-view/firstView';
import { getFirstViewCommandRegistrations } from './first-view/firstViewCommands';
import {
    autoAnalysisDelaySetting,
    autoAnalysisEnabledSetting,
    directoryModeSetting,
    fileModeSetting,
    viewThemeSetting,
} from './modeSettings';
import { profileSetting } from './profileSettings';
import type { AnalysisSetting } from './settingModel';

/** Every setting of the subsection, in the order of its rows. A new setting is one more line here. */
export function createAnalysisSettings(context: vscode.ExtensionContext): AnalysisSetting[] {
    const storage = AnalysisConfigurationStorage.getInstance(context);
    const schema = XRFieldSchemaService.getInstance(context);
    return [
        fileModeSetting(storage),
        directoryModeSetting(storage),
        // #1217: what an analysis opens on, and whether it opens
        { row: createFirstViewItem, commands: getFirstViewCommandRegistrations },
        viewThemeSetting(storage),
        chartTypeSetting('file', storage),
        chartTypeSetting('directory', storage),
        dimensionMappingSetting('file', storage, schema),
        dimensionMappingSetting('directory', storage, schema),
        autoAnalysisDelaySetting(storage, context),
        autoAnalysisEnabledSetting(storage, context),
        filesByLanguageSortingSetting(storage),
        profileSetting(storage, context),
    ];
}

export function getAnalysisSettingsCommandRegistrations(context: vscode.ExtensionContext, refresh: () => void): ExtensionCommandRegistration[] {
    return createAnalysisSettings(context).flatMap((setting) => setting.commands(refresh));
}
