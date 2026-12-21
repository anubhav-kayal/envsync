#!/usr/bin/env node
import { existsSync, readFileSync, readSync, unlinkSync, writeFileSync, statSync } from 'node:fs';
import {manageAccess} from './access.mjs';
import {cloudInventory} from './cloud-inventory.mjs';
import {importGitleaks, leakFindings, newLeaks} from './leak-findings.mjs';
import {compareInventories, driftPolicy} from './drift.mjs';
import {compareContracts} from './contract-changes.mjs';
import {awsInventory, rotateAwsSecret} from './aws-inventory.mjs';
import {printHelp, knownCommand} from './usage.mjs';
import {formatSection} from './format.mjs';
import {randomUUID} from 'node:crypto';
import {openBaoInventory, openBaoVersions, publishScan, rollbackKV, projectPolicyRequest, projectInventoryRequest} from './provider.mjs';
import {impact, diagnose, correlate, dependencyGraph} from './intelligence.mjs';
import {environmentFromInput, runtimeEnvironment, runChild} from './runtime.mjs';
import {formatDotenv, readsBackInNode} from './dotenv.mjs';
import {createHandoffLink, openHandoffLink, readLifetime} from './handoff-client.mjs';
import {envsyncInventory, pushEntries, pushPlan, readDotenvFile, readNames, readValues, saveValues, searchNames, writeNewFile} from './vault-client.mjs';
import {safeDeployment, safeInventory, safeReport} from './server/report.mjs';
import { parseArgs } from 'node:util';
import {EnvSyncError, parseJson} from './errors.mjs';
import { checkout, scan } from './scan.mjs';
import { contract, doctor, guard, inventory, parseDotenv, readPolicy, suggestRule, validate } from './policy.mjs';

function input(file) {
  if (!file) throw new EnvSyncError('A required file option is missing. Run the command with --help.');
  const info = statSync(file, {throwIfNoEntry: false});
  if (!info?.isFile() || info.size > 1024 * 1024) {
    throw new EnvSyncError('Cannot read input file ' + JSON.stringify(file) + '. Expected a regular file up to 1 MiB.');
  }
  return readFileSync(file, 'utf8');
}

function readJson(file) {
  return parseJson(input(file), JSON.stringify(file));
}

