import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cp, lstat, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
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
const site = join(root, 'site');

// Only publish runtime files. Keep symlinks, local configuration, demos and
// wasm-pack's development files out of Pages even when they are ignored by Git.
async function publicFile(path) {
  const name = basename(path);
  if (name.startsWith('.') && name !== '.nojekyll') return false;
  const stat = await lstat(path);
  if (stat.isDirectory()) return true;
  if (!stat.isFile()) return false;
  const file = relative(site, path).split(sep).join('/');
  if (file.startsWith('pkg/'))
    return /^pkg\/(awpygg\.js|awpygg_bg\.wasm|snippets\/[^/]+\/[^/]+\.js)$/.test(file);
  return file === 'CNAME' || file === '.nojekyll' ||
    /\.(html|js|css|woff2|png|webp|svg)$/.test(file) ||
    /^assets\/fonts\/[^/]+-LICENSE$/.test(file) ||
    /^assets\/(game\/maps|models\/[^/]+)\.json$/.test(file);
}

let index = await read('site/index.html');
const manifest = process.env.AWPY_PACK_MANIFEST;
if (manifest) {
  // The Pages artifact only carries a pointer to the separately hosted packs.
  // A parsing error can include the input URL. Do not echo credentials into logs.
  if (!URL.canParse(manifest, 'https://awpy.gg')) throw Error('Invalid AWPY_PACK_MANIFEST URL.');
  const url = new URL(manifest, 'https://awpy.gg');
  if (!/^(https:\/\/|\/(?!\/))/.test(manifest) || url.protocol !== 'https:' ||
      url.username || url.password || /[\s<>"'\\?#]/.test(manifest))
    throw Error('Use a public HTTPS or site-relative manifest URL without credentials, query or fragment.');
  const content = manifest.replaceAll('&', '&amp;');
  index = index.replace('<head>', () => '<head>\n    <meta name="awpy-packs" content="' + content + '" />');
}
const changelog = await read('site/changelog.html');
if (!index.includes('{{version}}') || !changelog.includes('{{releases}}'))
  throw Error(
    'Missing version or changelog placeholder in the site templates.',
  );
await rm(dist, { recursive: true, force: true });
await cp(site, dist, { recursive: true, filter: publicFile });
execFileSync('python3', ['scripts/build-spatial.py'], { cwd: root, stdio: 'inherit' });
await writeFile(
  join(dist, 'index.html'),
  index.replaceAll('{{version}}', displayVersion(version)),
);
await writeFile(
  join(dist, 'changelog.html'),
  changelog.replace('{{releases}}', () => notes),
);

// A cached entry point or dependency can leave new tabs without handlers.
// Use the same content-derived cache key for the whole module graph, including
// worker imports and wasm-bindgen's binary URL. Keep the original relative paths.
const files = (await readdir(dist, { recursive: true }))
  .filter((file) => /\.(html|css|js|wasm)$/.test(file))
  .sort();
const digest = createHash('sha256');
for (const file of files) {
  const data = await readFile(join(dist, file));
  if (/(?:\/home\/|\/Users\/|[A-Za-z]:[\\/]Users[\\/])[^\\/\0\s]+[\\/]/i.test(data.toString('latin1')))
    throw Error('Local user path in ' + file);
  digest.update(file).update(data);
}
const revision = digest.digest('hex').slice(0, 12);
for (const file of files) {
  if (!/\.(html|js)$/.test(file)) continue;
  const path = join(dist, file);
  const source = await readFile(path, 'utf8');
  const references = file.endsWith('.html')
    ? /\b(?:href|src)=['"][\w./-]+\.(?:css|js)(?=['"])/g
    : /\b(?:from\s+|import\s+|import\(\s*|new URL\(\s*)['"][\w./-]+\.(?:js|wasm)(?=['"])/g;
  const versioned = source.replace(references, '$&?v=' + revision);
  if (versioned !== source) await writeFile(path, versioned);
}

console.log('Built awpy.gg v' + displayVersion(version) + ' in dist/');
