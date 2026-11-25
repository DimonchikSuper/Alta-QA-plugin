#!/usr/bin/env node
// Ставит и обновляет alta-qa в Claude Code, Cursor и Codex — в тех, что есть на компьютере.
//   node install.mjs [--check] [--only claude,cursor,codex]
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = dirname(fileURLToPath(import.meta.url))
const PLUGIN = join(REPO, 'plugins', 'alta-qa')
const win = process.platform === 'win32'
const args = process.argv.slice(2)
const check = args.includes('--check')
const onlyAt = args.indexOf('--only')
const only = onlyAt >= 0 ? String(args[onlyAt + 1] ?? '').split(',') : null
const unknown = [...args.filter((a, i) => !['--check', '--only'].includes(a) && i !== onlyAt + 1), ...(only ?? []).filter((x) => !['claude', 'cursor', 'codex'].includes(x))]
if (unknown.length) { console.error(`Непонятно: ${unknown.join(' ')}. Формат: node install.mjs [--check] [--only claude,cursor,codex]`); process.exit(1) }

function which(name, extra = []) {
  const exts = win ? ['.exe', '.cmd', '.bat'] : ['']
  for (const d of (process.env.PATH ?? process.env.Path ?? '').split(delimiter).filter(Boolean)) for (const e of exts) if (existsSync(join(d, name + e))) return join(d, name + e)
  return extra.find((p) => existsSync(p)) ?? null
}

function run(bin, a) {
  const shell = win && /\.(cmd|bat)$/i.test(bin)
  const q = (s) => (shell ? `"${s}"` : s)
  const r = spawnSync(q(bin), a.map(q), { encoding: 'utf8', timeout: 180000, shell, windowsHide: true })
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}`.trim() }
}

const version = JSON.parse(readFileSync(join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8')).version
const last = (s) => s.split('\n').filter(Boolean).slice(-2).join(' ')

const tools = {
  claude: {
    name: 'Claude Code',
    find: () => which('claude', [join(homedir(), '.local', 'bin', win ? 'claude.exe' : 'claude')]),
    install(bin) {
      // Повторное подключение той же папки — не ошибка, поэтому решает результат установки.
      const add = run(bin, ['plugin', 'marketplace', 'add', REPO])
      run(bin, ['plugin', 'marketplace', 'update', 'alta'])
      const ins = run(bin, ['plugin', 'install', 'alta-qa@alta'])
      const up = run(bin, ['plugin', 'update', 'alta-qa@alta'])
      if (!ins.ok && !up.ok) throw new Error(last(`${add.out}\n${ins.out}`))
      return 'перезапустите Claude Code'
    },
  },
  cursor: {
    name: 'Cursor',
    find: () => (existsSync(join(homedir(), '.cursor')) || which('cursor') ? join(homedir(), '.cursor', 'plugins', 'local', 'alta-qa') : null),
    install(dir) {
      const mark = join(dir, '.cursor-plugin', 'plugin.json')
      if (existsSync(dir) && (!existsSync(mark) || JSON.parse(readFileSync(mark, 'utf8')).name !== 'alta-qa')) throw new Error(`${dir} занята чем-то другим, не трогаю`)
      mkdirSync(dirname(dir), { recursive: true })
      const tmp = `${dir}.new`
      rmSync(tmp, { recursive: true, force: true })
      cpSync(PLUGIN, tmp, { recursive: true })
      rmSync(dir, { recursive: true, force: true })
      renameSync(tmp, dir)
      return 'перезапустите Cursor'
    },
  },
  codex: {
    name: 'Codex',
    find: () => which('codex', ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', '/Applications/Codex.app/Contents/Resources/codex']),
    install(bin) {
      const add = run(bin, ['plugin', 'marketplace', 'add', REPO])
      const ins = run(bin, ['plugin', 'add', 'alta-qa@alta'])
      if (!ins.ok) throw new Error(last(`${add.out}\n${ins.out}`))
      return 'откройте новый чат Codex'
    },
  },
}

if (+process.versions.node.split('.')[0] < 20) { console.error(`Нужен Node 20 или новее, сейчас ${process.versions.node}`); process.exit(1) }
console.log(`alta-qa ${version}${check ? ', только проверка' : ''}`)
let done = 0
for (const [id, t] of Object.entries(tools)) {
  if (only && !only.includes(id)) continue
  const at = t.find()
  if (!at) { console.log(`— ${t.name}: не найден`); continue }
  if (check) { console.log(`✓ ${t.name}: ${at}`); done++; continue }
  try { console.log(`✅ ${t.name}: установлен, ${t.install(at)}`); done++ } catch (e) { console.log(`❌ ${t.name}: ${e.message}`); process.exitCode = 1 }
}
if (!done) { console.log('Ничего не установлено.'); process.exitCode = 1 } else if (!check) console.log('\nДальше в инструменте: напишите «настрой alta-qa», потом «проверь <КЛЮЧ ЗАДАЧИ>».')
