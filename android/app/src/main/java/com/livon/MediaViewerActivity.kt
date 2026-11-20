package com.livon

import android.app.Activity
import android.content.ContentValues
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.media.MediaPlayer
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.MediaController
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import android.widget.VideoView
import java.io.File
import java.io.FileOutputStream

/**
 * Full-screen photo / video viewer.
 *
 * A native screen rather than a React Native view: video playback needs a
 * SurfaceView, and keeping the player, the music track and the backdrop in one
 * Activity means the view counter can be consumed on close without racing a JS
 * unmount.
 */
class MediaViewerActivity : Activity() {

  /** livOn's neon mint, used for the viewer's accent controls. */
  private val ACCENT = Color.parseColor("#00FFA3")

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

    // 3) Close button: a frosted glass disc with a hairline rim.
    val close =
        TextView(this).apply {
          text = "✕"
          setTextColor(Color.WHITE)
          textSize = 17f
          gravity = Gravity.CENTER
          typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
          background = chrome("#94141D2F", "#8C060A12", "#3DFFFFFF", 23)
          elevation = dp(6).toFloat()
          alpha = 0f
          scaleX = 0.9f
          scaleY = 0.9f
        }
    close.setOnClickListener { finish() }
    close
        .animate()
        .alpha(1f)
        .scaleX(1f)
        .scaleY(1f)
        .setDuration(220)
        .start()
    root.addView(
        close,
        FrameLayout.LayoutParams(dp(46), dp(46)).apply {
          gravity = Gravity.TOP or Gravity.START
          leftMargin = dp(16)
          topMargin = dp(40)
        })

