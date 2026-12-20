import {render} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ServicesProvider, useServices} from '../src/services';
import type {Methods} from '../src/types';

const methods = {password: true, oidc: false, signup: 'invite'} as Methods;
const fetch = async () => new Response('{}');

test('re-rendering the provider with the same inputs keeps the same services, so screens do not fetch again', () => {
  const seen: unknown[] = [];
  function Probe() { seen.push(useServices()); return null; }
  const view = render(<ServicesProvider fetch={fetch} methods={methods}><Probe /></ServicesProvider>);
  view.rerender(<ServicesProvider fetch={fetch} methods={methods}><Probe /></ServicesProvider>);
  assert.ok(seen.length >= 2);
  assert.equal(seen[0], seen[seen.length - 1]);
});
