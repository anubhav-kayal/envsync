import {useEffect, useState} from 'react';
import {AvatarStack} from '../components/Avatar';
import {useServices} from '../services';
import type {Member, ProjectRecord} from '../types';
import {reach} from './Access';

/**
 * The people who can open a project, as a stack of avatars in its header. Only administrators may list people, so for
 * anyone else, and when the lists cannot be read, nothing is drawn rather than a guess.
 */
export function ProjectPeople({project}: {project: ProjectRecord}) {
  const {call} = useServices();
  const [names, setNames] = useState<string[] | null>(null);
  const admin = ['owner', 'administrator'].includes(project.role);
  useEffect(() => {
    if (!admin) return;
    let current = true;
    const base = '/v1/projects/' + encodeURIComponent(project.id);
    Promise.all([
      call<{items: Member[]}>('GET', '/v1/organizations/' + encodeURIComponent(project.organizationId) + '/members'),
      call<{items: Member[]}>('GET', '/v1/workspaces/' + encodeURIComponent(project.workspaceId) + '/members'),
      call<{items: Member[]}>('GET', base + '/people'),
    ]).then(([org, space, listed]) => {
      const {reaching} = reach(project, org.items, space.items, new Set(listed.items.map(item => item.userId)));
      const unique = new Map(reaching.map(person => [person.userId, person.name || person.email || 'Unnamed person']));
      if (current) setNames([...unique.values()]);
    }, () => {});
    return () => { current = false; };
  }, [admin, call, project]);
  if (!names?.length) return null;
  return <span className="people-stack"><AvatarStack people={names} /><span>{names.length === 1 ? '1 person can open it' : names.length + ' people can open it'}</span></span>;
}
