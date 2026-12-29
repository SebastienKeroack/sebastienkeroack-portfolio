import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

const releasePattern =
  /^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:alpha|beta|rc)\.(?:0|[1-9][0-9]*))?$/;

export function parseRelease(text: string): string {
  const line = text.replace(/^\uFEFF/, '').replace(/\r?\n$/, '');
  if (/[\r\n]/.test(line))
    throw new Error('version.txt must contain a single version line');
  const release = line.trim();
  if (!release) throw new Error('Missing version string');
  if (!releasePattern.test(release))
    throw new Error(`Invalid version string: ${release}`);
  return release;
}

export async function buildVersion(path: string): Promise<string> {
  const release = parseRelease(await Bun.file(path).text());
  const cwd = dirname(path);
  let revision = Bun.env['PROJECT_GIT_OID'] || 'unknown';
  if (existsSync(join(cwd, '.git'))) {
    const oid = Bun.spawnSync(
      ['git', '--no-optional-locks', 'rev-parse', '--short', 'HEAD'],
      { cwd },
    );
    revision = oid.stdout.toString().trim() || 'unknown';
    if (oid.success) {
      const status = Bun.spawnSync(
        ['git', '--no-optional-locks', 'status', '--porcelain'],
        { cwd },
      );
      if (!status.success)
        throw new Error('Unable to read the Git worktree status');
      if (status.stdout.length) revision += '.dirty';
    }
  }
  if (!/^(?:[0-9a-f]+(?:\.dirty)?|unknown)$/.test(revision))
    throw new Error('PROJECT_GIT_OID must name the source commit');
  return `${release.slice(1)}+${revision}`;
}
