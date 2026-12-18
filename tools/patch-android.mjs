import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const MANIFEST_PERMISSIONS = [
  ['android.permission.RECORD_AUDIO', '<uses-permission android:name="android.permission.RECORD_AUDIO" />'],
  ['android.permission.FOREGROUND_SERVICE', '<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />'],
  ['android.permission.FOREGROUND_SERVICE_MICROPHONE', '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_MICROPHONE" />'],
  ['android.permission.POST_NOTIFICATIONS', '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />'],
  ['android.permission.WAKE_LOCK', '<uses-permission android:name="android.permission.WAKE_LOCK" />'],
  ['android.hardware.microphone', '<uses-feature android:name="android.hardware.microphone" android:required="false" />'],
]

const RECORDING_SERVICE_XML = `        <service
            android:name=".RecordingService"
            android:exported="false"
            android:foregroundServiceType="microphone" />`

export function patchManifest(xml) {
  let out = xml
  const additions = []
  for (const [needle, entry] of MANIFEST_PERMISSIONS) {
    if (!out.includes(needle)) {
      additions.push(`    ${entry}`)
    }
  }
  if (additions.length) {
    const marker = out.indexOf('<application')
    if (marker === -1) {
      throw new Error('Could not find <application in AndroidManifest.xml')
    }
    out = out.slice(0, marker) + additions.join('\n') + '\n\n' + out.slice(marker)
  }
  if (!out.includes('android:name=".RecordingService"')) {
    const closeIdx = out.lastIndexOf('</application>')
    if (closeIdx === -1) {
      throw new Error('Could not find </application> in AndroidManifest.xml')
    }
    out = out.slice(0, closeIdx) + RECORDING_SERVICE_XML + '\n    ' + out.slice(closeIdx)
  }
  return out
}

