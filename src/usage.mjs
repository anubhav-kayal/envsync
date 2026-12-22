const commands = {
  access: ['(list|grant|revoke) --projects FILE [--oidc FILE --subject ID --project NAME --role ROLE]', 'Review project groupings and manage OIDC memberships.'],
  init: ['', 'Draft a configuration contract from source references.'],
  scan: ['[--ref SHA] [--json]', 'List recognized source references and scanner coverage.'],
  trace: ['KEY [--component NAME] [--ref SHA] [--json]', 'Find source references to a variable.'],
  doctor: ['[--environment NAME] [--component NAME] [--inventory FILE] [--max-age HOURS] [--gitleaks FILE] [--ref SHA] [--json]', 'Review target readiness and show the evidence behind each finding.'],
  validate: ['--component NAME --environment NAME --dotenv FILE [--json]', 'Validate values against the target contract without printing them.'],
  run: ['--component NAME --environment NAME (--dotenv FILE|- | --pull --address URL --project NAME [--vault-environment SLUG]) -- COMMAND [ARGS...]', 'Validate configuration and pass it directly to a child process. With --pull the values come from the vault (ENVSYNC_ACCESS_KEY), and the key is not passed on.'],
  diff: ['(--from FILE --to FILE [--exceptions FILE] | --base-ref SHA --head-ref SHA --component NAME --environment NAME) [--json]', 'Compare inventory observations or configuration contracts.'],
  guard: ['--base SHA --head SHA [--policy FILE] [--inventory FILE] [--max-age HOURS] [--base-gitleaks FILE --head-gitleaks FILE] [--block] [--json]', 'Review configuration changes between Git commits.'],
  impact: ['KEY [--environment NAME] [--inventory FILE] [--max-age HOURS] [--json]', 'Inspect references and target checks for a variable.'],
  graph: ['[--component NAME] [--environment NAME] [--inventory FILE] [--max-age HOURS]', 'Export configuration relationships as JSON.'],
  deployments: ['--address URL --project NAME', 'List deployment events shared by trusted workflows.'],
  snapshots: ['--address URL --project NAME [--id UUID]', 'List or retrieve project inventory snapshots.'],
  inventory: ['--config FILE', 'Collect metadata from a supported provider, including an EnvSync vault environment (provider "envsync").'],
  search: ['NAME --address URL --project NAME [--json]', 'Find variable names that contain NAME in a project, with their state in each environment. Needs ENVSYNC_ACCESS_KEY.'],
  handoff: ['(create [--file FILE] [--lifetime 5m..24h] [--single-open] --address URL | open [--out FILE] [--address URL])', 'Share a short text through a temporary link. It is sealed here and the server never sees the key. create reads the text from --file or standard input and needs a personal key with handoffs:write in ENVSYNC_ACCESS_KEY; open reads the link from standard input or ENVSYNC_HANDOFF_LINK and prints the text or writes it to a new owner-only file.'],
  pull: ['--address URL --project NAME --environment SLUG [--out FILE]', 'Write an environment\'s stored values as dotenv to standard output or a new owner-only file. Needs ENVSYNC_ACCESS_KEY.'],
  push: ['--address URL --project NAME --environment SLUG --file DOTENV [--apply] [--json]', 'Show which names a dotenv file would add or overwrite in an environment, and store them only with --apply. Needs ENVSYNC_ACCESS_KEY.'],
  policy: ['--address URL --project NAME [--patch FILE --if-version N]', 'Read or edit the shared project policy.'],
  publish: ['--address URL --project NAME --file REPORT [--kind scan|inventory|deployment] [--id UUID]', 'Send a metadata report to a self-hosted instance.'],
  diagnose: ['--log FILE [--environment NAME] [--inventory FILE] [--max-age HOURS] [--json]', 'Match sanitized logs against known configuration failure patterns.'],
  rotate: ['KEY --provider-config FILE [--apply --request-id UUID] [--json]', 'Plan or trigger an existing AWS Secrets Manager rotation.'],
  rollback: ['KEY --provider-config FILE --version N --expect-current N [--apply] [--json]', 'Plan or apply a KV v2 rollback using check-and-set.'],
  history: ['(--events FILE --deployment FILE | KEY --provider-config FILE) [--json]', 'Review provider versions or correlate deployment events.'],
};

export function printHelp(command) {
  if (command) {
    const [options, description] = commands[command];
    console.log(('Usage: envsync ' + command + ' ' + options).trimEnd() + '\n\n' + description);
    return;
  }
  console.log('Usage: envsync <command> [options]\n\nRun from the root of a Git repository.\n');
  for (const [name, [, description]] of Object.entries(commands)) {
    console.log('  ' + name.padEnd(11) + description);
  }
  console.log('\nRun envsync <command> --help for options.');
}

export function knownCommand(command) {
  return Object.hasOwn(commands, command);
}
