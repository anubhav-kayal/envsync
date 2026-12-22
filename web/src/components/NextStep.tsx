import {Button, ButtonLink} from './Button';
import {Glyph} from './State';
import type {Step} from '../nextStep';

/** One line that says what to do next, with the way to do it and a way to put it away. It is a note, never a block. */
export function NextStep({step, onAct, onDismiss}: {step: Step; onAct: (action: NonNullable<Step['action']>) => void; onDismiss: () => void}) {
  const {action, href} = step;
  return (
    <section className="nextstep" aria-label="Next step">
      <Glyph kind="stored" />
      <p><strong>Next step. </strong>{step.text}</p>
      {step.label && action ? <Button small variant="primary" onClick={() => onAct(action)}>{step.label}</Button> : null}
      {step.label && href ? <ButtonLink small variant="primary" href={href}>{step.label}</ButtonLink> : null}
      <Button small variant="ghost" aria-label={'Dismiss the next step: ' + step.text} onClick={onDismiss}>Dismiss</Button>
    </section>
  );
}
