// The shared set-up of the IDE scenarios: the real Code-XR IDE window on a
// fresh demo lab with a scratch profile, launched once per run.
import { DemoProject, scratchDir } from '../../lib/project.mjs';
import { IdeDriver } from '../../lib/ideDriver.mjs';

/**
 * @param {object} context the scenario context (for `shared`)
 * @param {{ key?: string, settings?: object, trusted?: boolean, env?: Record<string, string> }} options
 *   a scenario that needs its own window (state it changes, other settings) passes its own `key`
 */
export function ideOnDemoLab(context, { key = 'ide:demo-lab', settings, trusted = false, env } = {}) {
    return context.shared(key, async () => {
        const project = new DemoProject(scratchDir('ide'));
        const ide = await IdeDriver.launch({ folder: project.root, settings, env });
        if (trusted) { await ide.trustFolder(); }
        return { project, ide, close: () => ide.close() };
    });
}

/** The IDE scenarios skip themselves (needs-human, not fail) where the IDE layer cannot run. */
export { ideLayerUnavailable } from '../../lib/ideDriver.mjs';
