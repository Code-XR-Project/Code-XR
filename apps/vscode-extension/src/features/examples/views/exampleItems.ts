import * as vscode from 'vscode';

/**
 * Example icons utility
 */
export class ExampleIcons {
    /**
     * Get appropriate icon for example category
     */
    public static getExampleIcon(category: string): vscode.ThemeIcon {
        switch (category.toLowerCase()) {
            case 'pie':
                return new vscode.ThemeIcon('pie-chart');
            case 'bar-chart':
            case 'barsmap':
                return new vscode.ThemeIcon('graph');
            case 'bubble-chart':
                return new vscode.ThemeIcon('circle-large-outline');
            case 'cylinder-chart':
            case 'cylindermap-chart':
                return new vscode.ThemeIcon('package');
            case 'mix':
                return new vscode.ThemeIcon('combine');
            default:
                return new vscode.ThemeIcon('file-code');
        }
    }
}
