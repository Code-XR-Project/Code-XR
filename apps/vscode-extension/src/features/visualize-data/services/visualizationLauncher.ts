import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { BabiaChartRegistry } from '../../../core/charts/chartRegistry';
import { VisualizeDataStateManager, VisualizeDataState } from '../model/visualizeDataState';
import { JsonFieldAnalyzer } from './jsonFieldAnalyzer';
import { copyJsonAsUtf8, prepareRowsForScene } from './jsonText';
import { DimensionMapping } from '../../../core/charts/chartModels';
import type { XRFieldKindMap, XRFieldTypeMap } from '../../../core/charts/xrFieldModels';
import { readXRSceneCompanions } from '../../../core/analysis/scene-assets/sceneAssets';
import { generateNonce } from '../../../shared/nonceGenerator';
import { TemplateProcessor } from '../../../core/charts/processing/templateProcessor';
import { launchServerWithFile } from '../../../core/server/launchServerWithFile';
import { getLogger } from '../../../platform/logging/sink';

const logger = getLogger('VISUALIZATION_LAUNCHER');

/**
 * Visualization Launcher
 * Manages visualization creation and launching using centralized template processing
 */
export class VisualizationLauncher {
    private stateManager: VisualizeDataStateManager;

    constructor(private context: vscode.ExtensionContext) {
        logger.debug('VISUALIZE_DATA: Action handler initialized');
        this.stateManager = VisualizeDataStateManager.getInstance(context);
    }

