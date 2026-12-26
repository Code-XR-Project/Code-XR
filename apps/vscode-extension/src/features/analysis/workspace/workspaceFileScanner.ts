/**
 * The files of a workspace grouped by programming language, and each language's icon.
 * The scan itself is in workspaceSnapshotService.ts.
 */

import * as vscode from 'vscode';
import { LanguageInfo } from '../../../core/analysis/languages/languageMetadata';

export interface FilesByLanguage {
    [languageName: string]: {
        language: LanguageInfo;
        files: string[];
    };
}

export class WorkspaceFileScanner {
    /**
     * Get icon URI for a programming language.
     */
    static getLanguageIconUri(context: vscode.ExtensionContext, languageName: string): vscode.Uri {
        const iconMapping: { [key: string]: string } = {
            'Python': 'python.svg',
            'JavaScript': 'javascript.svg',
            'TypeScript': 'typescript.svg',
            'Java': 'java.svg',
            'C': 'c.svg',
            'C++': 'cplusplus.svg',
            'C#': 'csharp.svg',
            'Go': 'go.svg',
            'Ruby': 'ruby.svg',
            'PHP': 'php.svg',
            'Swift': 'swift.svg',
            'Kotlin': 'kotlin.svg',
            'Scala': 'scala.svg',
            'Lua': 'lua.svg',
            'Perl': 'perl.svg',
            'Erlang': 'erlang.svg',
            'Fortran': 'fortran.svg',
            'Objective-C': 'objectivec.svg',
            'Solidity': 'solidity.svg',
            'TTCN-3': 'ttcn3.svg',
            'Vue': 'vuejs.svg',
            'Zig': 'zig.svg',
            'Rust': 'rust.svg',
            'HTML': 'html5.svg',
            'GDScript': 'godot.svg',
        };

        const iconFileName = iconMapping[languageName] || 'default.svg';
        return vscode.Uri.joinPath(context.extensionUri, 'resources', 'languages_icons', 'color', iconFileName);
    }
}
