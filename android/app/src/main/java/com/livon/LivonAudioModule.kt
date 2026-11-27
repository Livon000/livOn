package com.livon

import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.media.audiofx.Visualizer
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
import kotlin.math.sqrt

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

  /**
   * Peak levels sampled on the 100 ms recording tick. They become the note's
   * amplitude envelope, so the bubble can draw the actual shape of the take
   * instead of a generic row of bars.
   */
  private val recordSamples = ArrayList<Int>()

  // ----------------------------------------------------------------- playback

  private var player: MediaPlayer? = null
  private var playing = false
  private var preparing = false

  /** Seek requested before the file finished preparing; applied in onPrepared. */
  private var pendingSeekMs: Int? = null

  /** True between onPrepared and the next stop; MediaPlayer needs it for seek. */
  private var prepared = false

  /**
   * Taps the player's audio session for live output levels. Best-effort: some
   * devices refuse a Visualizer (another effect holds the session, a vendor
   * kernel without the effect), and the bubble still has the stored envelope.
   */
  private var visualizer: Visualizer? = null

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
    recordSamples.clear()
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
    // Build the envelope before the recorder goes away.
    val waveform = buildWaveform()
    recordSamples.clear()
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
          putArray("waveform", waveform)
        })
  }

  /**
   * Peak samples -> 32 normalised bins (0..100).
   *
   * The per-take max is used as the reference so quiet speech still fills the
   * bubble, but it never drops below a noise floor — otherwise a silent room
   * would be stretched into a confident-looking waveform. The square root
   * lifts the quiet half of the take, which is where speech lives.
   *
   * Long takes keep the peak of each bin (averaging would flatten the spikes
   * that make a voice look like a voice); short takes interpolate, because
   * there are fewer samples than bars.
   */
  private fun buildWaveform(bins: Int = 32): com.facebook.react.bridge.WritableArray {
    val out = Arguments.createArray()
    val n = recordSamples.size
    if (n == 0) {
      repeat(bins) { out.pushInt(0) }
      return out
    }

    val peak = (recordSamples.maxOrNull() ?: 0).coerceAtLeast(1500)
    fun level(amp: Float) = sqrt((amp / peak).coerceIn(0f, 1f))

    for (i in 0 until bins) {
      val amp: Float
      if (n >= bins) {
        val perBin = n.toFloat() / bins
        val start = (i * perBin).toInt().coerceAtMost(n - 1)
        val end = (((i + 1) * perBin).toInt()).coerceIn(start + 1, n)
        var hi = 0
        for (j in start until end) hi = maxOf(hi, recordSamples[j])
        amp = hi.toFloat()
      } else {
        val pos = i * (n - 1).toFloat() / (bins - 1)
        val lo = pos.toInt()
        val hiIdx = (lo + 1).coerceAtMost(n - 1)
        val f = pos - lo
        amp = recordSamples[lo] * (1 - f) + recordSamples[hiIdx] * f
      }
      out.pushInt((level(amp) * 100).toInt())
    }
    return out
  }

  /** Stops and deletes the take (slide-to-cancel). */
  @ReactMethod
  fun cancelRecording(promise: Promise) {
    handler.removeCallbacks(recordTicker)
    recordSamples.clear()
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
          recordSamples.add(amplitude)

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
              prepared = true
              pendingSeekMs?.let { target ->
                if (target > 0 && target < mp.duration) mp.seekTo(target)
              }
              pendingSeekMs = null
              mp.start()
              startVisualizer(mp.audioSessionId)
              emit(
                  "onPlaybackStarted",
                  Arguments.createMap().apply { putInt("durationMs", mp.duration) })
              handler.post(playbackTicker)
            }
            setOnCompletionListener {
              playing = false
              handler.removeCallbacks(playbackTicker)
              releaseVisualizer()
              emit("onPlaybackEnd", Arguments.createMap())
            }
            setOnErrorListener { _, what, extra ->
              playing = false
              preparing = false
              handler.removeCallbacks(playbackTicker)
              releaseVisualizer()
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

  /**
   * Moves the play head. Works while playing, while paused, and — queued —
   * while the player is still preparing, so scrubbing into the middle of a
   * fresh note lands on the right frame instead of the first one.
   */
  @ReactMethod
  fun seekTo(positionMs: Double, promise: Promise) {
    val target = positionMs.toInt().coerceAtLeast(0)
    val p = player
    if (p == null) {
      promise.resolve(false)
      return
    }
    if (preparing || !prepared) {
      pendingSeekMs = target
      promise.resolve(true)
      return
    }
    try {
      p.seekTo(target)
      emit(
          "onPlaybackProgress",
          Arguments.createMap().apply {
            putInt("positionMs", target)
            putInt("durationMs", p.duration)
          })
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("E_SEEK", e.message ?: "Could not seek", e)
    }
  }

  @ReactMethod
  fun stopPlayback(promise: Promise) {
    stopPlaybackInternal()
    promise.resolve(true)
  }

  private fun stopPlaybackInternal() {
    handler.removeCallbacks(playbackTicker)
    releaseVisualizer()
    playing = false
    preparing = false
    prepared = false
    pendingSeekMs = null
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

  /**
   * Live output level for the bubble's spectrum.
   *
   * The Visualizer is attached to this player's own session id (session 0, the
   * global mix, is privileged since Android 10). Waveform bytes are unsigned
   * 8-bit centred on 128; the RMS is scaled to 0..1. Any failure leaves
   * `visualizer` null and the bubble falls back to its stored envelope, so a
   * device without the effect still animates.
   */
  private fun startVisualizer(sessionId: Int) {
    releaseVisualizer()
    if (sessionId == 0) return
    val v =
        try {
          Visualizer(sessionId)
        } catch (e: Throwable) {
          return
        }
    try {
      v.captureSize = Visualizer.getCaptureSizeRange()[0]
      v.setDataCaptureListener(
          object : Visualizer.OnDataCaptureListener {
            override fun onWaveFormDataCapture(
                visualizer: Visualizer?,
                waveform: ByteArray?,
                samplingRate: Int
            ) {
              if (waveform == null || waveform.isEmpty()) return
              var sum = 0.0
              for (b in waveform) {
                val s = (b.toInt() and 0xff) - 128
                sum += (s * s).toDouble()
              }
              val rms = sqrt(sum / waveform.size) / 128.0
              emit(
                  "onPlaybackLevel",
                  Arguments.createMap().apply { putDouble("level", rms.coerceIn(0.0, 1.0)) })
            }

            override fun onFftDataCapture(
                visualizer: Visualizer?,
                fft: ByteArray?,
                samplingRate: Int
            ) {}
          },
          // maxCaptureRate is in mHz (~20 fps on most devices), which is enough
          // for the bars to dance without flooding the JS thread.
          Visualizer.getMaxCaptureRate(),
          true,
          false)
      v.enabled = true
      visualizer = v
    } catch (e: Throwable) {
      try {
        v.release()
      } catch (_: Throwable) {}
    }
  }

  private fun releaseVisualizer() {
    visualizer?.let { v ->
      try {
        v.enabled = false
      } catch (_: Throwable) {}
      try {
        v.release()
      } catch (_: Throwable) {}
    }
    visualizer = null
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
