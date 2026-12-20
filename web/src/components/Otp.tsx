import {useRef} from 'react';
import type {ClipboardEvent, KeyboardEvent} from 'react';

const size = 6;

/**
 * A six-digit code in six boxes. Typing moves on, Backspace moves back, the arrow keys move between boxes, and pasting
 * a whole code anywhere in the row fills every box. `onChange` gets the digits so far; `onComplete` fires once all six
 * are there. The first box carries the one-time-code hint so a phone can offer the code from a message.
 */
export function Otp({label = 'Six-digit code', value, onChange, onComplete, disabled, autoFocus}: {
  label?: string;
  value: string;
  onChange: (next: string) => void;
  onComplete?: (code: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  const focus = (index: number) => boxes.current[Math.max(0, Math.min(size - 1, index))]?.focus();
  function put(index: number, digits: string) {
    const clean = digits.replace(/\D/g, '');
    if (!clean) return;
    const next = (value.slice(0, index) + clean).slice(0, size);
    onChange(next);
    focus(next.length < size ? next.length : size - 1);
    if (next.length === size) onComplete?.(next);
  }
  function paste(event: ClipboardEvent) {
    event.preventDefault();
    put(0, event.clipboardData.getData('text'));
  }
  function key(index: number, event: KeyboardEvent) {
    if (event.key === 'Backspace' && !value[index] && index > 0) {
      event.preventDefault();
      onChange(value.slice(0, index - 1));
      focus(index - 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      focus(index - 1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      focus(index + 1);
    }
  }
  return (
    <div className="otp" role="group" aria-label={label}>
      {Array.from({length: size}, (_, index) => (
        <input key={index} ref={element => { boxes.current[index] = element; }} className="otp-box" inputMode="numeric" pattern="[0-9]*"
          maxLength={size} autoComplete={index === 0 ? 'one-time-code' : 'off'} autoFocus={autoFocus && index === 0} disabled={disabled}
          aria-label={'Digit ' + (index + 1) + ' of ' + size} value={value[index] ?? ''}
          onChange={event => event.target.value === '' ? onChange(value.slice(0, index)) : put(index, event.target.value)}
          onKeyDown={event => key(index, event)} onPaste={paste} onFocus={event => event.target.select()} />
      ))}
    </div>
  );
}
