export class ReferenceRequestQueue {
  private active = 0
  private readonly pending: (() => void)[] = []

  constructor(private limit: number) {}

  setLimit(limit: number) {
    this.limit = limit
    this.drain()
  }

  run<T>(request: () => Promise<T>, signal: AbortSignal, waiting: (queued: boolean) => void): Promise<T> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted()
      const abort = () => {
        const index = this.pending.indexOf(start)
        if (index >= 0) this.pending.splice(index, 1)
        reject(signal.reason)
      }
      const start = () => {
        signal.removeEventListener('abort', abort)
        this.active++
        waiting(false)
        void Promise.resolve().then(() => {
          signal.throwIfAborted()
          return request()
        }).then(resolve, reject).finally(() => {
          this.active--
          this.drain()
        })
      }
      this.pending.push(start)
      signal.addEventListener('abort', abort, { once: true })
      this.drain()
      if (this.pending.includes(start)) waiting(true)
    })
  }

  private drain() {
    while (this.active < this.limit && this.pending.length) this.pending.shift()!()
  }
}
