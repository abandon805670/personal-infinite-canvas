import { SaxesParser } from 'saxes'

// Only a small, static SVG subset may become a same-origin Blob URL.
// Parse the entire document, including decoded attribute values. Never rewrite XML with regexes.
export const maxSvgBytes = 4 * 1024 * 1024
const elements = new Set((
  'svg g defs title desc path rect circle ellipse line polyline polygon text tspan ' +
  'linearGradient radialGradient stop clipPath mask pattern marker symbol use'
).split(' '))
const attributes = new Set((
  'id class role aria-label aria-hidden version width height viewBox preserveAspectRatio ' +
  'x y dx dy x1 y1 x2 y2 cx cy r rx ry fx fy fr d points pathLength transform ' +
  'fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin ' +
  'stroke-dasharray stroke-dashoffset stroke-miterlimit opacity clip-path clip-rule mask ' +
  'gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity ' +
  'patternUnits patternContentUnits patternTransform clipPathUnits maskUnits maskContentUnits ' +
  'markerWidth markerHeight markerUnits orient refX refY marker-start marker-mid marker-end ' +
  'font-size font-family font-weight font-style letter-spacing text-anchor dominant-baseline ' +
  'alignment-baseline color vector-effect shape-rendering display visibility'
).split(' '))
const svgNamespace = 'http://www.w3.org/2000/svg'
const xlinkNamespace = 'http://www.w3.org/1999/xlink'
const fragment = /^#[a-z_][\w.-]*$/i

export function staticSvg(bytes) {
  if (bytes.length > maxSvgBytes) return false
  const reject = () => { throw new Error('Unsupported SVG') }
  try {
    let count = 0
    let depth = 0
    const parser = new SaxesParser({ xmlns: true })
    parser.on('doctype', reject)
    parser.on('processinginstruction', reject)
    parser.on('xmldecl', ({ encoding, version }) => {
      if (version !== '1.0' || (encoding && !/^utf-8$/i.test(encoding))) reject()
    })
    parser.on('opentag', tag => {
      if (++depth > 100 || ++count > 50000 || (count === 1 && tag.name !== 'svg') ||
          tag.uri !== svgNamespace || !elements.has(tag.name)) reject()
      for (const { name, value } of Object.values(tag.attributes)) {
        if (name === 'xmlns' && value === svgNamespace) continue
        if (name === 'xmlns:xlink' && value === xlinkNamespace) continue
        if ((name === 'href' || name === 'xlink:href') && fragment.test(value)) continue
        if (!attributes.has(name)) reject()
        // No CSS escape sequences, comments or external paint servers.
        if (/[/\\]/.test(value) || (/url\s*\(/i.test(value) && !/^url\(#[\w.-]+\)$/i.test(value))) reject()
      }
    })
    parser.on('closetag', () => { depth-- })
    parser.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).close()
    return count > 0
  } catch { return false }
}
