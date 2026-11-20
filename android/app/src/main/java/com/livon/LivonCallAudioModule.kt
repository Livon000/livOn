package com.livon

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.PowerManager
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * Speaker / earpiece routing for Shadow Calls.
 *
 * WebRTC already switches the platform into MODE_IN_COMMUNICATION, but it does
 * not give JavaScript a way to toggle the speakerphone. The system dialer does
 * this through AudioManager, so we expose the same two calls.
 */
class LivonCallAudioModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = NAME

  private fun audioManager(): AudioManager? =
      reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager

  private var wakeLock: PowerManager.WakeLock? = null
  private var proximityLock: PowerManager.WakeLock? = null
  private var speakerOn = false

  /**
   * A device change (headset unplugged, Bluetooth gone) can silently reset the
   * speakerphone flag, which leaves the call on the wrong route. Re-apply the
   * user's choice whenever the route list changes.
   */
  private val deviceCallback =
      object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
          applySpeaker()
        }

        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
          applySpeaker()
        }
      }

  private fun applySpeaker() {
    try {
      audioManager()?.isSpeakerphoneOn = speakerOn
    } catch (e: Exception) {
      // Routing is best-effort.
    }
  }

  /**
   * Marks a linked call as active: holds the CPU awake and, on the earpiece
   * route, turns the screen off against the cheek like the system dialer.
   *
   * @param active true while a call is linked
   * @param speaker whether the call is on the loudspeaker (proximity off)
   */
  @ReactMethod
  fun setCallActive(active: Boolean, speaker: Boolean, promise: Promise) {
    try {
      speakerOn = speaker
      val power = reactContext.getSystemService(Context.POWER_SERVICE) as? PowerManager

      if (!active) {
        releaseLocks()
        promise.resolve(true)
        return
      }

      if (power != null) {
        if (wakeLock == null) {
          wakeLock =
              power
                  .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "livOn:call")
                  .apply { setReferenceCounted(false) }
        }
        if (!wakeLock!!.isHeld) {
          wakeLock?.acquire(60 * 60 * 1000L)
        }

        // Proximity blanks the screen only on the earpiece route.
        if (speaker) {
          proximityLock?.let { if (it.isHeld) it.release() }
          proximityLock = null
        } else {
          if (proximityLock == null) {
            proximityLock =
                power
                    .newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "livOn:proximity")
                    .apply { setReferenceCounted(false) }
          }
          if (!proximityLock!!.isHeld) {
            proximityLock?.acquire()
          }
        }
      }

      audioManager()?.registerAudioDeviceCallback(deviceCallback, null)
      applySpeaker()
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  private fun releaseLocks() {
    try {
      audioManager()?.unregisterAudioDeviceCallback(deviceCallback)
    } catch (e: Exception) {
      // never registered
    }
    try {
      proximityLock?.let { if (it.isHeld) it.release() }
    } catch (e: Exception) {
      // already released
    }
    proximityLock = null
    try {
      wakeLock?.let { if (it.isHeld) it.release() }
    } catch (e: Exception) {
      // already released
    }
    wakeLock = null
  }

  /** Route call audio to the loudspeaker (true) or the earpiece (false). */
  @ReactMethod
  fun setSpeakerphoneOn(enabled: Boolean, promise: Promise) {
    try {
      val manager = audioManager()
      if (manager == null) {
        promise.resolve(false)
        return
      }
      manager.mode = AudioManager.MODE_IN_COMMUNICATION
      manager.isSpeakerphoneOn = enabled
      speakerOn = enabled
      promise.resolve(true)
    } catch (e: Exception) {
      // Never let audio routing break the call itself.
      promise.resolve(false)
    }
  }

  /** Leave communication mode so notifications / media return to normal. */
  @ReactMethod
  fun reset(promise: Promise) {
    try {
      releaseLocks()
      speakerOn = false
      val manager = audioManager()
      manager?.isSpeakerphoneOn = false
      manager?.mode = AudioManager.MODE_NORMAL
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  companion object {
    const val NAME = "LivonCallAudio"
  }
}
