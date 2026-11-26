// Второй рубеж: прямой вызов playwright-cli в обход `qa browser`.
// Первый — сам `qa browser` (scripts/browser.mjs): он работает в любом инструменте и без хуков.
// Запуск: guard.mjs claude | cursor. Не понял команду — не пропускает.
import { hostOf, isProd, loadProfiles } from '../scripts/common.mjs'

const tool = process.argv[2] ?? 'claude'
// Любой способ запустить playwright-cli: playwright-cli, npx playwright cli, npx @playwright/cli, …/playwright-cli.js.
const CLI = /playwright(-cli|\s+cli|\/cli)\b/

function deny(why) {
  const text = `alta-qa: ${why}`
  if (tool === 'cursor') console.log(JSON.stringify({ permission: 'deny', user_message: text, agent_message: text }))
  else console.error(text)
  process.exit(2)
}

function allow() {
  if (tool === 'cursor') console.log(JSON.stringify({ permission: 'allow' }))
  process.exit(0)
}

let raw = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) raw += chunk

let cmd
try {
  const p = JSON.parse(raw.replace(/^﻿/, ''))
  cmd = p.tool_input?.command ?? p.command
} catch { /* ниже */ }
if (typeof cmd !== 'string') {
  if (CLI.test(raw)) deny('не удалось разобрать команду браузера, она остановлена.')
  allow()
}
if (!CLI.test(cmd)) allow()

let profiles = []
try { profiles = loadProfiles() } catch { deny('профили проектов не читаются, прямые команды браузера остановлены.') }

for (const part of cmd.split(/&&|\|\||[;\n|]/)) {
  if (!CLI.test(part)) continue
  if (/-s[= ]["']?alta/.test(part) || /PLAYWRIGHT_CLI_SESSION=["']?alta/.test(part)) deny('сессии плагина открываются только через «qa browser <роль> <команда>».')
  for (const m of part.matchAll(/(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}/gi)) {
    const host = hostOf(m[0])
    if (host && isProd(host, profiles)) deny(`${host} — боевой адрес, на нём проверки не запускаются.`)
  }
}
allow()
