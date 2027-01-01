import { spawnSync } from 'node:child_process';
import { dirname, relative, resolve } from 'node:path';
import { expect } from '@playwright/test';

interface DocLink {
  doc: string;
  line: number;
  target: string;
  resolved: string | null;
}

export function trackedFiles(root: string): string[] {
  const r = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  expect(r.status, `git ls-files: ${r.stderr}`).toBe(0);
  return r.stdout
    .split('\0')
    .filter(Boolean)
    .map((file) => file.replaceAll('\\', '/'))
    .sort();
}

export function relativeLinksInText(root: string, doc: string, text: string): DocLink[] {
  const found: DocLink[] = [];
  let fence: { char: string; length: number } | null = null;
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (marker) {
      if (fence === null) fence = { char: marker[0] as string, length: marker.length };
      else if (marker[0] === fence.char && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const targets = [
      ...[...line.matchAll(/!?\[(?:[^\]\\]|\\.)*\]\(\s*(<[^>]*>|[^()\s]*)/gu)].map((m) => m[1] as string),
      ...[...line.matchAll(/^ {0,3}\[(?:[^\]\\]|\\.)+\]:\s*(<[^>]*>|\S+)/gu)].map((m) => m[1] as string),
      ...[...line.matchAll(/\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)].map((m) => (m[1] ?? m[2]) as string),
    ];
    for (const raw of targets) {
      const target = raw.startsWith('<') ? raw.slice(1, -1) : raw;
      if (target === '' || target.startsWith('#') || target.startsWith('//') || /^[a-z][a-z\d+.-]*:/iu.test(target)) {
        continue;
      }
      let path: string;
      try {
        path = decodeURIComponent(target.split('#')[0]!.split('?')[0]!);
      } catch {
        path = target.split('#')[0]!.split('?')[0]!;
      }
      if (path === '') continue;
      const rel = relative(root, resolve(root, dirname(doc), path)).replaceAll('\\', '/').replace(/\/$/u, '');
      found.push({ doc, line: index + 1, target, resolved: rel === '' || rel.startsWith('..') ? null : rel });
    }
  }
  return found;
}

export function deadShippedDocLinks(
  links: readonly DocLink[],
  ships: (path: string) => boolean,
  inRepository: (path: string) => boolean,
): DocLink[] {
  return links.filter(
    (link) => link.resolved === null || !(link.doc === 'README.md' ? inRepository(link.resolved) : ships(link.resolved)),
  );
}
