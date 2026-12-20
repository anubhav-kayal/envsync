import {Empty} from '../components/Empty';
import {ButtonLink} from '../components/Button';

/** A page the new dashboard does not have yet. It says so and points to the current dashboard, which still has it. */
export function Pending({title, hash}: {title: string; hash: string}) {
  return (
    <>
      <div className="head"><div><h1>{title}</h1></div></div>
      <Empty title="This page is still being rebuilt" action={<ButtonLink variant="primary" href={'/' + hash}>Open it in the current dashboard</ButtonLink>}>
        The new dashboard does not have this page yet. The current dashboard has it, with the same address.
      </Empty>
    </>
  );
}
