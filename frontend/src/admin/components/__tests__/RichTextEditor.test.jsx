import { render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RichTextEditor from '../RichTextEditor.jsx'

// tiptap v3's StarterKit already bundles Link and Underline. The editor also
// added both as separate extensions, so each was registered twice: tiptap
// warned "Duplicate extension names found: ['link', 'underline']" and
// StarterKit's own Link (openOnClick: true) stayed live beside the configured
// one, with every link plugin (autolink, paste, click) installed twice.
describe('RichTextEditor extensions', () => {
  let warnSpy

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  const tiptapWarnings = () =>
    warnSpy.mock.calls.map(args => args.join(' ')).filter(message => message.includes('[tiptap warn]'))

  it('registers each extension once, so tiptap reports no duplicates', async () => {
    const { container } = render(<RichTextEditor value="<p>hi</p>" onChange={() => {}} />)
    await waitFor(() => expect(container.querySelector('.ProseMirror')).not.toBeNull())
    expect(tiptapWarnings()).toEqual([])
  })

  it('keeps the configured link attributes now that Link is configured through StarterKit', async () => {
    const { container } = render(
      <RichTextEditor value='<p><a href="https://example.com">site</a></p>' onChange={() => {}} />
    )
    await waitFor(() => expect(container.querySelector('.ProseMirror a')).not.toBeNull())
    const link = container.querySelector('.ProseMirror a')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    expect(link.getAttribute('target')).toBe('_blank')
  })
})
