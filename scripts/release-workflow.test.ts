// Standalone: bun test scripts/release-workflow.test.ts. No build, credentials or network.
// Execute the actual YAML shell bodies, replacing every external CLI with a recorder.
import { afterAll, describe, setDefaultTimeout } from 'bun:test';
import { registerContractCases } from './release-workflow/contract-cases.ts';
import { createHarness } from './release-workflow/harness.ts';
import { registerInputGuardCases } from './release-workflow/input-guard-cases.ts';
import { registerProvenanceCases } from './release-workflow/provenance-cases.ts';
import { registerPublicationFlowCases } from './release-workflow/publication-flow-cases.ts';

setDefaultTimeout(30_000);
const h = createHarness();
afterAll(h.cleanup);

describe('release workflow contract', () => {
  registerContractCases();
  registerInputGuardCases(h);
  registerPublicationFlowCases(h);
  registerProvenanceCases(h);
});
