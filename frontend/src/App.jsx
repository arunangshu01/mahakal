import { useCallback, useEffect, useState } from 'react'
import { API_BASE, disconnectSpotify, getConversation, getSpotifyStatus } from './api'
import AccountDialog from './components/AccountDialog'
import Background from './components/Background'
import BootSequence from './components/BootSequence'
import ChatLog from './components/ChatLog'
import CommandBar from './components/CommandBar'
import CreatorMark from './components/CreatorMark'
import MusicPlayer from './components/MusicPlayer'
import SignInDialog from './components/SignInDialog'
import AccountBadge from './components/hud/AccountBadge'
import Diagnostics from './components/hud/Diagnostics'
import Modules from './components/hud/Modules'
import TopBar from './components/hud/TopBar'
import Reactor from './components/reactor/Reactor'
import { STATUS_TEXT } from './constants'
import { useAssistant } from './hooks/useAssistant'
import { useAuth } from './hooks/useAuth'
import { useHealth } from './hooks/useHealth'
import { useWakeWord } from './hooks/useWakeWord'
import './styles/layout.css'

const WAKE_WORD_KEY = 'mahakal.wakeWord'

// Storage can be unavailable (e.g. Safari private mode); the wake word just won't be remembered.
const loadWakePreference = () => {
  try {
    return window.localStorage.getItem(WAKE_WORD_KEY) === 'on'
  } catch {
    return false
  }
}
const saveWakePreference = (enabled) => {
  try {
    window.localStorage.setItem(WAKE_WORD_KEY, enabled ? 'on' : 'off')
  } catch {
    // Not remembered; fine.
  }
}
const WAKE_WORD_NOTICE =
  'Wake word on. Say "Hey Mahakal" to start talking. Your browser listens through its own speech service while this is on.'

const FX_KEY = 'mahakal.fx'
const loadFxPreference = () => {
  try {
    return window.localStorage.getItem(FX_KEY) !== 'off'
  } catch {
    return true
  }
}

