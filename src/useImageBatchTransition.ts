import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { reduceMotion } from './CanvasZoom'
import { imageNodeDimensions } from './imageCardGeometry'
import { activeImageBatch, imageBatchMainIndex, imageResultBatches } from './projects'
import type { CanvasConnection, ImageGenerationDraft, ImageNode, ImageResult, ImageResultBatch, ImageSize } from './projects'

export const imageBatchTransitionDuration = 280

type BatchRequest = {
  token: symbol
  nodeId: string
  from: ImageResultBatch
  to: ImageResultBatch
  decoded: Record<number, ImageSize>
}

export type ImageBatchTransition = BatchRequest & (
  { phase: 'loading' } |
  { phase: 'animating'; fromSize: ImageSize; toSize: ImageSize }
)

export function batchResults(batch: ImageResultBatch): ImageResult[] {
  const main = imageBatchMainIndex(batch)
  const images = batch.results.map((source, index) => ({ source, index, order: batch.order, size: batch.sizes?.[index] }))
  return [images[main], ...images.filter((image) => image.index !== main)]
}

export function useImageBatchTransition(node: ImageNode | undefined,
  onUpdate: (id: string, update: (node: ImageNode) => ImageNode) => void,
  incoming: CanvasConnection[], defaultDraft: ImageGenerationDraft) {
  const [request, setRequest] = useState<ImageBatchTransition>()
  const [failure, setFailure] = useState<string>()
  const queued = useRef<number>(undefined)
  const latest = useRef<ImageBatchTransition>(undefined)
  const active = node && activeImageBatch(node)
  const expected = request?.phase === 'loading' ? request.from : request?.to
  const transition = request && node?.id === request.nodeId && expected && active?.order === expected.order &&
    imageBatchMainIndex(active) === imageBatchMainIndex(expected) ? request : undefined

  function selectBatch(order: number) {
    if (!node || !active) return
    setFailure(undefined)
    if (transition?.phase === 'animating') {
      queued.current = order === active.order ? undefined : order
      return
    }
    if (transition?.to.order === order) return
    queued.current = undefined
    const to = imageResultBatches(node).find((batch) => batch.order === order)
    setRequest(to && to.order !== active.order ? {
      token: Symbol(), nodeId: node.id, from: active, to, phase: 'loading', decoded: {},
    } : undefined)
  }

  function fail(token: symbol) {
    const current = latest.current
    if (current?.token !== token || current.phase !== 'loading') return
    setFailure(current.nodeId)
    setRequest((previous) => previous?.token === token && previous.phase === 'loading' ? undefined : previous)
    queued.current = undefined
  }

  function imageReady(token: symbol, index: number, size: ImageSize) {
    if (!size.width || !size.height) return
    setRequest((current) => current?.token === token && current.phase === 'loading' && !current.decoded[index]
      ? { ...current, decoded: { ...current.decoded, [index]: size } } : current)
  }

  useLayoutEffect(() => {
    latest.current = transition
    if (request && !transition) {
      setRequest(undefined)
      queued.current = undefined
      return
    }
    if (!node || transition?.phase !== 'loading' ||
        Object.keys(transition.decoded).length < transition.to.results.length) return
    const { from, to, decoded } = transition
    function activate(current: ImageNode): ImageNode {
      const batches = imageResultBatches(current)
      if (activeImageBatch(current, batches)?.order !== from.order) return current
      const target = batches.find(({ order }) => order === to.order)
      if (!target) return current
      const batchDraft = target.settings ? { settings: target.settings, connectionsAtRecall: incoming } : undefined
      return {
        ...current, resultIndex: undefined, results: undefined, activeResultBatch: to.order,
        batchDraft, generation: !batchDraft && target.ratio
          ? { ...(current.generation ?? defaultDraft), ratio: target.ratio } : current.generation,
        resultBatches: batches.map((batch) => batch.order === to.order
          ? { ...batch, sizes: { ...batch.sizes, ...decoded } } : batch),
      }
    }
    setRequest(reduceMotion() ? undefined : {
      ...transition, phase: 'animating', fromSize: imageNodeDimensions(node), toSize: imageNodeDimensions(activate(node)),
    })
    onUpdate(node.id, activate)
  }, [node, onUpdate, request, transition, incoming, defaultDraft])

  const finish = useEffectEvent((token: symbol) => {
    if (transition?.token !== token) return
    if (transition.phase === 'loading') {
      fail(token)
      return
    }
    const next = queued.current
    queued.current = undefined
    const to = next !== undefined && node && imageResultBatches(node).find(({ order }) => order === next)
    setRequest(node && to && active && to.order !== active.order
      ? { token: Symbol(), nodeId: node.id, from: active, to, phase: 'loading', decoded: {} }
      : undefined)
  })

  const token = transition?.token
  const phase = transition?.phase
  useEffect(() => {
    if (!token) return
    let frame: number | undefined
    const timer = window.setTimeout(() => {
      // Let the final resize frame settle before removing its image layers.
      if (phase === 'animating') frame = requestAnimationFrame(() => finish(token))
      else finish(token)
    }, phase === 'loading' ? 15_000 : imageBatchTransitionDuration)
    return () => {
      window.clearTimeout(timer)
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [token, phase])

  return { transition, selectBatch, imageReady, fail, failed: Boolean(node && failure === node.id) }
}

export type ImageBatchControls = ReturnType<typeof useImageBatchTransition>
