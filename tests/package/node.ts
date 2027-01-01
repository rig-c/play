import { spawn, spawnSync } from 'node:child_process';

/**
 * `process.execPath` is the node that runs the Playwright worker — real node
 * even when the suite was launched through `bunx`, which only resolves the
 * CLI. It matters: bun's resolver accepts extensionless specifiers, so
 * spawning bun here would defeat the Node resolution checks.
 */
export function node(args: string[], cwd: string) {
  return spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
}

/** Run a consumer typecheck asynchronously and collect both output streams. */
export function nodeAsync(args: string[], cwd: string): Promise<{ status: number | null; output: string }> {
  return new Promise((settle) => {
    const child = spawn(process.execPath, args, { cwd });
    let output = '';
    const collect = (chunk: unknown) => {
      output += String(chunk);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('close', (status) => settle({ status, output }));
  });
}
