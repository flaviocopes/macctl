#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'),
)
const VERSION = pkg.version

const MANIFEST = {
  name: 'macctl',
  version: VERSION,
  summary:
    'Inspect macOS AppleScript dictionaries (sdef) safely and run AppleScript or JXA with argv forwarding for agents.',
  capabilities: [
    {
      description: 'List installed scriptable Mac apps without launching them',
      command: 'macctl apps --scriptable --json',
    },
    {
      description:
        'Summarize an app scripting dictionary (sdef) into compact text or JSON',
      command: 'macctl sdef Notes --json',
    },
    {
      description:
        'Validate AppleScript or JXA syntax via osacompile without sending Apple Events',
      command: 'macctl check script.applescript --json',
    },
    {
      description:
        'Run an AppleScript or JXA file or snippet with safe argv passing',
      command: 'macctl run script.applescript --json -- "arg 1" "arg 2"',
    },
    {
      description:
        'Run with a hard timeout and actionable error hints (-1743, -1728, -1712)',
      command: 'macctl run script.applescript --timeout 20 --json',
    },
    {
      description: 'Send a native macOS notification safely',
      command: 'macctl notify "Tests passed" --title "Agent"',
    },
  ],
  changelog: [
    {
      version: 'unreleased',
      date: '2026-12-14',
      changes: [
        'sdef summaries now include direct parameters, result types, enumerations, record and value types',
        'run enforces a timeout (default 60s, --timeout <s>) and adds hints for -1743/-1728/-1712/-600/-609',
        'apps hides background-only helpers by default (--all shows them)',
      ],
    },
    {
      version: '0.1.0',
      date: '2026-12-06',
      changes: [
        'Initial release: apps, sdef, check, run, notify, and capabilities commands',
      ],
    },
  ],
}

const APP_DIRS = [
  '/System/Applications',
  '/System/Applications/Utilities',
  '/System/Library/CoreServices',
  '/Applications',
]

function readPlist(plistPath) {
  try {
    const raw = execFileSync(
      'plutil',
      ['-convert', 'json', '-o', '-', plistPath],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    )
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function plistTrue(value) {
  if (value === true || value === 1) return true
  return (
    typeof value === 'string' && ['yes', 'true', '1'].includes(value.toLowerCase())
  )
}

const DEFAULT_TIMEOUT_S = 60
const HINTS = {
  timeout:
    'Timed out: the script is probably blocked by a dialog (TCC prompt or app modal). Grant the permission in the UI, then run it again; do not retry from a headless shell.',
  '-1743':
    'Automation permission denied (-1743). A human must allow this app under System Settings > Privacy & Security > Automation, then rerun. Retrying from this shell only re-queues the blocked request.',
  '-1728':
    'Object or property not found (-1728). Re-read the dictionary with `macctl sdef <App>` and use an existing class or property.',
  '-1712':
    'Apple Event timed out (-1712): the app is busy or showing a modal dialog.',
  '-600': 'Application is not running (-600).',
  '-609': 'Connection is invalid (-609): the app quit while the script ran.',
  '-2700':
    'The app does not understand this command (-2700): it is not in its dictionary.',
  '-2741': 'Compile error (-2741): run `macctl check` first and read its message.',
}

function hintFor(text) {
  if (!text) return null
  for (const code of Object.keys(HINTS)) {
    if (code !== 'timeout' && text.includes(code)) return HINTS[code]
  }
  return null
}

function resolveTimeoutMs(raw) {
  if (raw === undefined) return DEFAULT_TIMEOUT_S * 1000
  const seconds = Number(raw)
  if (!Number.isFinite(seconds) || seconds <= 0) {
    console.error(`Invalid --timeout: ${raw} (expected seconds > 0)`)
    process.exit(1)
  }
  return Math.round(seconds * 1000)
}

function innerTypes(body) {
  if (!body) return null
  const types = []
  const re = /<type\b([^>]*)/g
  let m
  while ((m = re.exec(body))) {
    const t = attr(m[1], 'type')
    if (t) types.push(t)
  }
  return types.length ? types.join('|') : null
}

function resolveSdefFile(appPath, plist) {
  const name = plist?.OSAScriptingDefinition
  if (!name) return null
  const resDir = path.join(appPath, 'Contents', 'Resources')
  for (const candidate of [name, `${name}.sdef`]) {
    const full = path.join(resDir, candidate)
    if (fs.existsSync(full)) return full
  }
  return null
}

function inspectApp(appPath) {
  const plistPath = path.join(appPath, 'Contents', 'Info.plist')
  if (!fs.existsSync(plistPath)) return null
  const plist = readPlist(plistPath)
  if (!plist) return null
  const scriptable = plistTrue(plist.NSAppleScriptEnabled)
  const sdefPath = resolveSdefFile(appPath, plist)
  const sdefBytes = sdefPath ? fs.statSync(sdefPath).size : 0
  return {
    name: path.basename(appPath, '.app'),
    bundleId: plist.CFBundleIdentifier ?? null,
    path: appPath,
    scriptable,
    sdefPath,
    sdefBytes,
    backgroundOnly: plistTrue(plist.LSUIElement) || plistTrue(plist.LSBackgroundOnly),
  }
}

function scanApps() {
  const found = []
  const seen = new Set()
  for (const dir of APP_DIRS) {
    if (!fs.existsSync(dir)) continue
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.endsWith('.app')) continue
      const info = inspectApp(path.join(dir, entry))
      if (!info) continue
      if (info.bundleId && seen.has(info.bundleId)) continue
      if (info.bundleId) seen.add(info.bundleId)
      found.push(info)
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name))
}

