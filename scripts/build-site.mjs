import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => readFile(join(root, file), 'utf8');
const { version } = JSON.parse(await read('package.json'));
const displayVersion = (value) => value.replace(/\.0$/, '');
const releases = [];
for (const raw of (await read('CHANGELOG.md')).split(/\r?\n/)) {
  const line = raw.trim();
  if (!line || line === '# Changelog') continue;
  const heading = /^## (\d+\.\d+\.\d+) — (\d{4}-\d{2}-\d{2})$/.exec(line);
  if (heading) {
    releases.push({ version: heading[1], date: heading[2], changes: [] });
  } else if (line.startsWith('- ') && releases.length) {
    releases.at(-1).changes.push(line.slice(2));
  } else {
    throw Error('Unrecognized changelog line: ' + line);
  }
}
if (releases[0]?.version !== version || releases.some((r) => !r.changes.length))
  throw Error(
    'The changelog needs release notes for the current version ' + version,
  );

const escape = (text) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const notes = releases
  .map((r) =>
    [
      '<section id="v' + r.version + '">',
      '<h2>v' + displayVersion(r.version) + '</h2>',
      '<time datetime="' + r.date + '">' + r.date + '</time>',
      '<ul>',
      ...r.changes.map((change) => '<li>' + escape(change) + '</li>'),
      '</ul></section>',
    ].join('\n'),
  )
  .join('\n');

const dist = join(root, 'dist');
const index = await read('site/index.html');
const changelog = await read('site/changelog.html');
if (!index.includes('{{version}}') || !changelog.includes('{{releases}}'))
  throw Error(
    'Missing version or changelog placeholder in the site templates.',
  );
await rm(dist, { recursive: true, force: true });
await cp(join(root, 'site'), dist, { recursive: true });
await writeFile(
  join(dist, 'index.html'),
  index.replaceAll('{{version}}', displayVersion(version)),
);
await writeFile(
  join(dist, 'changelog.html'),
  changelog.replace('{{releases}}', () => notes),
);
console.log('Built awpy.gg v' + displayVersion(version) + ' in dist/');
