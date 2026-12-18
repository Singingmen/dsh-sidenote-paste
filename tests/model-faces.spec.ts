/**
 * 模型目录/切换面的**三级优先链**回归（2026-12-18）。
 *
 * 背景：DSH 0.3.0 把模型目录从 `remote.session.modelCatalog()` 搬到
 * `remote.models.catalog()`，**但保留了 `selectModel`**。于是只探 selectModel
 * 的旧实现既不报 warn、也拿不到目录——菜单静默变空，用户表现为"切不了模型"。
 * 这组用例把"目录面在哪一级"钉死：
 *   0.3.0+  remote.models.catalog
 *   0.1.5~0.2.x  remote.session.modelCatalog
 *   <= 0.1.2  connection.api.sessions.models
 */
import { describe, expect, it } from 'vitest'
import { listModels, remoteModelsFace, remoteSessionFace } from '../src/client/sidechat/lifecycle.ts'
import { probeHost } from '../src/client/host/probes.ts'
import type { Context } from '../src/client/host/contracts.ts'

const CATALOG = {
  default: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
  routableProviders: ['deepseek', 'workbuddy'],
  groups: [
    {
      id: 'deepseek',
      name: 'DeepSeek',
      models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }],
    },
    {
      id: 'workbuddy',
      name: 'WorkBuddy',
      models: [{ id: 'glm-5.3-flashx', name: 'GLM 5.3 FlashX', reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' } }],
    },
  ],
  failures: [],
}

/** 只暴露给定服务名的 ctx（cordis `get` 语义切片）。 */
function ctxWith(services: Record<string, unknown>, extra: Record<string, unknown> = {}): Context {
  return {
    get: (name: string) => services[name],
    ...extra,
  } as unknown as Context
}

describe('remoteModelsFace（0.3.0 的 remote.models.catalog）', () => {
  it('独立命名空间 remote.models 可取到', () => {
    const face = { catalog: async () => ({ ok: true as const, value: CATALOG }) }
    expect(remoteModelsFace(ctxWith({ 'remote.models': face }))).toBe(face)
  })

  it('挂在 remote 容器下的 models 成员也可取到', () => {
    const face = { catalog: async () => ({ ok: true as const, value: CATALOG }) }
    const ctx = ctxWith({ remote: { models: face } })
    expect(remoteModelsFace(ctx)).toBe(face)
  })

  it('宿主无该面 → undefined（不抛错）', () => {
    expect(remoteModelsFace(ctxWith({}))).toBeUndefined()
    expect(remoteModelsFace({ get: () => { throw new Error('absent') } } as unknown as Context)).toBeUndefined()
  })
})

describe('listModels 三级优先链', () => {
  it('面 0（0.3.0）：走 remote.models.catalog，current 由投影补', async () => {
    const ctx = ctxWith(
      { 'remote.models': { catalog: async () => ({ ok: true as const, value: CATALOG }) } },
      {
        // 投影面读的是 ctx.sessions（属性），不是 ctx.get('sessions')。
        sessions: {
          binding: () => ({
            session: {
              projections: {
                faceOf: () => ({ getSnapshot: () => ({ lastUsed: { provider: 'workbuddy', model: 'glm-5.3-flashx' } }) }),
              },
            },
          }),
        },
      },
    )
    const result = await listModels(ctx, 'child-1')
    expect(result?.groups.map((g) => g.id)).toEqual(['deepseek', 'workbuddy'])
    expect(result?.routable).toBe(true)
    // 投影优先于目录 default
    expect(result?.current).toEqual({ provider: 'workbuddy', model: 'glm-5.3-flashx' })
  })

  it('面 0 无投影 → 退目录自带的 default', async () => {
    const ctx = ctxWith({
      'remote.models': { catalog: async () => ({ ok: true as const, value: CATALOG }) },
    })
    const result = await listModels(ctx, 'child-1')
    expect(result?.current).toEqual(CATALOG.default)
  })

  it('面 1（0.2.x）：只有 remote.session.modelCatalog 时走旧面', async () => {
    const ctx = ctxWith({
      'remote.session': { modelCatalog: async () => ({ ok: true as const, value: CATALOG }) },
    })
    const result = await listModels(ctx, 'child-1')
    expect(result?.groups).toHaveLength(2)
  })

  it('面 0 返回 not-ok → 继续落面 1', async () => {
    const ctx = ctxWith({
      'remote.models': { catalog: async () => ({ ok: false as const, error: { message: 'boom' } }) },
      'remote.session': { modelCatalog: async () => ({ ok: true as const, value: CATALOG }) },
    })
    const result = await listModels(ctx, 'child-1')
    expect(result?.groups).toHaveLength(2)
  })

  it('面 0 抛错 → 继续落面 1（不冒泡）', async () => {
    const ctx = ctxWith({
      'remote.models': { catalog: async () => { throw new Error('rpc down') } },
      'remote.session': { modelCatalog: async () => ({ ok: true as const, value: CATALOG }) },
    })
    const result = await listModels(ctx, 'child-1')
    expect(result?.groups).toHaveLength(2)
  })

  it('全链缺席 → null（菜单保持只读标签，不崩）', async () => {
    const ctx = ctxWith({ connection: { api: { sessions: {} } } })
    expect(await listModels(ctx, 'child-1')).toBeNull()
  })
})

describe('probes：目录与切换分开探测', () => {
  /** 收集 warn 出来的缺失项名称。 */
  function warnNames(ctx: Context): string[] {
    const names: string[] = []
    const original = console.warn
    console.warn = (msg: string) => { names.push(String(msg)) }
    try { probeHost(ctx) } finally { console.warn = original }
    return names
  }

  it('0.3.0：目录面在 remote.models、切换面在 remote.session → 两项都不告警', () => {
    const ctx = ctxWith({
      'remote.models': { catalog: async () => ({ ok: true as const, value: CATALOG }) },
      'remote.session': { selectModel: async () => ({ ok: true as const, value: {} }) },
    })
    const missing = warnNames(ctx).filter((l) => l.includes('模型'))
    expect(missing).toEqual([])
  })

  it('只有 selectModel、没有目录面 → 报「目录面」但不报「切换面」', () => {
    const ctx = ctxWith({
      'remote.session': { selectModel: async () => ({ ok: true as const, value: {} }) },
    })
    const missing = warnNames(ctx)
    expect(missing.some((l) => l.includes('目录面'))).toBe(true)
    expect(missing.some((l) => l.includes('切换面'))).toBe(false)
  })
})