function findApp(query) {
  if (query.endsWith('.app') && fs.existsSync(query)) {
    return inspectApp(query)
  }
  const needle = query.toLowerCase().replace(/\.app$/, '')
  for (const dir of APP_DIRS) {
    if (!fs.existsSync(dir)) continue
    for (const entry of fs.readdirSync(dir)) {
      if (!entry.endsWith('.app')) continue
      if (entry.slice(0, -4).toLowerCase() === needle) {
        return inspectApp(path.join(dir, entry))
      }
    }
  }
  return scanApps().find(
    (app) => app.bundleId && app.bundleId.toLowerCase() === needle,
  )
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`))
  return m ? m[1] : null
}

function parseMembers(body) {
  const properties = []
  const propRe = /<property\b([^>]*)/g
  let pr
  while ((pr = propRe.exec(body))) {
    const pName = attr(pr[1], 'name')
    const access = attr(pr[1], 'access') || 'rw'
    if (pName) properties.push(`${pName} (${access})`)
  }
  const elements = []
  const elemRe = /<element\b([^>]*)/g
  let el
  while ((el = elemRe.exec(body))) {
    const eType = attr(el[1], 'type')
    if (eType) elements.push(eType)
  }
  return { elements, properties }
}

function parseSdef(xml, suiteFilter) {
  const suites = []
  const suiteRe = /<suite\b([^>]*)>([\s\S]*?)<\/suite>/g
  let sm
  while ((sm = suiteRe.exec(xml))) {
    const suiteName = attr(sm[1], 'name') || 'Unnamed'
    if (
      suiteFilter &&
      !suiteName.toLowerCase().includes(suiteFilter.toLowerCase())
    ) {
      continue
    }
    const body = sm[2]
    const commands = []
    const cmdRe = /<command\s([^>]*?)(?:\/>|>([\s\S]*?)<\/command>)/g
    let cm
    while ((cm = cmdRe.exec(body))) {
      const cName = attr(cm[1], 'name')
      if (!cName || attr(cm[1], 'hidden') === 'yes') continue
      const cBody = cm[2] || ''
      const params = []
      const paramRe = /<parameter\b([^>]*)/g
      let pm
      while ((pm = paramRe.exec(cBody))) {
        const pName = attr(pm[1], 'name')
        const pType = attr(pm[1], 'type') || 'any'
        const opt = attr(pm[1], 'optional') === 'yes' ? '?' : ''
        if (pName) params.push(`${pName}${opt}: ${pType}`)
      }
      const command = {
        name: cName,
        description: attr(cm[1], 'description') || '',
        params,
      }
      const directParam = cBody.match(
        /<direct-parameter\b([^>]*?)(?:\/>|>([\s\S]*?)<\/direct-parameter>)/,
      )
      if (directParam) {
        command.direct =
          attr(directParam[1], 'type') || innerTypes(directParam[2]) || 'any'
      }
      const resultType = cBody.match(
        /<result\b([^>]*?)(?:\/>|>([\s\S]*?)<\/result>)/,
      )
      if (resultType) {
        command.result =
          attr(resultType[1], 'type') || innerTypes(resultType[2]) || 'any'
      }
      commands.push(command)
    }

    const classes = []
    const extRe =
      /<class-extension\s([^>]*?)(?:\/>|>([\s\S]*?)<\/class-extension>)/g
    let em
    while ((em = extRe.exec(body))) {
      const target = attr(em[1], 'extends')
      if (!target || attr(em[1], 'hidden') === 'yes') continue
      const { elements, properties } = parseMembers(em[2] || '')
      classes.push({ name: `${target} (extension)`, elements, properties })
    }

    const clsRe = /<class\s([^>]*?)(?:\/>|>([\s\S]*?)<\/class>)/g
    let lm
    while ((lm = clsRe.exec(body))) {
      const lName = attr(lm[1], 'name')
      if (!lName || attr(lm[1], 'hidden') === 'yes') continue
      const { elements, properties } = parseMembers(lm[2] || '')
      classes.push({ name: lName, elements, properties })
    }

    const enumerations = []
    const enumRe = /<enumeration\b([^>]*)>([\s\S]*?)<\/enumeration>/g
    let em2
    while ((em2 = enumRe.exec(body))) {
      const eName = attr(em2[1], 'name')
      if (!eName) continue
      const values = []
      const valRe = /<enumerator\b([^>]*)/g
      let vm
      while ((vm = valRe.exec(em2[2]))) {
        const vName = attr(vm[1], 'name')
        if (vName) values.push(vName)
      }
      enumerations.push({ name: eName, values })
    }

    const recordTypes = []
    const recRe = /<record-type\b([^>]*?)(?:\/>|>([\s\S]*?)<\/record-type>)/g
    let rm
    while ((rm = recRe.exec(body))) {
      const rName = attr(rm[1], 'name')
      if (!rName || attr(rm[1], 'hidden') === 'yes') continue
      const { properties } = parseMembers(rm[2] || '')
      recordTypes.push({ name: rName, properties })
    }

    const valueTypes = []
    const valTypeRe = /<value-type\b([^>]*?)(?:\/>|>)/g
    let vt
    while ((vt = valTypeRe.exec(body))) {
      const vName = attr(vt[1], 'name')
      if (vName) valueTypes.push(vName)
    }

    suites.push({
      name: suiteName,
      commands,
      classes,
      enumerations,
      recordTypes,
      valueTypes,
    })
  }
  return suites
}

function compileCheck(code, lang, existingPath = null) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'macctl-check-'))
  const srcFile =
    existingPath ??
    path.join(
      tmpDir,
      lang === 'JavaScript' ? 'check.js' : 'check.applescript',
    )
  const outFile = path.join(tmpDir, 'check.scpt')
  if (!existingPath) fs.writeFileSync(srcFile, code, 'utf8')
  try {
    const args =
      lang === 'JavaScript'
        ? ['-l', 'JavaScript', '-o', outFile, srcFile]
        : ['-o', outFile, srcFile]
    execFileSync('osacompile', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { ok: true, error: null }
  } catch (err) {
    return { ok: false, error: (err.stderr || err.message).trim() }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

function printHelp() {
  console.log(`macctl ${VERSION}
${MANIFEST.summary}

Usage: macctl <command> [options]

Commands:
  apps [--scriptable] [--all] [--json]       List installed Mac apps and sdef status
  sdef <App> [--suite <name>] [--json]       Summarize an app's scripting dictionary
  check <file> [--jxa] [--json]              Validate syntax via osacompile without running
  run <file-or-code> [--jxa] [--dry-run] [--json] [--timeout <s>] [-- <args...>]
                                             Run AppleScript/JXA with safe argv passing
                                             (default timeout 60s; exit 124 on timeout)
  notify <msg> [--title <t>] [--subtitle <s>] [--sound <n>] [--dry-run]
                                             Send a macOS notification safely
  capabilities [--json]                      Show the agent-ready capability manifest
  --version                                  Print version
  --help                                     Show this help`)
}

function cmdCapabilities(asJson) {
  if (asJson) {
    console.log(JSON.stringify(MANIFEST, null, 2))
    return
  }
  console.log(`${MANIFEST.name} ${MANIFEST.version}`)
  console.log(MANIFEST.summary)
  console.log('\nWhat it can do:')
  for (const cap of MANIFEST.capabilities) {
    console.log(`  ${cap.description}`)
    if (cap.command) console.log(`    $ ${cap.command}`)
  }
  console.log('\nChanges:')
  for (const rel of MANIFEST.changelog) {
    console.log(`  ${rel.version} (${rel.date})`)
    for (const c of rel.changes) console.log(`    - ${c}`)
  }
}

function main() {
  const raw = process.argv.slice(2)
  const sepIdx = raw.indexOf('--')
  const ownArgs = sepIdx === -1 ? raw : raw.slice(0, sepIdx)
  const passArgs = sepIdx === -1 ? [] : raw.slice(sepIdx + 1)

  const flags = new Set()
  const kv = {}
  const pos = []
  for (let i = 0; i < ownArgs.length; i++) {
    const a = ownArgs[i]
    if (
      a === '--suite' ||
      a === '--title' ||
      a === '--subtitle' ||
      a === '--sound' ||
      a === '--timeout'
    ) {
      kv[a.slice(2)] = ownArgs[++i]
    } else if (a === '-h') {
      flags.add('help')
    } else if (a === '-v') {
      flags.add('version')
    } else if (a.startsWith('--')) {
      flags.add(a.slice(2))
    } else {
      pos.push(a)
    }
  }

  const cmd = pos[0]
  const asJson = flags.has('json')

  if (flags.has('version') || cmd === 'version') {
    console.log(`macctl ${VERSION}`)
    return
  }

  if (!cmd || cmd === 'help' || flags.has('help')) {
    printHelp()
    return
  }

  if (cmd === 'capabilities') {
    cmdCapabilities(asJson)
    return
  }

  if (cmd === 'apps') {
    let apps = scanApps()
    if (!flags.has('all')) apps = apps.filter((a) => !a.backgroundOnly)
    if (flags.has('scriptable')) {
      apps = apps.filter((a) => a.scriptable && a.sdefPath)
    }
    if (asJson) {
      console.log(JSON.stringify(apps, null, 2))
    } else {
      for (const a of apps) {
        const tag = a.sdefPath
          ? `sdef (${a.sdefBytes} B)`
          : a.scriptable
            ? 'dynamic/aete'
            : 'none'
        console.log(
          `${a.name.padEnd(24)} ${(a.bundleId || '-').padEnd(36)} ${tag}`,
        )
      }
    }
    return
  }

  if (cmd === 'sdef') {
    const target = pos[1]
    if (!target) {
      console.error('Usage: macctl sdef <AppName> [--suite <name>] [--json]')
      process.exit(1)
    }
    const app = findApp(target)
    if (!app) {
      console.error(`App not found: ${target}`)
      process.exit(1)
    }
    if (!app.sdefPath) {
      console.error(
        `${app.name} has no static .sdef file (scriptable=${app.scriptable}). Skipping to avoid launching the app.`,
      )
      process.exit(1)
    }
    const xml = fs.readFileSync(app.sdefPath, 'utf8')
    const suites = parseSdef(xml, kv.suite)
    const result = {
      app: app.name,
      bundleId: app.bundleId,
      rawBytes: xml.length,
      suites,
    }
    if (asJson) {
      console.log(JSON.stringify(result, null, 2))
    } else {
      const lines = [`${app.name} (${app.bundleId}) - raw sdef: ${xml.length} B`]
      for (const s of suites) {
        lines.push(`\n## ${s.name}`)
        if (s.commands.length) {
          lines.push('Commands:')
          for (const c of s.commands) {
            const direct = c.direct ? ` «${c.direct}»` : ''
            const sig = c.params.length ? ` (${c.params.join(', ')})` : ''
            const result = c.result ? ` ⇒ ${c.result}` : ''
            lines.push(`  - ${c.name}${direct}${sig}${result}`)
          }
        }
        if (s.classes.length) {
          lines.push('Classes:')
          for (const cl of s.classes) {
            const elems = cl.elements.length
              ? ` [elements: ${cl.elements.join(', ')}]`
              : ''
            const props = cl.properties.length
              ? ` { ${cl.properties.join(', ')} }`
              : ''
            lines.push(`  - ${cl.name}${elems}${props}`)
          }
        }
        if (s.enumerations.length) {
          lines.push('Enumerations:')
          for (const e of s.enumerations) {
            const shown = e.values.slice(0, 16)
            const more =
              e.values.length > 16 ? `, +${e.values.length - 16} more` : ''
            lines.push(`  - ${e.name}: ${shown.join(', ')}${more}`)
          }
        }
        if (s.recordTypes.length) {
          lines.push('Record types:')
          for (const r of s.recordTypes) {
            const props = r.properties.length
              ? ` { ${r.properties.join(', ')} }`
              : ''
            lines.push(`  - ${r.name}${props}`)
          }
        }
        if (s.valueTypes.length) {
          lines.push(`Value types: ${s.valueTypes.join(', ')}`)
        }
      }
      console.log(lines.join('\n'))
    }
    return
  }

  if (cmd === 'check') {
    const file = pos[1]
    if (!file || !fs.existsSync(file)) {
      console.error('Usage: macctl check <file> [--jxa] [--json]')
      process.exit(1)
    }
    const lang =
      flags.has('jxa') || file.endsWith('.js') ? 'JavaScript' : 'AppleScript'
    const res = compileCheck(null, lang, file)
    if (asJson) {
      console.log(
        JSON.stringify(
          {
            file,
            language: lang,
            ...res,
            hint: res.ok ? null : hintFor(res.error),
          },
          null,
          2,
        ),
      )
    } else {
      console.log(
        res.ok ? `OK (${lang}): ${file}` : `ERROR (${lang}): ${res.error}`,
      )
    }
    process.exit(res.ok ? 0 : 1)
  }

  if (cmd === 'run') {
    const target = pos[1]
    if (!target) {
      console.error(
        'Usage: macctl run <file-or-code> [--jxa] [--dry-run] [--json] [-- <args...>]',
      )
      process.exit(1)
    }
    const isFile = fs.existsSync(target)
    const code = isFile ? fs.readFileSync(target, 'utf8') : target
    const lang =
      flags.has('jxa') || (isFile && target.endsWith('.js'))
        ? 'JavaScript'
        : 'AppleScript'

    if (flags.has('dry-run')) {
      const check = compileCheck(
        isFile ? null : code,
        lang,
        isFile ? target : null,
      )
      const payload = {
        dryRun: true,
        language: lang,
        args: passArgs,
        ...check,
        hint: check.ok ? null : hintFor(check.error),
      }
      console.log(
        asJson
          ? JSON.stringify(payload, null, 2)
          : check.ok
            ? `DRY-RUN OK (${lang})`
            : `DRY-RUN ERROR: ${check.error}`,
      )
      process.exit(check.ok ? 0 : 1)
    }

    const osaArgs = []
    if (lang === 'JavaScript') osaArgs.push('-l', 'JavaScript')
    if (isFile) {
      osaArgs.push(target, ...passArgs)
    } else {
      osaArgs.push('-e', code)
      if (passArgs.length) osaArgs.push('--', ...passArgs)
    }

    const start = performance.now()
    const timeoutMs = resolveTimeoutMs(kv.timeout)
    try {
      const stdout = execFileSync('osascript', osaArgs, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
      }).trimEnd()
      const durationMs = Math.round(performance.now() - start)
      if (asJson) {
        console.log(
          JSON.stringify({ ok: true, exitCode: 0, durationMs, stdout }, null, 2),
        )
      } else if (stdout) {
        console.log(stdout)
      }
    } catch (err) {
      const durationMs = Math.round(performance.now() - start)
      const timedOut = Boolean(err.killed || err.signal)
      const stderr = timedOut
        ? `timed out after ${timeoutMs / 1000}s`
        : (err.stderr || err.message).trim()
      const hint = timedOut ? HINTS.timeout : hintFor(stderr)
      if (asJson) {
        console.log(
          JSON.stringify(
            {
              ok: false,
              exitCode: timedOut ? 124 : (err.status ?? 1),
              durationMs,
              timedOut,
              stderr,
              hint,
            },
            null,
            2,
          ),
        )
      } else {
        console.error(stderr)
        if (hint) console.error(hint)
      }
      process.exit(timedOut ? 124 : (err.status ?? 1))
    }
    return
  }

  if (cmd === 'notify') {
    const message = pos[1]
    if (!message) {
      console.error(
        'Usage: macctl notify "<message>" [--title "<title>"] [--subtitle "<text>"] [--sound "<name>"] [--dry-run]',
      )
      process.exit(1)
    }
    const title = kv.title || 'macctl'
    const subtitle = kv.subtitle || ''
    const sound = kv.sound || ''
    const script = [
      'on run argv',
      '  set msg to item 1 of argv',
      '  set ttl to item 2 of argv',
      '  set sub to item 3 of argv',
      '  set snd to item 4 of argv',
      '  if snd is not "" then',
      '    display notification msg with title ttl subtitle sub sound name snd',
      '  else',
      '    display notification msg with title ttl subtitle sub',
      '  end if',
      'end run',
    ].join('\n')
    if (flags.has('dry-run')) {
      const preview = { dryRun: true, message, title, subtitle, sound }
      console.log(
        asJson
          ? JSON.stringify(preview, null, 2)
          : `Would notify: [${title}] ${message}`,
      )
      return
    }
    execFileSync(
      'osascript',
      ['-e', script, '--', message, title, subtitle, sound],
      { stdio: 'ignore' },
    )
    console.log(
      asJson
        ? JSON.stringify({ ok: true, title, message })
        : `Sent notification: ${title}`,
    )
    return
  }

  console.error(`Unknown command: ${cmd}`)
  process.exit(1)
}

main()
