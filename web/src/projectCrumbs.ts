import {useEffect, useState} from 'react';
import type {Crumb} from './components/Shell';
import {hrefFor} from './router';
import {useServices} from './services';
import type {Organization, ProjectRecord, Workspace} from './types';

/**
 * The breadcrumb of a project: the organization that owns it, its workspace, and the project with a menu of the other
 * projects in that workspace. The organization is the project's own, not the one last visited. The workspace and
 * the menu arrive a moment later; until then, or if they cannot be read, the crumb is shorter rather than wrong.
 */
export function useProjectCrumbs(record: ProjectRecord | null, organizations: readonly Organization[]): Crumb[] | null {
  const {call} = useServices();
  const [workspace, setWorkspace] = useState<{id: string; name: string; projects: {id: string; name: string}[]} | null>(null);
  const org = record ? organizations.find(item => item.id === record.organizationId) : undefined;
  const orgId = org?.id;
  const workspaceId = record?.workspaceId;
  useEffect(() => {
    setWorkspace(null);
    if (!orgId || !workspaceId) return;
    let current = true;
    (async () => {
      const [{items: workspaces}, {items: projects}] = await Promise.all([
        call<{items: Workspace[]}>('GET', '/v1/organizations/' + encodeURIComponent(orgId) + '/workspaces'),
        call<{items: {id: string; name: string}[]}>('GET', '/v1/workspaces/' + encodeURIComponent(workspaceId) + '/projects')]);
      const found = workspaces.find(item => item.id === workspaceId);
      if (current && found) setWorkspace({id: found.id, name: found.name, projects});
    })().catch(() => {});
    return () => { current = false; };
  }, [call, orgId, workspaceId]);

  if (!record || !org) return null;
  const home = hrefFor('org', org.address);
  const switcher = workspace && workspace.projects.length > 1
    ? {title: 'Projects in ' + workspace.name, items: workspace.projects.map(project => ({label: project.name, href: hrefFor('project', project.id), current: project.id === record.id}))}
    : undefined;
  return [
    {label: org.name, href: home},
    ...(workspace ? [{label: workspace.name, href: home}] : []),
    {label: record.name, ...(switcher && {menu: switcher})},
  ];
}
