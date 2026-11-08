package com.livon

import android.app.Activity
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.media.MediaPlayer
import android.net.Uri
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.MediaController
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.VideoView

/**
 * Full-screen photo / video viewer.
 *
 * A native screen rather than a React Native view: video playback needs a
 * SurfaceView, and keeping the player, the music track and the backdrop in one
 * Activity means the view counter can be consumed on close without racing a JS
 * unmount.
 */
class MediaViewerActivity : Activity() {

  private var music: MediaPlayer? = null
  private var video: VideoView? = null
  private lateinit var musicPill: TextView

  override fun onCreate(savedInstanceState: Bundle?) {
    setTheme(android.R.style.Theme_Black_NoTitleBar_Fullscreen)
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

    val mediaUrl = intent.getStringExtra("mediaUrl")
    val thumbUrl = intent.getStringExtra("thumbUrl")
    val isVideo = intent.getBooleanExtra("isVideo", false)
    val backdrop = intent.getStringExtra("backdrop")
    val musicUrl = intent.getStringExtra("musicUrl")
    val musicTitle = intent.getStringExtra("musicTitle")
    val caption = intent.getStringExtra("caption")
    if (mediaUrl == null) {
      finish()
      return
    }

    val root = FrameLayout(this)
    root.setBackgroundColor(Color.BLACK)

    // 1) Backdrop: a blurred-looking blown-up copy of the frame, or a gradient.
    if (backdrop != null && backdrop.contains(":")) {
      val parts = backdrop.split(":")
      val drawable =
          GradientDrawable(
              GradientDrawable.Orientation.TL_BR,
              intArrayOf(parseColor(parts.getOrNull(0)), parseColor(parts.getOrNull(1))))
      root.background = drawable
    } else {
      val bg = ImageView(this)
      bg.scaleType = ImageView.ScaleType.CENTER_CROP
      bg.alpha = 0.30f
      val source = if (isVideo) thumbUrl ?: mediaUrl else mediaUrl
      load(bg, source)
      root.addView(
          bg,
          FrameLayout.LayoutParams(
              ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    // Dark scrim so white captions stay readable over bright photos.
    val scrim = View(this)
    scrim.setBackgroundColor(Color.parseColor("#66000000"))
    root.addView(
        scrim,
        FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

    // 2) The media itself.
    val progress = ProgressBar(this).apply { visibility = if (isVideo) View.VISIBLE else View.GONE }
    val contentParams =
        FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            .apply { gravity = Gravity.CENTER }

    if (isVideo) {
      val frame = FrameLayout(this)
      val vv = VideoView(this)
      vv.setMediaController(MediaController(this))
      vv.setOnPreparedListener { mp ->
        progress.visibility = View.GONE
        val vw = mp.videoWidth.toFloat().coerceAtLeast(1f)
        val vh = mp.videoHeight.toFloat().coerceAtLeast(1f)
        val maxW = resources.displayMetrics.widthPixels.toFloat()
        val maxH = resources.displayMetrics.heightPixels * 0.80f
        val scale = minOf(maxW / vw, maxH / vh)
        vv.layoutParams =
            FrameLayout.LayoutParams((vw * scale).toInt(), (vh * scale).toInt()).apply {
              gravity = Gravity.CENTER
            }
        mp.isLooping = false
        vv.start()
      }
      vv.setOnErrorListener { _, _, _ ->
        progress.visibility = View.GONE
        true
      }
      vv.setVideoURI(Uri.parse(mediaUrl))
      frame.addView(
          vv,
          FrameLayout.LayoutParams(
                  ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
              .apply { gravity = Gravity.CENTER })
      frame.addView(
          progress,
          FrameLayout.LayoutParams(dp(44), dp(44)).apply { gravity = Gravity.CENTER })
      video = vv
      root.addView(frame, contentParams)
    } else {
      val image = ImageView(this)
      image.scaleType = ImageView.ScaleType.FIT_CENTER
      load(image, mediaUrl)
      root.addView(image, contentParams)
    }

    // 3) Close button.
    val close =
        TextView(this).apply {
          text = "✕"
          setTextColor(Color.WHITE)
          textSize = 19f
          gravity = Gravity.CENTER
          setBackgroundColor(Color.parseColor("#66070D16"))
        }
    close.setOnClickListener { finish() }
    root.addView(
        close,
        FrameLayout.LayoutParams(dp(44), dp(44)).apply {
          gravity = Gravity.TOP or Gravity.START
          leftMargin = dp(16)
          topMargin = dp(40)
        })

    // 4) Caption + music pill.
    val footer = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        .apply {
          gravity = Gravity.BOTTOM
          leftMargin = dp(20)
          rightMargin = dp(20)
          bottomMargin = dp(34)
        }
    val column = android.widget.LinearLayout(this).apply { orientation = android.widget.LinearLayout.VERTICAL }

    musicPill =
        TextView(this).apply {
          visibility = if (musicUrl == null) View.GONE else View.VISIBLE
          text = "♪  ${musicTitle ?: "Music"}   ·   tap to mute"
          setTextColor(Color.parseColor("#E6F7FF"))
          textSize = 12f
          setBackgroundColor(Color.parseColor("#99101A2C"))
          setPadding(dp(12), dp(7), dp(12), dp(7))
        }
    column.addView(musicPill)

    if (!caption.isNullOrBlank()) {
      val label =
          TextView(this).apply {
            text = caption
            setTextColor(Color.parseColor("#E6F7FF"))
            textSize = 15f
            setPadding(0, dp(12), 0, 0)
            maxLines = 4
          }
      column.addView(label)
    }
    root.addView(column, footer)

    setContentView(root)

    if (musicUrl != null) {
      music =
          MediaPlayer().apply {
            try {
              setDataSource(this@MediaViewerActivity, Uri.parse(musicUrl))
              isLooping = true
              setVolume(0.55f, 0.55f)
              setOnPreparedListener { it.start() }
              prepareAsync()
            } catch (_: Exception) {
              musicPill.visibility = View.GONE
            }
          }
      musicPill.setOnClickListener { toggleMusic() }
    }
  }

  private fun toggleMusic() {
    val player = music ?: return
    try {
      if (player.isPlaying) {
        player.pause()
        musicPill.text = "♪  ${intent.getStringExtra("musicTitle") ?: "Music"}   ·   muted"
      } else {
        player.start()
        musicPill.text = "♪  ${intent.getStringExtra("musicTitle") ?: "Music"}   ·   tap to mute"
      }
    } catch (_: Exception) {}
  }

  private fun load(view: ImageView, url: String?) {
    if (url.isNullOrEmpty()) return
    // Signed URLs are fetched here rather than in the RN image cache, so this
    // has to leave the main thread or Android throws NetworkOnMainThreadException.
    Thread {
          try {
            val conn = java.net.URL(url).openConnection() as java.net.HttpURLConnection
            conn.connectTimeout = 15000
            conn.readTimeout = 30000
            val stream = conn.inputStream
            val bitmap = android.graphics.BitmapFactory.decodeStream(stream)
            stream.close()
            if (bitmap != null) runOnUiThread { view.setImageBitmap(bitmap) }
          } catch (_: Exception) {}
        }
        .start()
  }

  private fun parseColor(value: String?): Int {
    return try {
      Color.parseColor(value ?: "#05070D")
    } catch (_: Exception) {
      Color.parseColor("#05070D")
    }
  }

  private fun dp(value: Int): Int =
      (value * resources.displayMetrics.density).toInt()

  override fun onDestroy() {
    try {
      music?.stop()
    } catch (_: Exception) {}
    try {
      music?.release()
    } catch (_: Exception) {}
    music = null
    try {
      video?.stopPlayback()
    } catch (_: Exception) {}
    video = null
    super.onDestroy()
  }

  override fun finish() {
    setResult(RESULT_OK)
    super.finish()
    overridePendingTransition(0, 0)
  }
}
