export function changedConstraints(previous, next) {
  const change = [];
  if (previous.type !== next.type) change.push('type');
  if ((next.minLength ?? 0) > (previous.minLength ?? 0)) change.push('minLength');
  if ((next.minimum ?? -Infinity) > (previous.minimum ?? -Infinity)) change.push('minimum');
  if ((next.maximum ?? Infinity) < (previous.maximum ?? Infinity)) change.push('maximum');
  if (next.format && next.format !== previous.format) change.push('format');
  if (previous['x-envsync-sensitive'] === true && next['x-envsync-sensitive'] !== true) {
    change.push('sensitivity');
  }
  return change;
}

export function contractChanges(previous, next, references = []) {
  const changes = [];
  const referencedKeys = new Set(references.map(ref => ref.key));
  for (const key of Object.keys(previous.properties).sort()) {
    const before = previous.properties[key];
    if (!Object.hasOwn(next.properties, key)) {
      if (referencedKeys.has(key) && !previous.required.includes(key)) {
        changes.push({rule: 'referenced-key-removed', key});
      }
      continue;
    }
    const kinds = changedConstraints(before, next.properties[key]);
    if (kinds.length) changes.push({rule: 'contract-tightened', key, changes: kinds});
  }
  return changes.map(change => ({
    ...change, target: previous.id,
    evidence: references.filter(ref => ref.key === change.key),
  }));
}

export function compareContracts(base, head) {
  const output = [];
  const oldKeys = Object.keys(base.properties);
  const newKeys = Object.keys(head.properties);
  for (const key of [...new Set([...oldKeys, ...newKeys])].sort()) {
    const original = Object.hasOwn(base.properties, key) ? base.properties[key] : null;
    const proposed = Object.hasOwn(head.properties, key) ? head.properties[key] : null;
    if (!original || !proposed) {
      output.push({key, status: proposed ? 'added' : 'removed'});
      continue;
    }
    const changes = ['type', 'format', 'minLength', 'minimum', 'maximum', 'x-envsync-sensitive']
      .filter(field => original[field] !== proposed[field]);
    if (base.required.includes(key) !== head.required.includes(key)) changes.push('required');
    if (changes.length) output.push({key, status: 'changed', changes});
  }
  return output;
}
