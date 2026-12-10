import {EnvSyncError, parseJson} from './errors.mjs';
const detectorPattern = /^[a-zA-Z0-9_.-]{1,96}$/;

function position(finding) {
  const file = finding?.File;
  if (typeof file !== 'string' || file.length > 512 || /[\\\x00-\x1f]/.test(file)
      || file.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new EnvSyncError('Invalid finding path.');
  }
  const line = finding.StartLine;
  const column = finding.StartColumn ?? 1;
  if (![line, column].every(value => Number.isSafeInteger(value) && value >= 1)) {
    throw new EnvSyncError('Invalid finding location.');
  }
  return {file, line, column};
}

export function importGitleaks(raw) {
  const findings = parseJson(raw, 'The Gitleaks report') ?? [];
  if (!Array.isArray(findings) || findings.length > 5000) throw new EnvSyncError('Invalid leak report.');
  return findings.map(finding => {
    if (typeof finding?.RuleID !== 'string' || !detectorPattern.test(finding.RuleID)) {
      throw new EnvSyncError('Invalid detector rule.');
    }
    const evidence = position(finding);
    return {tool: 'gitleaks', detector: finding.RuleID, evidence};
  });
}

export function leakFindings(imported, targets) {
  const results = [];
  for (const {detector, evidence} of imported) {
    for (const target of targets) {
      if (target.root !== '.' && !evidence.file.startsWith(target.root + '/')) continue;
      results.push({
        rule: 'possible-secret-exposure', target: target.id,
        detector, evidence: [evidence],
      });
    }
  }
  return results;
}

export function newLeaks(previous, next) {
  // Count repeated observations so another hit in the same file remains visible.
  const identity = finding => JSON.stringify([finding.detector, finding.target, finding.evidence[0].file]);
  const counts = new Map();
  for (const finding of previous) {
    const key = identity(finding);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return next.filter(finding => {
    const key = identity(finding);
    const count = counts.get(key);
    if (!count) return true;
    counts.set(key, count - 1);
    return false;
  });
}
