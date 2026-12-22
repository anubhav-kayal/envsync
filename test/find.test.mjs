import assert from 'node:assert/strict';
import test from 'node:test';
import {createFind} from '../src/server/find.mjs';

const fresh = new Date().toISOString();
const check = (target, key, status) => ({target, scope: target.replace('/', '-'), key, status, evidence: [], observedAt: fresh, binding: {kind: 'inventory', key}});
const report = checks => ({id: 'scan', receivedAt: fresh, payload: {version: 1, revision: 'a'.repeat(40), findings: [], checks}});
const project = (id, name) => ({id, name, organizationId: 'org', workspaceId: 'ws'});

const reports = new Map([
  ['visible', report([check('web/production', 'STRIPE_KEY', 'present'), check('web/staging', 'STRIPE_KEY', 'absent'), check('web/production', 'PORT', 'present')])],
  ['hidden', report([check('web/production', 'STRIPE_SECRET', 'present')])],
]);
const read = [];
const store = {
  latestScan: async id => { read.push(id); return reports.get(id) ?? null; },
  latestInventories: async () => [],
};

test('find never returns a project the caller cannot see, and never even reads one', async () => {
  read.length = 0;
  const find = createFind({visible: {projects: async () => ({projects: [project('visible', 'Billing')], truncated: false})}, store});
  const {items} = await find.find('user', 'stripe');
  assert.deepEqual(items.map(item => item.project.id), ['visible']);
  assert.deepEqual(read, ['visible']);
  assert.equal(JSON.stringify(items).includes('STRIPE_SECRET'), false);
});

test('find lists the matching names of each project with their state in every environment', async () => {
  const find = createFind({visible: {projects: async () => ({projects: [project('visible', 'Billing'), project('hidden', 'Accounts')], truncated: true})}, store});
  const {items, truncated} = await find.find('user', 'Stripe');
  assert.equal(truncated, true);
  assert.deepEqual(items.map(item => item.project.name), ['Accounts', 'Billing']);
  assert.deepEqual(items[1].matches, [{key: 'STRIPE_KEY', state: 'missing', differs: true, cells: {production: 'present', staging: 'missing'}}]);
  assert.deepEqual(await find.find('user', 'nothing'), {items: [], truncated: true});
});

test('find asks the store for the name and reads only the reports that have it', async () => {
  const asked = [];
  const mentioning = {
    latestScanMentioning: async (id, needle) => { asked.push([id, needle]); return id === 'visible' ? reports.get('visible') : null; },
    latestScan: async () => { throw new Error('a whole report was read without being asked for by name'); },
    latestInventories: async () => [],
  };
  const find = createFind({visible: {projects: async () => ({projects: [project('visible', 'Billing'), project('hidden', 'Accounts')], truncated: false})}, store: mentioning});
  const {items} = await find.find('user', 'STRIPE');
  assert.deepEqual(items.map(item => item.project.id), ['visible']);
  assert.deepEqual(asked.sort(), [['hidden', 'stripe'], ['visible', 'stripe']], 'the name is lower-cased once, for the database');
});

test('a project whose report already matched costs one read of the report, one of its stored names and one of its inventories, and no second read of the report', async () => {
  const calls = {scan: 0, whole: 0, stored: 0, inventories: 0};
  const counting = {
    latestScanMentioning: async id => { calls.scan++; return reports.get(id) ?? null; },
    latestScan: async () => { calls.whole++; return null; },
    latestInventories: async () => { calls.inventories++; return []; },
  };
  const find = createFind({visible: {projects: async () => ({projects: [project('visible', 'Billing')], truncated: false})}, store: counting,
    stored: async () => { calls.stored++; return []; }});
  assert.equal((await find.find('user', 'STRIPE')).items.length, 1);
  assert.deepEqual(calls, {scan: 1, whole: 0, stored: 1, inventories: 1});
});
