const bounds = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export function metricRoute(pathname) {
  if (pathname === '/healthz' || pathname === '/readyz') return 'health';
  // Sign-in, and the signed-in person's own account in two groups; a path outside these lists is never named.
  if (pathname === '/v1/me/security') return 'security';
  if (pathname === '/v1/me/sessions' || pathname.startsWith('/v1/me/sessions/')) return 'sessions';
  if (['/v1/me', '/v1/me/password', '/v1/me/reauth', '/v1/me/identities/link'].includes(pathname) || pathname.startsWith('/v1/me/identities/')) return 'account';
  if (pathname.startsWith('/auth/') || pathname === '/v1/me/projects' || pathname === '/v1/auth/methods' || pathname === '/v1/auth/second' || pathname === '/v1/auth/oidc/pending') return 'auth';
  if (pathname === '/v1/organizations' || /^\/v1\/organizations\/[^/]+(?:\/(?:transfer|leave|activity))?$/.test(pathname)) return 'organizations';
  if (/^\/v1\/organizations\/[^/]+\/members(?:\/[^/]+(?:\/reset-factors)?)?$/.test(pathname)) return 'members';
  if (/^\/v1\/organizations\/[^/]+\/invitations(?:\/[^/]+)?$/.test(pathname)) return 'invitations';
  if (/^\/v1\/me\/keys(?:\/[^/]+)?$/.test(pathname) || /^\/v1\/projects\/[^/]+\/keys(?:\/[^/]+)?$/.test(pathname)
    || /^\/v1\/organizations\/[^/]+\/members\/[^/]+\/service-keys$/.test(pathname)) return 'keys';
  if (/^\/v1\/me\/(?:verify(?:\/passkey)?$|factors(?:\/(?:authenticator(?:\/confirm)?|recovery|passkeys(?:\/options|\/[\w-]+)?))?$)/.test(pathname)) return 'factors';
  if (/^\/v1\/handoffs(?:\/(?:status|open|public))?$/.test(pathname) || /^\/v1\/me\/handoffs(?:\/[^/]+)?$/.test(pathname)) return 'handoffs';
  if (pathname === '/v1/find') return 'find';
  if (pathname === '/v1/me/project-people') return 'directory_projects';
  if (pathname === '/v1/invitations/preview' || pathname === '/v1/invitations/accept') return 'join';
  if (/^\/v1\/organizations\/[^/]+\/workspaces$/.test(pathname) || /^\/v1\/workspaces\/[^/]+(?:\/members(?:\/[^/]+)?)?$/.test(pathname)) return 'workspaces';
  if (/^\/v1\/workspaces\/[^/]+\/projects$/.test(pathname) || /^\/v1\/projects\/[^/]+(?:\/(?:restriction|people|move|file-credentials)|\/people\/[^/]+)?$/.test(pathname)) return 'directory_projects';
  if (/^\/v1\/projects\/[^/]+\/environments\/[^/]+\/values$/.test(pathname)) return 'values';
  const resource = /^\/v1\/projects\/[^/]+\/(scans|inventory-snapshots|audit-events|activity|policy|deployments|variables|environments)(?:\/|$)/.exec(pathname);
  if (resource) return resource[1];
  if (pathname === '/' || pathname.startsWith('/app/')) return 'dashboard';
  return 'other';
}

export function metadataMetrics() {
  const requests = new Map();
  const duration = new Map();

  function observe(method, pathname, status, seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return;
    const verb = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? method : 'OTHER';
    const route = metricRoute(pathname);
    const category = Number.isInteger(status) && status >= 100 && status < 600
      ? Math.floor(status / 100) + 'xx' : 'other';
    const label = 'method="' + verb + '",route="' + route + '"';
    const requestLabel = label + ',status_class="' + category + '"';
    requests.set(requestLabel, (requests.get(requestLabel) ?? 0) + 1);
    if (!duration.has(label)) duration.set(label, {buckets: bounds.map(() => 0), count: 0, sum: 0});
    const histogram = duration.get(label);
    histogram.count++;
    histogram.sum += seconds;
    for (const [index, bound] of bounds.entries()) {
      if (seconds <= bound) histogram.buckets[index]++;
    }
  }

  function render() {
    const output = [
      '# HELP envsync_http_requests_total Completed EnvSync HTTP requests.',
      '# TYPE envsync_http_requests_total counter',
    ];
    for (const [label, count] of requests) output.push('envsync_http_requests_total{' + label + '} ' + count);
    output.push(
      '# HELP envsync_http_request_duration_seconds EnvSync HTTP response latency.',
      '# TYPE envsync_http_request_duration_seconds histogram',
    );
    for (const [label, {buckets, count, sum}] of duration) {
      for (const [index, bound] of bounds.entries()) {
        output.push('envsync_http_request_duration_seconds_bucket{' + label + ',le="' + bound + '"} ' + buckets[index]);
      }
      output.push(
        'envsync_http_request_duration_seconds_bucket{' + label + ',le="+Inf"} ' + count,
        'envsync_http_request_duration_seconds_sum{' + label + '} ' + sum,
        'envsync_http_request_duration_seconds_count{' + label + '} ' + count,
      );
    }
    return output.join('\n') + '\n';
  }

  return {observe, render};
}