    /**
     * Handle chart type selection
     */
    public async handleChartType(): Promise<void> {
        logger.debug('VISUALIZE_DATA: Chart type action triggered');
        
        try {
            // Get available charts from BabiaXR registry
            const chartRegistry = BabiaChartRegistry.getInstance();
            const availableCharts = chartRegistry.getAllCharts();
            
            if (availableCharts.length === 0) {
                logger.error('BABIA-TEMPLATES: No chart types found in registry');
                void vscode.window.showErrorMessage('No chart templates available');
                return;
            }

            // Create quick pick items for available charts
            const quickPickItems: (vscode.QuickPickItem & { chart: any })[] = availableCharts.map(chart => ({
                label: chart.name,
                description: chart.description,
                detail: `Category: ${chart.category} | Dimensions: ${chart.dimensions.map(d => d.name).join(', ')}`,
                chart: chart
            }));

            // Show quick pick
            const selectedItem = await vscode.window.showQuickPick(quickPickItems, {
                placeHolder: 'Select a chart type for visualization',
                title: 'BabiaXR Chart Type Selection'
            });

            if (selectedItem && selectedItem.chart) {
                const selectedChart = selectedItem.chart;
                
                // Update state with selected chart
                this.stateManager.updateSelectedChart(selectedChart);
                
                // Trigger tree refresh to update display
                void vscode.commands.executeCommand('codexr.servers.refresh');
                
                logger.debug(() => `BABIA-TEMPLATES: Chart type selected: ${selectedChart.name}`);
                void vscode.window.showInformationMessage(`Chart type selected: ${selectedChart.name}`);
            } else {
                logger.debug('BABIA-TEMPLATES: Chart type selection cancelled');
            }
        } catch (error) {
            logger.error('VISUALIZE_DATA: Error in chart type action:', error);
            void vscode.window.showErrorMessage(`Failed to handle chart type: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Handle JSON file selection
     */
    public async handleSelectJson(): Promise<void> {
        logger.debug('VISUALIZE_DATA: Select JSON action triggered');
        
        try {
            const options: vscode.OpenDialogOptions = {
                canSelectMany: false,
                openLabel: 'Select JSON File',
                filters: {
                    'JSON files': ['json']
                },
                title: 'Select JSON Data File for Visualization'
            };

            const fileUri = await vscode.window.showOpenDialog(options);
            
            if (fileUri?.[0]) {
                const filePath = fileUri[0].fsPath;
                const fileName = path.basename(filePath);
                
                // Analyze JSON file to extract field information
                logger.debug(() => `BABIA-TEMPLATES: Starting JSON analysis for ${fileName}`);
                const jsonAnalysis = await JsonFieldAnalyzer.analyzeJsonFile(filePath);
                
                if (jsonAnalysis.success) {
                    logger.debug(() => `BABIA-TEMPLATES: JSON analysis successful - found ${jsonAnalysis.fields.length} fields`);
                    
                    // Update state with selected JSON and analysis
                    this.stateManager.updateSelectedJson(filePath, fileName);
                    this.stateManager.updateJsonAnalysis(jsonAnalysis);
                    
                    // Trigger tree refresh to update display
                    void vscode.commands.executeCommand('codexr.servers.refresh');
                    
                    logger.debug(() => `BABIA-TEMPLATES: JSON file selected: ${fileName} (${filePath})`);
                    void vscode.window.showInformationMessage(`JSON file selected: ${fileName} (${jsonAnalysis.fields.length} fields found)`);
                } else {
                    logger.error(`BABIA-TEMPLATES: JSON analysis failed: ${jsonAnalysis.error}`);
                    void vscode.window.showErrorMessage(`Failed to analyze JSON file: ${jsonAnalysis.error}`);
                }
            } else {
                logger.debug('BABIA-TEMPLATES: No JSON file selected');
            }
        } catch (error) {
            logger.error('VISUALIZE_DATA: Error in select JSON action:', error);
            void vscode.window.showErrorMessage(`Failed to select JSON file: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Handle dimension mapping configuration (informational only)
     */
    public async handleDimensionMapping(): Promise<void> {
        logger.debug('DIMENSION-MAPPING: Dimension mapping overview requested');
        
        try {
            const state = this.stateManager.getState();
            
            if (!state.selectedChart) {
                void vscode.window.showWarningMessage('Please select a chart type first');
                return;
            }
            
            if (!state.jsonAnalysis) {
                void vscode.window.showWarningMessage('Please select a JSON file first');
                return;
            }
            
            // Show dimension mapping status overview
            const requiredDimensions = state.selectedChart.dimensions.filter(d => d.required);
            const mappedDimensions = state.dimensionMappings.length;
            const totalDimensions = state.selectedChart.dimensions.length;
            
            let message = `Chart: ${state.selectedChart.name}\n`;
            message += `Dimensions: ${mappedDimensions}/${totalDimensions} configured\n`;
            message += `Required: ${requiredDimensions.map(d => d.name).join(', ')}\n`;
            message += `Available fields: ${state.jsonAnalysis.fields.length}`;
            
            // Check for duplicate fields
            const duplicateFields = this.findDuplicateFields(state);
            if (duplicateFields.length > 0) {
                message += `\nWarning: Duplicate field usage: ${duplicateFields.join(', ')}`;
            }
            
            void vscode.window.showInformationMessage(`Dimension Mapping Status:\n${message}`);
            
        } catch (error) {
            logger.error('DIMENSION-MAPPING: Error in dimension mapping overview:', error);
            void vscode.window.showErrorMessage(`Failed to show dimension mapping overview: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Find fields that are used in multiple dimension mappings
     */
    private findDuplicateFields(state: VisualizeDataState): string[] {
        const fieldCounts = new Map<string, number>();
        
        state.dimensionMappings.forEach((mapping: DimensionMapping) => {
            const count = fieldCounts.get(mapping.dataField) || 0;
            fieldCounts.set(mapping.dataField, count + 1);
        });
        
        return Array.from(fieldCounts.entries())
            .filter(([_, count]) => count > 1)
            .map(([field, _]) => field);
    }

    /** The first mapping that feeds `fieldName` to a dimension other than `exceptDimension`. */
    private mappingUsing(state: VisualizeDataState, fieldName: string, exceptDimension: string): DimensionMapping | undefined {
        return state.dimensionMappings.find(mapping =>
            mapping.dataField === fieldName && mapping.dimension !== exceptDimension
        );
    }

    /**
     * Handle dimension field mapping for a specific dimension
     */
    public async handleDimensionFieldMapping(dimensionName: string): Promise<void> {
        logger.debug(() => `DIMENSION-MAPPING: Field mapping for dimension '${dimensionName}' triggered`);
        
        try {
            const state = this.stateManager.getState();
            
            if (!state.selectedChart || !state.jsonAnalysis) {
                void vscode.window.showWarningMessage('Please select a chart type and JSON file first');
                return;
            }
            
            // Find the dimension definition
            const dimension = state.selectedChart.dimensions.find(d => d.name === dimensionName);
            if (!dimension) {
                void vscode.window.showErrorMessage(`Dimension '${dimensionName}' not found in chart`);
                return;
            }
            
            // Get available fields for this dimension type
            const availableFields = JsonFieldAnalyzer.getFieldsForDimensionType(
                state.jsonAnalysis,
                dimension.dataType === 'count' || dimension.dataType === 'ratio' ? 'numeric' : dimension.dataType,
            );
            
            if (availableFields.length === 0) {
                const typeInfo = dimension.dataType === 'numeric' ? 'numeric fields' : 'fields';
                void vscode.window.showWarningMessage(`No ${typeInfo} available for dimension '${dimension.name}'`);
                return;
            }
            
            // Create QuickPick items with duplicate field indicators
            const quickPickItems = availableFields.map(field => {
                const displayInfo = JsonFieldAnalyzer.formatFieldForDisplay(field);
                const isAlreadyUsed = !!this.mappingUsing(state, field.name, dimensionName);

                let label = displayInfo.label;
                let description = displayInfo.description;
                
                if (isAlreadyUsed) {
                    label += ' (warning)';
                    description += ' (already used in another dimension)';
                }
                
                return {
                    label: label,
                    description: description,
                    detail: displayInfo.detail,
                    field: field
                };
            });
            
            // Show QuickPick
            const selectedItem = await vscode.window.showQuickPick(quickPickItems, {
                placeHolder: `Select field for ${dimension.name} (${dimension.dataType === 'numeric' ? 'numeric only' : 'any value'})`,
                title: `Map Dimension: ${dimension.name}`,
                matchOnDescription: true,
                matchOnDetail: true
            });
            
            if (selectedItem) {
                // Check if field is already used and warn user
                const existingMapping = this.mappingUsing(state, selectedItem.field.name, dimensionName);

                if (existingMapping) {
                    logger.debug(() => `DIMENSION-MAPPING: Warning - Field '${selectedItem.field.name}' is already mapped to dimension '${existingMapping.dimension}'`);

                    const proceed = await vscode.window.showWarningMessage(
                        `Field '${selectedItem.field.name}' is already used for dimension '${existingMapping.dimension}'. Continue?`,
                        'Yes, Continue',
                        'Cancel'
                    );
                    
                    if (proceed !== 'Yes, Continue') {
                        logger.debug(`DIMENSION-MAPPING: Duplicate field mapping cancelled by user`);
                        return;
                    }
                }
                
                // Update dimension mapping
                this.stateManager.updateSingleDimensionMapping(dimensionName, selectedItem.field.name);
                
                // Trigger tree refresh
                void vscode.commands.executeCommand('codexr.servers.refresh');
                
                logger.debug(() => `DIMENSION-MAPPING: Mapped dimension '${dimensionName}' to field '${selectedItem.field.name}'`);
                void vscode.window.showInformationMessage(`Mapped ${dimension.name} to field: ${selectedItem.field.name}`);
            } else {
                logger.debug(() => `DIMENSION-MAPPING: Field mapping for dimension '${dimensionName}' cancelled`);
            }
            
        } catch (error) {
            logger.error(`DIMENSION-MAPPING: Error in field mapping for dimension '${dimensionName}':`, error);
            void vscode.window.showErrorMessage(`Failed to map dimension field: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Handle visualization launch
     */
    public async handleLaunchVisualization(): Promise<void> {
        logger.debug('VISUALIZE_DATA: Launch visualization action triggered');
        
        try {
            const state = this.stateManager.getState();
            
            // Check if ready to launch (icon should already be showing correct state)
            if (!state.isReadyToLaunch) {
                const missingItems = [];
                if (!state.selectedChart) {
                    missingItems.push('Chart Type');
                }
                if (!state.selectedJsonPath) {
                    missingItems.push('JSON File');
                }
                if (!state.isDimensionMappingConfigured) {
                    missingItems.push('Dimension Mapping');
                }
                
                void vscode.window.showWarningMessage(
                    `Cannot launch visualization. Please configure: ${missingItems.join(', ')}`
                );
                return;
            }

            // Get visualization name from user
            const visualizationName = await vscode.window.showInputBox({
                prompt: 'Enter a name for your visualization',
                placeHolder: 'e.g., ventas, sales_analysis',
                value: 'my_visualization',
                validateInput: (value) => {
                    if (!value || value.trim().length === 0) {
                        return 'Visualization name cannot be empty';
                    }
                    if (!/^[a-zA-Z0-9_-]+$/.test(value.trim())) {
                        return 'Name can only contain letters, numbers, underscores, and dashes';
                    }
                    return null;
                }
            });

            if (!visualizationName) {
                logger.debug('VISUALIZE_DATA: User cancelled visualization name input');
                return;
            }

            // Generate secure unique name
            const nonce = generateNonce(8); // 8 bytes = 16 hex characters
            const uniqueName = `${visualizationName.trim()}_${nonce}`;
            
            logger.debug('VISUALIZE_DATA: Creating visualization:', uniqueName);

            // Prepare visualization directory
            const visualizationDir = await this.prepareVisualizationDirectory(uniqueName);
            
            // Generate visualization files
            const result = await this.generateVisualizationFiles(state, visualizationDir, visualizationName.trim());
            
            if (!result.success) {
                void vscode.window.showErrorMessage(`Failed to generate visualization: ${result.error}`);
                return;
            }

            // Launch the server with custom name
            const indexHtmlPath = path.join(visualizationDir, 'index.html');
            logger.debug('VISUALIZE_DATA: Launching server with file:', indexHtmlPath);
            logger.debug(() => `SERVER: Using custom name '${visualizationName.trim()}' for visualization server`);
            
            const launchResult = await launchServerWithFile(this.context, indexHtmlPath, visualizationName.trim());
            
            if (launchResult.success && launchResult.serverUrl) {
                void vscode.window.showInformationMessage(
                    `Visualization '${visualizationName}' launched successfully!`,
                    'View in Browser'
                ).then(selection => {
                    if (selection === 'View in Browser' && launchResult.serverUrl) {
                        void vscode.env.openExternal(vscode.Uri.parse(launchResult.serverUrl));
                    }
                });
            } else {
                void vscode.window.showErrorMessage(
                    `Failed to launch visualization server: ${launchResult.error || 'Unknown error'}`
                );
            }

        } catch (error) {
            logger.error('VISUALIZE_DATA: Error in launch visualization action:', error);
            void vscode.window.showErrorMessage(`Failed to launch visualization: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Prepare the visualization directory structure
     */
    private async prepareVisualizationDirectory(uniqueName: string): Promise<string> {
        const globalStorageUri = this.context.globalStorageUri;
        const visualizeDataDir = path.join(globalStorageUri.fsPath, 'visualize-data');
        const visualizationDir = path.join(visualizeDataDir, uniqueName);

        // Ensure directories exist
        if (!fs.existsSync(visualizeDataDir)) {
            fs.mkdirSync(visualizeDataDir, { recursive: true });
            logger.debug('VISUALIZE_DATA: Created visualize-data directory:', visualizeDataDir);
        }

        if (!fs.existsSync(visualizationDir)) {
            fs.mkdirSync(visualizationDir, { recursive: true });
            logger.debug('VISUALIZE_DATA: Created visualization directory:', visualizationDir);
        }

        return visualizationDir;
    }

    /**
     * Generate visualization files using centralized TemplateProcessor
     */
    private async generateVisualizationFiles(
        state: VisualizeDataState, 
        visualizationDir: string,
        userVisualizationName: string
    ): Promise<{ success: boolean; error?: string }> {
        try {
            if (!state.selectedChart || !state.selectedJsonPath) {
                return { success: false, error: 'Missing chart or JSON file configuration' };
            }

            logger.debug('Using centralized TemplateProcessor for HTML generation');

            // Copy JSON file as data.json
            const dataJsonPath = path.join(visualizationDir, 'data.json');
            copyJsonAsUtf8(state.selectedJsonPath, dataJsonPath);
            prepareRowsForScene(dataJsonPath);
            logger.debug('Copied data file to:', dataJsonPath);

            // Use centralized TemplateProcessor to generate the complete XR visualization
            const { html, error } = await TemplateProcessor.generateXRVisualization(
                state.selectedChart.id,
                state.dimensionMappings,
                userVisualizationName,
                './data.json',
                this.context,
                undefined,
                fieldsOfData(state),
            );

            if (html === undefined) {
                logger.error('TemplateProcessor failed:', error);
                return { success: false, error: `Template processing failed: ${error}` };
            }

            // The page draws the chart with the scene runtimes: without them beside it the room is empty.
            for (const [name, content] of await readXRSceneCompanions(this.context.extensionPath)) {
                const target = path.join(visualizationDir, name);
                fs.mkdirSync(path.dirname(target), { recursive: true });
                fs.writeFileSync(target, content, 'utf8');
            }
            fs.writeFileSync(path.join(visualizationDir, 'index.html'), html, 'utf8');
            logger.debug('Successfully generated index.html using TemplateProcessor');
            return { success: true };

        } catch (error) {
            logger.error('Error generating visualization files:', error);
            return { 
                success: false, 
                error: error instanceof Error ? error.message : String(error) 
            };
        }
    }

    /**
     * Cleanup resources
     */
    public cleanup(): void {
        logger.debug('VISUALIZE_DATA: Action handler cleanup');
        // Note: We don't dispose the state manager here as it may be used by other components
    }
}

/** The fields of the file, for the controller of the scene: the chart is drawn from the fields it knows. */
function fieldsOfData({ jsonAnalysis, selectedChart, dimensionMappings }: VisualizeDataState): { fieldTypeMap: XRFieldTypeMap; fieldKindMap: XRFieldKindMap } {
    const fieldTypeMap: XRFieldTypeMap = {};
    for (const field of jsonAnalysis?.fields ?? []) {
        fieldTypeMap[field.name] = field.isNumeric ? 'numeric' : 'text';
    }
    // A JSON file does not declare its counts and ratios: the person did, by choosing the field for one.
    const fieldKindMap: XRFieldKindMap = {};
    for (const { dimension, dataField } of dimensionMappings) {
        const kind = selectedChart?.dimensions.find((candidate) => candidate.name === dimension)?.dataType;
        if (kind === 'count' || kind === 'ratio') {
            fieldKindMap[dataField] = kind;
        }
    }
    return { fieldTypeMap, fieldKindMap };
}
