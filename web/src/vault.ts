import {useCallback, useEffect, useState} from 'react';
import {ApiError, explain} from './api';
import {useServices} from './services';
import type {StoredEnvironment} from './types';

/** Who may make, rename and delete environments and save values: maintainers and above. */
export const canWriteVault = (role: string): boolean => ['owner', 'administrator', 'maintainer'].includes(role);

/**
 * The environments the vault holds for a project, or null when this server has no vault (or this person cannot see
 * it), so a server without a vault shows nothing new. `reload` reads them again after a change.
 */
export function useEnvironments(project: string): {environments: StoredEnvironment[] | null; problem: string | null; reload: () => void} {
  const {call} = useServices();
  const [environments, setEnvironments] = useState<StoredEnvironment[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let current = true;
    call<{items: StoredEnvironment[]}>('GET', '/v1/projects/' + encodeURIComponent(project) + '/environments').then(
      data => { if (current) { setEnvironments(data.items); setProblem(null); } },
      // A server with no vault answers 404 and shows nothing new; any other refusal or failure is said in words.
      error => { if (current) { setEnvironments(null); setProblem(error instanceof ApiError && error.status === 404 ? null : explain(error)); } });
    return () => { current = false; };
  }, [call, project, version]);
  return {environments, problem, reload: useCallback(() => setVersion(value => value + 1), [])};
}