export function generateRecordingService(pkg) {
  return `package ${pkg}

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

class RecordingService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null
  private var subjectName: String = "Lecture"
  private var isRecording: Boolean = true
  private var elapsedBaseMs: Long = 0L
  private var startedAtMs: Long = 0L
  private var detailText: String = ""

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    createChannel()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        releaseWakeLock()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
        return START_NOT_STICKY
      }
      ACTION_MARK -> {
        val kind = intent.getStringExtra(EXTRA_KIND).orEmpty()
        if (kind == "confused" || kind == "exam_hint" || kind == "key_concept") {
          val elapsedSec = currentElapsedMs() / 1000.0
          enqueueMarker(applicationContext, kind, System.currentTimeMillis(), elapsedSec)
          detailText = "Marked \${markerLabel(kind)} at \${formatClock(elapsedSec)}"
          refreshNotification()
          onPendingMarkersChanged?.invoke()
        }
        return START_NOT_STICKY
      }
      else -> {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
          stopSelf()
          return START_NOT_STICKY
        }
        intent?.getStringExtra(EXTRA_SUBJECT)?.takeIf { it.isNotBlank() }?.let { subjectName = it }
        isRecording = intent?.getBooleanExtra(EXTRA_ACTIVE, true) ?: true
        elapsedBaseMs = (intent?.getLongExtra(EXTRA_ELAPSED_MS, 0L) ?: 0L).coerceAtLeast(0L)
        startedAtMs = if (isRecording) System.currentTimeMillis() else 0L
        detailText = intent?.getStringExtra(EXTRA_DETAIL).orEmpty()
        val notification = buildNotification()
        try {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
          } else {
            startForeground(NOTIFICATION_ID, notification)
          }
        } catch (_: SecurityException) {
          releaseWakeLock()
          stopSelf()
          return START_NOT_STICKY
        }
        if (isRecording) acquireWakeLock() else releaseWakeLock()
        return START_NOT_STICKY
      }
    }
  }

  override fun onDestroy() {
    releaseWakeLock()
    super.onDestroy()
  }

  private fun currentElapsedMs(): Long {
    if (!isRecording || startedAtMs <= 0L) return elapsedBaseMs
    return elapsedBaseMs + (System.currentTimeMillis() - startedAtMs).coerceAtLeast(0L)
  }

  private fun acquireWakeLock() {
    if (wakeLock?.isHeld == true) return
    val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
    val lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "\${packageName}:recording")
    lock.setReferenceCounted(false)
    // Bounded 4-hour wake lock for long lectures so battery can never drain indefinitely.
    lock.acquire(4L * 60L * 60L * 1000L)
    wakeLock = lock
  }

  private fun releaseWakeLock() {
    try {
      if (wakeLock?.isHeld == true) wakeLock?.release()
    } catch (_: RuntimeException) {
    } finally {
      wakeLock = null
    }
  }

  private fun createChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    val channel = NotificationChannel(
      CHANNEL_ID,
      "Lecture recording",
      NotificationManager.IMPORTANCE_LOW
    ).apply {
      description = "Keeps microphone recording active while your screen is off"
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      setSound(null, null)
      enableVibration(false)
    }
    manager.createNotificationChannel(channel)
  }

  private fun refreshNotification() {
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    manager.notify(NOTIFICATION_ID, buildNotification())
  }

  private fun buildNotification(): Notification {
    val openIntent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val openPending = PendingIntent.getActivity(
      this,
      101,
      openIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
    val smallIcon = applicationInfo.icon.takeIf { it != 0 } ?: android.R.drawable.ic_btn_speak_now
    val title = if (isRecording) "Recording · \$subjectName" else "Paused · \$subjectName"
    val body = detailText.ifBlank {
      if (isRecording) "Tap below to drop a silent marker" else "Open moose to resume or finish"
    }
    val builder = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(smallIcon)
      .setContentTitle(title)
      .setContentText(body)
      .setContentIntent(openPending)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)

    if (isRecording) {
      builder.setUsesChronometer(true)
      builder.setWhen(System.currentTimeMillis() - currentElapsedMs())
      builder.addAction(0, "? Confused", markerActionIntent("confused", 201))
      builder.addAction(0, "! Exam hint", markerActionIntent("exam_hint", 202))
      builder.addAction(0, "* Key concept", markerActionIntent("key_concept", 203))
    }
    return builder.build()
  }

  private fun markerActionIntent(kind: String, requestCode: Int): PendingIntent {
    val intent = Intent(this, RecordingService::class.java).apply {
      action = ACTION_MARK
      putExtra(EXTRA_KIND, kind)
    }
    return PendingIntent.getService(
      this,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  private fun markerLabel(kind: String): String = when (kind) {
    "confused" -> "Confused"
    "exam_hint" -> "Exam hint"
    "key_concept" -> "Key concept"
    else -> "Marker"
  }

  private fun formatClock(seconds: Double): String {
    val total = seconds.toInt().coerceAtLeast(0)
    val h = total / 3600
    val m = (total / 60) % 60
    val s = total % 60
    return if (h > 0) String.format("%d:%02d:%02d", h, m, s) else String.format("%02d:%02d", m, s)
  }

  companion object {
    const val CHANNEL_ID = "moose_recording"
    const val NOTIFICATION_ID = 4107
    const val PREFS_NAME = "moose_recording_markers"
    const val PREFS_KEY = "pending"
    const val ACTION_UPDATE = "${pkg}.action.RECORDING_UPDATE"
    const val ACTION_STOP = "${pkg}.action.RECORDING_STOP"
    const val ACTION_MARK = "${pkg}.action.RECORDING_MARK"
    const val EXTRA_SUBJECT = "subject"
    const val EXTRA_ACTIVE = "active"
    const val EXTRA_ELAPSED_MS = "elapsed_ms"
    const val EXTRA_DETAIL = "detail"
    const val EXTRA_KIND = "kind"

    private val markerLock = Any()

    @Volatile
    var onPendingMarkersChanged: (() -> Unit)? = null

    fun enqueueMarker(context: Context, kind: String, atMs: Long, elapsedSec: Double) {
      synchronized(markerLock) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(PREFS_KEY, "[]") ?: "[]"
        val arr = try { JSONArray(raw) } catch (_: Exception) { JSONArray() }
        val entry = JSONObject().apply {
          put("kind", kind)
          put("atMs", atMs)
          put("elapsedSec", elapsedSec.coerceAtLeast(0.0))
        }
        arr.put(entry)
        prefs.edit().putString(PREFS_KEY, arr.toString()).apply()
      }
    }

    fun drainPendingMarkers(context: Context): String {
      synchronized(markerLock) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(PREFS_KEY, "[]") ?: "[]"
        if (raw != "[]") {
          prefs.edit().putString(PREFS_KEY, "[]").apply()
        }
        return raw
      }
    }

    fun clearPendingMarkers(context: Context) {
      synchronized(markerLock) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putString(PREFS_KEY, "[]").apply()
      }
    }
  }
}
`
}

