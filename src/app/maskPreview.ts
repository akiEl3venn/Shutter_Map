import type { DraftMaskOp, Mask, Point } from '../contracts.ts';
import { drawMask } from '../map/mask.ts';
import { withDraft, type MaskSelection } from './maskEditor.ts';

type Brush = Extract<DraftMaskOp, { tool: 'brush' }>;
const noSelection: MaskSelection = { maskId: null };
function surface(width: number, height: number) {
  const ctx = new OffscreenCanvas(width, height).getContext('2d');
  if (!ctx) throw new Error('canvas-unavailable');
  return ctx;
}
function colorize(ctx: OffscreenCanvasRenderingContext2D, color: string) {
  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
}
/** The foreground and the editor highlight have independent alpha. Only the foreground enters an export. */
export class MaskPreview {
  readonly committed: OffscreenCanvasRenderingContext2D;
  readonly shown: OffscreenCanvasRenderingContext2D;
  readonly tint: OffscreenCanvasRenderingContext2D;
  readonly preview: ImageBitmap;
  private mask: Mask | null = null;
  private brush: Brush | null = null;
  private pointCount = 0;
  private tinted = false;
  private scale = 0;
  private origin: Point = [0, 0];
  private selection = noSelection;

  constructor(preview: ImageBitmap) {
    this.preview = preview;
    this.committed = surface(preview.width, preview.height);
    this.shown = surface(preview.width, preview.height);
    this.tint = surface(preview.width, preview.height);
  }

  update(mask: Mask, brush: Brush | null, scale: number, tinted: boolean, origin: Point = [0, 0],
    selection: MaskSelection = noSelection) {
    const changed = this.mask !== mask || this.scale !== scale || this.origin[0] !== origin[0] || this.origin[1] !== origin[1];
    const { width, height } = this.preview;
    if (changed) {
      this.committed.clearRect(0, 0, width, height);
      drawMask(this.committed, mask, scale, origin);
      this.mask = mask;
      this.scale = scale;
      this.origin = origin;
    }
    const count = brush?.points.length ?? 0, previous = this.selection;
    if (!changed && brush === this.brush && count === this.pointCount && tinted === this.tinted &&
      selection.maskId === previous.maskId && selection.opId === previous.opId && selection.insertAfterId === previous.insertAfterId) return;
    this.selection = selection;
    this.brush = brush;
    this.pointCount = count;
    this.tinted = tinted;

    const { shown, tint } = this;
    const effective = brush ? withDraft(mask, selection, brush) : mask;
    if (brush) {
      shown.globalCompositeOperation = 'source-over';
      shown.clearRect(0, 0, width, height);
      drawMask(shown, effective, scale, origin);
    } else {
      shown.globalCompositeOperation = 'copy';
      shown.drawImage(this.committed.canvas, 0, 0);
    }
    if (tinted) {
      const layer = effective.find(item => item.id === selection.maskId && !item.hidden);
      tint.globalCompositeOperation = 'copy';
      tint.drawImage(shown.canvas, 0, 0);
      colorize(tint, selection.maskId == null ? 'rgba(255, 0, 0, 0.35)' : 'rgba(255, 0, 0, 0.12)');
      if (layer) {
        const op = layer.components.find(item => item.id === selection.opId);
        const highlighted: Mask = op ? [{ ...layer, inverted: false, components: [{ ...op, mode: 'add' }] }] : [layer];
        // Reuse a temporary surface for the strongly tinted selection. It contributes no photo pixels.
        const focus = surface(width, height);
        drawMask(focus, highlighted, scale, origin);
        colorize(focus, 'rgba(255, 0, 0, 0.30)');
        tint.globalCompositeOperation = 'source-over';
        tint.drawImage(focus.canvas, 0, 0);
        focus.canvas.width = focus.canvas.height = 0;
      }
    }
    shown.globalCompositeOperation = 'source-in';
    shown.drawImage(this.preview, 0, 0);
  }
}
