import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import test from 'node:test';
import {runChild, runtimeEnvironment} from '../src/runtime.mjs';

const target = {
  required: ['API_KEY'],
  properties: {API_KEY: {type: 'string', minLength: 4}, NODE_OPTIONS: {type: 'string'}},
};
const parent = {PATH: '/bin', PG_PASSWORD: 'parent-canary', LC_ALL: 'C'};

test('runtime passes only declared variables and the fixed inherited baseline', () => {
  const result = runtimeEnvironment(target, 'API_KEY=example\nOTHER=secret', parent);
  assert.deepEqual({...result.env}, {PATH: '/bin', LC_ALL: 'C', API_KEY: 'example'});
  assert.deepEqual(result.findings, []);
});

test('runtime refuses environment loader options and invalid values', () => {
  const result = runtimeEnvironment(target, 'API_KEY=x\nNODE_OPTIONS=--require=test', parent);
  assert.deepEqual(result.findings, [
    {rule: 'invalid-value', key: 'API_KEY'},
  ]);
  const loader = runtimeEnvironment(target, 'API_KEY=example\nNODE_OPTIONS=--require=test', parent);
  assert.deepEqual(loader.findings, [{rule: 'unsafe-process-environment', key: 'NODE_OPTIONS'}]);
});

test('runtime invokes the child directly and propagates its exit status', async () => {
  const child = new EventEmitter();
  const env = {API_KEY: 'example'};
  const result = runChild(['example', 'literal;argument'], env, (file, args, options) => {
    assert.equal(file, 'example');
    assert.deepEqual(args, ['literal;argument']);
    assert.equal(options.shell, false);
    assert.equal(options.env, env);
    queueMicrotask(() => child.emit('exit', 23, null));
    return child;
  });
  assert.equal(await result, 23);
});

test('runtime does not override inherited process paths from configuration', () => {
  const result = runtimeEnvironment({
    required: [], properties: {PaTh: {type: 'string'}},
  }, 'PaTh=/unexpected', {Path: '/known'});
  assert.deepEqual(result.findings, [{rule: 'unsafe-process-environment', key: 'PaTh'}]);
  assert.equal(result.env.Path, '/known');
  assert.equal(Object.hasOwn(result.env, 'PaTh'), false);
});

test('runtime removes signal listeners when the child fails to start', async () => {
  const child = new EventEmitter();
  const error = new Error('start failed');
  const before = process.listenerCount('SIGTERM');
  await assert.rejects(runChild(['example'], {}, () => {
    queueMicrotask(() => child.emit('error', error));
    return child;
  }), error);
  assert.equal(process.listenerCount('SIGTERM'), before);
});

test('run --dotenv reads a backtick value as it did before backticks existed: reported, not read', () => {
  const result = runtimeEnvironment(target, 'API_KEY=`example`', parent);
  assert.equal(result.env, undefined);
  assert.deepEqual(result.findings.map(finding => finding.rule), ['unsupported-dotenv-line']);
});