export function patchMainActivity(kt) {
  const pkgMatch = kt.match(/^\s*package\s+([A-Za-z0-9_.]+)/m)
  if (!pkgMatch) {
    throw new Error('Could not find package declaration in MainActivity.kt')
  }
  const pkg = pkgMatch[1]
  return `package ${pkg}

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MooseAndroidBridge(private val activity: MainActivity) {
  @JavascriptInterface
  fun startRecordingService(subject: String, active: Boolean, elapsedSec: Double, detail: String) {
    activity.runOnUiThread {
      if (ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
        ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.RECORD_AUDIO), 1001)
        return@runOnUiThread
      }
      val intent = Intent(activity, RecordingService::class.java).apply {
        action = RecordingService.ACTION_UPDATE
        putExtra(RecordingService.EXTRA_SUBJECT, subject)
        putExtra(RecordingService.EXTRA_ACTIVE, active)
        putExtra(RecordingService.EXTRA_ELAPSED_MS, (elapsedSec * 1000.0).toLong().coerceAtLeast(0L))
        putExtra(RecordingService.EXTRA_DETAIL, detail)
      }
      try {
        ContextCompat.startForegroundService(activity, intent)
      } catch (_: RuntimeException) {
      }
    }
  }

  @JavascriptInterface
  fun stopRecordingService() {
    activity.runOnUiThread {
      val intent = Intent(activity, RecordingService::class.java).apply {
        action = RecordingService.ACTION_STOP
      }
      try {
        activity.stopService(intent)
      } catch (_: RuntimeException) {
      }
    }
  }

  @JavascriptInterface
  fun drainPendingMarkers(): String = RecordingService.drainPendingMarkers(activity.applicationContext)

  @JavascriptInterface
  fun clearPendingMarkers() {
    RecordingService.clearPendingMarkers(activity.applicationContext)
  }
}

class MainActivity : TauriActivity() {
  private var activeWebView: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val needed = mutableListOf<String>()
    if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      needed.add(Manifest.permission.RECORD_AUDIO)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
    ) {
      needed.add(Manifest.permission.POST_NOTIFICATIONS)
    }
    if (needed.isNotEmpty()) {
      ActivityCompat.requestPermissions(this, needed.toTypedArray(), 1001)
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    activeWebView = webView
    webView.addJavascriptInterface(MooseAndroidBridge(this), "MooseAndroid")
    RecordingService.onPendingMarkersChanged = {
      dispatchPendingMarkers()
    }
  }

  override fun onResume() {
    super.onResume()
    dispatchPendingMarkers()
  }

  override fun onDestroy() {
    RecordingService.onPendingMarkersChanged = null
    activeWebView = null
    super.onDestroy()
  }

  private fun dispatchPendingMarkers() {
    runOnUiThread {
      activeWebView?.evaluateJavascript(
        "window.dispatchEvent(new CustomEvent('moose:android-markers'));",
        null
      )
    }
  }
}
`
}

function findFile(dir, targetName) {
  if (!existsSync(dir)) return null
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      const found = findFile(full, targetName)
      if (found) return found
    } else if (entry.name === targetName) {
      return full
    }
  }
  return null
}

function main() {
  const androidDir = resolve(process.argv[2] || 'src-tauri/gen/android')
  const manifestPath = join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml')
  if (!existsSync(manifestPath)) {
    throw new Error(`AndroidManifest.xml not found at ${manifestPath}`)
  }
  writeFileSync(manifestPath, patchManifest(readFileSync(manifestPath, 'utf8')))

  const javaDir = join(androidDir, 'app', 'src', 'main', 'java')
  const activityPath = findFile(javaDir, 'MainActivity.kt')
  if (!activityPath) {
    throw new Error(`MainActivity.kt not found under ${javaDir}`)
  }
  const originalKt = readFileSync(activityPath, 'utf8')
  const pkgMatch = originalKt.match(/^\s*package\s+([A-Za-z0-9_.]+)/m)
  if (!pkgMatch) {
    throw new Error('Could not find package declaration in MainActivity.kt')
  }
  const servicePath = join(dirname(activityPath), 'RecordingService.kt')
  writeFileSync(servicePath, generateRecordingService(pkgMatch[1]))
  writeFileSync(activityPath, patchMainActivity(originalKt))
  console.log(`patched ${manifestPath}, ${activityPath}, and ${servicePath}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
