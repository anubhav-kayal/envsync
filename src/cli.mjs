#!/usr/bin/env node
import { existsSync, readFileSync, readSync, unlinkSync, writeFileSync, statSync } from 'node:fs';
import {manageAccess} from './access.mjs';
import {cloudInventory} from './cloud-inventory.mjs';
import {importGitleaks, leakFindings, newLeaks} from './leak-findings.mjs';
import {compareInventories, driftPolicy} from './drift.mjs';
import {compareContracts} from './contract-changes.mjs';
import {awsInventory, rotateAwsSecret} from './aws-inventory.mjs';
import {printHelp, knownCommand} from './usage.mjs';
import {randomUUID} from 'node:crypto';
import {openBaoInventory, openBaoVersions, publishScan, rollbackKV, projectPolicyRequest, projectInventoryRequest} from './provider.mjs';
import {impact, diagnose, correlate, dependencyGraph} from './intelligence.mjs';
import {runtimeEnvironment, runChild} from './runtime.mjs';
import {safeDeployment, safeInventory, safeReport} from './server/report.mjs';
import { parseArgs } from 'node:util';
import { checkout, scan } from './scan.mjs';
import { contract, doctor, guard, inventory, parseDotenv, readPolicy, validate } from './policy.mjs';

function input(file) {
  if (!file || !statSync(file).isFile() || statSync(file).size > 1024 * 1024) {
    throw new Error('Expected a regular input file up to 1 MiB.');
  }
  return readFileSync(file, 'utf8');
}

