// Read-only verification of management-environment snapshots; no external calls.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => JSON.parse(fs.readFileSync(path, 'utf8'));
const evidence = read('data/pciel14/evidence.json');
const mapping = read('data/pciel14/mapping.json');
const ci = read('data/pciel14/ci.json');
const notion = read('data/pciel14/notion.txt');
assert.equal(evidence.repo.url, 'https://github.com/t-syunya/poke-ciel');
assert.equal(evidence.repo.visibility, 'PUBLIC');
assert.equal(evidence.tasks.length, 26);
assert.equal(evidence.modules.length, 12);
assert.equal(new Set(evidence.tasks.map(task => task.id)).size, 26);
assert.equal(new Set(evidence.tasks.map(task => task.seq)).size, 26);
assert.equal(Object.keys(mapping).length, 26);
const taskAt = seq => evidence.tasks.find(task => task.seq === seq);
for (let seq = 1; seq <= 26; seq++) {
  const task = taskAt(seq);
  const [id, path] = mapping[seq];
  assert.equal(id, `TASK-${seq}`);
  const body = fs.readFileSync(path, 'utf8');
  assert(body.includes(`id: ${id}\n`));
  assert(body.includes(`Plane PCIEL-${seq} / ${task.id}`));
  assert(body.includes(task.name));
  assert(task.blocked_by.every(id => evidence.tasks.some(task => task.id === id)));
  assert.equal(task.parent, seq <= 12 ? null : taskAt(1).id);
  const modules = evidence.modules.filter(module => module.tasks.includes(seq));
  assert.equal(modules.length, 1);
  assert(modules[0].name.startsWith(seq <= 12 ? `M${String(seq - 1).padStart(2, '0')} ` : 'M00 '));
}
const spec = fs.readFileSync('docs/PHASE00.md', 'utf8');
const rows = spec.split('\n').filter(line => /^\| P00-\d\d \|/.test(line));
assert.equal(rows.length, 14);
for (const row of rows) {
  const cols = row.split('|').map(value => value.trim());
  const num = Number(cols[1].slice(4));
  const dep = cols[3];
  const expected = dep === 'なし' ? [] : dep === '04–13'
    ? Array.from({length: 10}, (_, i) => i + 4) : dep.split(',').map(Number);
  assert.deepEqual([...taskAt(num + 12).blocked_by].sort(), expected.map(i => taskAt(i + 12).id).sort());
}
assert.equal(ci.conclusion, 'success');
assert.equal(ci.status, 'completed');
assert.equal(ci.url, evidence.ci);
for (const url of [evidence.repo.url, `${evidence.repo.url}/blob/main/docs/overview.md`, `${evidence.repo.url}/blob/main/docs/PHASE00.md`]) {
  assert(notion.text.includes(url));
}
assert(notion.text.includes('Plane の PCIEL'));
assert(notion.url.startsWith(evidence.notionPrivatePage));
console.log('PASS: PUBLIC repo, CI snapshot, 12 modules/parents, 14 Phase00 children/dependencies, 26 UUID mappings, Notion links');
