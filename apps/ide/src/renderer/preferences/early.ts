// #712: the first import of main.ts, so the cached appearance (accent,
// density, interface size, reduce motion, font) is on <html> before any
// other module draws the workbench. See applyPreferences.ts.
import { applyCachedAppearance } from './applyPreferences.ts';

applyCachedAppearance();
