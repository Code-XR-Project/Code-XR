/**
 * BabiaXR Template System Models
 * Core interfaces for chart metadata and dimension mapping
 */

/**
 * Supported data types for chart dimensions
 */
/**
 * `count` and `ratio` are numeric dimensions that take one kind of number
 * only (XRFieldValueKind): whole counts, or values from 0 to 1. They are
 * optional, and `none` (NO_FIELD) turns them off.
 */
export type DimensionDataType = 'numeric' | 'text' | 'any' | 'count' | 'ratio';

/** The field value that leaves an optional count/ratio dimension empty (Babia reads 0 from it). */
export const NO_FIELD = 'none';

/** True for a count/ratio dimension mapped to `none` (turned off: no field to check). */
export function isDimensionOff(dimension: Pick<ChartDimension, 'dataType'>, dataField: string): boolean {
    return (dimension.dataType === 'count' || dimension.dataType === 'ratio') && dataField === NO_FIELD;
}

/** The schema value type a dimension's field must have: null for 'any'; count/ratio take numeric fields. */
export function requiredFieldType(dimension: Pick<ChartDimension, 'dataType'>): string | null {
    if (dimension.dataType === 'any') {
        return null;
    }
    return dimension.dataType === 'count' || dimension.dataType === 'ratio' ? 'numeric' : dimension.dataType;
}
export type DimensionValueRule = 'text-non-empty' | 'numeric-finite' | 'numeric-positive';

/**
 * Chart dimension definition
 */
export interface ChartDimension {
    /** Name of the dimension (e.g., 'key', 'size') */
    name: string;
    
    /** Display label for the dimension */
    label: string;
    
    /** Expected data type for this dimension */
    dataType: DimensionDataType;

    /** Optional runtime rule for validating mapped values */
    valueRule?: DimensionValueRule;
    
    /** Whether this dimension is required */
    required: boolean;
    
    /** Description of what this dimension represents */
    description?: string;
}

/**
 * Chart metadata definition
 */
export interface ChartMetadata {
    /** Unique identifier for the chart type */
    id: string;
    
    /** Display name of the chart */
    name: string;
    
    /** Description of the chart */
    description: string;
    
    /** List of supported dimensions */
    dimensions: ChartDimension[];
    
    /** HTML template for the chart component */
    htmlTemplate: string;
    
    /** Category of the chart (e.g., 'circular', 'linear', '3d') */
    category: string;
}

/**
 * Dimension mapping configuration
 */
export interface DimensionMapping {
    /** Dimension name */
    dimension: string;
    
    /** Data field name to map to this dimension */
    dataField: string;
    
    /** Optional label override */
    label?: string;
}

/**
 * Chart validation result
 */
export interface ChartValidationResult {
    /** Whether the configuration is valid */
    isValid: boolean;
    
    /** Validation errors */
    errors: string[];
    
    /** Validation warnings */
    warnings: string[];
}
