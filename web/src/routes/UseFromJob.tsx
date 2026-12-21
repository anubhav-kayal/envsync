import {Cmd} from '../components/Cmd';

/**
 * How a pipeline or a server uses one environment: the command line and plain curl. Both take an access key with the
 * permission to read stored values from the job's secret store. The key is never written here, only the name of the
 * variable it travels in, and the values are not in the address.
 */
export function UseFromJob({project, slug}: {project: string; slug: string}) {
  const origin = window.location.origin;
  const target = '--address ' + origin + ' --project ' + project + ' --environment ' + slug;
  return (
    <section className="card job" aria-labelledby="job-title">
      <div className="body">
        <h3 id="job-title">Use from a job</h3>
        <p className="section-note">
          Make an access key with the permission to read stored values under <a href="#/account">your account</a>, keep it in the job's secret store as
          ENVSYNC_ACCESS_KEY, and never put it in a repository. Reading values this way needs no second-factor check, and each read is recorded.
        </p>
        <h4>Write a new .env file (needs the command line tool of the next release)</h4>
        <Cmd command={'envsync pull ' + target + ' --out .env'} />
        <h4>Run a command with the variables, without a file (next release)</h4>
        <Cmd command={'envsync run --pull ' + target + ' -- npm start'} />
        <h4>With curl</h4>
        <Cmd command={'curl -sS -H "Authorization: Bearer $ENVSYNC_ACCESS_KEY" "' + origin + '/v1/projects/' + encodeURIComponent(project) + '/environments/' + encodeURIComponent(slug) + '/values?format=dotenv"'} />
      </div>
    </section>
  );
}
