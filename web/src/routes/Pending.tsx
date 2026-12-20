import {Empty} from '../components/Empty';

/** A page that a later release adds. It says what it will do and where to look meanwhile, and links nowhere that does not exist. */
export function Pending({title, headline = title + ' is not here yet', children}: {title: string; headline?: string; children: string}) {
  return (
    <>
      <div className="head"><div><h1>{title}</h1></div></div>
      <Empty title={headline}>{children}</Empty>
    </>
  );
}
