package com.livon

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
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
      // Keep the incoming-call channel in sync at launch as well: this also
      // removes the retired `calls_v2` synth-ringtone channel so it stops
      // appearing in Android's notification settings.
      LivonNotifications.ensureCallChannel(reactContext)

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
   * Circular initials badge for the caller. This app never stores avatar
   * uploads, so the notification draws the same neon identity the call screen
   * does instead of showing a blank system icon.
   */
  private fun callerBitmap(name: String): Bitmap {
    val size = 192
    val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)

    // Obsidian disc, then the electric-cyan rim.
    paint.color = 0xFF08121E.toInt()
    canvas.drawCircle(size / 2f, size / 2f, size / 2f, paint)
    paint.style = Paint.Style.STROKE
    paint.strokeWidth = 8f
    paint.color = LivonNotifications.COLOR
    canvas.drawCircle(size / 2f, size / 2f, size / 2f - 6f, paint)

    // Initials, optically centred.
    paint.style = Paint.Style.FILL
    paint.color = 0xFFFFFFFF.toInt()
    paint.textAlign = Paint.Align.CENTER
    paint.typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    paint.textSize = size * 0.38f
    val metrics = paint.fontMetrics
    val baseline = size / 2f - (metrics.ascent + metrics.descent) / 2f
    canvas.drawText(initialsOf(name), size / 2f, baseline, paint)
    return bitmap
  }

  private fun initialsOf(name: String): String {
    val parts = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.take(2)
    if (parts.isEmpty()) return "?"
    return parts.joinToString("") { it.first().uppercase() }
  }

  /**
   * Posts (or replaces) the full-screen incoming-call notification.
   *
   * @param sessionId id of the call, used as the notification tag
   * @param title caller / corom name shown on the notification
   * @param body one-line description ("X is calling you")
   * @param openLink deep link opened by tapping the notification body
   * @param answerLink deep link opened by the Answer action (auto-accepts)
   * @param declineLink deep link opened by the Decline action
   */
  @ReactMethod
  fun showCallNotification(
      sessionId: String,
      title: String,
      body: String,
      openLink: String,
      answerLink: String,
      declineLink: String
  ) {
    try {
      // The channel must exist before Android will display anything on it.
      LivonNotifications.ensureCallChannel(reactContext)

      fun linkIntent(link: String): Intent =
          Intent(Intent.ACTION_VIEW, Uri.parse(link)).apply {
            setPackage(reactContext.packageName)
            flags =
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP
          }

      val requestBase = sessionId.hashCode()
      fun activityPending(link: String, request: Int): PendingIntent =
          PendingIntent.getActivity(
              reactContext,
              requestBase + request,
              linkIntent(link),
              PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

      val openPending = activityPending(openLink, 0)
      val answerPending = activityPending(answerLink, 1)
      val declinePending = activityPending(declineLink, 2)

      val builder =
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(reactContext, LivonNotifications.CALL_CHANNEL_ID)
          } else {
            @Suppress("DEPRECATION") Notification.Builder(reactContext)
          }

      val avatar = callerBitmap(title)
      val icon = android.graphics.drawable.Icon.createWithBitmap(avatar)

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        // CallStyle is what makes Android treat this like the system dialer:
        // it rings over the lock screen and shows Answer / Decline inline.
        val person =
            android.app.Person.Builder()
                .setName(title)
                .setImportant(true)
                .setIcon(icon)
                .build()
        builder
            .setStyle(
                Notification.CallStyle.forIncomingCall(person, declinePending, answerPending))
            .setCategory(Notification.CATEGORY_CALL)
            .setContentTitle(title)
            .setContentText(body)
      } else {
        builder
            .setContentTitle(title)
            .setContentText(body)
            .setLargeIcon(avatar)
            .setStyle(Notification.BigTextStyle().bigText(body))
            .setCategory(Notification.CATEGORY_CALL)
            .addAction(
                Notification.Action.Builder(
                        R.drawable.ic_notification, "Decline", declinePending)
                    .build())
            .addAction(
                Notification.Action.Builder(R.drawable.ic_notification, "Answer", answerPending)
                    .build())
      }

      builder
          .setSmallIcon(R.drawable.ic_notification)
          .setLargeIcon(avatar)
          .setColor(LivonNotifications.COLOR)
          .setColorized(true)
          .setPriority(Notification.PRIORITY_MAX)
          .setVisibility(Notification.VISIBILITY_PUBLIC)
          .setOngoing(true)
          .setAutoCancel(false)
          .setOnlyAlertOnce(false)
          .setShowWhen(true)
          .setWhen(System.currentTimeMillis())
          .setContentIntent(openPending)
          .setDeleteIntent(declinePending)
          .setFullScreenIntent(openPending, true)
          // Ringing is abandoned by the JS side; make sure a missed call does
          // not ring forever if the process dies before cancelling it.
          .setTimeoutAfter(60_000L)

      // Loop the synth ringtone for the whole ring window instead of one
      // short beep; the 60 s timeout (or an answer/decline) ends it.
      // Notification.Builder has no addFlags(): the flag is set on the built
      // object instead.
      val notification = builder.build()
      notification.flags = notification.flags or Notification.FLAG_INSISTENT

      val manager =
          reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      manager.notify(LivonNotifications.CALL_NOTIFICATION_ID, notification)
    } catch (e: Exception) {
      // A failed call notification must never break the incoming-call UI.
    }
  }

  /** Removes the incoming-call notification once answered / declined / ended. */
  @ReactMethod
  fun cancelCallNotification() {
    try {
      val manager =
          reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      manager.cancel(LivonNotifications.CALL_NOTIFICATION_ID)
    } catch (e: Exception) {
      // best effort
    }
  }

  /**
   * Starts the caller-side ringback tone while the call rings out.
   *
   * The receiver is rung by the call notification / in-app banner; this is the
   * "tuuut … tuuut" the *caller* hears, the way a normal phone does it.
   */
  @ReactMethod
  fun startRingback() {
    try {
      CallRingback.start(reactContext)
    } catch (e: Exception) {
      // Tone is decorative — never let it break the call.
    }
  }

  /**
   * The device ringer mode as `silent` / `vibrate` / `normal`.
   *
   * The in-app ringer uses it so a phone on silent does not buzz, and so the
   * caller-side tone stays quiet the way a system dialer would.
   */
  @ReactMethod
  fun getRingerMode(promise: Promise) {
    try {
      val manager =
          reactContext.getSystemService(Context.AUDIO_SERVICE) as android.media.AudioManager
      val mode =
          when (manager.ringerMode) {
            android.media.AudioManager.RINGER_MODE_SILENT -> "silent"
            android.media.AudioManager.RINGER_MODE_VIBRATE -> "vibrate"
            else -> "normal"
          }
      promise.resolve(mode)
    } catch (e: Exception) {
      promise.resolve("normal")
    }
  }

  /** Silences the caller-side ringback (answered, cancelled, failed, left). */
  @ReactMethod
  fun stopRingback() {
    try {
      CallRingback.stop()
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
