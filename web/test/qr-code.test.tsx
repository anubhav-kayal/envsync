import {render, screen} from './support';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {QrCode} from '../src/components/QrCode';

const address = 'otpauth://totp/EnvSync:owner%40example.test?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=EnvSync';

test('a code is plain svg shapes with a name, and has no style attribute, image or script', () => {
  const {container} = render(<QrCode text={address} label="Setup code for your authenticator app" />);
  const picture = screen.getByRole('img', {name: 'Setup code for your authenticator app'});
  assert.equal(picture.tagName.toLowerCase(), 'svg');
  assert.ok(picture.querySelector('path')?.getAttribute('d')?.startsWith('M'));
  assert.equal(container.querySelectorAll('[style]').length, 0);
  assert.equal(container.querySelectorAll('image, script, foreignObject').length, 0);
});

test('the same text draws the same code, and different text a different one', () => {
  const path = (text: string) => render(<QrCode text={text} label="code" />).container.querySelector('path')?.getAttribute('d');
  assert.equal(path(address), path(address));
  assert.notEqual(path(address), path(address + 'x'));
});

test('the picture is a square sized to its modules, with a quiet border so scanners can find it', () => {
  const picture = render(<QrCode text="a" label="code" />).container.querySelector('svg');
  const [, , width, height] = (picture?.getAttribute('viewBox') ?? '').split(' ').map(Number);
  assert.equal(width, height);
  assert.equal(width, 21 + 6, 'version 1 is 21 modules, plus 3 on each side');
});
