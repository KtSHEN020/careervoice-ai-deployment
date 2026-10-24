import {
  useEffect,
  useRef,
  useState,
} from 'react'

import { ApiError } from '../api/client'
import { createRequestLifecycle } from '../request-lifecycle'
import {
  transcribeVoiceRecording,
} from '../api/profile'
import type { CareerVoiceSession } from '../auth/careervoice-session'
import {
  UI_TEXT,
  type AppLanguage,
} from '../i18n'

interface VoiceRecorderProps {
  session: CareerVoiceSession
  language: AppLanguage
  transcript: string
  disabled: boolean
  onTranscriptChange: (
    transcript: string,
  ) => void
  onUsageChanged: () => void
}

const VOICE_MEDIA_TYPES = [
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/webm;codecs=opus',
  'audio/webm',
]

function preferredVoiceMediaType(): string | null {
  if (
    typeof MediaRecorder === 'undefined'
  ) {
    return null
  }

  return (
    VOICE_MEDIA_TYPES.find(
      (mediaType) =>
        MediaRecorder.isTypeSupported(
          mediaType,
        ),
    )
    ?? null
  )
}

function recordingFilename(
  mediaType: string,
): string {
  const normalizedMediaType =
    mediaType
      .toLowerCase()
      .split(';', 1)[0]

  if (normalizedMediaType === 'audio/mp4') {
    return 'career-voice.mp4'
  }

  if (
    normalizedMediaType
    === 'audio/webm'
  ) {
    return 'career-voice.webm'
  }

  return 'career-voice.audio'
}

function transcriptionErrorMessage(
  error: unknown,
  language: AppLanguage,
): string {
  const errors =
    UI_TEXT[language].profile.voiceErrors

  if (error instanceof ApiError) {
    if (error.status === 401) {
      return errors.expired
    }

    if (error.status === 403) {
      return errors.denied
    }

    if (error.status === 413) {
      return errors.tooLarge
    }

    if (error.status === 422) {
      return errors.invalid
    }

    if (error.status === 429) {
      return errors.quota
    }

    if (error.status === 503) {
      return errors.unavailable
    }
  }

  return errors.generic
}

export function VoiceRecorder(props: VoiceRecorderProps) {
  return <VoiceRecorderSession key={props.session.supabaseSession.user.id} {...props} />
}

