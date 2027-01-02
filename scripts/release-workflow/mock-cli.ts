// The mock never delegates npm/gh/bun/git to the host. Only node's local JSON checks
// reach a real interpreter; alias packing and confirmation are recorded stand-ins.
export const mock = String.raw`
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';
const command = basename(process.argv[1]);
const args = process.argv.slice(2);
const config = JSON.parse(readFileSync(process.env.MOCK_CONFIG, 'utf8'));
const state = JSON.parse(readFileSync(process.env.MOCK_STATE, 'utf8'));
const recording = config.recording ? JSON.parse(readFileSync(process.env.MOCK_RECORDINGS, 'utf8')).cases.find(r => r.name === config.recording) : undefined;
if (config.recording && !recording) throw Error('unknown commit recording');
const repo = recording?.repo ?? 'rig-c/play';
const releaseTag = recording?.tag ?? 'v1.12.0';
const record = (command, args) => appendFileSync(process.env.MOCK_LOG, JSON.stringify({command, args}) + '\n');
const save = () => writeFileSync(process.env.MOCK_STATE, JSON.stringify(state));
const fail = message => { console.error(message); process.exit(71); };
record(command, args);
if (command === 'gh') {
  if (args[1]?.includes('/commits/')) {
    if (recording) {
      // Replay exact live gh bytes by request, not a tag-kind label. The old
      // prefix really failed for git's annotated tag, but not play's lightweight.
      const response = recording.responses.find(r => JSON.stringify(r.argv.slice(1)) === JSON.stringify(args));
      if (!response) fail('unrecorded commit request');
      record('commit-response', [args[1], response.stdout, response.stderr, response.exit]);
      process.stdout.write(response.stdout); process.stderr.write(response.stderr);
      process.exit(response.exit);
    }
    if (JSON.stringify(args) !== JSON.stringify(['api','repos/rig-c/play/commits/refs%2Ftags%2Fv1.12.0','--jq','.sha'])) fail('tag commit request must use full refs/tags/ and select commit SHA');
    if (config.commitLookupFails) { console.error('mock commit lookup failure'); process.exit(1); }
    // Synthetic values remain only for malformed-response and SHA guard cases.
    const sha = config.resolvedSha ?? '1111111111111111111111111111111111111111';
    record('synthetic-commit-response', [sha]);
    console.log(sha); process.exit(0);
  }
  fail('unexpected gh request: ' + args.join(' '));
}
if (command === 'git') {
  if (args.join(' ') === 'rev-parse --verify HEAD^{commit}') {
    if (!state.checkedOutRef) fail('HEAD query before checkout');
    if (config.headQueryFails) process.exit(128);
    console.log(state.checkoutSha); process.exit(0);
  }
  if (args.join(' ') === 'rev-parse --is-shallow-repository') {
    if (config.gitQueryFails) process.exit(128);
    console.log(config.shallow ?? 'true'); process.exit(0);
  }
  if (args[0] === 'fetch') {
    const expected = ['fetch','--no-tags', ...(config.shallow === 'false' ? [] : ['--unshallow']), 'origin','refs/heads/main:refs/remotes/origin/main'];
    if (JSON.stringify(args) !== JSON.stringify(expected)) fail('unexpected fetch or incomplete main history');
    state.mainFetched = !config.gitFetchFails; save();
    process.exit(config.gitFetchFails ? 128 : 0);
  }
  if (args.join(' ') === 'merge-base --is-ancestor HEAD origin/main') {
    if (!state.mainFetched) fail('ancestry before full main fetch');
    process.exit(config.ancestryStatus ?? 0);
  }
  fail('unexpected git query');
}
if (command === 'npm') {
  if (args[0] === 'view') {
    const [name, version] = args[1].split(/@(?=[^@]*$)/);
    if (!args.includes('--json')) fail('unexpected registry view outside verifier');
    if (config.registryMalformed) { console.log('broken JSON'); process.exit(1); }
    if (config.registryError) { console.log(JSON.stringify({error:{code:config.registryError}})); process.exit(1); }
    if (state.served.includes(name)) { console.log(JSON.stringify(version)); process.exit(0); }
    console.log(JSON.stringify({error:{code:'E404'}})); process.exit(1);
  }
  if (args[0] === 'install' || args[0] === '--version') process.exit(0);
  if (args.join(' ') === 'run build:lib') {
    if (config.buildFails) process.exit(1);
    state.built = true; save(); process.exit(0);
  }
  if (args[0] === 'publish') {
    if (JSON.stringify(args.slice(2)) !== JSON.stringify(['--provenance','--access','public','--ignore-scripts'])) fail('publish lost provenance/access or enabled lifecycle scripts');
    const {name} = JSON.parse(readFileSync(args[1], 'utf8'));
    if (name === '@rig-c/play' && args[1] !== state.canonicalTarball) fail('wrong canonical publish input');
    if (state.served.includes(name)) fail('attempted duplicate publish');
    state.served.push(name); save(); record('published', [name]); process.exit(0);
  }
  if (args[0] === 'pack') {
    const [name, version] = args[1].split(/@(?=[^@]*$)/);
    if (!state.served.includes(name)) fail('pack of unpublished name');
    const dest = args[args.indexOf('--pack-destination') + 1];
    mkdirSync(dest, {recursive:true});
    const file = name.replace(/^@/, '').replace('/', '-') + '-' + version + '.tgz';
    writeFileSync(join(dest, file), JSON.stringify({name, version})); console.log(file); process.exit(0);
  }
}
if (command === 'bunx' && args.join(' ') === 'playwright install --with-deps chromium') process.exit(0);
if (command === 'node') {
  if (args[0] === 'scripts/confirm-registry.mjs') {
    const [, version, ...selected] = args;
    const aliases = ['rig-play', 'spine-html'];
    const aliasRepair = config.event !== 'push' && config.tag === '';
    if (version !== (aliasRepair ? config.aliasVersion : releaseTag.slice(1))) fail('wrong confirmation version');
    if (aliasRepair !== (selected.length > 0) || selected.some(name => !aliases.includes(name))) fail('wrong confirmation selection');
    const requested = aliasRepair ? selected : aliases;
    for (const name of ['@rig-c/play', ...requested]) {
      if (!state.served.includes(name)) fail('confirmation before ' + name + ' is served');
    }
    if (config.confirmationUnavailable) {
      console.error('confirmation NOT taken; re-run the confirm');
      process.exit(3);
    }
    for (const alias of requested) record('compared', ['@rig-c/play', alias, version]);
    process.exit(0);
  }
  if (args[0] === 'scripts/install-smoke.mjs') {
    if (JSON.stringify(args) !== JSON.stringify(['scripts/install-smoke.mjs','--spec','@rig-c/play@' + releaseTag.slice(1)])) fail('wrong installed smoke spec');
    if (!state.served.includes('@rig-c/play')) fail('smoke before canonical publish');
    process.exit(0);
  }
  if (args[0] === '-' || args[0] === '-e') {
    const result = spawnSync(process.env.MOCK_REAL_NODE, args, {stdio:'inherit', env:process.env});
    process.exit(result.status ?? 1);
  }
  if (args[0] === 'scripts/pack-release.mjs') {
    if (!state.built) fail('pack before library build');
    if (config.packFails) process.exit(1);
    const dir = args[1];
    mkdirSync(dir, {recursive:true});
    const file = join(dir, 'canonical.tgz');
    const {name, version} = JSON.parse(readFileSync('package.json', 'utf8'));
    writeFileSync(file, JSON.stringify({name, version}));
    state.canonicalTarball = file; save(); console.log(file); process.exit(0);
  }
  if (args[0] === 'scripts/alias-tarball.mjs') {
    if (args[1] === 'pack') {
      const name = args[args.indexOf('--alias') + 1];
      if (!['rig-play', 'spine-html'].includes(name)) fail('unknown alias');
      const input = args[args.indexOf('--tarball') + 1];
      if (!args.includes('--tarball') || (state.canonicalTarball && input !== state.canonicalTarball)) fail('wrong alias source tarball');
      const canonical = JSON.parse(readFileSync(input, 'utf8'));
      if (canonical.name !== '@rig-c/play') fail('alias source must be canonical');
      const dest = args[args.indexOf('--out') + 1];
      mkdirSync(dest, {recursive:true});
      const file = join(dest, name + '.tgz');
      writeFileSync(file, JSON.stringify({name, version:canonical.version})); console.log(file); process.exit(0);
    }
  }
}
if (command === 'bun' && ['install --frozen-lockfile', 'run fetch-assets'].includes(args.join(' '))) process.exit(0);
fail('unmocked command: ' + command + ' ' + args.join(' '));
`;
