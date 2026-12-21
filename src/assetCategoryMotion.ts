type Drop = { x: number; rx: number; ry: number }
type DropPose = readonly [position: number, width: number, height: number]
type Pose = { at: number; source: DropPose; target: DropPose }

const stretchEnd = 90
const pinchOff = 132
const tailSettleTime = 182
const releaseEnd = 210
const dropSettleTime = 330
export const reflectionSettleTime = 380

const adjacent: Pose[] = [
  { at: 0, source: [0, 1, 1], target: [0, 0, 0] },
  { at: 46, source: [.09, .99, .94], target: [.6, .34, .38] },
  { at: stretchEnd, source: [.12, .87, .86], target: [.88, .73, .79] },
  { at: pinchOff, source: [.13, .65, .7], target: [.96, .9, .94] },
  { at: 174, source: [.21, .25, .29], target: [1.02, 1.02, 1] },
  { at: releaseEnd, source: [.24, 0, 0], target: [1.03, .93, 1.025] },
  { at: 256, source: [.24, 0, 0], target: [.985, 1.035, .983] },
  { at: 293, source: [.24, 0, 0], target: [1.005, .994, 1.004] },
  { at: dropSettleTime, source: [.24, 0, 0], target: [1, 1, 1] },
]

const separated: Pose[] = [
  { at: 0, source: [0, 1, 1], target: [0, 0, 0] },
  { at: stretchEnd, source: [.26, .62, .72], target: [.18, .28, .37] },
  { at: 153, source: [.42, .23, .29], target: [.69, .72, .89] },
  { at: releaseEnd, source: [.45, 0, 0], target: [1.04, .93, 1.035] },
  { at: 256, source: [.45, 0, 0], target: [.975, 1.035, .98] },
  { at: 293, source: [.45, 0, 0], target: [1.008, .994, 1.004] },
  { at: dropSettleTime, source: [.45, 0, 0], target: [1, 1, 1] },
]

const curve = .552285
const mix = (from: number, to: number, t: number) => from + (to - from) * t

function ease(time: number, start: number, end: number) {
  const t = Math.max(0, Math.min(1, (time - start) / (end - start)))
  return t * t * (3 - 2 * t)
}

function interpolateDrop(from: Drop, to: Drop, t: number): Drop {
  return { x: mix(from.x, to.x, t), rx: mix(from.rx, to.rx, t), ry: mix(from.ry, to.ry, t) }
}

export function restDrop(x: number, radius: number): Drop {
  return { x, rx: radius, ry: radius }
}

// Each lobe keeps its outer arc. The inner tip can meet the other lobe or curl back into a circle.
export function dropOutline({ x, rx, ry }: Drop, y: number, direction = 1,
  tip = x + direction * rx, neck = 0, roundness = 1) {
  if (rx < .15 || ry < .15) return ''
  const outer = x - direction * rx
  const outerHandle = x - direction * rx * curve
  const top = y - ry
  const bottom = y + ry
  const span = tip - x
  const innerHandle = x + direction * Math.min(rx, Math.abs(span)) * curve
  const tipHandle = tip - span * .31 * (1 - roundness)
  const tipCurve = (ry - neck) * curve * roundness

  return `M ${x} ${top}
    C ${innerHandle} ${top} ${tipHandle} ${y - neck - tipCurve} ${tip} ${y - neck}
    L ${tip} ${y + neck}
    C ${tipHandle} ${y + neck + tipCurve} ${innerHandle} ${bottom} ${x} ${bottom}
    C ${outerHandle} ${bottom} ${outer} ${y + ry * curve} ${outer} ${y}
    C ${outer} ${y - ry * curve} ${outerHandle} ${top} ${x} ${top} Z`
}

export function sampleDrops(time: number, start: number, end: number, radius: number, bridged: boolean, initial: Drop) {
  const direction = Math.sign(end - start)
  const startSettle = ease(time, 0, 70)
  if (!direction) {
    const settled = interpolateDrop(initial, restDrop(end, radius), startSettle)
    return { outline: dropOutline(settled, radius + 1), dominant: settled, arrived: true, shine: end }
  }

  const frames = bridged ? adjacent : separated
  const next = frames.findIndex((pose) => pose.at > time)
  const to = frames[next < 0 ? frames.length - 1 : next]
  const from = frames[next < 0 ? frames.length - 2 : next - 1]
  const t = ease(time, from.at, to.at)
  const sourceAt = ([offset, width, height]: DropPose) =>
    ({ x: start + direction * radius * offset, rx: radius * width, ry: radius * height })
  const entry = bridged ? start + direction * radius : end - direction * radius * .52
  const targetAt = ([progress, width, height]: DropPose) =>
    ({ x: mix(entry, end, progress), rx: radius * width, ry: radius * height })
  const source = interpolateDrop(initial, interpolateDrop(sourceAt(from.source), sourceAt(to.source), t), startSettle)
  const target = interpolateDrop(targetAt(from.target), targetAt(to.target), t)

  const y = radius + 1
  let outline: string
  if (bridged) {
    const neck = mix(source.x, target.x, mix(.94, .32, ease(time, 0, pinchOff)))
    const thickness = radius * .18 * ease(time, 0, 46) * (1 - ease(time, 46, pinchOff))
    const unstretched = 1 - ease(time, 0, 40)
    const retract = unstretched + ease(time, pinchOff, tailSettleTime)
    const roundness = unstretched + ease(time, pinchOff, pinchOff + 16)
    outline = dropOutline(source, y, direction, mix(neck, source.x + direction * source.rx, retract), thickness, roundness)
      + dropOutline(target, y, -direction, mix(neck, target.x - direction * target.rx, retract), thickness, roundness)
  } else {
    outline = dropOutline(source, y, direction) + dropOutline(target, y, -direction)
  }

  const arrived = time >= (bridged ? pinchOff : 153)
  const shineProgress = ease(time, bridged ? 32 : 104, bridged ? 208 : 243)
  const enteringShine = bridged ? start : end - direction * radius * .37
  const shineLag = direction * radius * .22 * ease(time, releaseEnd, 282) * (1 - ease(time, 282, reflectionSettleTime))
  return {
    outline,
    dominant: arrived ? target : source,
    arrived,
    shine: mix(enteringShine, end, shineProgress) + shineLag,
  }
}