    // 3b) Save a copy into the phone's gallery: a glowing mint capsule that
    // fills in solid once the file actually lands in the gallery.
    val save =
        TextView(this).apply {
          text = "SAVE"
          setTextColor(ACCENT)
          textSize = 11.5f
          letterSpacing = 0.16f
          gravity = Gravity.CENTER
          typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
          setPadding(dp(20), 0, dp(20), 0)
          minWidth = dp(92)
          minHeight = dp(42)
          background = chrome("#3800FFA3", "#1F22D3EE", "#9900FFA3", 21)
          elevation = dp(8).toFloat()
          setShadowLayer(12f, 0f, 0f, Color.parseColor("#8000FFA3"))
          visibility = if (intent.getBooleanExtra("allowSave", true)) View.VISIBLE else View.GONE
          alpha = 0f
          scaleX = 0.92f
          scaleY = 0.92f
        }
    save
        .animate()
        .alpha(1f)
        .scaleX(1f)
        .scaleY(1f)
        .setDuration(240)
        .setStartDelay(60)
        .start()
    save.setOnClickListener {
      save.isEnabled = false
      save.text = "SAVING"
      save.setTextColor(Color.parseColor("#99FFF7E6"))
      saveToGallery(mediaUrl, isVideo) { ok ->
        save.isEnabled = true
        if (ok) {
          // Filled state reads as done at a glance, dark text on solid mint.
          save.text = "SAVED ✓"
          save.setTextColor(Color.parseColor("#05070D"))
          save.setShadowLayer(0f, 0f, 0f, Color.TRANSPARENT)
          save.background = chrome("#FF00FFA3", "#FF6FF2C8", "#FF00FFA3", 21)
        } else {
          save.text = "SAVE"
          save.setTextColor(ACCENT)
        }
        Toast.makeText(
                this,
                if (ok) "Saved to your gallery" else "Could not save this file",
                Toast.LENGTH_SHORT)
            .show()
      }
    }
    root.addView(
        save,
        FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            .apply {
              gravity = Gravity.TOP or Gravity.END
              rightMargin = dp(16)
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

  /**
   * Copies the media into the phone's own gallery so it can be used outside
   * livOn. Android 10+ lets MediaStore own the file (no storage permission is
   * needed); older releases write into the public Pictures/Movies folders and
   * let the media scanner index them.
   */
  private fun saveToGallery(url: String, isVideo: Boolean, done: (Boolean) -> Unit) {
    Thread {
          var temp: File? = null
          var saved = false
          try {
            val conn = java.net.URL(url).openConnection() as java.net.HttpURLConnection
            conn.connectTimeout = 15000
            conn.readTimeout = 60000
            conn.instanceFollowRedirects = true
            conn.connect()
            if (conn.responseCode !in 200..299) throw java.io.IOException("http ${conn.responseCode}")

            val file = File.createTempFile("livon-", if (isVideo) ".mp4" else ".jpg", cacheDir)
            temp = file
            conn.inputStream.use { input ->
              FileOutputStream(file).use { output -> input.copyTo(output, 64 * 1024) }
            }

            val mime =
                conn.contentType?.substringBefore(';')?.trim()
                    ?: if (isVideo) "video/mp4" else "image/jpeg"
            val ext =
                when {
                  mime.contains("png") -> "png"
                  mime.contains("webp") -> "webp"
                  mime.contains("webm") -> "webm"
                  mime.contains("quicktime") -> "mov"
                  isVideo -> "mp4"
                  else -> "jpg"
                }
            val name = "livOn-${System.currentTimeMillis()}.$ext"

            saved =
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                  insertWithMediaStore(file, name, mime, isVideo)
                } else {
                  writeLegacy(file, name, mime, isVideo)
                }
          } catch (_: Exception) {
            saved = false
          } finally {
            temp?.delete()
            runOnUiThread { done(saved) }
          }
        }
        .start()
  }

  /** Android 10+: MediaStore writes the file, so no permission is involved. */
  private fun insertWithMediaStore(
      file: File,
      name: String,
      mime: String,
      isVideo: Boolean
  ): Boolean {
    val values =
        ContentValues().apply {
          put(MediaStore.MediaColumns.DISPLAY_NAME, name)
          put(MediaStore.MediaColumns.MIME_TYPE, mime)
          put(
              MediaStore.MediaColumns.RELATIVE_PATH,
              if (isVideo) "${Environment.DIRECTORY_MOVIES}/livOn"
              else "${Environment.DIRECTORY_PICTURES}/livOn")
          put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
    val collection =
        if (isVideo) MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        else MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val resolver = contentResolver
    val uri = resolver.insert(collection, values) ?: return false
    resolver.openOutputStream(uri)?.use { out ->
      file.inputStream().use { input -> input.copyTo(out, 64 * 1024) }
    } ?: return false
    values.clear()
    values.put(MediaStore.MediaColumns.IS_PENDING, 0)
    resolver.update(uri, values, null, null)
    return true
  }

  /** Android 8/9: write to the public folder and let the scanner index it. */
  private fun writeLegacy(
      file: File,
      name: String,
      mime: String,
      isVideo: Boolean
  ): Boolean {
    val root =
        Environment.getExternalStoragePublicDirectory(
            if (isVideo) Environment.DIRECTORY_MOVIES else Environment.DIRECTORY_PICTURES)
    val dir = File(root, "livOn").apply { mkdirs() }
    val target = File(dir, name)
    file.inputStream().use { input ->
      FileOutputStream(target).use { output -> input.copyTo(output, 64 * 1024) }
    }
    MediaScannerConnection.scanFile(this, arrayOf(target.absolutePath), arrayOf(mime), null)
    return true
  }

  /**
   * The viewer's control surface: a rounded gradient capsule with a hairline
   * rim, dimming while pressed and fading out when disabled (saving).
   */
  private fun chrome(top: String, bottom: String, stroke: String, radius: Int): StateListDrawable {
    val shape = {
      GradientDrawable(
              GradientDrawable.Orientation.TL_BR,
              intArrayOf(Color.parseColor(top), Color.parseColor(bottom)))
          .apply {
            cornerRadius = dp(radius).toFloat()
            setStroke(dp(1), Color.parseColor(stroke))
          }
    }
    val pressed = shape().apply { alpha = 165 }
    val disabled = shape().apply { alpha = 110 }
    return StateListDrawable().apply {
      addState(intArrayOf(-android.R.attr.state_enabled), disabled)
      addState(intArrayOf(android.R.attr.state_pressed), pressed)
      addState(intArrayOf(), shape())
    }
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
