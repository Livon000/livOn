package com.livon

import android.content.Intent
import android.os.Bundle
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate
import com.swmansion.rnscreens.fragment.restoration.RNScreensFragmentFactory
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen

class MainActivity : ReactActivity() {

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "livOn"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  override fun onCreate(savedInstanceState: Bundle?) {
    // Launch splash. The system (or the androidx compat back-port below Android
    // 12) draws SplashTheme — the logo on the themed background — and dismisses
    // it automatically as soon as this activity draws its first frame, so the
    // splash never waits on JavaScript and no animation delay is added.
    installSplashScreen()

    // react-native-screens needs its own fragment factory so that the Android
    // system can rebuild the screen stack after the process was killed.
    // Without this, restoring the activity crashes with
    // "Unable to instantiate fragment com.swmansion.rnscreens.ScreenStackFragment".
    supportFragmentManager.fragmentFactory = RNScreensFragmentFactory()

    super.onCreate(savedInstanceState)
    captureLaunchIntent(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    captureLaunchIntent(intent)
  }

  /**
   * Remembers what the app was opened with so JavaScript can act on it once it
   * is ready:
   *  - a `livon://` deep link (Google OAuth callback, chat link)
   *  - a push notification, whose `data` payload names the chat to open
   */
  private fun captureLaunchIntent(intent: Intent?) {
    if (intent == null) return

    if (intent.action == Intent.ACTION_VIEW) {
      val data = intent.data ?: return
      LivonNotifications.pendingDeepLink = data.toString()

      // A chat deep link also names the chat to open, which lets the native
      // fallback recover it even before the JS bridge is up.
      if (data.toString().startsWith("livon://open-chat")) {
        val chatId = data.getQueryParameter("chatId")
        if (!chatId.isNullOrEmpty()) {
          LivonNotifications.pendingChat = chatId to (data.getQueryParameter("peerId") ?: "")
        }
      }
      return
    }

    // FCM puts the notification's `data` payload into the intent extras.
    val chatId = intent.getStringExtra("chatId")
    if (!chatId.isNullOrEmpty()) {
      LivonNotifications.pendingChat = chatId to (intent.getStringExtra("peerId") ?: "")
    }
  }
}
