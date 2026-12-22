import {hrefFor} from './router';
import type {Row} from './routes/DirectoryParts';

export interface Step {
  /** What the step is about, so dismissing one does not hide the next. */
  id: string;
  text: string;
  /** A button in the guide: it opens a sheet (`action`) or an address (`href`). */
  label?: string;
  action?: 'workspace' | 'project';
  href?: string;
}

/**
 * The one thing worth doing next in an organization, from what is there now, or null when nothing is. The order is the
 * order a person needs: a place for projects, a first project, a project that has not reported, a project with a gap.
 */
export function nextStep({administrator, workspaces, writable, rows}: {administrator: boolean; workspaces: number; writable: number; rows: readonly Row[]}): Step | null {
  if (!workspaces) {
    return administrator ? {id: 'workspace', text: 'Make a workspace to hold your projects.', label: 'New workspace', action: 'workspace'}
      : {id: 'workspace-wait', text: 'Ask an administrator to add you to a workspace.'};
  }
  if (!rows.length) return writable ? {id: 'project', text: 'Add your first project to see whether it is ready.', label: 'New project', action: 'project'} : null;
  const silent = rows.find(row => row.ready.rank === 3);
  if (silent) return {id: 'report', text: silent.project.name + ' has not reported yet. Publish a scan from your pipeline.', label: 'Open ' + silent.project.name, href: hrefFor('project', silent.project.id)};
  const gap = rows.find(row => row.ready.missing > 0);
  if (gap) {
    const count = gap.ready.missing;
    return {id: 'gap', text: gap.project.name + ' is missing ' + count + (count === 1 ? ' variable' : ' variables') + '. Open it to see which.', label: 'Open ' + gap.project.name, href: hrefFor('project', gap.project.id)};
  }
  return null;
}
