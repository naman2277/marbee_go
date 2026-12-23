/** A React Flow drawing as a JPEG: the whole drawing, also what is scrolled out of view, whatever the zoom. No library:
 *  a copy with its styles written on it is drawn through an SVG. Icons and text only; pictures from other sites would not load. */
export type Box = { x: number; y: number; width: number; height: number };

function withStyles(source: Element, copy: Element) {
  const style = getComputedStyle(source);
  let css = '';
  for (const name of Array.from(style)) if (!name.startsWith('--')) css += `${name}:${style.getPropertyValue(name)};`;
  copy.setAttribute('style', css);
  copy.removeAttribute('class');
  Array.from(source.children).forEach((child, i) => withStyles(child, copy.children[i]));
}

export async function flowToJpeg(root: HTMLElement, box: Box, title: string, subtitle: string): Promise<Blob> {
  const view = root.querySelector<HTMLElement>('.react-flow__viewport');
  if (!view) throw new Error('The canvas is still loading. Try again.');
  const copy = view.cloneNode(true) as HTMLElement;
  withStyles(view, copy);
  copy.style.transform = `translate(${-box.x}px, ${-box.y}px)`;
  copy.style.transformOrigin = '0 0'; copy.style.transition = 'none';
  const w = Math.max(640, Math.ceil(box.width)), h = Math.ceil(box.height), head = 72;
  const body = new XMLSerializer().serializeToString(copy);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="position:relative;width:${w}px;height:${h}px;overflow:hidden">${body}</div></foreignObject></svg>`;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  // Sharp on every screen, but within what browsers can draw.
  const scale = Math.min(2, 8000 / w, 8000 / (h + head));
  const c = document.createElement('canvas'); c.width = Math.round(w * scale); c.height = Math.round((h + head) * scale);
  const g = c.getContext('2d');
  if (!g) throw new Error('This browser cannot make the image.');
  g.scale(scale, scale);
  g.fillStyle = '#f3f4f6'; g.fillRect(0, 0, w, h + head);
  g.fillStyle = '#d1d5db'; for (let y = head + 10; y < h + head; y += 20) for (let x = 10; x < w; x += 20) g.fillRect(x, y, 1.5, 1.5);
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, head);
  const font = getComputedStyle(document.body).fontFamily;
  g.fillStyle = '#0f172a'; g.font = `700 20px ${font}`; g.fillText(title, 24, 32, w - 48);
  g.fillStyle = '#64748b'; g.font = `400 13px ${font}`; g.fillText(subtitle, 24, 54, w - 48);
  g.drawImage(img, 0, head, w, h);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('This browser cannot make the image.'))), 'image/jpeg', 0.92));
}
