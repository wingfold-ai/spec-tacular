/**
 * Gives the tests a home folder of their own (preloaded, see bunfig.toml).
 *
 * spec-tacular looks for OpenSpec's skills in the home folder, and newer
 * OpenSpec versions install them there. With the real one, the tests would
 * depend on what this machine has installed, and could write to it.
 */
import { afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'spectacular-home-'));
process.env.HOME = home;
for (const name of ['CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'OPENSPEC_SKILLS_SCOPE']) delete process.env[name];
// In a preload, this runs once, after every test file.
afterAll(() => rmSync(home, { recursive: true, force: true }));
