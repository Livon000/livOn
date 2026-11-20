package com.livon

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import kotlin.math.PI
import kotlin.math.sin

/**
 * The caller-side ringback tone — the "tuuut … tuuut" a normal phone plays
 * while the other side's phone is ringing.
 *
 * livOn ships no audio dependency and no ringtone asset, so the tone is
 * synthesised here: the classic 440 Hz + 480 Hz dual tone, 1.2 s of ring
 * followed by 2.8 s of silence, written once into a static [AudioTrack] that
 * loops until the call is answered, cancelled or fails.
 *
 * Two pieces of phone etiquette are handled natively because JS cannot see
 * them: the tone stays silent when the device is on silent (a dialer never
 * overrides the ringer), and it holds transient audio focus so music ducks
 * instead of playing underneath, releasing it when the call ends.
 */
object CallRingback {

  private const val SAMPLE_RATE = 8000
  private const val RING_SECONDS = 1.2
  private const val SILENCE_SECONDS = 2.8

  /** Soft enough not to shout, loud enough to read as a phone ringing. */
  private const val VOLUME = 0.6f

  @Volatile private var track: AudioTrack? = null
  private var focusRequest: AudioFocusRequest? = null
  private var audioManager: AudioManager? = null

  /** Losing focus (another call, an alarm) ends our tone politely. */
  private val focusListener =
      AudioManager.OnAudioFocusChangeListener { change ->
        if (change == AudioManager.AUDIOFOCUS_LOSS ||
            change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
          stop()
        }
      }

  @Synchronized
  fun start(context: Context) {
    stop()
    try {
      val manager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
      // A phone on silent wants silence; the ringback must not break that.
      if (manager != null &&
          manager.ringerMode == AudioManager.RINGER_MODE_SILENT) {
        return
      }

      if (manager != null && requestFocus(manager)) {
        audioManager = manager
      }

      val onSamples = (RING_SECONDS * SAMPLE_RATE).toInt()
      val totalSamples = ((RING_SECONDS + SILENCE_SECONDS) * SAMPLE_RATE).toInt()
      val fade = (0.02 * SAMPLE_RATE).toInt().coerceAtLeast(1)
      val pcm = ShortArray(totalSamples)

      for (i in 0 until onSamples) {
        val t = i.toDouble() / SAMPLE_RATE
        val wave = (sin(2 * PI * 440 * t) + sin(2 * PI * 480 * t)) * 0.5
        // Short fades keep the burst from clicking at either edge.
        var envelope = 0.55
        if (i < fade) envelope *= i.toDouble() / fade
        if (i >= onSamples - fade) envelope *= (onSamples - i).toDouble() / fade
        pcm[i] = (wave * envelope * Short.MAX_VALUE).toInt().toShort()
      }

      val player =
          AudioTrack.Builder()
              .setAudioAttributes(
                  AudioAttributes.Builder()
                      .setUsage(AudioAttributes.USAGE_MEDIA)
                      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                      .build())
              .setAudioFormat(
                  AudioFormat.Builder()
                      .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                      .setSampleRate(SAMPLE_RATE)
                      .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                      .build())
              .setBufferSizeInBytes(pcm.size * 2)
              .setTransferMode(AudioTrack.MODE_STATIC)
              .build()

      player.write(pcm, 0, pcm.size)
      player.setLoopPoints(0, pcm.size, -1)
      player.setVolume(VOLUME)
      player.play()
      track = player
    } catch (e: Exception) {
      // A missing tone must never break the call itself.
      stop()
    }
  }

  @Synchronized
  fun stop() {
    val player = track
    track = null
    if (player != null) {
      try {
        player.pause()
        player.flush()
      } catch (e: Exception) {
        // already stopped
      }
      try {
        player.release()
      } catch (e: Exception) {
        // already released
      }
    }

    try {
      val manager = audioManager
      val request = focusRequest
      if (manager != null) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && request != null) {
          manager.abandonAudioFocusRequest(request)
        } else {
          @Suppress("DEPRECATION")
          manager.abandonAudioFocus(focusListener)
        }
      }
    } catch (e: Exception) {
      // best effort
    }
    audioManager = null
    focusRequest = null
  }

  private fun requestFocus(manager: AudioManager): Boolean {
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val request =
            AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build())
                .setOnAudioFocusChangeListener(focusListener)
                .build()
        focusRequest = request
        manager.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
      } else {
        @Suppress("DEPRECATION")
        manager.requestAudioFocus(
            focusListener,
            AudioManager.STREAM_MUSIC,
            AudioManager.AUDIOFOCUS_GAIN_TRANSIENT) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
      }
    } catch (e: Exception) {
      false
    }
  }
}
