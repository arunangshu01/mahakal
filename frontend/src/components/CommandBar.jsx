import { useRef, useState } from 'react'
import './CommandBar.css'

const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']

// `wakeWord` (optional): { enabled, listening, onToggle } for the "Hey Mahakal" toggle.
// `imageEnabled`: show the attach button (image questions need the Gemini provider).
export default function CommandBar({ onSend, disabled, wakeWord, imageEnabled = false }) {
  const [text, setText] = useState('')
  // image: { name, dataUrl, data (base64), mimeType } — one image per message.
  const [image, setImage] = useState(null)
  const [imageError, setImageError] = useState('')
  const fileRef = useRef(null)

  const submit = (e) => {
    e.preventDefault()
    if (onSend(text, image)) {
      setText('')
      setImage(null)
    }
  }

  const pick = (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (!IMAGE_TYPES.includes(file.type)) return setImageError('JPEG, PNG or WebP only.')
    if (file.size > MAX_IMAGE_BYTES) return setImageError('Images must be 5 MB or smaller.')
    setImageError('')
    const reader = new FileReader()
    reader.onload = () =>
      setImage({ name: file.name, dataUrl: reader.result, data: String(reader.result).split(',')[1], mimeType: file.type })
    reader.readAsDataURL(file)
  }

  return (
    <div className="command-area">
      {image && (
        <div className="attach-preview">
          <img src={image.dataUrl} alt="" />
          <span className="attach-name">{image.name}</span>
          <button type="button" aria-label="Remove attached image" title="Remove image" onClick={() => setImage(null)}>
            ×
          </button>
        </div>
      )}
      {imageError && (
        <p className="attach-error" role="alert">
          {imageError}
        </p>
      )}
      <form className="command-bar" onSubmit={submit}>
        {wakeWord ? (
          <button
            type="button"
            className={`wake-toggle ${wakeWord.enabled ? 'on' : ''} ${wakeWord.listening ? 'listening' : ''}`}
            onClick={wakeWord.onToggle}
            aria-pressed={wakeWord.enabled}
            aria-label="Wake word: say Hey Mahakal"
            title={wakeWord.enabled ? 'Listening for "Hey Mahakal" — click to turn off' : 'Turn on "Hey Mahakal"'}
          >
            <span aria-hidden="true">◉</span> WAKE
          </button>
        ) : (
          <span className="prompt" aria-hidden="true">
            &gt;
          </span>
        )}
        {imageEnabled && (
          <>
            <input ref={fileRef} type="file" accept={IMAGE_TYPES.join(',')} hidden onChange={pick} />
            <button
              type="button"
              className="attach"
              disabled={disabled}
              aria-label="Attach an image"
              title="Attach an image (JPEG, PNG or WebP, max 5 MB)"
              onClick={() => fileRef.current?.click()}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
            </button>
          </>
        )}
        <input
          id="command-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          title="Type a command — press Ctrl/Cmd+K or / to focus"
          placeholder={wakeWord?.enabled ? 'Say "Hey Mahakal" or type…' : 'Issue a command…'}
          aria-label="Message"
          enterKeyHint="send"
          autoComplete="off"
          maxLength={2000}
        />
        <button type="submit" className="transmit" disabled={disabled || !text.trim()}>
          Transmit
        </button>
      </form>
    </div>
  )
}
