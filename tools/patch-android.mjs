import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const RECORD_PERMISSION = '<uses-permission android:name="android.permission.RECORD_AUDIO" />'
const MIC_FEATURE = '<uses-feature android:name="android.hardware.microphone" android:required="false" />'

export function patchManifest(xml) {
  let out = xml
  const additions = []
  if (!out.includes('android.permission.RECORD_AUDIO')) {
    additions.push(`    ${RECORD_PERMISSION}`)
  }
  if (!out.includes('android.hardware.microphone')) {
    additions.push(`    ${MIC_FEATURE}`)
  }
  if (!additions.length) return out
  const marker = out.indexOf('<application')
  if (marker === -1) {
    throw new Error('Could not find <application in AndroidManifest.xml')
  }
  return out.slice(0, marker) + additions.join('\n') + '\n\n' + out.slice(marker)
}

export function patchMainActivity(kt) {
  const pkgMatch = kt.match(/^\s*package\s+([A-Za-z0-9_.]+)/m)
  if (!pkgMatch) {
    throw new Error('Could not find package declaration in MainActivity.kt')
  }
  const pkg = pkgMatch[1]
  return `package ${pkg}

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.RECORD_AUDIO), 1001)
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
  writeFileSync(activityPath, patchMainActivity(readFileSync(activityPath, 'utf8')))
  console.log(`patched ${manifestPath} and ${activityPath}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}
