import assert from 'node:assert/strict'

import * as stage from './pages/stage.mjs'
import { seedStageSample } from './scenarios.mjs'
import { FAKE_MODEL, FIXTURE_ENDPOINT_CONTEXT_WINDOW } from './fake-model.mjs'

const [DECLARED_MODEL, DECLARED_WINDOW] = FIXTURE_ENDPOINT_CONTEXT_WINDOW
const displayedTokens = async slider => Number((await slider.getAttribute('aria-valuetext')).replace(/\D/g, ''))

export const CTXFETCH_SCENARIOS = {
  'ctx-fetch-window-source': { model: true, setup: seedStageSample, run: async ({ page, shoot }) => {
    await stage.openSettings(page)
    await page.getByRole('button', { name: `编辑「${FAKE_MODEL.name}」`, exact: true }).click()
    const combobox = page.locator('input[role="combobox"]')
    const windowInput = page.getByLabel('上下文窗口', { exact: true })
    const read = async () => ({
      value: await displayedTokens(windowInput),
      source: await page.locator('[data-context-window-source]').innerText(),
    })
    const otherSources = () => page.locator('[data-capability-sources]').innerText()
    const capture = async name => {
      await combobox.evaluate(element => element.closest('div:has(> h3)')?.scrollIntoView({ block: 'start' }))
      await page.mouse.move(0, 0)
      await shoot(name)
      return read()
    }
    const choose = async modelName => {
      await page.getByRole('button', { name: '展开候选模型', exact: true }).click()
      await page.getByRole('listbox', { name: '候选模型' }).getByRole('option', { name: modelName, exact: true }).click()
    }

    await choose(DECLARED_MODEL)
    const endpoint = await capture('ctx-fetch-endpoint')
    assert.deepEqual(endpoint, { value: DECLARED_WINDOW, source: '来自服务商' })
    assert.match(await otherSources(), /模型输出容量：默认值/u)

    await windowInput.press('Home')
    const manual = await capture('ctx-fetch-manual')
    assert.deepEqual(manual, { value: 1024, source: '你填的' })

    await page.getByRole('button', { name: '恢复自动', exact: true }).click()
    assert.deepEqual(await read(), endpoint, '恢复自动后回到服务商声明的值')

    await choose('gateway/model-01')
    const fallback = await capture('ctx-fetch-default')
    assert.deepEqual(fallback, { value: 32768, source: '默认值' })

    await choose('gpt-4.1')
    const preset = await capture('ctx-fetch-preset')
    assert.equal(preset.source, '内置资料')
    assert.ok(Number(preset.value) > 0, JSON.stringify(preset))
    assert.match(await otherSources(), /模型输出容量：内置资料/u)

    await page.getByRole('button', { name: '保存配置', exact: true }).click()
    await page.getByRole('button', { name: `编辑「${FAKE_MODEL.name}」`, exact: true }).waitFor({ state: 'visible' })
    return { endpoint, manual, fallback, preset }
  } },
  'ctx-settle-name-before-key': { model: true, setup: seedStageSample, run: async ({ page, shoot }) => {
    await stage.openSettings(page)
    await page.getByRole('button', { name: `编辑「${FAKE_MODEL.name}」`, exact: true }).click()
    const combobox = page.locator('input[role="combobox"]')
    const keyInput = combobox.locator('xpath=ancestor::div[h3][1]').locator('input[type="password"]')
    const windowInput = page.getByLabel('上下文窗口', { exact: true })
    const source = page.locator('[data-context-window-source]')
    const read = async () => ({ value: await displayedTokens(windowInput), source: await source.innerText() })
    const capture = async name => {
      await combobox.evaluate(element => element.closest('div:has(> h3)')?.scrollIntoView({ block: 'start' }))
      await page.mouse.move(0, 0)
      await shoot(name)
      return read()
    }

    await keyInput.fill('')
    await combobox.fill(DECLARED_MODEL)
    await page.waitForTimeout(800)
    const beforeKey = await capture('ctx-settle-before-key')
    assert.deepEqual(beforeKey, { value: 32768, source: '默认值' })

    await keyInput.fill(FAKE_MODEL.apiKey)
    await page.locator('[data-context-window-source="endpoint"]').waitFor({ timeout: 5_000 })
    const afterKey = await capture('ctx-settle-after-key')
    assert.deepEqual(afterKey, { value: DECLARED_WINDOW, source: '来自服务商' })
    return { beforeKey, afterKey }
  } },
}
