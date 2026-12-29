// @vitest-environment jsdom
import { mount, flushPromises } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import SubtrackerBackupModal from '@/components/SubtrackerBackupModal.vue'

const { inspect, commit } = vi.hoisted(() => ({ inspect: vi.fn(), commit: vi.fn() }))
vi.mock('@/composables/api', () => ({
  BackupRejectedError: class extends Error {},
  api: { inspectSubtrackerBackup: inspect, commitSubtrackerBackup: commit }
}))
vi.mock('@/utils/localized-message', () => ({ useLocalizedMessage: () => ({ success: vi.fn(), error: vi.fn() }) }))
vi.mock('vue-router', () => ({ onBeforeRouteLeave: vi.fn() }))

vi.mock('naive-ui', () => {
  const group = { template: '<div><slot /></div>' }
  return {
    NModal: group, NSpace: group, NCard: group, NGrid: group, NGridItem: group,
    NRadioGroup: group, NRadio: group, NAlert: group, NSwitch: group,
    NButton: { template: '<button><slot /></button>' }
  }
})

function mountDialog() {
  return mount(SubtrackerBackupModal, { props: { show: true, busy: false } })
}

async function choose(dialog: ReturnType<typeof mountDialog>, filename: string) {
  const input = dialog.get('input')
  Object.defineProperty(input.element, 'files', { configurable: true, value: [new File([filename], filename)] })
  await input.trigger('change')
}

const preview = (importToken: string) => ({ importToken, summary: {}, conflicts: {}, warnings: [] })

describe('backup file selection', () => {
  it.each([true, false])('ignores an older preview response after file replacement, success=%s', async (success) => {
    const dialog = mountDialog()
    try {
      let release!: () => void
      const wait = new Promise<void>(resolve => { release = resolve })
      inspect.mockImplementationOnce(async () => {
        await wait
        if (!success) throw new Error('obsolete')
        return preview('A')
      }).mockResolvedValueOnce(preview('B'))
      await choose(dialog, 'A.zip')
      const [, inspectButton, cancel, confirm] = dialog.findAll('button')
      await inspectButton.trigger('click')
      await vi.waitFor(() => expect(inspect).toHaveBeenLastCalledWith(expect.objectContaining({ filename: 'A.zip' })))
      await choose(dialog, 'B.zip')
      expect(confirm.attributes('disabled')).toBeDefined()
      await inspectButton.trigger('click')
      await vi.waitFor(() => expect(confirm.attributes('disabled')).toBeUndefined())
      release()
      await flushPromises()
      await dialog.setProps({ busy: true })
      expect(confirm.attributes('disabled')).toBeDefined()
      await dialog.setProps({ busy: false })
      let fail!: () => void
      commit.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('no response')) }))
      await confirm.trigger('click')
      expect(commit).toHaveBeenLastCalledWith({ importToken: 'B', mode: 'replace', restoreSettings: true })
      await cancel.trigger('click')
      expect(dialog.emitted('close')).toBeUndefined()
      fail()
      await flushPromises()
      expect(dialog.emitted('unconfirmed')).toEqual([[true]])
      expect(confirm.attributes('disabled')).toBeDefined()
      await dialog.setProps({ show: false })
      await dialog.setProps({ show: true })
      expect(dialog.text()).not.toContain('B.zip')
    } finally {
      dialog.unmount()
      vi.clearAllMocks()
    }
  })
})
