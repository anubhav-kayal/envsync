const byId = id => document.getElementById(id);
const status = byId('status');
const picker = byId('scan');
let connection;
let operation;

async function get(path, signal) {
  const {project, token} = connection;
  const response = await fetch('/v1/projects/' + encodeURIComponent(project) + path, {
    headers: token ? {authorization: 'Bearer ' + token} : {},
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new Error('Request failed');
  return response.json();
}

function execute(task) {
  operation?.abort();
  operation = new AbortController();
  const {signal} = operation;
  status.textContent = 'Loading…';
  task(signal).catch(() => {
    if (!signal.aborted) status.textContent = 'Could not load the report. Check the project, token, and server.';
  });
}

function element(tag, value) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}

function list(id, items, empty) {
  byId(id).replaceChildren(...(items.length ? items : [empty]).map(value => element('li', value)));
}

async function showReport(signal) {
  const scan = picker.value;
  byId('trace').hidden = true;
  const report = await get('/scans/' + scan, signal);
  if (signal.aborted) return;
  const rows = report.checks.map(check => {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    const trace = element('button', check.key);
    trace.type = 'button';
    trace.className = 'key';
    trace.addEventListener('click', () => execute(async signal => {
      const graph = await get('/scans/' + scan + '/graph?key=' + encodeURIComponent(check.key), signal);
      if (signal.aborted) return;
      byId('trace-title').textContent = graph.key;
      list('targets', graph.targets, 'No targets recorded');
      list('files', graph.files, 'No source files recorded');
      byId('trace').hidden = false;
      status.textContent = '';
    }));
    cell.append(trace);
    row.append(cell, element('td', check.target), element('td', check.status));
    return row;
  });
  byId('checks').replaceChildren(...rows);
  list('findings', report.findings.map(finding =>
    [finding.rule, finding.target, finding.key].filter(Boolean).join(' · ')), 'No findings');
  byId('reports').hidden = false;
  status.textContent = rows.length ? '' : 'This scan recorded no required-key checks.';
}

byId('connect').addEventListener('submit', event => {
  event.preventDefault();
  connection = {project: byId('project').value.trim(), token: byId('token').value.trim()};
  byId('token').value = '';
  byId('reports').hidden = true;
  execute(async signal => {
    const [{items}, audit] = await Promise.all([
      get('/scans', signal), get('/audit-events', signal),
    ]);
    if (!signal.aborted) {
      list('audit', audit.items.map(event =>
        new Date(event.occurredAt).toLocaleString() + ' · Scan ' + event.scanId.slice(0, 8) + ' published'),
      'No publication events');
    }
    if (signal.aborted) return;
    if (!items.length) {
      status.textContent = 'No reports have been published for this project.';
      return;
    }
    picker.replaceChildren(...items.map(item => {
      const option = element('option', item.revision.slice(0, 12) + ' · ' + new Date(item.receivedAt).toLocaleString());
      option.value = item.id;
      return option;
    }));
    await showReport(signal);
  });
});

picker.addEventListener('change', () => execute(showReport));
