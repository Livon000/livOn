package com.livon

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Notification channel + foreground posting live in the app itself.
          add(LivonNotificationsPackage())
          // Voice-note recording and playback (MediaRecorder / MediaPlayer).
          add(LivonAudioPackage())
          // Live mic level metering for Shadow Call's speaking auras.
          add(LivonMicPackage())
          // Photo/video/audio picking, native uploads and the media viewer.
          add(LivonMediaPackage())
          // In-app APK updates (download + system installer).
          add(LivonUpdaterPackage())
          // QR generation and scanning for Corom Chats invites.
          add(LivonQrPackage())
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    // Create the FCM notification channel before React Native starts, so a
    // push that arrives moments after launch is never dropped by Android.
    LivonNotifications.ensureChannel(applicationContext)
    loadReactNative(this)
  }
}
