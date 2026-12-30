import type { DrillDownEntity } from './drillDownModels';
import { normalizeBabiaPath } from './drillDownDataset';
import type { DrillHistory } from './drillDownHistory';
import { buildCrumbs, toAbsolute } from './drillDownPaths';

/** The part of the entity that says where the table is and where it can go. */
export type DrillNavigation = Pick<DrillDownEntity, 'target' | 'targetPath' | 'atHome' | 'crumbs' | 'canBack' | 'canForward'
    | 'homeKind' | 'homeRelativePath' | 'homePath' | 'homeCrumbs'>;

export function navigationOf(history: DrillHistory, boundaryRoot: string, rootLabel: string): DrillNavigation {
    const { current: target, home } = history;
    const scenePath = (relativePath: string): string => normalizeBabiaPath(toAbsolute(boundaryRoot, relativePath));
    return {
        target: { ...target },
        targetPath: scenePath(target.relativePath),
        homeKind: home.kind,
        homeRelativePath: home.relativePath,
        homePath: scenePath(home.relativePath),
        homeCrumbs: buildCrumbs(home, home, rootLabel),
        atHome: history.atHome,
        crumbs: buildCrumbs(target, home, rootLabel),
        canBack: history.canBack,
        canForward: history.canForward,
    };
}
