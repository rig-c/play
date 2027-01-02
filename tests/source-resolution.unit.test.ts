import { after, test } from 'node:test';
import { checkCanonicalManifestAndConsumers } from './source-resolution/canonicalManifest.js';
import { checkImportPolicyRefusals, checkSourcePublicExports } from './source-resolution/importPolicy.js';
import { checkInstalledReleaseResolution } from './source-resolution/installedRelease.js';
import { checkLinkedSourceMode } from './source-resolution/linkedSource.js';
import { cleanupSandbox } from './source-resolution/sandbox.js';

after(cleanupSandbox);

test('library source imports dependencies through public package exports', checkSourcePublicExports);
test('import policy catches the private Core path, undeclared subpaths and direct paths to other packages', checkImportPolicyRefusals);
test(
  'manifest, lockfile, fetch-assets.sh and src/tests/scripts/bench consumers use canonical @rig-c/core and deterministic .bin/rigc',
  { timeout: 60_000 },
  checkCanonicalManifestAndConsumers,
);
test(
  'installed release resolves the same dist API with and without the linked source condition',
  { timeout: 60_000 },
  checkInstalledReleaseResolution,
);
test(
  'explicit @rig-c/source mode resolves both entries without dist and observes live synthetic edits',
  { timeout: 60_000 },
  checkLinkedSourceMode,
);