function VoiceRecorderSession({
  session,
  language,
  transcript,
  disabled,
  onTranscriptChange,
  onUsageChanged,
}: VoiceRecorderProps) {
  const text =
    UI_TEXT[language].profile

  const mediaRecorderRef =
    useRef<MediaRecorder | null>(null)

  const recordingVersion = useRef(0)
  const startPending = useRef(false)
  const cleanupRecording = useRef<(() => void) | null>(null)
  const [transcriptions] = useState(createRequestLifecycle)
  const [isStarting, setIsStarting] = useState(false)

  const [
    audioBlob,
    setAudioBlob,
  ] = useState<Blob | null>(null)

  const [
    audioUrl,
    setAudioUrl,
  ] = useState('')

  const [
    isRecording,
    setIsRecording,
  ] = useState(false)

  const [
    isTranscribing,
    setIsTranscribing,
  ] = useState(false)

  const [
    errorMessage,
    setErrorMessage,
  ] = useState('')

  useEffect(() => {
    if (!audioUrl) return
    return () => URL.revokeObjectURL(audioUrl)
  }, [audioUrl])

  useEffect(() => () => {
    recordingVersion.current += 1
    startPending.current = false
    transcriptions.invalidate()
    cleanupRecording.current?.()
    cleanupRecording.current = null
    mediaRecorderRef.current = null
  }, [transcriptions])

  async function handleStartRecording() {
    if (startPending.current || mediaRecorderRef.current || transcriptions.isPending()) return

    setErrorMessage('')

    if (
      !navigator.mediaDevices
      || !navigator.mediaDevices.getUserMedia
      || typeof MediaRecorder
        === 'undefined'
    ) {
      setErrorMessage(
        text.voiceErrors.unsupported,
      )

      return
    }

    const mediaType =
      preferredVoiceMediaType()

    if (mediaType === null) {
      setErrorMessage(
        text.voiceErrors.unsupported,
      )

      return
    }

    const version = ++recordingVersion.current
    const isCurrent = () => recordingVersion.current === version
    startPending.current = true
    setIsStarting(true)

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      let released = false
      const releaseStream = () => {
        if (released) return
        released = true
        stream.getTracks().forEach((track) => track.stop())
      }
      if (!isCurrent()) {
        releaseStream()
        return
      }

      // Own the stream before construction/start, which can both throw.
      cleanupRecording.current = releaseStream
      const recorder = new MediaRecorder(stream, { mimeType: mediaType })
      mediaRecorderRef.current = recorder
      cleanupRecording.current = () => {
        try {
          if (recorder.state !== 'inactive') recorder.stop()
        } catch {
          // Cleanup must release the stream even if the recorder cannot stop.
        } finally {
          releaseStream()
        }
      }
      const chunks: Blob[] = []
      recorder.addEventListener('dataavailable', (event) => {
        if (isCurrent() && mediaRecorderRef.current === recorder && event.data.size > 0) {
          chunks.push(event.data)
        }
      })
      recorder.addEventListener('stop', () => {
        releaseStream()
        if (!isCurrent() || mediaRecorderRef.current !== recorder) return
        mediaRecorderRef.current = null
        cleanupRecording.current = null
        const blob = new Blob(chunks, { type: recorder.mimeType || mediaType })
        setAudioBlob(blob)
        setAudioUrl(URL.createObjectURL(blob))
        setIsRecording(false)
      })

      recorder.start()
      setAudioUrl('')
      setAudioBlob(null)
      onTranscriptChange('')
      setIsRecording(true)
    } catch {
      if (isCurrent()) {
        recordingVersion.current += 1
        cleanupRecording.current?.()
        cleanupRecording.current = null
        mediaRecorderRef.current = null
        startPending.current = false
        setIsStarting(false)
        setIsRecording(false)
        setErrorMessage(text.voiceErrors.microphone)
      }
    } finally {
      if (isCurrent()) {
        startPending.current = false
        setIsStarting(false)
      }
    }
  }

  function handleStopRecording() {
    const recorder =
      mediaRecorderRef.current

    if (
      recorder !== null
      && recorder.state !== 'inactive'
    ) {
      try {
        recorder.stop()
      } catch {
        recordingVersion.current += 1
        cleanupRecording.current?.()
        cleanupRecording.current = null
        mediaRecorderRef.current = null
        setIsRecording(false)
        setErrorMessage(text.voiceErrors.microphone)
      }
    }
  }

  async function handleTranscribe() {
    if (audioBlob === null) {
      setErrorMessage(
        text.voiceErrors.noRecording,
      )

      return
    }

    if (startPending.current || mediaRecorderRef.current || transcriptions.isPending()) return

    setErrorMessage('')
    const expectedUserId = session.supabaseSession.user.id

    await transcriptions.run(
      () => transcribeVoiceRecording(
        session.supabaseSession.access_token,
        {
          recording: audioBlob,
          filename: recordingFilename(audioBlob.type),
          output_language: language,
        },
        expectedUserId,
      ),
      {
        onStart: () => setIsTranscribing(true),
        onSuccess: (result) => {
          onTranscriptChange(result.text)
          onUsageChanged()
        },
        onError: (error) => setErrorMessage(transcriptionErrorMessage(error, language)),
        onFinish: () => setIsTranscribing(false),
      },
    )
  }

  return (
    <div className="profile-field">
      <span className="profile-field-label">
        {text.voiceRecording}
      </span>

      <p className="profile-help">
        {text.voiceHelp}
      </p>

      <div className="voice-recording-actions">
        {!isRecording ? (
          <button
            className="secondary-button"
            type="button"
            disabled={
              disabled
              || isStarting
              || isTranscribing
            }
            onClick={() => {
              void handleStartRecording()
            }}
          >
            {text.startRecording}
          </button>
        ) : (
          <button
            className="secondary-button"
            type="button"
            onClick={
              handleStopRecording
            }
          >
            {text.stopRecording}
          </button>
        )}

        {isRecording && (
          <span
            className="voice-recording-status"
            role="status"
          >
            {text.recording}
          </span>
        )}
      </div>

      {audioUrl && (
        <>
          <audio
            className="voice-recording-player"
            controls
            src={audioUrl}
          />

          <button
            className="secondary-button voice-transcribe-button"
            type="button"
            disabled={
              disabled
              || isStarting
              || isRecording
              || isTranscribing
            }
            onClick={() => {
              void handleTranscribe()
            }}
          >
            {isTranscribing
              ? text.transcribingVoice
              : text.transcribeVoice}
          </button>
        </>
      )}

      {errorMessage && (
        <p
          className="profile-message profile-message-error"
          role="alert"
        >
          {errorMessage}
        </p>
      )}

      <label htmlFor="voice-transcript">
        {text.voiceTranscript}
      </label>

      <textarea
        id="voice-transcript"
        name="voice-transcript"
        rows={7}
        value={transcript}
        maxLength={12_000}
        disabled={
          disabled
          || isTranscribing
        }
        placeholder={
          text.voiceTranscriptPlaceholder
        }
        onChange={(event) => {
          onTranscriptChange(
            event.target.value,
          )
        }}
      />

      <div className="profile-character-count">
        {transcript.length.toLocaleString()}
        {' / '}
        {(12_000) .toLocaleString()}
      </div>
    </div>
  )
}