function inputStdin() {
  const buffer = Buffer.alloc(64 * 1024);
  const chunks = [];
  let length = 0;
  for (;;) {
    const count = readSync(0, buffer, 0, buffer.length, null);
    if (count === 0) break;
    length += count;
    if (length > 1024 * 1024) throw new EnvSyncError('Input exceeds 1 MiB.');
    chunks.push(Buffer.from(buffer.subarray(0, count)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function readInventory(file) {
  return inventory(readJson(file));
}

async function run(command, args) {
  const common = {json: {type: 'boolean'}};
  const scans = {ref: {type: 'string'}};
  const filters = {component: {type: 'string'}, environment: {type: 'string'}};
  const inventories = {inventory: {type: 'string', multiple: true}, 'max-age': {type: 'string'}};
  const options = {
    init: {},
    access: {projects: {type: 'string'}, oidc: {type: 'string'}, subject: {type: 'string'},
      project: {type: 'string'}, role: {type: 'string'}},
    impact: {...scans, ...filters, ...inventories},
    graph: {...scans, ...filters, ...inventories},
    diagnose: {...scans, ...filters, ...inventories, log: {type: 'string'}},
    history: {events: {type: 'string'}, deployment: {type: 'string'}, 'provider-config': {type: 'string'}},
    inventory: {config: {type: 'string'}},
    search: {address: {type: 'string'}, project: {type: 'string'}},
    handoff: {address: {type: 'string'}, file: {type: 'string'}, lifetime: {type: 'string'}, 'single-open': {type: 'boolean'}, out: {type: 'string'}},
    pull: {address: {type: 'string'}, project: {type: 'string'}, environment: {type: 'string'}, out: {type: 'string'}},
    push: {address: {type: 'string'}, project: {type: 'string'}, environment: {type: 'string'}, file: {type: 'string'}, apply: {type: 'boolean'}},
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
    run: {...filters, dotenv: {type: 'string'}, pull: {type: 'boolean'}, address: {type: 'string'}, project: {type: 'string'}, 'vault-environment': {type: 'string'}},
    diff: {from: {type: 'string'}, to: {type: 'string'}, exceptions: {type: 'string'}, 'base-ref': {type: 'string'}, 'head-ref': {type: 'string'}, ...filters},
    guard: {base: {type: 'string'}, head: {type: 'string'}, block: {type: 'boolean'}, policy: {type: 'string'}, 'base-gitleaks': {type: 'string'}, 'head-gitleaks': {type: 'string'}, ...inventories},
  };
  if (!Object.hasOwn(options, command)) throw new EnvSyncError('Unknown command. Run envsync --help.');
  const separator = command === 'run' ? args.indexOf('--') : -1;
  const childArgs = separator < 0 ? [] : args.slice(separator + 1);
  if (command === 'run' && !childArgs.length) throw new EnvSyncError('Expected a command after --.');
  const parsedArgs = parseArgs({
    args: separator < 0 ? args : args.slice(0, separator), options: {...common, ...options[command]}, allowPositionals: ['trace', 'impact', 'history', 'rollback', 'rotate', 'access', 'search', 'handoff'].includes(command),
  });
  // The option set depends on the command, so the parser cannot infer a type for the values.
  const values = /** @type {Record<string, any>} */ (parsedArgs.values);
  const {positionals} = parsedArgs;
  const maxAge = values['max-age'];
  if (maxAge !== undefined && !/^[1-9]\d{0,3}$/.test(maxAge)) {
    throw new EnvSyncError('--max-age takes a whole number of hours from 1 to 9999.');
  }
  const freshness = {maxAgeMs: maxAge && Number(maxAge) * 60 * 60 * 1000};
  const snapshots = new Map();
  for (const file of values.inventory ?? []) {
    const snapshot = readInventory(file);
    if (snapshots.has(snapshot.scope)) throw new EnvSyncError('Duplicate inventory scope.');
    snapshots.set(snapshot.scope, snapshot);
  }

  const report = result => {
    if (values.json) {
      console.log(JSON.stringify({version: 1, ...result}, null, 2));
    } else {
      for (const [section, collection] of Object.entries(result)) {
        if (Array.isArray(collection)) console.log(formatSection(section, collection).join('\n'));
      }
    }
  };

  if (command === 'rotate') {
    if (positionals.length !== 1) throw new EnvSyncError('Select one provider key.');
    const config = readJson(values['provider-config']);
    if (config.provider !== 'aws-secrets-manager') throw new EnvSyncError('AWS Secrets Manager provider required.');
    const result = rotateAwsSecret(config, {
      key: positionals[0], apply: values.apply === true, requestId: values['request-id'],
    });
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else if (result.status === 'requested') console.log(result.key + ' rotation requested. Request ID: ' + result.requestId);
    else console.log('Plan: request configured rotation for ' + result.key + ' in ' + result.region + '. Apply with an explicit request ID.');
    return 0;
  }

  if (command === 'access') {
    if (positionals.length !== 1 || !values.projects) throw new EnvSyncError('Select an access action and projects file.');
    console.log(JSON.stringify(manageAccess(positionals[0], values), null, 2));
    return 0;
  }

  if (command === 'rollback') {
    if (positionals.length !== 1 || !/^[1-9]\d*$/.test(values.version ?? '')
      || !/^[1-9]\d*$/.test(values['expect-current'] ?? '')) throw new EnvSyncError('Invalid rollback arguments.');
    const config = readJson(values['provider-config']);
    if (!['openbao', 'vault'].includes(config.provider ?? 'openbao')) throw new EnvSyncError('KV v2 provider required.');
    const apply = values.apply === true;
    const token = apply ? process.env.ENVSYNC_OPERATION_TOKEN : process.env.ENVSYNC_PROVIDER_TOKEN;
    const result = await rollbackKV(config, token, {
      key: positionals[0], version: Number(values.version), expectedCurrent: Number(values['expect-current']), apply,
    });
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else if ('newVersion' in result) console.log(result.key + ' restored as version ' + result.newVersion);
    else console.log('Plan: restore ' + result.key + ' from version ' + result.sourceVersion + ' using check-and-set. Add --apply to write.');
    return 0;
  }

  if (command === 'history') {
    if (values['provider-config']) {
      if (positionals.length !== 1 || values.events || values.deployment) throw new EnvSyncError('Select one provider key.');
      const config = readJson(values['provider-config']);
      if (!['openbao', 'vault'].includes(config.provider ?? 'openbao')) throw new EnvSyncError('Provider history is unavailable.');
      const history = await openBaoVersions(config, process.env.ENVSYNC_PROVIDER_TOKEN, positionals[0]);
      if (values.json) console.log(JSON.stringify({version: 1, ...history}, null, 2));
      else {
        console.log(history.key + ' · ' + history.scope + ' · Current version ' + history.currentVersion);
        for (const version of history.versions) console.log([version.version, version.state, version.createdAt].join('  '));
      }
      return 0;
    }
    if (positionals.length) throw new EnvSyncError('Provider history requires a provider config.');
    const events = readJson(values.events);
    const deployment = readJson(values.deployment);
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

  if (command === 'pull') {
    const {entries} = await readValues({address: values.address, project: values.project, environment: values.environment, key: process.env.ENVSYNC_ACCESS_KEY ?? ''});
    const text = formatDotenv(entries);
    const inexact = entries.filter(([, value]) => !readsBackInNode(value)).map(([name]) => name);
    if (values.out) writeNewFile(values.out, text);
    else process.stdout.write(text);
    if (inexact.length) console.error('EnvSync: Node\'s own --env-file would read these differently, because the value holds a carriage return or a quote mix no single form carries: ' + inexact.join(', '));
    if (text.includes('`')) console.error('EnvSync: a value holds or is written with a backtick. Load this file with a dotenv loader or run --pull; a shell that sources it would run that text as a command.');
    if (values.out) console.error('EnvSync: wrote ' + entries.length + ' variable(s) to ' + JSON.stringify(values.out) + ' (owner-only).');
    return 0;
  }

  if (command === 'handoff') {
    const action = positionals[0];
    if (positionals.length !== 1 || !['create', 'open'].includes(action)) throw new EnvSyncError('Use handoff create or handoff open.');
    // Text and links come from a file, standard input or the environment, never from an option, so they are not in a process list.
    if (action === 'create') {
      const text = values.file ? input(values.file) : inputStdin();
      const made = await createHandoffLink({address: values.address, key: process.env.ENVSYNC_ACCESS_KEY ?? '', text, lifetime: readLifetime(values.lifetime), singleOpen: values['single-open'] === true});
      console.log(made.link);
      console.error('EnvSync: the link works until ' + made.expiresAt + (values['single-open'] ? ' and opens once' : '') + '. Send it only to the person who should read it.');
      return 0;
    }
    const link = (process.env.ENVSYNC_HANDOFF_LINK ?? inputStdin()).trim();
    const text = await openHandoffLink({link, address: values.address});
    if (values.out) writeNewFile(values.out, text);
    else process.stdout.write(text);
    return 0;
  }

  if (command === 'search') {
    if (positionals.length !== 1) throw new EnvSyncError('Search for one name, or part of one.');
    const found = await searchNames({address: values.address, project: values.project, key: process.env.ENVSYNC_ACCESS_KEY ?? ''}, positionals[0] ?? '');
    if (values.json) console.log(JSON.stringify({version: 1, ...found}, null, 2));
    else {
      for (const item of found.items) {
        console.log(item.key.padEnd(32) + item.state.padEnd(10) + Object.entries(item.cells).map(([environment, status]) => environment + ': ' + (status ?? 'not tracked')).join('  '));
      }
      console.log(found.items.length + ' of ' + found.total + ' name(s) in ' + values.project + ' match.');
    }
    return 0;
  }

  if (command === 'push') {
    const where = {address: values.address, project: values.project, environment: values.environment, key: process.env.ENVSYNC_ACCESS_KEY ?? ''};
    // The file is read and checked first, so a file that is wrong never reaches the server.
    const entries = pushEntries(readDotenvFile(values.file));
    const {revision, names} = await readNames(where);
    const plan = pushPlan(names, entries);
    const apply = values.apply === true;
    const saved = apply ? await saveValues(where, revision, entries) : undefined;
    if (values.json) console.log(JSON.stringify({version: 1, applied: apply, revision: saved?.revision ?? revision, ...plan}, null, 2));
    else {
      console.log(where.project + '/' + where.environment + ' (revision ' + revision + '): ' + plan.add.length + ' to add, ' + plan.overwrite.length + ' to overwrite, ' + plan.untouched + ' stored name(s) not in the file stay as they are.');
      for (const name of plan.add) console.log('  add        ' + name);
      for (const name of plan.overwrite) console.log('  overwrite  ' + name);
      console.log(saved ? 'Stored. The environment is now at revision ' + saved.revision + '.' : 'Nothing was stored. Add --apply to store these values.');
    }
    return 0;
  }

  if (command === 'inventory') {
    const config = readJson(values.config);
    const provider = config.provider ?? 'openbao';
    let result;
    if (provider === 'aws-secrets-manager') result = awsInventory(config);
    else if (['gcp-secret-manager', 'azure-key-vault'].includes(provider)) result = cloudInventory(config);
    else if (provider === 'envsync') result = await envsyncInventory(config, process.env.ENVSYNC_ACCESS_KEY ?? '');
    else if (['openbao', 'vault'].includes(provider)) result = await openBaoInventory(config, process.env.ENVSYNC_PROVIDER_TOKEN);
    else throw new EnvSyncError('Unknown inventory provider.');
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }

  if (command === 'policy') {
    const patch = values.patch === undefined ? undefined : readJson(values.patch);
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
    if (!Object.hasOwn(validators, kind)) throw new EnvSyncError('Invalid report kind.');
    const parsed = readJson(values.file);
    const result = await publishScan({
      address: values.address, project: values.project, token: process.env.ENVSYNC_PUBLISH_TOKEN, kind,
      id: values.id ?? randomUUID(), report: validators[kind](parsed),
    });
    console.log(JSON.stringify(result));
    return 0;
  }

  if (command === 'diff' && (values['base-ref'] || values['head-ref'])) {
    if (!values['base-ref'] || !values['head-ref'] || !values.component || !values.environment || values.from || values.to || values.exceptions) {
      throw new EnvSyncError('Select both ref revisions and one contract target.');
    }
    const id = values.component + '/' + values.environment;
    const select = ref => contract(checkout(ref)).find(target => target.id === id);
    const previous = select(values['base-ref']);
    const next = select(values['head-ref']);
    if (!previous || !next) throw new EnvSyncError('Contract target must be present in both revisions.');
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
    if (!values.base || !values.head) throw new EnvSyncError('Guard requires base and head commits.');
    const baseTree = checkout(values.base);
    const headTree = checkout(values.head);
    const policy = values.policy ? readPolicy(baseTree.read(values.policy)) : readPolicy('{}');
    const baseTargets = contract(baseTree);
    const headTargets = contract(headTree);
    const baseScopes = new Set(baseTargets.map(target => target.scope));
    const trusted = new Map([...snapshots].filter(([scope]) => baseScopes.has(scope)));
    const before = doctor(scan(baseTree), baseTargets, trusted, freshness);
    const facts = scan(headTree);
    const after = doctor(facts, headTargets, trusted, freshness);
    const findings = guard(baseTargets, headTargets, before, after, facts.references);
    const requireLeakReports = (values.block || policy.mode === 'blocking')
      && policy.blockingRules.includes('possible-secret-exposure');
    if (requireLeakReports || values['base-gitleaks'] || values['head-gitleaks']) {
      if (!values['base-gitleaks'] || !values['head-gitleaks']) throw new EnvSyncError('Provide both base and head reports.');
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
    const properties = Object.fromEntries(scan(tree).references.filter(ref => ref.key).map(ref => [ref.key, suggestRule(ref.key)]));
    const manifest = {targets: [{component: 'app', environment: 'development', root: '.', scope: 'development', schema: 'env.schema.json'}]};
    writeFileSync('env.schema.json', JSON.stringify({$schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties}, null, 2) + '\n', {flag: 'wx'});
    try {
      writeFileSync('envsync.json', JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx'});
    } catch (error) {
      unlinkSync('env.schema.json');
      throw error;
    }
    console.log('Created envsync.json and env.schema.json. Types are guessed from variable names. Review them, then run envsync doctor.');
    return 0;
  }

  if (command === 'scan' || command === 'trace') {
    const facts = scan(tree);
    if (command === 'trace') {
      if (positionals.length !== 1) throw new EnvSyncError('Trace requires one key.');
      const roots = values.component
        ? contract(tree).filter(target => target.component === values.component).map(target => target.root)
        : ['.'];
      if (!roots.length) throw new EnvSyncError('Unknown component.');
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
  if (!targets.length) throw new EnvSyncError('No matching targets.');
  if (command === 'validate') {
    if (targets.length !== 1) throw new EnvSyncError('Select one target.');
    const findings = validate(targets[0], parseDotenv(input(values.dotenv ?? values['env-file'])));
    report({findings});
    return findings.length ? 1 : 0;
  }
  if (command === 'run') {
    if (targets.length !== 1 || !values.component || !values.environment) throw new EnvSyncError('Select one explicit target.');
    if (values.pull && values.dotenv) throw new EnvSyncError('Use --pull or --dotenv, not both.');
    if (!values.pull && (values.address || values.project || values['vault-environment'])) throw new EnvSyncError('--address, --project and --vault-environment go with --pull.');
    let result;
    if (values.pull) {
      // The values go from the server into the child's environment and never through a file. The access key stays out of it.
      const {entries} = await readValues({address: values.address, project: values.project, environment: values['vault-environment'] ?? values.environment, key: process.env.ENVSYNC_ACCESS_KEY ?? ''});
      result = environmentFromInput(targets[0], {values: new Map(entries), findings: []}, process.env, ['ENVSYNC_ACCESS_KEY']);
    } else {
      result = runtimeEnvironment(targets[0], values.dotenv === '-' ? inputStdin() : input(values.dotenv));
    }
    const {env, findings} = result;
    if (findings.length) {
      report({findings});
      return 1;
    }
    return runChild(childArgs, env);
  }
  const facts = scan(tree);
  const result = doctor(facts, targets, snapshots, freshness);
  if (values.gitleaks) result.findings.push(...leakFindings(importGitleaks(input(values.gitleaks)), targets));
  if (command === 'impact') {
    if (positionals.length !== 1) throw new EnvSyncError('Impact requires one key.');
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
  } catch (error) {
    if (error instanceof EnvSyncError) {
      console.error('EnvSync: ' + error.message);
    } else if (error?.code?.startsWith?.('ERR_PARSE_ARGS_')) {
      console.error('EnvSync: Unrecognized or incomplete option. Run envsync ' + command + ' --help.');
    } else {
      // Unexpected errors can quote input, so their text stays hidden.
      console.error('EnvSync could not complete the command. Check the arguments, Git root, and input formats.');
    }
    process.exitCode = 2;
  }
}
