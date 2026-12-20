import {Glyph} from './State';
import type {StateKind} from './states';

export interface ChipItem {
  id: string;
  label: string;
  count?: number;
  /** A state shape before the label, for a filter that means a state. */
  kind?: StateKind;
}

/** Filter chips: one is pressed at a time, and each says how many it would show. */
export function Chips({items, value, onChange, label}: {items: readonly ChipItem[]; value: string; onChange: (id: string) => void; label: string}) {
  return (
    <div className="filters" role="group" aria-label={label}>
      {items.map(item => (
        <button key={item.id} type="button" className="chip" aria-pressed={item.id === value} onClick={() => onChange(item.id)}>
          {item.kind ? <Glyph kind={item.kind} /> : null}{item.label}{item.count === undefined ? null : <span className="count">{item.count}</span>}
        </button>
      ))}
    </div>
  );
}
