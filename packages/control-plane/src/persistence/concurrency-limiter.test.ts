import { describe, expect, it } from 'vitest'
import { concurrencyLimiter } from './concurrency-limiter.js'

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('concurrencyLimiter', () => {
  it('holds tasks past the limit and starts them in order, after a failure too', async () => {
    const limited = concurrencyLimiter(2)
    const started: number[] = []
    const finish: Array<{ resolve: () => void; reject: (err: Error) => void }> = []
    const runs = [0, 1, 2, 3].map((i) =>
      limited(() => {
        started.push(i)
        return new Promise<void>((resolve, reject) => (finish[i] = { resolve, reject }))
      })
    )
    await settle()
    expect(started).toEqual([0, 1])

    finish[0]!.reject(new Error('query failed'))
    await expect(runs[0]).rejects.toThrow('query failed')
    await settle()
    expect(started).toEqual([0, 1, 2])

    finish[1]!.resolve()
    await settle()
    expect(started).toEqual([0, 1, 2, 3])
    finish[2]!.resolve()
    finish[3]!.resolve()
    await Promise.all(runs.slice(1))

    // Every slot came back.
    const again: number[] = []
    void limited(async () => void again.push(1))
    void limited(async () => void again.push(2))
    await settle()
    expect(again).toEqual([1, 2])
  })
})
