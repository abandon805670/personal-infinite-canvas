import { shortCardEdge } from './imageCardGeometry'
import { px } from './ui'

function zoomStyles(scale: number) {
  const inverse = 1 / scale
  return {
    scale, inverse: String(inverse),
    labelWidth: px(Math.max(100, shortCardEdge * scale)),
    edge: `inset 0 0 0 ${px(inverse)} currentColor`,
    // Preserve the original one-screen-pixel overlap, including fractional zoom.
    picture: `calc(100% + ${px(2 * inverse)})`,
  }
}

type ZoomStyles = ReturnType<typeof zoomStyles>

// Each mounted card registers just the parts that need screen-space sizing.
// A changing inherited property on the whole layer also restyles every icon,
// title and hidden action. Avoid layout reads and DOM searches during zoom.
export class CanvasNodeZoom {
  private styles: ZoomStyles
  private readonly cards = new Set<(styles: ZoomStyles) => void>()

  constructor(scale: number) {
    this.styles = zoomStyles(scale)
  }

  update(scale: number) {
    if (scale === this.styles.scale) return
    this.styles = zoomStyles(scale)
    for (const apply of this.cards) apply(this.styles)
  }

  attach(card: HTMLElement, width: number, selected: boolean) {
    const label = card.querySelector<HTMLElement>('.canvas-image-label')!
    const ports = card.querySelectorAll<HTMLElement>('.canvas-image-port-hotspot')
    const edge = card.querySelector<HTMLElement>('.canvas-image-edge')
    const image = card.querySelector<HTMLElement>('.canvas-image-placeholder > .canvas-image-result')
    // The selected card needs its own CSS rules for editing, splitting and
    // batch transitions. Clear any direct sizing left on its reused image.
    if (selected && image) image.style.width = image.style.height = ''
    const needsScale = selected || !!card.querySelector('.canvas-generation-glass')
    if (!needsScale) card.style.removeProperty('--canvas-ui-scale')
    const apply = (styles: ZoomStyles) => {
      label.style.scale = styles.inverse
      label.style.maxWidth = width === shortCardEdge ? styles.labelWidth : px(Math.max(100, width * styles.scale))
      for (const port of ports) port.style.scale = styles.inverse
      if (edge) edge.style.boxShadow = styles.edge
      if (image && !selected) image.style.width = image.style.height = styles.picture
      if (needsScale) card.style.setProperty('--canvas-ui-scale', styles.inverse)
    }
    apply(this.styles)
    this.cards.add(apply)
    return () => { this.cards.delete(apply) }
  }
}