function inputStdin() {
  const buffer = Buffer.alloc(64 * 1024);
  const chunks = [];
  let length = 0;
  for (;;) {
    const count = readSync(0, buffer, 0, buffer.length, null);
    if (count === 0) break;
    length += count;
    if (length > 1024 * 1024) throw new Error('Input exceeds 1 MiB.');
    chunks.push(Buffer.from(buffer.subarray(0, count)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function readInventory(file) {
  return inventory(JSON.parse(input(file)));
}

async function run(command, args) {
  const common = {json: {type: 'boolean'}};
  const scans = {ref: {type: 'string'}};
  const filters = {component: {type: 'string'}, environment: {type: 'string'}};
  const inventories = {inventory: {type: 'string', multiple: true}};
  const options = {
    init: {},
    access: {projects: {type: 'string'}, oidc: {type: 'string'}, subject: {type: 'string'},
      project: {type: 'string'}, role: {type: 'string'}},
    impact: {...scans, ...filters, ...inventories},
    graph: {...scans, ...filters, ...inventories},
    diagnose: {...scans, ...filters, ...inventories, log: {type: 'string'}},
    history: {events: {type: 'string'}, deployment: {type: 'string'}, 'provider-config': {type: 'string'}},
    inventory: {config: {type: 'string'}},
    deployments: {address: {type: 'string'}, project: {type: 'string'}},
    snapshots: {address: {type: 'string'}, project: {type: 'string'}, id: {type: 'string'}},

    rotate: {'provider-config': {type: 'string'}, 'request-id': {type: 'string'}, apply: {type: 'boolean'}},
    rollback: {'provider-config': {type: 'string'}, version: {type: 'string'},
      'expect-current': {type: 'string'}, apply: {type: 'boolean'}},
    policy: {address: {type: 'string'}, project: {type: 'string'}, patch: {type: 'string'}, 'if-version': {type: 'string'}},
    publish: {address: {type: 'string'}, project: {type: 'string'}, file: {type: 'string'}, id: {type: 'string'}, kind: {type: 'string'}},
    scan: scans,
    trace: {...scans, component: filters.component},
    doctor: {...scans, ...filters, ...inventories, gitleaks: {type: 'string'}},
    validate: {...filters, dotenv: {type: 'string'}, 'env-file': {type: 'string'}},
    run: {...filters, dotenv: {type: 'string'}},
    diff: {from: {type: 'string'}, to: {type: 'string'}, exceptions: {type: 'string'}, 'base-ref': {type: 'string'}, 'head-ref': {type: 'string'}, ...filters},
    guard: {base: {type: 'string'}, head: {type: 'string'}, block: {type: 'boolean'}, policy: {type: 'string'}, 'base-gitleaks': {type: 'string'}, 'head-gitleaks': {type: 'string'}, ...inventories},
  };
  if (!Object.hasOwn(options, command)) throw new Error('Unknown command.');
  const separator = command === 'run' ? args.indexOf('--') : -1;
  const childArgs = separator < 0 ? [] : args.slice(separator + 1);
  if (command === 'run' && !childArgs.length) throw new Error('Expected a command after --.');
  const {values, positionals} = parseArgs({
    args: separator < 0 ? args : args.slice(0, separator), options: {...common, ...options[command]}, allowPositionals: ['trace', 'impact', 'history', 'rollback', 'rotate', 'access'].includes(command),
  });
  const snapshots = new Map();
  for (const file of values.inventory ?? []) {
    const snapshot = readInventory(file);
    if (snapshots.has(snapshot.scope)) throw new Error('Duplicate inventory scope.');
    snapshots.set(snapshot.scope, snapshot);
  }

  const report = result => {
    if (values.json) {
      console.log(JSON.stringify({version: 1, ...result}, null, 2));
    } else {
      for (const [section, collection] of Object.entries(result)) {
        if (!Array.isArray(collection)) continue;
        console.log(section + ' (' + collection.length + ')');
        for (const item of collection) {
          const location = item.file && item.line ? item.file + ':' + item.line + ':' + item.column : item.file;
          console.log('  ' + JSON.stringify([item.rule, item.key, item.target, item.status, item.confidence, location, item.reason, item.detector, item.remediation, item.occurredAt, item.changes?.join(', ')]
            .filter(Boolean).join('  ')));
          for (const ref of item.evidence ?? []) console.log('    ' + JSON.stringify(ref.file + ':' + ref.line + ':' + ref.column));
        }
      }
    }
  };

  if (command === 'rotate') {
    if (positionals.length !== 1) throw new Error('Select one provider key.');
    const config = JSON.parse(input(values['provider-config']));
    if (config.provider !== 'aws-secrets-manager') throw new Error('AWS Secrets Manager provider required.');
    const result = rotateAwsSecret(config, {
      key: positionals[0], apply: values.apply === true, requestId: values['request-id'],
    });
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else if (result.status === 'requested') console.log(result.key + ' rotation requested. Request ID: ' + result.requestId);
    else console.log('Plan: request configured rotation for ' + result.key + ' in ' + result.region + '. Apply with an explicit request ID.');
    return 0;
  }

  if (command === 'access') {
    if (positionals.length !== 1 || !values.projects) throw new Error('Select an access action and projects file.');
    console.log(JSON.stringify(manageAccess(positionals[0], values), null, 2));
    return 0;
  }

  if (command === 'rollback') {
    if (positionals.length !== 1 || !/^[1-9]\d*$/.test(values.version ?? '')
      || !/^[1-9]\d*$/.test(values['expect-current'] ?? '')) throw new Error('Invalid rollback arguments.');
    const config = JSON.parse(input(values['provider-config']));
    if (!['openbao', 'vault'].includes(config.provider ?? 'openbao')) throw new Error('KV v2 provider required.');
    const apply = values.apply === true;
    const token = apply ? process.env.ENVSYNC_OPERATION_TOKEN : process.env.ENVSYNC_PROVIDER_TOKEN;
    const result = await rollbackKV(config, token, {
      key: positionals[0], version: Number(values.version), expectedCurrent: Number(values['expect-current']), apply,
    });
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else if (apply) console.log(result.key + ' restored as version ' + result.newVersion);
    else console.log('Plan: restore ' + result.key + ' from version ' + result.sourceVersion + ' using check-and-set. Add --apply to write.');
    return 0;
  }

  if (command === 'history') {
    if (values['provider-config']) {
      if (positionals.length !== 1 || values.events || values.deployment) throw new Error('Select one provider key.');
      const config = JSON.parse(input(values['provider-config']));
      if (!['openbao', 'vault'].includes(config.provider ?? 'openbao')) throw new Error('Provider history is unavailable.');
      const history = await openBaoVersions(config, process.env.ENVSYNC_PROVIDER_TOKEN, positionals[0]);
      if (values.json) console.log(JSON.stringify({version: 1, ...history}, null, 2));
      else {
        console.log(history.key + ' · ' + history.scope + ' · Current version ' + history.currentVersion);
        for (const version of history.versions) console.log([version.version, version.state, version.createdAt].join('  '));
      }
      return 0;
    }
    if (positionals.length) throw new Error('Provider history requires a provider config.');
    const events = JSON.parse(input(values.events));
    const deployment = JSON.parse(input(values.deployment));
    report({events: correlate(events, deployment)});
    return 0;
  }

  if (command === 'snapshots' || command === 'deployments') {
    const result = await projectInventoryRequest({
      address: values.address, project: values.project, id: values.id,
      token: process.env.ENVSYNC_PROJECT_TOKEN, kind: command === 'deployments' ? 'deployment' : 'inventory',
    });
    console.log(JSON.stringify(values.id ? safeInventory(result) : result, null, 2));
    return 0;
  }

  if (command === 'inventory') {
    const config = JSON.parse(input(values.config));
    const provider = config.provider ?? 'openbao';
    let result;
    if (provider === 'aws-secrets-manager') result = awsInventory(config);
    else if (['gcp-secret-manager', 'azure-key-vault'].includes(provider)) result = cloudInventory(config);
    else if (['openbao', 'vault'].includes(provider)) result = await openBaoInventory(config, process.env.ENVSYNC_PROVIDER_TOKEN);
    else throw new Error('Unknown inventory provider.');
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }

  if (command === 'policy') {
    const patch = values.patch === undefined ? undefined : JSON.parse(input(values.patch));
    const result = await projectPolicyRequest({
      address: values.address, project: values.project,
      token: process.env.ENVSYNC_PROJECT_TOKEN, version: values['if-version'], patch,
    });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }

  if (command === 'publish') {
    const kind = values.kind ?? 'scan';
    const validators = {scan: safeReport, inventory: safeInventory, deployment: safeDeployment};
    if (!Object.hasOwn(validators, kind)) throw new Error('Invalid report kind.');
    const parsed = JSON.parse(input(values.file));
    const result = await publishScan({
      address: values.address, project: values.project, token: process.env.ENVSYNC_PUBLISH_TOKEN, kind,
      id: values.id ?? randomUUID(), report: validators[kind](parsed),
    });
    console.log(JSON.stringify(result));
    return 0;
  }

  if (command === 'diff' && (values['base-ref'] || values['head-ref'])) {
    if (!values['base-ref'] || !values['head-ref'] || !values.component || !values.environment || values.from || values.to || values.exceptions) {
      throw new Error('Select both ref revisions and one contract target.');
    }
    const id = values.component + '/' + values.environment;
    const select = ref => contract(checkout(ref)).find(target => target.id === id);
    const previous = select(values['base-ref']);
    const next = select(values['head-ref']);
    if (!previous || !next) throw new Error('Contract target must be present in both revisions.');
    report({checks: compareContracts(previous, next)});
    return 0;
  }

  if (command === 'diff') {
    const left = readInventory(values.from);
    const right = readInventory(values.to);
    const exceptions = values.exceptions ? driftPolicy(input(values.exceptions)) : [];
    report({checks: compareInventories(left, right, exceptions)});
    return 0;
  }

  if (command === 'guard') {
    if (!values.base || !values.head) throw new Error('Guard requires base and head commits.');
    const baseTree = checkout(values.base);
    const headTree = checkout(values.head);
    const policy = values.policy ? readPolicy(baseTree.read(values.policy)) : readPolicy('{}');
    const baseTargets = contract(baseTree);
    const headTargets = contract(headTree);
    const baseScopes = new Set(baseTargets.map(target => target.scope));
    const trusted = new Map([...snapshots].filter(([scope]) => baseScopes.has(scope)));
    const before = doctor(scan(baseTree), baseTargets, trusted);
    const facts = scan(headTree);
    const after = doctor(facts, headTargets, trusted);
    const findings = guard(baseTargets, headTargets, before, after, facts.references);
    const requireLeakReports = (values.block || policy.mode === 'blocking')
      && policy.blockingRules.includes('possible-secret-exposure');
    if (requireLeakReports || values['base-gitleaks'] || values['head-gitleaks']) {
      if (!values['base-gitleaks'] || !values['head-gitleaks']) throw new Error('Provide both base and head reports.');
      const previous = leakFindings(importGitleaks(input(values['base-gitleaks'])), baseTargets);
      const proposed = leakFindings(importGitleaks(input(values['head-gitleaks'])), headTargets);
      findings.push(...newLeaks(previous, proposed));
    }
    if (policy.requireFreshInventory) {
      for (const check of after.checks.filter(check => check.status === 'unknown')) {
        findings.push({rule: 'required-inventory-unknown', target: check.target, key: check.key, evidence: check.evidence});
      }
    }
    const blocking = new Set(policy.blockingRules);
    report({revision: headTree.revision, findings, checks: after.checks, skipped: after.skipped});
    return (values.block || policy.mode === 'blocking') && findings.some(finding => blocking.has(finding.rule)) ? 1 : 0;
  }

  const tree = checkout(values.ref);
  if (command === 'init') {
    if (existsSync('envsync.json') || existsSync('env.schema.json')) {
      console.error('Setup files already exist. Open envsync.json to review the project targets.');
      return 2;
    }
    const properties = Object.fromEntries(scan(tree).references.filter(ref => ref.key).map(ref => [ref.key, {type: 'string'}]));
    const manifest = {targets: [{component: 'app', environment: 'development', root: '.', scope: 'development', schema: 'env.schema.json'}]};
    writeFileSync('env.schema.json', JSON.stringify({$schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties}, null, 2) + '\n', {flag: 'wx'});
    try {
      writeFileSync('envsync.json', JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx'});
    } catch (error) {
      unlinkSync('env.schema.json');
      throw error;
    }
    console.log('Created envsync.json and env.schema.json. Review the suggested variables, then run envsync doctor.');
    return 0;
  }

  if (command === 'scan' || command === 'trace') {
    const facts = scan(tree);
    if (command === 'trace') {
      if (positionals.length !== 1) throw new Error('Trace requires one key.');
      const roots = values.component
        ? contract(tree).filter(target => target.component === values.component).map(target => target.root)
        : ['.'];
      if (!roots.length) throw new Error('Unknown component.');
      facts.references = facts.references.filter(ref => (!ref.key || ref.key === positionals[0])
        && roots.some(root => root === '.' || ref.file.startsWith(root + '/')));
    }
    report(facts);
    return 0;
  }

  if (command === 'doctor' && !tree.revision && !existsSync('envsync.json')) {
    const facts = scan(tree);
    report(facts);
    console.error('No project contract found. Run envsync init to draft one from these references.');
    return 0;
  }

  const targets = contract(tree).filter(target => (!values.component || target.component === values.component)
    && (!values.environment || target.environment === values.environment));
  if (!targets.length) throw new Error('No matching targets.');
  if (command === 'validate') {
    if (targets.length !== 1) throw new Error('Select one target.');
    const findings = validate(targets[0], parseDotenv(input(values.dotenv ?? values['env-file'])));
    report({findings});
    return findings.length ? 1 : 0;
  }
  if (command === 'run') {
    if (targets.length !== 1 || !values.component || !values.environment) throw new Error('Select one explicit target.');
    const contents = values.dotenv === '-' ? inputStdin() : input(values.dotenv);
    const {env, findings} = runtimeEnvironment(targets[0], contents);
    if (findings.length) {
      report({findings});
      return 1;
    }
    return runChild(childArgs, env);
  }
  const facts = scan(tree);
  const result = doctor(facts, targets, snapshots);
  if (values.gitleaks) result.findings.push(...leakFindings(importGitleaks(input(values.gitleaks)), targets));
  if (command === 'impact') {
    if (positionals.length !== 1) throw new Error('Impact requires one key.');
    const references = facts.references.filter(ref =>
      targets.some(target => target.root === '.' || ref.file.startsWith(target.root + '/')));
    report(impact({...facts, references, checks: result.checks}, positionals[0]));
  } else if (command === 'graph') {
    const references = facts.references.filter(ref =>
      targets.some(target => target.root === '.' || ref.file.startsWith(target.root + '/')));
    console.log(JSON.stringify({version: 1, ...dependencyGraph(references, result.checks)}, null, 2));
  } else if (command === 'diagnose') {
    report({findings: diagnose(input(values.log), result.checks), skipped: facts.skipped});
  } else {
    report({revision: tree.revision, ...result});
  }
  return 0;
}

const [command, ...args] = process.argv.slice(2);
if (!command || command === '--help' || command === '-h') {
  printHelp();
} else if (knownCommand(command) && args.length === 1 && ['--help', '-h'].includes(args[0])) {
  printHelp(command);
} else {
  try {
    process.exitCode = await run(command, args);
  } catch {
    console.error('EnvSync could not complete the command. Check the arguments, Git root, and input formats.');
    process.exitCode = 2;
  }
}
