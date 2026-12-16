'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Skills, parseFrontmatter } = require('../src/main/skills');

test('parses SKILL.md front matter, including folded text', () => {
  const { meta, body } = parseFrontmatter('---\nname: ponytail\ndescription: >\n  Write less code.\n  Keep a test.\n---\n# Body\n');
  assert.strictEqual(meta.name, 'ponytail');
  assert.strictEqual(meta.description, 'Write less code. Keep a test.');
  assert.strictEqual(body, '# Body\n');
});

test('installs skills from a folder tree, lists, toggles and loads them', async () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-src-'));
  fs.mkdirSync(path.join(src, 'skills', 'roblox-dev'), { recursive: true });
  fs.writeFileSync(path.join(src, 'skills', 'roblox-dev', 'SKILL.md'), '---\nname: Roblox Dev\ndescription: "Roblox help"\n---\nUse Luau.');
  fs.writeFileSync(path.join(src, 'skills', 'roblox-dev', 'notes.md'), 'extra');
  const s = new Skills(fs.mkdtempSync(path.join(os.tmpdir(), 'kite-skills-')));
  assert.deepStrictEqual(await s.installFromFolder(src), ['roblox-dev']);
  const [one] = s.list();
  assert.strictEqual(one.description, 'Roblox help');
  assert.strictEqual(one.enabled, true);
  s.setOptions('roblox-dev', { alwaysOn: true });
  assert.strictEqual(s.list()[0].alwaysOn, true);
  const loaded = s.load('roblox-dev');
  assert.strictEqual(loaded.body, 'Use Luau.');
  assert.deepStrictEqual(loaded.files, ['notes.md']);
  assert.strictEqual(s.readSkillFile('roblox-dev', 'notes.md'), 'extra');
  assert.strictEqual(s.readSkillFile('roblox-dev', '../../etc/passwd'), null);
  s.remove('roblox-dev');
  assert.strictEqual(s.list().length, 0);
});

test('rejects links that are not GitHub', async () => {
  const s = new Skills(fs.mkdtempSync(path.join(os.tmpdir(), 'kite-skills-')));
  await assert.rejects(() => s.installFromGitHub('https://example.com/x'), /GitHub link/);
});
