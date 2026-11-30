// Home page entry: wires the asset board. A row is a real link; a plain click or Enter
// opens it through the shared Open route, and pointing at or focusing a row is a Preview.
// Modified and middle clicks keep the link's own behaviour. The site's own tab never
// navigates.
import { assetOf, boardRows } from './assets';
import { onOpened, openAsset } from './open';
import './motion';
import { sendPreview } from './preview';

const rows = boardRows();

for (const row of rows) {
  const asset = assetOf(row);
  if (!asset) continue;
  const { index } = asset;
  // Touch has no pointing: a tap on a row opens it, so only a mouse or pen points.
  row.addEventListener('pointerenter', (e) => e.pointerType !== 'touch' && sendPreview({ kind: 'pointRow', index }));
  row.addEventListener('pointerleave', () => sendPreview({ kind: 'leaveRow', index }));
  // Keyboard focus previews; the focus a click or tap leaves behind does not, so a clicked
  // row is not held previewed once the pointer leaves it.
  row.addEventListener('focus', () => row.matches(':focus-visible') && sendPreview({ kind: 'focusRow', index }));
  row.addEventListener('blur', () => sendPreview({ kind: 'blurRow', index }));
  // A press on a keyboard-focused row keeps the focus but ends the keyboard's hold on it.
  row.addEventListener('pointerdown', () => sendPreview({ kind: 'blurRow', index }));
  row.addEventListener('click', (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    openAsset(asset);
  });
}

// A successful Open marks the row: "Opened ↗", like a visited link, for this visit.
onOpened(({ index }) => {
  const row = rows[index];
  row.dataset.opened = 'true';
  row.querySelector<HTMLElement>('.opened')!.hidden = false;
});
