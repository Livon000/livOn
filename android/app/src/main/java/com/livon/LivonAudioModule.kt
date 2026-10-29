package com.livon

import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File

/**
 * Voice notes without a third-party library.
 *
 * [MediaRecorder] writes AAC/MP4 straight into the app cache; [MediaPlayer]
 * streams a note back from either the local file or the Supabase signed URL.
 * Both run on a 100 ms ticker that pumps progress events to JS, which is what
 * the composer's level meter and the bubble's play head animate from.
 *
 * The module deliberately keeps one recorder and one player: a chat only ever
 * records or plays one note at a time, and a second player would fight the
 * first for audio focus.
 */
class LivonAudioModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "LivonAudio"

  // ---------------------------------------------------------------- recording

  private var recorder: MediaRecorder? = null
  private var recordFile: File? = null
  private var recordStartedAt = 0L
  private var recordMaxMs = 0L
  private var recordMaxEmitted = false

  // ----------------------------------------------------------------- playback

  private var player: MediaPlayer? = null
  private var playing = false
  private var preparing = false

  private val handler = Handler(Looper.getMainLooper())

  /** Safety ceiling so a stuck press can never fill the cache. */
  private val hardCeilingMs = 5 * 60 * 1000L

  /**
   * ---------------- recording ----------------
   */

  /**
   * Starts a recording. Resolves once the recorder is live, so the UI only
   * shows the "recording" state when audio is actually being captured.
   */
  @ReactMethod
  fun startRecording(maxDurationMs: Double, promise: Promise) {
    if (recorder != null) {
      promise.reject("E_BUSY", "Already recording")
      return
    }

    val dir = File(reactContext.cacheDir, "voice").apply { mkdirs() }
    val file = File(dir, "rec_${System.currentTimeMillis()}.m4a")

    try {
      recorder = newRecorder().apply {
        setAudioSource(MediaRecorder.AudioSource.MIC)
        setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
        setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
        setAudioSamplingRate(44100)
        setAudioChannels(1)
        setAudioEncodingBitRate(48000)
        setOutputFile(file.absolutePath)
        prepare()
        start()
      }
    } catch (e: Exception) {
      releaseRecorder(deleteFile = true)
      promise.reject("E_RECORD", e.message ?: "Could not start recording", e)
      return
    }

    recordFile = file
    recordStartedAt = SystemClock.elapsedRealtime()
    recordMaxMs = maxDurationMs.toLong()
    recordMaxEmitted = false
    handler.post(recordTicker)
    promise.resolve(true)
  }

  /**
   * Stops the recorder and resolves with the file. A press that was too quick
   * to produce audio still resolves — JS decides whether it is worth sending,
   * which keeps "tap instead of hold" from looking like a crash.
   */
  @ReactMethod
  fun stopRecording(promise: Promise) {
    val file = recordFile
    if (recorder == null || file == null) {
      promise.reject("E_IDLE", "Not recording")
      return
    }

    val durationMs = (SystemClock.elapsedRealtime() - recordStartedAt).toInt()
    val ok = releaseRecorder(deleteFile = false)
    handler.removeCallbacks(recordTicker)

    if (!ok || !file.exists()) {
      promise.reject("E_RECORD", "Recording produced no audio")
      return
    }

    promise.resolve(
        Arguments.createMap().apply {
          putString("path", "file://${file.absolutePath}")
          putInt("durationMs", durationMs)
          putDouble("sizeBytes", file.length().toDouble())
        })
  }

  /** Stops and deletes the take (slide-to-cancel). */
  @ReactMethod
  fun cancelRecording(promise: Promise) {
    handler.removeCallbacks(recordTicker)
    releaseRecorder(deleteFile = true)
    promise.resolve(true)
  }

  /**
   * Deletes a take from the cache. Used for accidental taps that produced a
   * few hundred milliseconds of audio, and for files superseded by a retry.
   */
  @ReactMethod
  fun deleteRecording(path: String, promise: Promise) {
    try {
      val f = File(path.removePrefix("file://"))
      if (f.exists()) f.delete()
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  /**
   * Reads a recorded file as base64. React Native's fetch() cannot read
   * `file://` URIs, and supabase-js needs the bytes in memory to upload, so
   * the file system hop stays native.
   */
  @ReactMethod
  fun readFileBase64(path: String, promise: Promise) {
    try {
      val clean = path.removePrefix("file://")
      val bytes = File(clean).readBytes()
      promise.resolve(android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP))
    } catch (e: Exception) {
      promise.reject("E_READ", e.message ?: "Could not read file", e)
    }
  }

  private fun newRecorder(): MediaRecorder =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) MediaRecorder(reactContext)
      else @Suppress("DEPRECATION") MediaRecorder()

  /**
   * Releases the recorder. Returns false when `stop()` threw, which Android
   * does for takes shorter than a few hundred milliseconds — those files are
   * unplayable and are dropped.
   */
  private fun releaseRecorder(deleteFile: Boolean): Boolean {
    var ok = true
    val file = recordFile
    recorder?.let { r ->
      try {
        r.stop()
      } catch (e: Exception) {
        ok = false
      }
      try {
        r.reset()
      } catch (_: Exception) {}
      try {
        r.release()
      } catch (_: Exception) {}
    }
    recorder = null
    recordFile = null
    if ((deleteFile || !ok) && file != null) file.delete()
    return ok
  }

  private val recordTicker =
      object : Runnable {
        override fun run() {
          val r = recorder ?: return
          val elapsed = SystemClock.elapsedRealtime() - recordStartedAt

          val amplitude =
              try {
                r.maxAmplitude
              } catch (e: Exception) {
                0
              }

          emit(
              "onRecordingProgress",
              Arguments.createMap().apply {
                putInt("durationMs", elapsed.toInt())
                putInt("amplitude", amplitude)
              })

          if (!recordMaxEmitted && recordMaxMs > 0 && elapsed >= recordMaxMs) {
            recordMaxEmitted = true
            emit("onRecordingMax", Arguments.createMap())
          }

          if (elapsed >= hardCeilingMs) {
            releaseRecorder(deleteFile = true)
            handler.removeCallbacks(this)
            emit("onRecordingMax", Arguments.createMap())
            return
          }

          handler.postDelayed(this, 100)
        }
      }

  /**
   * ---------------- playback ----------------
   */

  /**
   * Plays a local `file://` path or an https URL. Resolves as soon as the
   * player is preparing; `onPlaybackStarted` follows with the real duration.
   */
  @ReactMethod
  fun startPlayback(source: String, promise: Promise) {
    stopPlaybackInternal()
    preparing = true

    try {
      player =
          MediaPlayer().apply {
            setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build())
            setOnPreparedListener { mp ->
              preparing = false
              playing = true
              mp.start()
              emit(
                  "onPlaybackStarted",
                  Arguments.createMap().apply { putInt("durationMs", mp.duration) })
              handler.post(playbackTicker)
            }
            setOnCompletionListener {
              playing = false
              handler.removeCallbacks(playbackTicker)
              emit("onPlaybackEnd", Arguments.createMap())
            }
            setOnErrorListener { _, what, extra ->
              playing = false
              preparing = false
              handler.removeCallbacks(playbackTicker)
              emit(
                  "onPlaybackError",
                  Arguments.createMap().apply {
                    putInt("what", what)
                    putInt("extra", extra)
                  })
              true
            }
            setDataSource(source)
            prepareAsync()
          }
    } catch (e: Exception) {
      stopPlaybackInternal()
      promise.reject("E_PLAY", e.message ?: "Could not play audio", e)
      return
    }

    promise.resolve(true)
  }

  @ReactMethod
  fun pausePlayback(promise: Promise) {
    val p = player
    if (p == null || !playing) {
      promise.resolve(false)
      return
    }
    try {
      p.pause()
      playing = false
      handler.removeCallbacks(playbackTicker)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("E_PLAY", e.message ?: "Could not pause", e)
    }
  }

  @ReactMethod
  fun resumePlayback(promise: Promise) {
    val p = player
    if (p == null) {
      promise.resolve(false)
      return
    }
    try {
      p.start()
      playing = true
      handler.post(playbackTicker)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("E_PLAY", e.message ?: "Could not resume", e)
    }
  }

  @ReactMethod
  fun stopPlayback(promise: Promise) {
    stopPlaybackInternal()
    promise.resolve(true)
  }

  private fun stopPlaybackInternal() {
    handler.removeCallbacks(playbackTicker)
    playing = false
    preparing = false
    player?.let { p ->
      try {
        if (p.isPlaying) p.stop()
      } catch (_: Exception) {}
      try {
        p.reset()
      } catch (_: Exception) {}
      try {
        p.release()
      } catch (_: Exception) {}
    }
    player = null
  }

  private val playbackTicker =
      object : Runnable {
        override fun run() {
          val p = player ?: return
          if (!playing) return
          try {
            emit(
                "onPlaybackProgress",
                Arguments.createMap().apply {
                  putInt("positionMs", p.currentPosition)
                  putInt("durationMs", p.duration)
                })
          } catch (_: Exception) {
            return
          }
          handler.postDelayed(this, 100)
        }
      }

  // ------------------------------------------------------------------ events

  private fun emit(event: String, params: Any?) {
    if (!reactContext.hasActiveReactInstance()) return
    reactContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(event, params)
  }

  /**
   * NativeEventEmitter calls these on Android for every subscription; without
   * them React Native throws on the first addListener().
   */
  @ReactMethod fun addListener(eventName: String) {}

  @ReactMethod fun removeListeners(count: Int) {}

  override fun invalidate() {
    handler.removeCallbacks(recordTicker)
    handler.removeCallbacks(playbackTicker)
    releaseRecorder(deleteFile = true)
    stopPlaybackInternal()
    super.invalidate()
  }
}
