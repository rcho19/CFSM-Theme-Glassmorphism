import { markRaw, onScopeDispose, reactive, watch } from 'vue'
import { toast } from 'vue-sonner'
import RealtimeNotice from '@/components/RealtimeNotice.vue'
import type { CfsmSocketState } from '@/types/cfsm'

interface SourceStatus {
  key: string
  state?: CfsmSocketState
  affected?: string[]
  recoveryLabel?: string
  label?: string
}

export interface ConnectionNotice {
  phase: 'retry' | 'stopped' | 'restored' | 'denied'
  close: () => void
  retry?: () => void
  since: number
  label?: string
  id: number | string
}

interface ActiveNotice {
  notice: ConnectionNotice
  affected?: string[]
  recoveryLabel?: string
  expiry?: ReturnType<typeof setTimeout>
}

// 三个及以上来源共用一条通知，避免超过 Sonner 可见上限或遮挡移动端正文。
function groupSources(
  all: SourceStatus[],
  dismissed: ReadonlyMap<string, CfsmSocketState>,
  affected: readonly string[] = [],
): SourceStatus[] {
  const items = all.filter(item => !dismissed.has(item.key))
  if (all.length <= 2 || !items.length) return items
  const failed = items.filter(item => item.state === 'unavailable' || item.state === 'denied')
  const pending = items.filter(item => item.state === 'backoff' || item.state === 'reconnecting')
  const count = failed.length + pending.length
  if (!count) {
    // 仅看本次通知中的来源，未订阅、已静默或已移除的来源不能触发虚假恢复。
    const recovered = affected.length > 0 && affected.every(key =>
      items.some(item => item.key === key && item.state === 'open'))
    return recovered ? [{ key: 'group', state: 'open' }] : []
  }
  const state = pending.length ? 'backoff' : failed.some(item => item.state === 'unavailable') ? 'unavailable' : 'denied'
  return [{
    key: 'group',
    affected: [...pending, ...failed].map(item => item.key),
    state,
    recoveryLabel: count === 1 ? (pending[0] ?? failed[0])?.label : count + ' 个来源',
    label: count === 1 ? (pending[0] ?? failed[0])?.label : count + ' 个来源异常' + (pending.length && failed.length ? '，' + failed.length + ' 个已停止' : ''),
  }]
}

/** 每个来源只创建一条通知，重试和恢复直接更新内容，避免重复入场及重置计时。 */
export function useRealtimeNotices(sources: () => SourceStatus[], retry?: (key: string) => void): void {
  const active = new Map<string, ActiveNotice>()
  // 只静默用户关闭时仍处于同一停止状态的来源。下一次连接或新来源故障可重新提示。
  const dismissed = new Map<string, CfsmSocketState>()
  function close(key: string, id: ConnectionNotice['id']): void {
    if (active.get(key)?.notice.id !== id) return
    for (const item of sources()) {
      if ((key === 'group' || key === item.key) && (item.state === 'denied' || item.state === 'unavailable')) {
        dismissed.set(item.key, item.state)
      }
    }
    remove(key)
  }

  function remove(key: string): void {
    const entry = active.get(key)
    if (!entry) return
    clearTimeout(entry.expiry)
    entry.notice.retry = undefined
    toast.dismiss(entry.notice.id)
    active.delete(key)
  }

  function retryStopped(key: string): void {
    for (const item of sources()) {
      if (!dismissed.has(item.key) && (key === 'group' || key === item.key) && item.state === 'unavailable') retry?.(item.key)
    }
  }

  watch(sources, (sourcesNow) => {
    for (const [key, state] of dismissed) {
      if (!sourcesNow.some(item => item.key === key && item.state === state)) dismissed.delete(key)
    }
    const items = groupSources(sourcesNow, dismissed, active.get('group')?.affected)
    if (!items.length && active.has('group') && sourcesNow.some(item => item.state === 'connecting')) {
      items.push({ key: 'group', state: 'connecting' })
    }
    const keys = new Set(items.map(item => item.key))
    for (const key of active.keys()) if (!keys.has(key)) remove(key)
    for (const { key, state, label, recoveryLabel, affected } of items) {
      const entry = active.get(key)
      if (state === 'open') {
        if (entry && entry.notice.phase !== 'restored') {
          entry.notice.phase = 'restored'
          if (key === 'group') entry.notice.label = dismissed.size ? entry.recoveryLabel : undefined
          entry.expiry = setTimeout(() => remove(key), 3000)
        }
        continue
      }
      if (state === 'connecting' && entry) {
        entry.notice.phase = 'retry'
        continue
      }
      if (state !== 'denied' && state !== 'backoff' && state !== 'reconnecting' && state !== 'unavailable') {
        remove(key)
        continue
      }
      const phase = state === 'denied' ? 'denied' : state === 'unavailable' ? 'stopped' : 'retry'
      if (entry) {
        if (entry.notice.phase === 'restored') {
          clearTimeout(entry.expiry)
          entry.notice.since = Date.now()
        }
        entry.notice.phase = phase
        entry.affected = affected
        entry.recoveryLabel = recoveryLabel
        entry.notice.label = label
        continue
      }
      const notice: ConnectionNotice = reactive({
        phase, label, since: Date.now(), id: 0,
        retry: () => retryStopped(key),
        close: () => close(key, notice.id),
      })
      notice.id = toast.custom(markRaw(RealtimeNotice), {
        toasterId: 'realtime',
        duration: Infinity,
        dismissible: false,
        componentProps: { notice },
      })
      active.set(key, { notice, recoveryLabel, affected })
    }
  }, { immediate: true })

  onScopeDispose(() => {
    for (const key of active.keys()) remove(key)
  })
}
