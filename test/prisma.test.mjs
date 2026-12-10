import assert from 'node:assert/strict';
import test from 'node:test';
import {scan} from '../src/scan.mjs';

const file = 'prisma/schema.prisma';

test('Prisma adapter records datasource and generator configuration without reading comments or strings', () => {
  const source = [
    'datasource db {',
    '  provider = "postgresql"',
    '  url = env("DATABASE_URL")',
    '  // shadowDatabaseUrl = env("COMMENT")',
    '  other = "env(\\"STRING\\")"',
    '}',
    'generator client {',
    '  output = env("CLIENT_OUTPUT")',
    '  preview = env(key)',
    '}',
    'model User {',
    '  id Int @default(autoincrement())',
    '}',
  ].join('\n');
  const report = scan({files: [file], read: () => source});
  assert.deepEqual(report.references.map(({key, line, runtime}) => [key, line, runtime]), [
    ['DATABASE_URL', 3, 'prisma'], ['CLIENT_OUTPUT', 8, 'prisma'], [undefined, 9, 'prisma'],
  ]);
  assert(!JSON.stringify(report).includes('STRING'));
});

test('unbalanced Prisma files remain a coverage gap', () => {
  const report = scan({files: [file], read: () => 'datasource db { url = env("DB_URL")'});
  assert.deepEqual(report.references, []);
  assert.deepEqual(report.skipped, [{file, reason: 'prisma-unbalanced-block'}]);
});
