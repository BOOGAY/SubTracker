// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { NInputNumber } from 'naive-ui'
import { expect, it } from 'vitest'
import TagBudgetSettingsModal from '@/components/TagBudgetSettingsModal.vue'
import { t } from '@/locales'

const action = (label: string) => Array.from(document.body.querySelectorAll('button'))
  .find(item => item.textContent?.trim() === label)

it.each([true, false])('keeps a draft during a retry and respects a new conflict (%s)', async changed => {
  const wrapper = mount(TagBudgetSettingsModal, {
    attachTo: document.body,
    props: {
      show: false, saving: false, changed: false, unavailable: false, refreshing: false,
      tags: [{ id: 'work', name: 'Work', color: '', icon: '', sortOrder: 0 }],
      budgets: { work: 20 }, baseCurrency: 'CNY'
    }
  })
  try {
    await wrapper.setProps({ show: true })
    await flushPromises()
    wrapper.getComponent(NInputNumber).vm.$emit('update:value', 37)
    await wrapper.setProps({ unavailable: true })
    const save = () => action(t('common.actions.save'))!
    const refresh = () => action(t('common.actions.refresh'))
    expect(save().disabled).toBe(true)
    refresh()!.click()
    expect(wrapper.emitted('refresh')).toHaveLength(1)
    await wrapper.setProps({ refreshing: true })
    expect(refresh()!.disabled).toBe(true)
    expect(action(t('common.actions.cancel'))!.disabled).toBe(false)
    await wrapper.setProps({ refreshing: false, unavailable: false, changed })
    expect(refresh()).toBeUndefined()
    expect(save().disabled).toBe(changed)
    save().click()
    expect(wrapper.emitted('save')).toEqual(changed ? undefined : [[{ work: 37 }]])
  } finally {
    wrapper.unmount()
  }
})
