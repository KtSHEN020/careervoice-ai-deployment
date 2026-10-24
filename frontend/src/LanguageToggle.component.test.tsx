import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'

import { LanguageToggle } from './LanguageToggle'

it('renders the real language control and handles a language selection', async () => {
  const onChange = vi.fn()
  const user = userEvent.setup()
  const { rerender } = render(<LanguageToggle language="en" onChange={onChange} />)

  expect(screen.getByRole('button', { name: 'ENG' }).getAttribute('aria-pressed')).toBe('true')
  const chineseButton = screen.getByRole('button', { name: '简体中文' })
  expect(chineseButton.getAttribute('aria-pressed')).toBe('false')

  await user.click(chineseButton)
  expect(onChange).toHaveBeenCalledExactlyOnceWith('zh-CN')

  rerender(<LanguageToggle language="zh-CN" onChange={onChange} />)
  expect(chineseButton.getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('button', { name: 'ENG' }).getAttribute('aria-pressed')).toBe('false')
  localStorage.setItem('component-test-only', 'cleanup-check')
  sessionStorage.setItem('component-test-only', 'cleanup-check')
})

it('starts with no component DOM or storage left by the previous test', () => {
  expect(document.body.childElementCount).toBe(0)
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
  render(<LanguageToggle language="en" onChange={vi.fn()} />)
  expect(screen.getByRole('button', { name: 'ENG' })).toBeDefined()
})

it.each(['en', 'zh-CN'] as const)('keeps keyboard focus separate from selection and activates with Space (%s)', async (language) => {
  const onChange = vi.fn()
  const user = userEvent.setup()
  const { rerender } = render(<LanguageToggle language={language} onChange={onChange} />)
  const english = screen.getByRole('button', { name: 'ENG' })
  const chinese = screen.getByRole('button', { name: '简体中文' })

  await user.tab()
  expect(document.activeElement).toBe(english)
  await user.tab()
  expect(document.activeElement).toBe(chinese)
  await user.tab({ shift: true })
  expect(document.activeElement).toBe(english)
  expect(onChange).not.toHaveBeenCalled()
  expect(english.getAttribute('aria-pressed')).toBe(String(language === 'en'))
  expect(chinese.getAttribute('aria-pressed')).toBe(String(language === 'zh-CN'))

  await user.keyboard(' ')
  expect(onChange).toHaveBeenCalledExactlyOnceWith('en')
  rerender(<LanguageToggle language="en" onChange={onChange} />)
  expect(document.activeElement).toBe(english)
  expect(english.getAttribute('aria-pressed')).toBe('true')

  onChange.mockClear()
  await user.tab()
  expect(document.activeElement).toBe(chinese)
  expect(chinese.getAttribute('aria-pressed')).toBe('false')
  await user.keyboard(' ')
  expect(onChange).toHaveBeenCalledExactlyOnceWith('zh-CN')
  rerender(<LanguageToggle language="zh-CN" onChange={onChange} />)
  expect(document.activeElement).toBe(chinese)
  expect(chinese.getAttribute('aria-pressed')).toBe('true')
})
