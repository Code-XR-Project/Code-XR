import type { ChartMetadata } from './chartModels';

/** What a city draws, whoever builds it: Code-XR City and Babia Boats. */
export const CITY_DIMENSIONS: ChartMetadata['dimensions'] = [
    {
        name: 'area',
        label: 'Area',
        dataType: 'numeric',
        valueRule: 'numeric-positive',
        required: true,
        description: 'Numeric field used to size the footprint of the building (e.g., parameters, function count)'
    },
    {
        name: 'height',
        label: 'Height',
        dataType: 'numeric',
        valueRule: 'numeric-finite',
        required: true,
        description: 'Numeric field used to control the height of the building (e.g., lines count, complexity)'
    },
    {
        name: 'color',
        label: 'Color',
        dataType: 'any',
        required: true,
        description: 'Field that colors the building (supports numeric or text values)'
    },
    {
        name: 'windows',
        label: 'Windows',
        dataType: 'count',
        required: false,
        description: 'Whole-count field drawn as that many windows on the building; none turns them off'
    },
    {
        name: 'glow',
        label: 'Glow',
        dataType: 'ratio',
        required: false,
        description: 'Field from 0 to 1 used as the building\'s glow, in its own colour; none turns it off'
    }
];
