import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCookieTasks } from '../src/task'

const BTSCHOOL = {
  name: 'BTSCHOOL',
  url: 'https://pt.btschool.club/index.php?action=addbonus',
  cookies: 'c_secure_pass=abc',
  delay: 0,
}

const MTEAM = {
  name: 'MTEAM',
  url: 'https://kp.m-team.cc',
  apiKey: 'secret-api-key',
  delay: 0,
}

function page(status: number, headers: Record<string, string> = {}) {
  return new Response(status === 200 ? '<html>ok</html>' : '', {
    status,
    headers,
  })
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function mteamProfile(lastBrowse: string, code = '0', message = 'SUCCESS') {
  return jsonResponse({
    code,
    message,
    data: {
      memberStatus: {
        lastBrowse,
      },
    },
  })
}

function mockFetch(...responses: Response[]) {
  const fetchMock = vi.fn<typeof fetch>()
  for (const response of responses) {
    fetchMock.mockResolvedValueOnce(response)
  }
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('runCookieTasks', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('429 时按 Retry-After 退避，而不是固定 5s 连打', async () => {
    vi.useFakeTimers()
    const fetchMock = mockFetch(page(429, { 'retry-after': '2' }), page(200))

    const pending = runCookieTasks([BTSCHOOL])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    await expect(pending).resolves.toEqual([{ name: 'BTSCHOOL', ok: true }])
  })

  it('重试三次仍然 429 时把每次状态都写进结果', async () => {
    vi.useFakeTimers()
    mockFetch(page(429), page(429), page(429))

    const pending = runCookieTasks([BTSCHOOL])
    await vi.runAllTimersAsync()

    const [result] = await pending
    expect(result.ok).toBe(false)
    expect(result.message).toContain('被限流')
    expect(result.message).toContain('各次状态：429 -> 429 -> 429')
  })

  it('403 不重试，直接失败', async () => {
    const fetchMock = mockFetch(page(403))

    await expect(runCookieTasks([BTSCHOOL])).resolves.toMatchObject([
      { ok: false },
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('MTEAM 用空 JSON 对象查询本人资料，未超过默认 20 天阈值时返回成功', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-20T02:30:00Z'))
    const fetchMock = mockFetch(mteamProfile('2026-12-12 20:35:20'))

    const pending = runCookieTasks([MTEAM])
    await vi.runAllTimersAsync()
    await expect(pending).resolves.toEqual([{ name: 'MTEAM', ok: true }])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [requestUrl, init] = fetchMock.mock.calls[0]
    expect(requestUrl).toBe('https://api.m-team.cc/api/member/profile')
    expect(init?.method).toBe('POST')
    expect(init?.redirect).toBe('manual')
    expect(init?.body).toBe('{}')
    expect(init?.headers).toMatchObject({
      'content-type': 'application/json',
      'x-api-key': 'secret-api-key',
      origin: 'https://kp.m-team.cc',
    })
  })

  it('MTEAM 超过 20 天阈值时按 UTC+8 精确计算并失败告警', async () => {
    vi.useFakeTimers()
    // lastBrowse: 2026-12-01 02:30:00 +08:00 = 2026-11-30T18:30:00Z
    // 20 天后为 2026-12-20T18:30:00Z（即 2026-12-21 02:30:00 +08:00）
    vi.setSystemTime(new Date('2026-12-20T18:29:59Z'))
    mockFetch(mteamProfile('2026-12-01 02:30:00'))
    const okPending = runCookieTasks([MTEAM])
    await vi.runAllTimersAsync()
    await expect(okPending).resolves.toEqual([{ name: 'MTEAM', ok: true }])

    vi.setSystemTime(new Date('2026-12-20T18:30:00Z'))
    mockFetch(mteamProfile('2026-12-01 02:30:00'))
    const failPending = runCookieTasks([MTEAM])
    await vi.runAllTimersAsync()
    const [result] = await failPending
    expect(result.ok).toBe(false)
    expect(result.message).toContain('20 天')
    expect(result.message).toContain('2026-12-01 02:30:00')
    expect(result.message).toContain('阈值 20 天')
  })

  it('MTEAM 支持自定义 maxInactiveDays 阈值', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-22T02:30:00Z'))
    mockFetch(mteamProfile('2026-12-12 10:30:00'))

    const pending = runCookieTasks([{ ...MTEAM, maxInactiveDays: 10 }])
    await vi.runAllTimersAsync()
    const [result] = await pending
    expect(result.ok).toBe(false)
    expect(result.message).toContain('10 天')
    expect(result.message).toContain('阈值 10 天')
  })

  it('MTEAM 镜像域名 .io 正确推导 api 域名与 Origin', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T02:30:00Z'))
    const fetchMock = mockFetch(mteamProfile('2026-12-12 10:00:00'))

    const pending = runCookieTasks([{ ...MTEAM, url: 'https://zp.m-team.io' }])
    await vi.runAllTimersAsync()
    await expect(pending).resolves.toEqual([{ name: 'MTEAM', ok: true }])

    const [requestUrl, init] = fetchMock.mock.calls[0]
    expect(requestUrl).toBe('https://api.m-team.io/api/member/profile')
    expect(init?.headers).toMatchObject({
      origin: 'https://zp.m-team.io',
    })
  })

  it('MTEAM 接口返回非 0 状态码时立即失败且不重试', async () => {
    const fetchMock = mockFetch(
      mteamProfile('2026-12-12 10:00:00', '1', 'INVALID_KEY'),
    )

    const [result] = await runCookieTasks([MTEAM])
    expect(result.ok).toBe(false)
    expect(result.message).toContain('INVALID_KEY')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('MTEAM 返回 302 重定向时立即失败并带上跳转目标', async () => {
    const fetchMock = mockFetch(
      page(302, { location: 'https://www.google.com/' }),
    )

    const [result] = await runCookieTasks([MTEAM])
    expect(result.ok).toBe(false)
    expect(result.message).toContain('HTTP 302 -> https://www.google.com/')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('MTEAM 遇到 429 时按 Retry-After 重试并成功', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-12T02:30:00Z'))
    const fetchMock = mockFetch(
      page(429, { 'retry-after': '2' }),
      mteamProfile('2026-12-12 10:00:00'),
    )

    const pending = runCookieTasks([MTEAM])
    await vi.advanceTimersByTimeAsync(2_000)

    await expect(pending).resolves.toEqual([{ name: 'MTEAM', ok: true }])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('MTEAM 缺少 apiKey 时直接失败且不发请求', async () => {
    const fetchMock = mockFetch()

    const [result] = await runCookieTasks([
      { name: 'MTEAM', url: 'https://kp.m-team.cc', delay: 0 },
    ])
    expect(result.ok).toBe(false)
    expect(result.message).toContain('缺少 apiKey')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
