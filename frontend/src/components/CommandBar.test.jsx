import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import CommandBar from './CommandBar'

test('sends the message on Enter and clears the field', async () => {
  const onSend = vi.fn(() => true)
  render(<CommandBar onSend={onSend} />)

  const input = screen.getByRole('textbox', { name: 'Message' })
  await userEvent.type(input, 'What is the time?{Enter}')

  expect(onSend).toHaveBeenCalledWith('What is the time?', null)
  expect(input).toHaveValue('')
})

test('hides the attach button unless images are enabled', () => {
  const { rerender } = render(<CommandBar onSend={() => true} />)
  expect(screen.queryByRole('button', { name: 'Attach an image' })).toBeNull()
  rerender(<CommandBar onSend={() => true} imageEnabled />)
  expect(screen.getByRole('button', { name: 'Attach an image' })).toBeInTheDocument()
})

test('attaches an image, previews it and sends it with the message', async () => {
  const onSend = vi.fn(() => true)
  render(<CommandBar onSend={onSend} imageEnabled />)
  const file = new File(['fake-image'], 'cat.png', { type: 'image/png' })

  await userEvent.upload(document.querySelector('input[type="file"]'), file)
  // FileReader loads the data URL asynchronously.
  await waitFor(() => expect(document.querySelector('.attach-preview img')).toBeInTheDocument())
  await userEvent.type(screen.getByRole('textbox'), 'What is this?{Enter}')

  const [text, image] = onSend.mock.calls[0]
  expect(text).toBe('What is this?')
  expect(image).toMatchObject({ name: 'cat.png', mimeType: 'image/png' })
  expect(image.data.length).toBeGreaterThan(0)
})

test.each([
  ['image/gif', /JPEG, PNG or WebP only/i],
  ['image/png', /5 MB or smaller/i],
])('rejects an unsupported or oversized attachment (%s)', async (type, message) => {
  render(<CommandBar onSend={() => true} imageEnabled />)
  const big = type === 'image/png'
  const file = new File([big ? new Uint8Array(5 * 1024 * 1024 + 1) : 'x'], 'pic', { type })
  // applyAccept: false simulates picking a file the accept filter would normally hide.
  await userEvent.setup({ applyAccept: false }).upload(document.querySelector('input[type="file"]'), file)
  expect(screen.getByRole('alert')).toHaveTextContent(message)
  expect(screen.queryByRole('button', { name: 'Remove attached image' })).toBeNull()
})

test('keeps the text when the message was not accepted', async () => {
  render(<CommandBar onSend={() => false} />)
  const input = screen.getByRole('textbox', { name: 'Message' })
  await userEvent.type(input, 'hello{Enter}')
  expect(input).toHaveValue('hello')
})

test('disables Transmit for empty input or while busy', async () => {
  const { rerender } = render(<CommandBar onSend={() => true} />)
  const button = screen.getByRole('button', { name: 'Transmit' })
  expect(button).toBeDisabled()

  await userEvent.type(screen.getByRole('textbox'), 'hi')
  expect(button).toBeEnabled()

  rerender(<CommandBar onSend={() => true} disabled />)
  expect(button).toBeDisabled()
})
