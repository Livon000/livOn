package com.livon

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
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

  /** User-visible channel name shown in Android settings. */
  const val CHANNEL_NAME = "LivOn Messages"

  /** NotificationManager.IMPORTANCE_HIGH — shows a heads-up banner like WhatsApp. */
  const val IMPORTANCE_HIGH = 4

  /** Accent colour used to tint the notification (neon cyan). */
  const val COLOR = 0xFF00E5FF.toInt()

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
}
