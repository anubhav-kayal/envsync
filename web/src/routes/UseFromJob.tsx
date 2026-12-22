import {Cmd} from '../components/Cmd';

/**
 * How a pipeline or a server uses one environment: the command line and plain curl. Both take an access key with the
 * permission to read stored values from the job's secret store. The key is never written here, only the name of the
 * variable it travels in, and the values are not in the address.
 */
export function UseFromJob({project, slug, targets = []}: {project: string; slug: string; targets?: string[]}) {
  const origin = window.location.origin;
  const where = '--address ' + origin + ' --project ' + project;
  // `run` checks the values against one target of the repository's contract, which is a component and an environment name.
  const [component, contractEnvironment] = (targets[0] ?? '').split('/');
  const contract = '--component ' + (component || 'COMPONENT') + ' --environment ' + (contractEnvironment || 'ENVIRONMENT');
  return (
    <section className="card job" aria-labelledby="job-title">
      <div className="body">
        <h3 id="job-title">Use from a job</h3>
        <p className="section-note">
          Make an access key with the permission to read stored values under <a href="#/account">your account</a>, keep it in the job's secret store as
          ENVSYNC_ACCESS_KEY, and never put it in a repository. Reading values this way needs no second-factor check, and each read is recorded.
        </p>
        <h4>Write a new .env file</h4>
        <Cmd command={'envsync pull ' + where + ' --environment ' + slug + ' --out .env'} />
        <p className="section-note">The file is for an env loader, such as node --env-file or a dotenv library. Do not source it in a shell: it is not shell syntax.</p>
        <h4>Run a command with the variables, without a file</h4>
        <Cmd command={'envsync run --pull ' + where + ' --vault-environment ' + slug + ' ' + contract + ' -- npm start'} />
        <p className="section-note">
          {targets.length ? 'The run command checks the values against the contract of ' + targets[0] + ' in the repository and passes only the names it declares.'
            : 'Replace COMPONENT and ENVIRONMENT with the target in your repository\'s contract: the run command checks the values against it and passes only the names it declares.'}
        </p>
        <h4>With curl</h4>
        <Cmd command={'curl -sS -H "Authorization: Bearer $ENVSYNC_ACCESS_KEY" "' + origin + '/v1/projects/' + encodeURIComponent(project) + '/environments/' + encodeURIComponent(slug) + '/values?format=dotenv"'} />
      </div>
    </section>
  );
}
