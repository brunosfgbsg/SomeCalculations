// Sobe a versão nos três ficheiros que a usam: 0.0.8 → 0.0.9 → 0.1.0.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function nextVersion(version) {
  let [major, minor, patch] = version.split('.').map(Number);
  if (++patch > 9) { patch = 0; minor++; }
  if (minor > 9) { minor = 0; major++; }
  return `${major}.${minor}.${patch}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = (file) => new URL(`../${file}`, import.meta.url);
  const current = JSON.parse(readFileSync(at('version.json'), 'utf8')).version;
  const next = nextVersion(current);
  for (const file of ['version.json', 'version.js', 'sw.js']) {
    const text = readFileSync(at(file), 'utf8');
    if (!text.includes(current)) throw new Error(`${file} não tem a versão ${current}`);
    writeFileSync(at(file), text.replace(current, next));
  }
  console.log(next);
}
