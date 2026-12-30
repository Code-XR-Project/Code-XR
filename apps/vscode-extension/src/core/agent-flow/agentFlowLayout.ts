/**
 * The agent city's ground plan. The algorithm lives with the city itself, in
 * templates/components/codexr/city/codexrCityRuntime/cityLayout.js, because
 * the other analyses lay their city out in the browser with the same file;
 * the bundles include it here. This is only Agent Flow's table.
 */
import { AGENT_FLOW_TABLE } from './agentFlowModels';
import { type CityLayout, type LayoutInput, layoutCity as layoutCityIn } from '../../../templates/components/codexr/city/codexrCityRuntime/cityLayout';

export type { CityLayout, LayoutInput, LayoutRect } from '../../../templates/components/codexr/city/codexrCityRuntime/cityLayout';

/**
 * Lays out `base` (the analysed files) in the city and `extra` (files outside
 * the analysis) in the strip on the right. Rects are returned centred on the
 * table origin, in metres.
 */
export function layoutCity(base: LayoutInput[], extra: LayoutInput[] = [], box: { width: number; depth: number } = AGENT_FLOW_TABLE, reserveStrip = false): CityLayout {
    return layoutCityIn(base, extra, box, reserveStrip);
}
