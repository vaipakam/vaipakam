/**
 * The service's entry point: run the watch once and exit with its code.
 * Kept apart from the module so the unit never depends on how Node names the
 * running script (the unit starts it through the `current` release symlink).
 */
import { main } from '../src/watch.mjs';

process.exit(await main());
