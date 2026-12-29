import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchHostPower, runPowerAction } from '../src/api.js'

function answer(status: number, body = ''): Response {
  return new Response(body, { status })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('runPowerAction', () => {
  it('counts a gateway error from a server going down as done', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(502)))
    await expect(runPowerAction('reboot')).resolves.toBeUndefined()
  })

  it('counts a dropped connection as done', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await expect(runPowerAction('poweroff')).resolves.toBeUndefined()
  })

  it('reports a refusal', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(409, 'power units not set up')))
    await expect(runPowerAction('reboot')).rejects.toThrow('power units not set up')
  })

  it("restarts through Signal K's own restart when the Updater does not answer", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(answer(404)).mockResolvedValueOnce(answer(200))
    vi.stubGlobal('fetch', fetch)
    await runPowerAction('restart')
    expect(fetch).toHaveBeenLastCalledWith(
      '/skServer/restart',
      expect.objectContaining({ method: 'PUT' })
    )
  })
})

describe('runPowerAction without the Updater engine', () => {
  it('restarts through Signal K when the Updater proxy answers 502', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(answer(502)).mockResolvedValueOnce(answer(200))
    vi.stubGlobal('fetch', fetch)
    await runPowerAction('restart')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenLastCalledWith(
      '/skServer/restart',
      expect.objectContaining({ method: 'PUT' })
    )
  })

  it('counts a dropped connection on the Updater restart as done', async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetch)
    await runPowerAction('restart')
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('fetchHostPower', () => {
  it('is available when the Updater says so', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(200, '{"available":true}')))
    await expect(fetchHostPower()).resolves.toBe('available')
  })

  it('is not set up when the Updater answers without the power rule', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(200, '{"available":false}')))
    await expect(fetchHostPower()).resolves.toBe('not-set-up')
  })

  it('is missing without the Updater', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(404)))
    await expect(fetchHostPower()).resolves.toBe('missing')
  })

  it("is missing when the Updater's engine does not answer", async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(502)))
    await expect(fetchHostPower()).resolves.toBe('missing')
  })
})
