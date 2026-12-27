// @vitest-environment jsdom

import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WallosImportModal from '@/components/WallosImportModal.vue'

const { inspect, commit, success, error } = vi.hoisted(() => ({
  inspect: vi.fn(), commit: vi.fn(), success: vi.fn(), error: vi.fn()
}))
const invalidate = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/vue-query', () => ({
  useQueryClient: () => ({ cancelQueries: async () => {}, invalidateQueries: invalidate })
}))
vi.mock('@/composables/api', () => ({ api: { inspectWallosImport: inspect, commitWallosImport: commit } }))
vi.mock('@/utils/localized-message', () => ({ useLocalizedMessage: () => ({ success, error }) }))
vi.mock('naive-ui', () => {
  const box = { template: '<div><slot /></div>' }
  return {
    NAlert: box, NCard: box, NEmpty: box, NGrid: box, NGridItem: box, NSpace: box, NTag: box,
    NModal: { props: ['show'], template: '<div v-if="show"><slot /></div>' },
    NDataTable: box,
    NButton: { props: ['disabled'], template: '<button :disabled="disabled"><slot /></button>' },
    NSelect: { template: '<button class="zone" @click="$emit(\'update:value\', \'Asia/Shanghai\')">zone</button>' }
  }
})
vi.mock('@/utils/timezone', () => ({
  normalizeAppTimezone: (value: string) => value || 'UTC',
  buildTimeZoneOptions: () => [], formatDateInTimezone: (value: string) => value
}))

function preview(token: string, count = 1) {
  return {
    importToken: token, summary: { supportedSubscriptions: count, fileType: 'json', usedTagsTotal: 0,
      zipLogoMatched: 0, zipLogoMissing: 0 },
    warnings: [], usedTags: [], subscriptionsPreview: []
  }
}

const reads: Array<() => void> = []
beforeEach(() => {
  vi.resetAllMocks()
  reads.length = 0
  vi.stubGlobal('FileReader', class {
    result = ''
    onload = () => {}
    readAsDataURL(file: File) {
      reads.push(() => {
        this.result = 'data:application/json;base64,' + btoa(file.name)
        this.onload()
      })
    }
  })
})

function open() {
  const wrapper = mount(WallosImportModal, {
    props: { show: true, appTimezone: 'UTC' }
  })
  const button = (text: string) => wrapper.findAll('button').find(item => item.text() === text)!.element as HTMLButtonElement
  async function choose(name: string) {
    const input = wrapper.get('input[type=file]')
    Object.defineProperty(input.element, 'files', { configurable: true, value: [new File(['[]'], name)] })
    await input.trigger('change')
  }
  async function start(name: string) {
    await choose(name)
    button('生成预览').click()
    reads.shift()!()
    await flushPromises()
  }
  return { wrapper, button, choose, start }
}

let view: ReturnType<typeof open>
afterEach(() => {
  view?.wrapper.unmount()
  vi.unstubAllGlobals()
})

describe('Wallos preview ownership', () => {
  it('shows how many rows will be skipped and counts each warning only once', async () => {
    view = open()
    const data = preview('partial')
    inspect.mockResolvedValueOnce({
      ...data, summary: { ...data.summary, subscriptionsTotal: 4, skippedSubscriptions: 3 },
      warnings: ['json#1 wrong date', 'json#2 bad price', 'json#3 bad price', 'json#4 check currency'],
      subscriptionsPreview: [{ warnings: ['check currency'] }]
    })
    await view.start('partial.json')
    expect(view.wrapper.text()).toContain('将跳过 3 条订阅')
    expect(view.wrapper.text()).toContain('共 4 条警告')
    expect(view.button('确认导入').disabled).toBe(false)
    await view.choose('next.json')
    expect(view.wrapper.text()).not.toContain('将跳过')
  })

  it('discards a file read if the selection changes before reading finishes', async () => {
    view = open()
    await view.choose('a.json')
    view.button('生成预览').click()
    await view.choose('b.json')
    reads.shift()!()
    await flushPromises()
    expect(inspect).not.toHaveBeenCalled()
    expect(view.button('确认导入').disabled).toBe(true)
  })

  it('ignores the late response from the previous file even after a new preview completes', async () => {
    view = open()
    let finish!: (value: unknown) => void
    inspect.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    inspect.mockResolvedValueOnce(preview('new'))
    commit.mockResolvedValueOnce({ importedSubscriptions: 1, importedLogos: 0, importedTags: 0 })
    await view.start('a.json')
    await view.start('b.json')
    finish(preview('stale'))
    await flushPromises()
    expect(success).toHaveBeenCalledTimes(1)
    const submit = view.button('确认导入')
    submit.click()
    submit.click()
    await flushPromises()
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit).toHaveBeenCalledWith('new')
    expect(view.wrapper.emitted('imported')).toHaveLength(1)
  })

  it('invalidates a preview when the timezone changes and refuses an empty batch', async () => {
    view = open()
    inspect.mockResolvedValueOnce(preview('utc'))
    await view.start('a.json')
    expect(view.button('确认导入').disabled).toBe(false)
    await view.wrapper.get('.zone').trigger('click')
    expect(view.button('确认导入').disabled).toBe(true)
    inspect.mockResolvedValueOnce(preview('empty', 0))
    view.button('生成预览').click()
    reads.shift()!()
    await flushPromises()
    expect(inspect).toHaveBeenLastCalledWith(expect.objectContaining({ sourceTimezone: 'Asia/Shanghai' }))
    expect(view.button('确认导入').disabled).toBe(true)
  })

  it('closing and reopening clears the selection and suppresses late failure messages', async () => {
    view = open()
    let fail!: (error: Error) => void
    inspect.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    await view.start('old.json')
    await view.wrapper.setProps({ show: false })
    await view.wrapper.setProps({ show: true })
    fail(new Error('old preview failed'))
    await flushPromises()
    expect(error).not.toHaveBeenCalled()
    expect(view.wrapper.text()).not.toContain('old.json')
    expect(view.button('生成预览').disabled).toBe(true)
  })

  it('disables confirmation as soon as a second preview starts', async () => {
    view = open()
    inspect.mockResolvedValueOnce(preview('first'))
    await view.start('a.json')
    view.button('生成预览').click()
    await nextTick()
    expect(view.button('确认导入').disabled).toBe(true)
    view.button('确认导入').click()
    expect(commit).not.toHaveBeenCalled()
  })

  it('refreshes affected lists on late success even after leaving settings', async () => {
    view = open()
    inspect.mockResolvedValueOnce(preview('confirmed'))
    let finish!: (value: unknown) => void
    commit.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await view.start('a.json')
    view.button('确认导入').click()
    await nextTick()
    expect(view.button('选择文件').disabled).toBe(true)
    view.wrapper.unmount()
    finish({ importedSubscriptions: 1, importedLogos: 0, importedTags: 0 })
    await flushPromises()
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['subscriptions'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['tags'] })
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ['settings'] })
  })
})
