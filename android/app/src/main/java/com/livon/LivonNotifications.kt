package com.livon

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build

/**
 * Notification constants shared by the app's native code.
 *
 * The channel is created here (in plain Kotlin, at application start) rather
 * than from JavaScript so that it always exists — even if the JS bridge is
 * unavailable. Android silently drops any notification whose channel is
 * missing, so this must not depend on React Native being ready.
 */
object LivonNotifications {

  /** Channel id referenced by the FCM payload (`android.notification.channelId`). */
  const val CHANNEL_ID = "messages"

  /**
   * Dedicated high-priority channel for incoming call ringers.
   *
   * Deliberately the original id: its sound is the system ringtone and Android
   * freezes a channel's sound once created, so the 1.0.25 synth-ringtone
   * channel (`calls_v2`) cannot be edited back — reverting to this id restores
   * the stock ringer on devices that already have it.
   */
  const val CALL_CHANNEL_ID = "calls"

  /** One notification slot for the current incoming call. */
  const val CALL_NOTIFICATION_ID = 7711

  /** User-visible channel name shown in Android settings. */
  const val CHANNEL_NAME = "LivOn Messages"

  /** NotificationManager.IMPORTANCE_HIGH — shows a heads-up banner like WhatsApp. */
  const val IMPORTANCE_HIGH = 4

  /** Accent colour used to tint the notification (electric cyan). */
  const val COLOR = 0xFF00F3FF.toInt()

  /** Crimson used for the decline affordance in the in-app banner. */
  const val DANGER = 0xFFFF2A55.toInt()

  /** Deep link used when a foreground notification is tapped. */
  const val DEEP_LINK_SCHEME = "livon://open-chat"

  /**
   * Last `livon://` link the app was opened with, set by MainActivity so that
   * JS can pick it up once it is ready.
   */
  @Volatile @JvmStatic var pendingDeepLink: String? = null

  /**
   * Chat a push notification was opened from, as (chatId, peerId).
   *
   * The FCM SDK copies the `data` payload of a notification into the intent it
   * uses to open the app, so the chat can be recovered from the launch intent
   * even when the process was killed and RNFirebase's own notification store
   * has already been cleared.
   */
  @Volatile @JvmStatic var pendingChat: Pair<String, String>? = null

  /** Creates the message channel if the platform supports channels. */
  fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    try {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (manager.getNotificationChannel(CHANNEL_ID) != null) return

      val channel =
          NotificationChannel(CHANNEL_ID, CHANNEL_NAME, IMPORTANCE_HIGH).apply {
            description = "Instant messages with holographic alerts"
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 40, 60, 40)
            enableLights(true)
            lightColor = COLOR
            setShowBadge(true)
            lockscreenVisibility = Notification.VISIBILITY_PRIVATE
          }
      manager.createNotificationChannel(channel)
    } catch (e: Exception) {
      // Notification plumbing must never take the app down.
    }
  }

  /** Creates (once) the loud, full-screen-capable incoming-call channel. */
  fun ensureCallChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    try {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

      // 1.0.25 shipped a custom synth ringtone on `calls_v2`. Channel sounds
      // are immutable, so the ringtone was reverted by going back to the
      // original `calls` channel; drop the leftover so it is not listed in
      // Android settings any more.
      try {
        manager.deleteNotificationChannel("calls_v2")
      } catch (e: Exception) {
        // channel may not exist
      }

      if (manager.getNotificationChannel(CALL_CHANNEL_ID) != null) return

      val sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
      val audio =
          AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
              .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
              .build()
      val channel =
          NotificationChannel(CALL_CHANNEL_ID, "Incoming calls", IMPORTANCE_HIGH).apply {
            description = "Rings for Shadow Calls and Corom calls"
            enableVibration(true)
            // Wait, buzz, pause, buzz, pause — a pulse rather than a flat drone.
            vibrationPattern = longArrayOf(0, 300, 500, 300, 500)
            setSound(sound, audio)
            enableLights(true)
            lightColor = COLOR
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            setBypassDnd(true)
            setShowBadge(true)
          }
      manager.createNotificationChannel(channel)
    } catch (e: Exception) {
      // best effort
    }
  }
}
