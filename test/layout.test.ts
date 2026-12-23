import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

test('n8n can locate the TypeScript sources at the repository root with exact case', () => {
  assert.equal(manifest.repository.url, 'git+https://github.com/neomundi-io/n8n-nodes-neomundi.git');
  assert.equal(manifest.repository.directory, undefined);
  for (const [kind, suffix] of [['credentials', '.credentials.js'], ['nodes', '.node.js']]) {
    const paths = manifest.n8n[kind];
    assert.ok(Array.isArray(paths) && paths.length > 0);
    for (const compiled of paths) {
      assert.ok(compiled.startsWith('dist/' + kind + '/') && compiled.endsWith(suffix));
      let dir = root;
      for (const segment of (compiled.slice(5, -3) + '.ts').split('/')) {
        assert.ok(readdirSync(dir).includes(segment), 'Missing source or wrong case for ' + segment);
        dir = join(dir, segment);
      }
      assert.ok(statSync(dir).isFile());
    }
  }
});

test('both starter workflows omit credentials and keep submission disabled', () => {
  for (const file of ['00_local_token_usage.json', '01_http_request_provider_usage.json']) {
    assert.ok(manifest.files.includes('examples/' + file));
    const { nodes } = JSON.parse(readFileSync(join(root, 'examples', file), 'utf8'));
    for (const node of nodes) assert.equal(node.credentials, undefined);
    const integration = nodes.filter((n: {type: string}) => n.type === 'n8n-nodes-neomundi.neoMundi');
    assert.equal(integration.length, 1);
    assert.equal(integration[0].parameters.submit, false);
  }
});
