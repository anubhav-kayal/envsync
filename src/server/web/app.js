import {dom} from './dom.js';

const sample = {
  checks: [
    {key: 'DATABASE_URL', target: 'billing/production', status: 'absent', evidence: [{file: 'src/billing/database.ts', line: 12}]},
    {key: 'DATABASE_URL', target: 'billing/staging', status: 'present', evidence: [{file: 'src/billing/database.ts', line: 12}]},
    {key: 'PAYMENT_API_KEY', target: 'billing/production', status: 'present', evidence: [{file: 'src/billing/payments.ts', line: 8}]},
    {key: 'REDIS_URL', target: 'billing/production', status: 'unknown', evidence: [{file: 'src/billing/queue.ts', line: 6}]},
  ],
  findings: [{rule: 'missing-required', target: 'billing/production', key: 'DATABASE_URL'}],
};
const statusLabels = {present: 'Present', absent: 'Missing', unknown: 'Unknown'};
const statusHelp = {
  present: 'The inventory contains this key.',
  absent: 'A complete inventory for this target is missing this required key.',
  unknown: 'The report has no conclusive inventory evidence for this key.',
};

/**
 * The configuration report: the sample, a project opened with a reader token, and the projects a
 * provider session can open.
 */
export function createReport({document, fetch}) {
  const {byId, element, list, message} = dom(document);
  const picker = byId('scan');
  let connection;
  let operation;

  async function get(path, signal) {
    const {project, token} = connection;
    const response = await fetch('/v1/projects/' + encodeURIComponent(project) + path, {
      headers: token ? {authorization: 'Bearer ' + token} : {}, cache: 'no-store', signal,
    });
    if (response.status === 401) throw new Error('Access denied. Check the project ID and use its reader token or sign in with SSO if configured.');
    if (!response.ok) throw new Error('The server could not load this report. Try again.');
    return response.json();
  }

  function execute(task, region = 'status') {
    operation?.abort();
    operation = new AbortController();
    const {signal} = operation;
    message(region, 'Loading…');
    task(signal).then(() => {
      if (!signal.aborted) message(region, '');
    }).catch(error => {
      if (!signal.aborted) message(region, error.message);
    });
  }

  function render(report) {
    const counts = {absent: 0, present: 0, unknown: 0};
    let selected;
    function select(check, button) {
      selected?.removeAttribute('aria-current');
      selected = button;
      selected?.setAttribute('aria-current', 'true');
      byId('trace-title').textContent = check.key;
      byId('trace-status').textContent = statusHelp[check.status];
      byId('targets').textContent = check.target;
      byId('files').replaceChildren(...(check.evidence.length
        ? check.evidence.map(ref => element('code', ref.file + ':' + ref.line))
        : [element('span', 'No references recorded')]));
    }
    const buttons = [];
    const rows = report.checks.map(check => {
      counts[check.status]++;
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      const button = element('button', check.key);
      button.type = 'button';
      button.className = 'key';
      button.addEventListener('click', () => select(check, button));
      buttons.push(button);
      const badge = element('span', statusLabels[check.status]);
      badge.className = 'badge ' + check.status;
      const state = document.createElement('td');
      state.append(badge);
      cell.append(button);
      row.append(cell, element('td', check.target), state);
      return row;
    });
    byId('summary').replaceChildren(...Object.entries(counts).map(([state, count]) => {
      const tile = document.createElement('div');
      tile.className = 'stat ' + state;
      tile.append(element('strong', count), element('span', statusLabels[state]));
      return tile;
    }));
    byId('checks').replaceChildren(...rows);
    byId('trace').hidden = rows.length === 0;
    if (!rows.length) {
      const row = document.createElement('tr');
      const cell = element('td', 'This scan recorded no required variables.');
      cell.colSpan = 3;
      row.append(cell);
      byId('checks').append(row);
    } else {
      const missing = report.checks.findIndex(check => check.status === 'absent');
      const index = Math.max(0, missing);
      select(report.checks[index], buttons[index]);
    }
    list('findings', report.findings.map(finding => [
      finding.rule.replaceAll('-', ' '), finding.key, finding.target,
    ].filter(Boolean).join(' · ')), 'No findings recorded');
  }

  async function showReport(signal) {
    const report = await get('/scans/' + picker.value, signal);
    if (!signal.aborted) render(report);
  }

  function showSample() {
    operation?.abort();
    connection = undefined;
    byId('scope').textContent = 'Sample project / Billing';
    byId('description').textContent = 'See how a missing database setting can reach production. Select a variable to follow its evidence.';
    for (const id of ['history', 'scan-picker']) byId(id).hidden = true;
    message('status', '');
    message('connection-status', '');
    render(sample);
  }

  byId('connect').addEventListener('submit', event => {
    event.preventDefault();
    if (connection) showSample();
    connection = {project: byId('project').value.trim(), token: byId('token').value.trim()};
    execute(async signal => {
      const [{items}, audit] = await Promise.all([get('/scans', signal), get('/audit-events', signal)]);
      if (signal.aborted) return;
      if (!items.length) throw new Error('No reports published yet. Publish a scan from the EnvSync CLI, then try again.');
      picker.replaceChildren(...items.map(item => {
        const option = element('option', item.revision.slice(0, 12) + ' · ' + new Date(item.receivedAt).toLocaleString());
        option.value = item.id;
        return option;
      }));
      await showReport(signal);
      if (signal.aborted) return;
      byId('scope').textContent = 'Connected project / ' + connection.project;
      byId('description').textContent = 'Select a scan to review its required variables, findings, and source references.';
      byId('token').value = '';
      for (const id of ['history', 'scan-picker']) byId(id).hidden = false;
      list('audit', audit.items.map(event =>
        new Date(event.occurredAt).toLocaleString() + ' · Scan ' + event.scanId.slice(0, 8) + ' published'),
        'No publication events');
      byId('scope').scrollIntoView({block: 'center'});
    }, byId('connection').hidden ? 'status' : 'connection-status');
  });

  picker.addEventListener('change', () => execute(showReport));
  byId('sample').addEventListener('click', showSample);
  showSample();

  /**
   * Lists the projects the provider session can open. `methods` is the answer of /v1/auth/methods.
   * `sso` shows the single-sign-on form; accounts mode has its own sign-in and leaves it hidden.
   */
  async function sessionProjects(methods, sso = true) {
    if (!methods.oidc) return;
    if (sso) byId('sso').hidden = false;
    byId('token').required = false;
    const membership = await fetch('/v1/me/projects', {cache: 'no-store'});
    if (!membership.ok) return;
    const {items} = await membership.json();
    if (!items.length) return;
    const choices = items.map(({project, role}) => {
      const item = document.createElement('li');
      const button = element('button', project);
      button.type = 'button';
      button.className = 'secondary';
      button.addEventListener('click', () => {
        byId('project').value = project;
        byId('token').value = '';
        byId('connect').requestSubmit();
      });
      item.append(button, element('span', ' · ' + role));
      return item;
    });
    byId('memberships').replaceChildren(...choices);
    byId('assigned').hidden = false;
  }

  /** Opens a project of the signed-in person, with no token: the session is the credential. */
  function openProject(project) {
    byId('project').value = project;
    byId('token').value = '';
    byId('connect').requestSubmit();
  }

  return {showSample, sessionProjects, openProject};
}