export default function App({ skipBoot = false }) {
  const [booted, setBooted] = useState(skipBoot)
  const [hudOpen, setHudOpen] = useState(false)
  // null (closed) | 'manual' (user clicked Sign in) | 'limit' (guest messages used up)
  const [signInReason, setSignInReason] = useState(null)
  const [accountOpen, setAccountOpen] = useState(false)
  const [wakeEnabled, setWakeEnabled] = useState(loadWakePreference)
  const [fxOn, setFxOn] = useState(loadFxPreference)
  const [spotify, setSpotify] = useState({ configured: false, connected: false })

  const auth = useAuth()
  const providers = useHealth()
  const { messages, status, analyserRef, sendText, toggleListening, showHistory, clearMessages, notify } = useAssistant({
    onGuestRemaining: auth.setGuestRemaining,
    onSignInRequired: useCallback(() => setSignInReason('limit'), []),
  })

  const wake = useWakeWord({
    enabled: wakeEnabled,
    paused: status !== 'idle' || Boolean(signInReason) || accountOpen,
    onWake: toggleListening,
    onBlocked: useCallback(() => {
      setWakeEnabled(false)
      notify('Microphone access was blocked, so the wake word was turned off.')
    }, [notify]),
  })

  const toggleFx = () => {
    const next = !fxOn
    setFxOn(next)
    try {
      window.localStorage.setItem(FX_KEY, next ? 'on' : 'off')
    } catch {
      // Not remembered; fine.
    }
  }

  const toggleWakeWord = () => {
    const next = !wakeEnabled
    setWakeEnabled(next)
    saveWakePreference(next)
    if (next) notify(WAKE_WORD_NOTICE)
  }

  // Ctrl/Cmd+K or "/" focuses the command bar ("/" only when not already typing).
  useEffect(() => {
    const onKey = (e) => {
      const input = document.getElementById('command-input')
      if (!input) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        input.focus()
      } else if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = e.target?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return
        e.preventDefault()
        input.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Show the visitor's recent conversation when they arrive, sign in or sign out.
  const visitor = auth.loading ? null : (auth.user?.id ?? 'guest')
  useEffect(() => {
    if (!visitor) return
    getConversation()
      .then((res) => showHistory(res.messages))
      .catch(() => {})
  }, [visitor, showHistory])

  // The Spotify OAuth callback returns here with ?spotify=connected|error.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const outcome = params.get('spotify')
    if (!outcome) return
    window.history.replaceState({}, '', window.location.pathname)
    notify(
      outcome === 'connected'
        ? 'Spotify connected. You can ask me to play music on it.'
        : 'Spotify connection failed. Try again from the Modules panel.',
    )
    if (outcome === 'connected' && auth.user) {
      getSpotifyStatus().then(setSpotify).catch(() => {})
    }
  }, [notify, auth.user])

  // Refresh the linked state whenever the signed-in user changes. The status
  // endpoint is public; for guests it just reports connected:false.
  useEffect(() => {
    let cancelled = false
    getSpotifyStatus()
      .then(
        (res) =>
          !cancelled &&
          setSpotify({ configured: Boolean(res?.configured), connected: Boolean(res?.connected) }),
      )
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [auth.user])

  const connectSpotify = useCallback(() => window.location.assign(`${API_BASE}/spotify/login`), [])
  const unlinkSpotify = useCallback(async () => {
    try {
      await disconnectSpotify()
      setSpotify((s) => ({ ...s, connected: false }))
      notify('Spotify unlinked.')
    } catch {
      notify('Could not unlink Spotify. Try again.')
    }
  }, [notify])

  const closeSignIn = useCallback(() => setSignInReason(null), [])
  const closeAccount = useCallback(() => setAccountOpen(false), [])
  const handleCredential = useCallback(
    async (credential) => {
      if (await auth.signIn(credential)) setSignInReason(null)
    },
    [auth],
  )

  return (
    <div className="app" data-status={status} data-fx={fxOn ? 'on' : 'off'}>
      <Background />
      <div className="corners" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </div>

      {!booted ? (
        <BootSequence onDone={() => setBooted(true)} />
      ) : (
        <>
          <TopBar status={status} hudOpen={hudOpen} fxOn={fxOn} onToggleFx={toggleFx} onToggleHud={() => setHudOpen((open) => !open)}>
            <AccountBadge
              user={auth.user}
              guest={auth.guest}
              onSignIn={() => setSignInReason('manual')}
              onOpenAccount={() => setAccountOpen(true)}
            />
          </TopBar>

          <div id="hud-panels" className={`hud-panels ${hudOpen ? 'open' : ''}`}>
            <Diagnostics status={status} />
            <Modules
              status={status}
              providers={providers}
              spotify={{ configured: Boolean(providers?.spotify) || spotify.configured, connected: spotify.connected }}
              signedIn={Boolean(auth.user)}
              onSpotifyConnect={connectSpotify}
              onSpotifyDisconnect={unlinkSpotify}
            />
          </div>
          {hudOpen && <div className="hud-backdrop" onClick={() => setHudOpen(false)} aria-hidden="true" />}

          <main className="main">
            <div className="stage">
              <Reactor status={status} analyserRef={analyserRef} onActivate={toggleListening} />
              <p className="status" key={status} role="status">
                <span className="status-bracket">[</span>
                {STATUS_TEXT[status]}
                <span className="status-bracket">]</span>
              </p>
            </div>
            <div className="conversation">
              <ChatLog messages={messages} />
              <CommandBar
                onSend={sendText}
                disabled={status === 'thinking'}
                imageEnabled={providers?.gemini === true}
                wakeWord={
                  wake.supported ? { enabled: wakeEnabled, listening: wake.listening, onToggle: toggleWakeWord } : null
                }
              />
            </div>
          </main>

          <MusicPlayer status={status} notificationId={messages.filter((message) => message.notice).at(-1)?.id} />
          <CreatorMark />

          {signInReason && (
            <SignInDialog
              clientId={auth.googleClientId}
              reason={signInReason}
              guestRemaining={auth.guest?.remaining ?? 0}
              error={auth.error}
              onCredential={handleCredential}
              onClose={closeSignIn}
            />
          )}

          {accountOpen && auth.user && (
            <AccountDialog
              user={auth.user}
              onClose={closeAccount}
              onConversationCleared={clearMessages}
              onSignOut={async () => {
                await auth.signOut()
                setAccountOpen(false)
              }}
              onDeleteAccount={async () => {
                await auth.deleteAccount()
                clearMessages()
                setAccountOpen(false)
                notify('Your account and all of its data have been deleted.')
              }}
            />
          )}
        </>
      )}
    </div>
  )
}
