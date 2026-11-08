package com.livon

import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import kotlin.concurrent.thread
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Live microphone level metering for Shadow Call.
 *
 * WebRTC does not hand JS a clean mic amplitude, so the call engine runs this
 * alongside the peer connection: a short AudioRecord window is RMS'd every
 * tick and pushed to JS as `onMicLevel { level: 0..1 }`, where it drives the
 * local silhouette's aura and is rebroadcast over the call channel so the
 * other side's shadow can glow with the speaker's voice.
 *
 * One meter at a time, like the recorder: starting twice reuses the loop.
 */
class LivonMicModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "LivonMic"

  @Volatile private var metering = false;

  private val SOURCE = MediaRecorder.AudioSource.VOICE_COMMUNICATION
  private const val RATE = 44100

  /** RMS raised past unity so normal speech reaches the bright tiers. */
  private val GAIN = 6.0

  @SuppressLint("MissingPermission")
  @ReactMethod
  fun startMeter(promise: Promise) {
    if (metering) {
      promise.resolve(true);
      return
    }
    val granted =
        ContextCompat.checkSelfPermission(reactContext, android.Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
    if (!granted) {
      promise.reject("PERMISSION", "RECORD_AUDIO is not granted")
      return
    }

    val window = min(2048, 1024)
    val buf = ShortArray(window)
    val record: AudioRecord
    try {
      val minBuf =
          AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
      record =
          AudioRecord(
              SOURCE,
              RATE,
              AudioFormat.CHANNEL_IN_MONO,
              AudioFormat.ENCODING_PCM_16BIT,
              maxOf(minBuf, buf.size * 4),
          )
    } catch (e: Exception) {
      promise.reject("INIT", e.message ?: "AudioRecord init failed")
      return
    }
    if (record.state != AudioRecord.STATE_INITIALIZED) {
      record.release()
      promise.reject("INIT", "AudioRecord not initialised")
      return
    }

    metering = true
    thread(name = "livon-mic-meter") {
      try {
        record.startRecording()
        while (metering) {
          val n = record.read(buf, 0, buf.size)
          if (n > 0) {
            var sum = 0.0
            var i = 0
            while (i < n) {
              val v = buf[i].toDouble() / 32768.0
              sum += v * v
              i++
            }
            val level = (sqrt(sum / n) * GAIN).coerceIn(0.0, 1.0)
            val params = Arguments.createMap()
            params.putDouble("level", level)
            emit("onMicLevel", params)
          }
          Thread.sleep(90)
        }
      } catch (e: InterruptedException) {
        Thread.currentThread().interrupt()
      } finally {
        try {
          record.stop()
        } catch (ignored: IllegalStateException) {
        }
        record.release()
      }
    }
    promise.resolve(true)
  }

  @ReactMethod
  fun stopMeter(promise: Promise) {
    metering = false
    promise.resolve(true)
  }

  @ReactMethod
  fun isMetering(promise: Promise) {
    promise.resolve(metering)
  }

  private fun emit(event: String, params: Any?) {
    if (!reactContext.hasActiveReactInstance()) return
    reactContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(event, params)
  }

  /** NativeEventEmitter surface, mirroring the other livOn modules. */
  @ReactMethod
  fun addListener(eventName: String) {}

  @ReactMethod
  fun removeListeners(count: Int) {}

  override fun invalidate() {
    metering = false
    super.invalidate()
  }
}
