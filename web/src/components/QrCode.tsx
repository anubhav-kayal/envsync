import {encode} from 'uqr';

/** One path for every dark module: a run of dark modules in a row is a single rectangle, so the picture stays small. */
function modulesPath(data: boolean[][]): string {
  let path = '';
  data.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) { x += 1; continue; }
      const start = x;
      while (x < row.length && row[x]) x += 1;
      path += 'M' + start + ' ' + y + 'h' + (x - start) + 'v1h-' + (x - start) + 'z';
    }
  });
  return path;
}

/**
 * A QR code drawn as plain SVG shapes: no image, no style attribute and no request. It is always dark on light, in
 * the light and the dark theme alike, because a scanner needs that. The text that goes with it names what it holds.
 */
export function QrCode({text, label}: {text: string; label: string}) {
  const {data, size} = encode(text, {ecc: 'M', border: 3});
  return (
    <svg className="qr" viewBox={'0 0 ' + size + ' ' + size} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={modulesPath(data)} fill="#000" />
    </svg>
  );
}
