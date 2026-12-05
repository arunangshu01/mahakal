import { useMemo } from 'react'
import PanelTitle from './PanelTitle'
import './hud.css'

const randomHexLine = () =>
  Array.from({ length: 4 }, () =>
    Math.floor(Math.random() * 0xffff)
      .toString(16)
      .padStart(4, '0'),
  ).join(' ')

function moduleList(providers) {
  const online = (configured) => (providers === null ? 'CHECKING' : configured ? 'ONLINE' : 'OFFLINE')
  return [
    { key: 'BRAIN', name: 'GROQ · GPT-OSS', state: online(providers?.groq) },
    { key: 'BACKUP', name: 'GEMINI', state: online(providers?.gemini) },
    { key: 'EARS', name: 'WHISPER', state: online(providers?.groq || providers?.gemini) },
    { key: 'VOICE', name: 'EDGE TTS', state: 'ONLINE' },
  ]
}

// `spotify`: { configured, connected }, `signedIn`, `onSpotifyConnect`, `onSpotifyDisconnect`.
export default function Modules({ status, providers, spotify, signedIn, onSpotifyConnect, onSpotifyDisconnect }) {
  const hexLines = useMemo(() => Array.from({ length: 30 }, randomHexLine), [])
  const showSpotify = spotify?.configured || spotify?.connected

  return (
    <section className="panel panel-right" aria-label="Modules">
      <PanelTitle>Modules</PanelTitle>
      <ul className="modules">
        {moduleList(providers).map(({ key, name, state }) => (
          <li className="module" key={key}>
            <span className="module-key">{key}</span>
            <span className="module-name">{name}</span>
            <span className={`module-state ${state.toLowerCase()}`}>{state}</span>
          </li>
        ))}
      </ul>

      {showSpotify && (
        <>
          <PanelTitle>Integrations</PanelTitle>
          <ul className="modules">
            <li className="module">
              <span className="module-key">SPOTIFY</span>
              <span className="module-name">{spotify.connected ? 'LINKED' : 'MUSIC LINK'}</span>
              {signedIn ? (
                <button
                  type="button"
                  className="module-action"
                  onClick={spotify.connected ? onSpotifyDisconnect : onSpotifyConnect}
                >
                  {spotify.connected ? 'UNLINK' : 'LINK'}
                </button>
              ) : (
                <span className="module-state offline">SIGN IN</span>
              )}
            </li>
          </ul>
        </>
      )}

      <PanelTitle>Data Stream</PanelTitle>
      <div className={`hexstream ${status !== 'idle' ? 'fast' : ''}`} aria-hidden="true">
        <div>
          {[...hexLines, ...hexLines].map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      </div>

      <PanelTitle>Mantra</PanelTitle>
      <p className="mantra" lang="sa">
        ॐ नमः शिवाय
      </p>
    </section>
  )
}
