// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { createEmptyNotificationTemplateConfig } from '@subtracker/shared'
import { describe, expect, it, vi } from 'vitest'
import NotificationTemplatesModal from '@/components/NotificationTemplatesModal.vue'

vi.mock('naive-ui', () => {
  const group = { template: '<div><slot /></div>' }
  return {
    NAlert: group, NCard: group, NForm: group, NFormItem: group, NGrid: group, NGridItem: group,
    NModal: group, NSelect: group, NSpace: group, NTabPane: group, NTabs: group,
    NButton: { props: ['type'], template: '<button :data-kind="type"><slot /></button>' },
    NInput: {
      props: ['value'], emits: ['update:value'],
      template: `<textarea :value="value" @input="$emit('update:value', $event.target.value)" />`
    }
  }
})

describe('template acknowledgements', () => {
  it.each(['first', 'second', 'third'])('only closes on the latest unchanged save, current draft %s', async current => {
    const wrapper = mount(NotificationTemplatesModal, {
      props: { show: true, config: createEmptyNotificationTemplateConfig() }
    })
    try {
      const title = wrapper.get('textarea')
      const save = wrapper.get('button[data-kind="primary"]')
      await title.setValue('first')
      await save.trigger('click')
      await title.setValue('second')
      await save.trigger('click')
      await title.setValue(current)
      const calls = wrapper.emitted<[unknown, () => void]>('save')!
      expect(calls).toHaveLength(2)
      const first = createEmptyNotificationTemplateConfig()
      first.markdown.singleReminder.titleTemplate = 'first'
      await wrapper.setProps({ config: first })
      expect(title.element.value).toBe(current)
      calls[0][1]()
      expect(wrapper.emitted('close')).toBeUndefined()
      calls[1][1]()
      expect(wrapper.emitted('close')?.length ?? 0).toBe(current === 'second' ? 1 : 0)
    } finally {
      wrapper.unmount()
    }
  })
})
