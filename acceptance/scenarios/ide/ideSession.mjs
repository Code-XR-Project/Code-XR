// The shared set-up of the IDE scenarios: the real Code-XR IDE window on a
// fresh demo lab with a scratch profile, launched once per run.
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';

export function ideOnDemoLab(context, { key = 'ide:demo-lab', settings } = {}) {
    return context.shared(key, async () => {
        const project = new DemoProject(scratchDir('ide'));
        const ide = await IdeDriver.launch({ folder: project.root, settings });
        return { project, ide, close: () => ide.close() };
    });
}

/** The IDE scenarios skip themselves (needs-human, not fail) where the IDE layer cannot run. */
export { ideLayerUnavailable } from '../../lib/ideDriver.mjs';
