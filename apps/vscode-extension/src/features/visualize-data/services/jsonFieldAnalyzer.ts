import { getLogger } from '../../../platform/logging/sink';
import { withPlainNumbers } from './formattedNumbers';
import { readJsonText } from './jsonText';

const logger = getLogger('JSON_FIELD_ANALYZER');

/**
 * JSON field information
 */
export interface JsonFieldInfo {
    /** Field name */
    name: string;
    
    /** Field data type */
    type: 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null' | 'unknown';
    
    /** Whether the field contains numeric values */
    isNumeric: boolean;
    
    /** Sample values (first few) */
    sampleValues: any[];
    
    /** Number of non-null values found */
    valueCount: number;
}

/**
 * JSON analysis result
 */
export interface JsonAnalysisResult {
    /** Whether analysis was successful */
    success: boolean;
    
    /** Available fields in the JSON data */
    fields: JsonFieldInfo[];
    
    /** Error message if analysis failed */
    error?: string;
    
    /** Number of records analyzed */
    recordCount: number;
    
    /** File path that was analyzed */
    filePath: string;
}

const SAMPLE_LENGTH = 60;

/**
 * The value as the picker shows it: long texts cut, and no sample of a large
 * list or object, since samples are kept in the workspace state.
 */
function shortSample(value: unknown): unknown {
    if (typeof value === 'string') {
        return value.length > SAMPLE_LENGTH ? `${value.slice(0, SAMPLE_LENGTH)}…` : value;
    }
    return typeof value === 'object' && JSON.stringify(value).length > SAMPLE_LENGTH ? undefined : value;
}

/**
 * JSON Field Analyzer
 * Analyzes JSON files to extract available fields and their types
 */
export class JsonFieldAnalyzer {
    
    /**
     * Analyze a JSON file and extract field information
     */
    public static async analyzeJsonFile(filePath: string): Promise<JsonAnalysisResult> {
        logger.debug(() => `DIMENSION-MAPPING: Analyzing JSON file: ${filePath}`);
        
        try {
            // Read and parse JSON file
            const jsonData = withPlainNumbers(JSON.parse(readJsonText(filePath)));
            
            logger.debug(`DIMENSION-MAPPING: JSON parsed successfully`);
            
            // Analyze the data structure
            const analysisResult = this.analyzeDataStructure(jsonData, filePath);
            
            logger.debug(() => `DIMENSION-MAPPING: Found ${analysisResult.fields.length} fields in ${analysisResult.recordCount} records`);
            analysisResult.fields.forEach(field => {
                logger.debug(() => `DIMENSION-MAPPING: Field '${field.name}' - Type: ${field.type}, Numeric: ${field.isNumeric}, Values: ${field.valueCount}`);
            });
            
            return analysisResult;
            
        } catch (error) {
            logger.error(`DIMENSION-MAPPING: Error analyzing JSON file:`, error);
            return {
                success: false,
                fields: [],
                error: `Failed to analyze JSON file: ${error instanceof Error ? error.message : 'Unknown error'}`,
                recordCount: 0,
                filePath
            };
        }
    }
    
    /**
     * Analyze data structure and extract field information
     */
    private static analyzeDataStructure(data: any, filePath: string): JsonAnalysisResult {
        const fields = new Map<string, JsonFieldInfo>();
        let recordCount = 0;
        
        // Handle different data structures
        if (Array.isArray(data)) {
            // Array of objects
            recordCount = data.length;
            data.forEach((record, index) => {
                if (typeof record === 'object' && record !== null) {
                    this.analyzeRecord(record, fields, index < 10); // Only collect samples from first 10 records
                }
            });
        } else if (typeof data === 'object' && data !== null) {
            // Single object
            recordCount = 1;
            this.analyzeRecord(data, fields, true);
        } else {
            throw new Error('JSON data must be an object or array of objects');
        }
        
        return {
            success: true,
            fields: Array.from(fields.values()),
            recordCount,
            filePath
        };
    }
    
    /**
     * Analyze a single record and update field information
     */
    private static analyzeRecord(record: any, fields: Map<string, JsonFieldInfo>, collectSamples: boolean): void {
        for (const [fieldName, value] of Object.entries(record)) {
            let fieldInfo = fields.get(fieldName);
            
            if (!fieldInfo) {
                fieldInfo = {
                    name: fieldName,
                    type: 'unknown',
                    isNumeric: false,
                    sampleValues: [],
                    valueCount: 0
                };
                fields.set(fieldName, fieldInfo);
            }
            
            // Skip null/undefined values
            if (value === null || value === undefined) {
                continue;
            }
            
            fieldInfo.valueCount++;
            
            // Determine field type
            const valueType = this.getValueType(value);
            if (fieldInfo.type === 'unknown') {
                fieldInfo.type = valueType;
            } else if (fieldInfo.type !== valueType) {
                // Mixed types - mark as string by default
                fieldInfo.type = 'string';
            }
            
            // Check if numeric
            if (this.isNumericValue(value)) {
                fieldInfo.isNumeric = true;
            }
            
            // Collect sample values
            if (collectSamples) {
                this.addSample(fieldInfo, value);
            }
        }
    }
    
    private static addSample(field: JsonFieldInfo, value: unknown): void {
        const sample = shortSample(value);
        if (sample !== undefined && field.sampleValues.length < 5) {
            field.sampleValues.push(sample);
        }
    }

    /**
     * Get the type of a value
     */
    private static getValueType(value: any): JsonFieldInfo['type'] {
        if (typeof value === 'string') { return 'string'; }
        if (typeof value === 'number') { return 'number'; }
        if (typeof value === 'boolean') { return 'boolean'; }
        if (Array.isArray(value)) { return 'array'; }
        if (typeof value === 'object') { return 'object'; }
        if (value === null) { return 'null'; }
        return 'unknown';
    }
    
    /**
     * Check if a value is numeric
     */
    private static isNumericValue(value: any): boolean {
        if (typeof value === 'number') {
            return !isNaN(value) && isFinite(value);
        }
        if (typeof value === 'string') {
            // The whole text: "12 Main St" and "2024-01-01" are no numbers.
            return value.trim() !== '' && isFinite(Number(value));
        }
        return false;
    }
    
    /**
     * Get fields suitable for a specific dimension type
     */
    public static getFieldsForDimensionType(analysisResult: JsonAnalysisResult, dimensionDataType: 'numeric' | 'text' | 'any'): JsonFieldInfo[] {
        if (!analysisResult.success) {
            return [];
        }
        
        if (dimensionDataType === 'numeric') {
            return analysisResult.fields.filter(field => field.isNumeric);
        }

        if (dimensionDataType === 'text') {
            return analysisResult.fields.filter(field => !field.isNumeric);
        }
        
        // For 'any' type, return all fields
        return analysisResult.fields;
    }
    
    /**
     * Format field for display in QuickPick
     */
    public static formatFieldForDisplay(field: JsonFieldInfo): { label: string; description: string; detail: string } {
        const typeInfo = field.isNumeric ? `${field.type} (numeric)` : field.type;
        const sampleText = field.sampleValues.length > 0 
            ? `Samples: ${field.sampleValues.slice(0, 3).map(v => JSON.stringify(v)).join(', ')}`
            : '';
        
        return {
            label: field.name,
            description: typeInfo,
            detail: `${field.valueCount} values${sampleText ? ` • ${sampleText}` : ''}`
        };
    }
}
