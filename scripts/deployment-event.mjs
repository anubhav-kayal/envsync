import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {safeDeployment} from '../src/server/report.mjs';

const [, , destination, status, occurredAt = new Date().toISOString()] = process.argv;
const {ENVSYNC_TARGET, ENVSYNC_DEPLOYMENT_ID, ENVSYNC_REVISION} = process.env;
if (!destination) throw new Error('Usage: node scripts/deployment-event.mjs FILE STATUS [UTC_TIME]');
const event = safeDeployment({
  version: 1, deploymentId: ENVSYNC_DEPLOYMENT_ID,
  target: ENVSYNC_TARGET, revision: ENVSYNC_REVISION,
  status, occurredAt,
});
const identity = [event.target, event.deploymentId, event.revision, event.status].join('\n');
const bytes = createHash('sha256').update(identity).digest().subarray(0, 16);
bytes[6] = (bytes[6] & 15) | 128;
bytes[8] = (bytes[8] & 63) | 128;
const hex = bytes.toString('hex');
const id = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
await writeFile(destination, JSON.stringify(event, null, 2) + '\n', {flag: 'wx', mode: 0o600});
console.log(id);
