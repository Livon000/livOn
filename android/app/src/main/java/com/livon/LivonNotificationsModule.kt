package com.livon

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.view.HapticFeedbackConstants
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * Bridges the two notification jobs React Native cannot do on its own:
 *
 *  1. Creating the Android notification channel that our FCM payloads reference.
 *     On Android 8+ every notification goes through a channel, and if the
 *     channel named in the payload does not exist the platform drops the
 *     notification silently — no error, no notification. [LivonNotifications]
 *     creates it at startup so that never happens.
 *
 *  2. Posting a notification while the app is in the foreground, which the
 *     FCM SDK deliberately does not do (it hands those to JS instead).
 */
class LivonNotificationsModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = NAME

  /**
   * Creates the notification channel used for chat messages.
   *
   * @param name user-visible channel name
   * @param importance android.app.NotificationManager importance (4 = high, heads-up)
   */
  @ReactMethod
  fun createChannel(name: String, importance: Int) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    try {
      val manager =
          reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (manager.getNotificationChannel(LivonNotifications.CHANNEL_ID) != null) return

      val channel =
          NotificationChannel(LivonNotifications.CHANNEL_ID, name, importance).apply {
            description = "New livOn messages"
            enableVibration(true)
            enableLights(true)
            setShowBadge(true)
          }
      manager.createNotificationChannel(channel)
    } catch (e: Exception) {
      // Notification plumbing must never take the app down.
    }
  }

  /**
   * Posts a notification immediately (used for messages that arrive while the
   * app is open). Tapping it opens [deepLink].
   */
  @ReactMethod
  fun showNotification(id: String, title: String, body: String, deepLink: String) {
    try {
      val intent =
          Intent(Intent.ACTION_VIEW, Uri.parse(deepLink)).apply {
            setPackage(reactContext.packageName)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
          }
      val pendingIntent =
          PendingIntent.getActivity(
              reactContext,
              id.hashCode(),
              intent,
              PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

      val builder =
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(reactContext, LivonNotifications.CHANNEL_ID)
          } else {
            @Suppress("DEPRECATION") Notification.Builder(reactContext)
          }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        val person = android.app.Person.Builder()
            .setName(title)
            .setIcon(android.graphics.drawable.Icon.createWithResource(reactContext, R.drawable.ic_notification_large))
            .build()
        val messagingStyle = Notification.MessagingStyle(person)
            .setConversationTitle("Livon")
            .addMessage(body, System.currentTimeMillis(), person)
        builder
            .setStyle(messagingStyle)
            .setContentTitle(title)
            .setContentText(body)
      } else {
        builder
            .setContentTitle(title)
            .setContentText(body)
            .setLargeIcon(
                android.graphics.BitmapFactory.decodeResource(
                    reactContext.resources, R.drawable.ic_notification_large))
            .setStyle(
                Notification.BigTextStyle()
                    .bigText(body)
            )
      }

      builder
          .setSmallIcon(R.drawable.ic_notification)
          .setColor(LivonNotifications.COLOR)
          .setColorized(true)
          .setCategory(Notification.CATEGORY_MESSAGE)
          .setAutoCancel(true)
          .setContentIntent(pendingIntent)
          .setPriority(Notification.PRIORITY_HIGH)
          .setVibrate(longArrayOf(0, 30, 50, 30, 50))
          .setLights(LivonNotifications.COLOR, 1200, 800)
          .setVisibility(Notification.VISIBILITY_PRIVATE)
          .setDefaults(0)
          .setOnlyAlertOnce(false)

      val manager =
          reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      manager.notify(id.hashCode(), builder.build())
    } catch (e: Exception) {
      // best effort
    }
  }

  /**
   * Fires a short haptic tick.
   *
   * React Native has no haptics API. Rather than pull in another dependency we
   * use the platform's own effect engine: [View.performHapticFeedback] plays a
   * tuned effect (and respects the user's touch-feedback setting). It needs an
   * attached view, so when the activity is gone we fall back to a 12 ms
   * vibration.
   *
   * @param style one of "light", "medium", "heavy", "success", "error"
   */
  @ReactMethod
  fun haptic(style: String) {
    try {
      val effect =
          when (style) {
            "medium" -> HapticFeedbackConstants.CONTEXT_CLICK
            "heavy" -> HapticFeedbackConstants.LONG_PRESS
            "success" ->
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
                    HapticFeedbackConstants.CONFIRM
                else HapticFeedbackConstants.CONTEXT_CLICK
            "error" ->
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
                    HapticFeedbackConstants.REJECT
                else HapticFeedbackConstants.LONG_PRESS
            else -> HapticFeedbackConstants.KEYBOARD_TAP
          }

      val view = reactContext.currentActivity?.window?.decorView
      if (view != null && view.performHapticFeedback(effect)) return

      val vibrator =
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (reactContext.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager)
                .defaultVibrator
          } else {
            @Suppress("DEPRECATION")
            reactContext.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
          }
      if (!vibrator.hasVibrator()) return
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        vibrator.vibrate(VibrationEffect.createOneShot(12, VibrationEffect.DEFAULT_AMPLITUDE))
      } else {
        @Suppress("DEPRECATION") vibrator.vibrate(12)
      }
    } catch (e: Exception) {
      // Haptics are decorative — never let them break a send.
    }
  }

  /** Returns (and clears) the deep link the app was last opened with. */
  @ReactMethod
  fun getPendingDeepLink(promise: Promise) {
    try {
      val link = LivonNotifications.pendingDeepLink
      LivonNotifications.pendingDeepLink = null
      promise.resolve(link)
    } catch (e: Exception) {
      promise.resolve(null)
    }
  }

  /**
   * Returns (and clears) the chat a push notification was opened from, as
   * `{ chatId, peerId }`, or null when the app was not opened from one.
   */
  @ReactMethod
  fun getPendingChat(promise: Promise) {
    try {
      val pending = LivonNotifications.pendingChat
      LivonNotifications.pendingChat = null
      if (pending == null) {
        promise.resolve(null)
        return
      }
      val map = Arguments.createMap()
      map.putString("chatId", pending.first)
      map.putString("peerId", pending.second)
      promise.resolve(map)
    } catch (e: Exception) {
      promise.resolve(null)
    }
  }

  /** Whether the OS currently allows this app to post notifications. */
  @ReactMethod
  fun canPostNotifications(promise: Promise) {
    try {
      val manager =
          reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      promise.resolve(manager.areNotificationsEnabled())
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  companion object {
    const val NAME = "LivonNotifications"
  }
}
