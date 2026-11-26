#!/usr/bin/env node
// Скрипт плагина alta-qa: спека -> кейсы -> прогон -> отчёт -> черновики Jira.
// Запуск без аргументов печатает список команд.
import { execFileSync } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { PROFILE_TEMPLATE, REPO_PROFILE, SANDBOX, checkProfile, configPath, home, hostOf, isDenied, isProd, loadConfig, lockDir, loadProfiles, mask, profilePath, readJson, write } from './common.mjs'
import { browser, findCli, Refuse, secretPlace } from './browser.mjs'
import { REQUIRED, hash, norm, parseSpec, quotes } from './spec.mjs'
import { renderHtml, renderMd } from './render.mjs'

const HELP = `Команды:
  doctor                                 проверить, что всё готово к работе
  init [--profile файл] [--aispecs путь] [--results путь]
                                         подключить проект
  profile [--project PROJ]               показать профиль проекта
  profile-new <файл>                     заготовка профиля для нового проекта
  stand <имя> <приложение> <адрес> [--project PROJ]   добавить адрес стенда только себе
  browser <роль> <команда> …             браузер на тестовом стенде, боевые адреса закрыты
  find <КЛЮЧ | путь к spec.md> [--ref ветка] [--no-fetch]
                                         найти спеку, подготовить опись требований
  check <КЛЮЧ> --files US1.json[,…]       автору: проверить свои файлы, ничего не записывая
  build <КЛЮЧ>                           проверить весь набор и собрать отчёт
  confirm <КЛЮЧ> <кейс...>               кейс сверен с новой редакцией спеки, менять не нужно
  run <КЛЮЧ> [--stand dev] [--build версия] [--only failed|todo|кейс,кейс]
  set <КЛЮЧ> --from файл.json            записать результаты
  status <КЛЮЧ>                          где остановились
  jira <КЛЮЧ>                            черновики комментария и багов
  jira-done <КЛЮЧ> <дефект|comment> <ключ или ссылка>   отметить, что заведено`

const argv = process.argv.slice(2)
if (argv[0] === 'browser') {
  try { process.exit(browser(argv.slice(1))) } catch (e) { console.error(e instanceof Refuse ? e.message : isDenied(e) ? `${e.message}\n${SANDBOX}` : `Ошибка плагина: ${e.stack}`); process.exit(2) }
}
const opt = {}
const pos = []
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith('--')) { pos.push(argv[i]); continue }
  const name = argv[i].slice(2)
  if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) opt[name] = argv[++i]
  else opt[name] = true
}

class Fail extends Error { constructor(msg, code = 1) { super(msg); this.code = code } }
const say = (...a) => console.log(...a)
const now = () => new Date().toISOString()

function git(dir, args, { timeout = 30000, quiet = false } = {}) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=off', '-C', dir, ...args], {
      encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }).trim()
  } catch (e) {
    if (quiet) return null
    throw new Fail(`git ${args[0]}: ${String(e.stderr || e.message).trim().replace(/\/\/[^@/\s]+@/g, '//')}`)
  }
}

const has = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop()
  } catch { return null }
}

// ---------- проекты ----------

const isAispecs = (d) => existsSync(join(d, '.specify', 'templates', 'spec-template.md'))

function guessAispecs() {
  let d = process.cwd()
  for (let i = 0; i < 6; i++) {
    if (isAispecs(d)) return d
    if (isAispecs(join(d, 'AISpecs'))) return join(d, 'AISpecs')
    if (dirname(d) === d) break
    d = dirname(d)
  }
  return null
}

// Профиль команды лежит в репозитории спек; рабочее дерево не важно, берётся основная ветка сервера.
function repoProfile(aispecs) {
  for (const ref of ['origin/HEAD', 'origin/master', 'origin/main']) {
    const t = git(aispecs, ['show', `${ref}:${REPO_PROFILE}`], { quiet: true })
    if (t === null) continue
    try { return JSON.parse(t) } catch (e) { throw new Fail(`${REPO_PROFILE} в ${ref} — не JSON: ${e.message}`) }
  }
  return null
}

function accept(profile, from) {
  const e = checkProfile(profile)
  if (e.length) throw new Fail(`Профиль ${from} не годится:\n${e.map((x) => `  ${x}`).join('\n')}`)
  return profile
}

const NOT_READY = 'Проект ещё не подключён: выполните скилл qa-setup'

function project(key) {
  const c = loadConfig()
  const ids = Object.keys(c.projects)
  if (!ids.length) throw new Fail(NOT_READY, 2)
  const load = (id) => ({ id, ...c.projects[id], profile: readJson(profilePath(id), null) })
  let p
  if (key) {
    const prefix = key.split('-')[0]
    p = ids.map(load).find((x) => x.profile?.keys.includes(prefix))
    if (!p) throw new Fail(`Проекта с ключом ${prefix} нет. Подключены: ${ids.join(', ')}. Выполните скилл qa-setup`, 2)
  } else {
    if (!opt.project && ids.length > 1) throw new Fail(`Подключено несколько проектов: ${ids.join(', ')}. Добавьте --project`)
    const id = opt.project ?? ids[0]
    if (!c.projects[id]) throw new Fail(`Проекта ${id} нет. Подключены: ${ids.join(', ')}`)
    p = load(id)
  }
  if (!p.profile) throw new Fail(`Профиль проекта ${p.id} не найден: выполните скилл qa-setup`, 2)
  if (!isAispecs(p.aispecs)) throw new Fail(`Папка AISpecs не найдена: ${p.aispecs}. Выполните скилл qa-setup`, 2)
  const stands = {}
  for (const src of [p.profile.stands ?? {}, p.stands ?? {}]) for (const [s, list] of Object.entries(src)) stands[s] = { ...(stands[s] ?? {}), ...list }
  return { ...p, stands, stand: p.stand ?? p.profile.stand ?? Object.keys(stands)[0] }
}

const appNames = (profile) => ({ ...Object.fromEntries(Object.entries(profile.apps).map(([id, a]) => [id, a.name])), other: 'Без интерфейса' })
const isBrowser = (profile, app) => profile.apps[app]?.browser === true

function init() {
  const c = loadConfig()
  const aispecs = opt.aispecs ? resolve(opt.aispecs) : guessAispecs()
  if (!aispecs || !isAispecs(aispecs)) throw new Fail('Не нашёл репозиторий AISpecs. Укажите: init --aispecs <путь>', 2)
  const own = repoProfile(aispecs)
  const file = opt.profile ? resolve(opt.profile) : null
  if (file && !existsSync(file)) throw new Fail(`Нет файла ${file}`)
  // Уже подключённый проект с той же папкой AISpecs можно обновить без указания профиля.
  const known = Object.keys(c.projects).find((id) => c.projects[id].aispecs === aispecs)
  const profile = own ? accept(own, `${REPO_PROFILE} из репозитория`) : file ? accept(readJson(file), file) : known ? readJson(profilePath(known), null) : null
  if (!profile) throw new Fail(`В репозитории спек нет ${REPO_PROFILE}. Укажите файл профиля: init --profile <файл>, заготовка: profile-new <файл>`, 2)
  const id = profile.keys[0]
  const old = c.projects[id] ?? {}
  const results = opt.results ? resolve(opt.results) : old.results ?? join(dirname(aispecs), 'AltaQA')
  const real = (p) => (existsSync(p) ? realpathSync.native(p) : join(real(dirname(p)), basename(p)))
  const rel = relative(real(aispecs), real(results))
  if (!rel.startsWith('..') && !isAbsolute(rel)) throw new Fail('Результаты внутри AISpecs не кладём: они загрязнят рабочее дерево. Выберите другую папку.')
  const clash = loadProfiles().find((p) => p.keys[0] !== id && p.keys.some((k) => profile.keys.includes(k)))
  if (clash) throw new Fail(`Ключ ${clash.keys.filter((k) => profile.keys.includes(k)).join(', ')} уже занят проектом «${clash.name}»`)
  mkdirSync(join(home(), 'auth'), { recursive: true, mode: 0o700 })
  mkdirSync(results, { recursive: true })
  write(profilePath(id), profile)
  c.projects[id] = { ...old, aispecs, results }
  write(configPath(), c)
  const p = project(`${id}-1`)
  say(`Проект «${profile.name}» (${profile.keys.join(', ')}) подключён${own ? ', профиль из репозитория спек' : file ? `, профиль из ${file}` : ''}`)
  if (own && file) say(`⚠️ Указанный файл не использован: у репозитория спек есть свой ${REPO_PROFILE}`)
  say(`AISpecs: ${aispecs}\nРезультаты: ${results}\nСтенд по умолчанию: ${p.stand ?? 'нет'}`)
}

function profileShow() {
  const p = project(pos[1] && keyOk(pos[1]) ? pos[1] : null)
  say(JSON.stringify({ ...p.profile, stands: p.stands, stand: p.stand, paths: { aispecs: p.aispecs, results: p.results, knowledgeBase: kbDir(p), auth: join(home(), 'auth') } }, null, 2))
}

function profileNew() {
  if (!pos[1]) throw new Fail('Формат: profile-new <файл>')
  const f = resolve(pos[1])
  if (existsSync(f)) throw new Fail(`Файл уже есть: ${f}`)
  write(f, PROFILE_TEMPLATE)
  say(`Заготовка профиля: ${f}`)
}

function stand() {
  const [, name, app, url] = pos
  const p = project()
  const apps = Object.keys(p.profile.apps).filter((a) => isBrowser(p.profile, a))
  if (!name || !apps.includes(app) || !hostOf(url ?? '')) throw new Fail(`Формат: stand <имя> <${apps.join('|')}> <адрес>`)
  if (isProd(hostOf(url), loadProfiles())) throw new Fail(`${hostOf(url)} — боевой адрес. Плагин работает только на тестовых стендах.`)
  const c = loadConfig()
  const own = (c.projects[p.id].stands ??= {})
  own[name] = { ...(own[name] ?? {}), [app]: new URL(/^https?:/.test(url) ? url : `https://${url}`).origin }
  write(configPath(), c)
  say(`Стенд «${name}»: ${p.profile.apps[app].name} — ${own[name][app]}`)
}

const kbDir = (p) => (p.profile.knowledgeBase?.dir ? join(dirname(p.aispecs), p.profile.knowledgeBase.dir) : null)

async function doctor() {
  const rows = []
  const row = (ok, name, text, must = true) => rows.push({ ok, name, text, must })
  row(+process.versions.node.split('.')[0] >= 20, 'Node', `${process.versions.node}, нужен 20 или новее`)
  row(!!has('git', ['--version']), 'git', has('git', ['--version']) ?? 'не найден')
  const cli = findCli()
  row(!!cli, 'playwright-cli', cli ? has(process.execPath, [cli, '--version']) ?? cli : 'не установлен: npm install -g @playwright/cli@latest')
  const writable = (d) => { try { const f = join(d, '.alta-qa-check'); write(f, ''); rmSync(f); return true } catch { return false } }
  let closed = !writable(home())
  row(!closed, 'Папка настроек', closed ? `${home()} закрыта для записи` : home())
  let missed = 0
  const ids = Object.keys(loadConfig().projects)
  row(ids.length > 0, 'Проекты', ids.join(', ') || 'нет: выполните init')
  for (const id of ids) {
    let p
    try { p = project(`${readJson(profilePath(id), { keys: [id] }).keys[0]}-1`) } catch (e) { row(false, id, e.message); continue }
    row(true, `${id} · AISpecs`, p.aispecs)
    const reach = git(p.aispecs, ['ls-remote', 'origin', 'HEAD'], { timeout: 20000, quiet: true })
    row(reach !== null, `${id} · сервер спек`, reach !== null ? 'доступен' : 'недоступен: проверьте VPN и вход; пока можно работать по последней загруженной копии', false)
    const can = writable(p.results)
    closed ||= !can
    row(can, `${id} · результаты`, can ? p.results : `${p.results} закрыта для записи`)
    const kb = kbDir(p)
    if (kb) row(existsSync(kb), `${id} · база знаний`, existsSync(kb) ? kb : `нет рядом с AISpecs${p.profile.knowledgeBase.prepare ? `: выполните ${p.profile.knowledgeBase.prepare}` : ''}`, false)
    const s = p.stands[p.stand] ?? {}
    row(Object.keys(s).length > 0, `${id} · стенд ${p.stand ?? ''}`, Object.entries(s).map(([a, u]) => `${a}: ${u}`).join(', ') || 'адресов нет')
    for (const [app, url] of Object.entries(s)) {
      const found = await lookup(hostOf(url)).then(() => true, () => false)
      if (!found) missed++
      if (!found) row(false, `${id} · адрес ${app}`, `${hostOf(url)} не найден: нет VPN или адрес устарел`, false)
    }
    const auth = join(home(), 'auth')
    const roles = existsSync(auth) ? readdirSync(auth).filter((f) => f.startsWith(`${id}-`) && f.endsWith('.json')) : []
    row(roles.length > 0, `${id} · сохранённые входы`, roles.length ? roles.map((f) => `${f.slice(id.length + 1, -5)} (${Math.round((Date.now() - statSync(join(auth, f)).mtimeMs) / 864e5)} дн.)`).join(', ') : 'нет: вход попросят при первом прогоне', false)
  }
  if (closed || (missed > 1 && rows.some((r) => /сервер спек/.test(r.name) && !r.ok))) row(false, 'Песочница', SANDBOX, closed)
  for (const r of rows) say(`${r.ok ? '✅' : r.must ? '❌' : '⚠️'} ${r.name}: ${r.text}`)
  if (rows.some((r) => !r.ok && r.must)) process.exitCode = 1
}

// ---------- спека ----------

const keyOk = (k) => /^[A-Z][A-Z0-9]+-\d+$/.test(k ?? '')

function isPicture(p) {
  const b = Buffer.alloc(12)
  let n = 0
  try { const fd = openSync(p, 'r'); n = readSync(fd, b, 0, 12, 0); closeSync(fd) } catch { return false }
  if (n < 12) return false
  const png = b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG'
  const jpg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
  const webp = b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'
  return /\.(png|jpe?g|webp)$/i.test(p) && (png || jpg || webp)
}

function take(dir) {
  try { lockDir(dir) } catch (e) { if (e.busy) throw new Fail(e.message, 6); throw e }
}

function taskDir(key) {
  if (!keyOk(key)) throw new Fail(`«${key ?? ''}» не похоже на ключ задачи вида PROJ-123`)
  return join(project(key).results, key)
}

function need(key, { lock = true } = {}) {
  const dir = taskDir(key)
  if (lock) take(dir)
  const spec = readJson(join(dir, 'spec.json'), null)
  if (!spec || !existsSync(join(dir, 'spec.md'))) throw new Fail(`Спека ${key} ещё не подготовлена: выполните find ${key}`, 2)
  return { dir, spec }
}

function locate(c, key) {
  const repo = c.aispecs
  let stale = ''
  if (!opt['no-fetch'] && git(repo, ['fetch', '--prune', '--quiet', 'origin'], { timeout: 90000, quiet: true }) === null) {
    const fh = join(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'FETCH_HEAD')
    stale = `сервер спек недоступен, взята копия от ${existsSync(fh) ? statSync(fh).mtime.toISOString().slice(0, 16).replace('T', ' ') : 'неизвестной даты'}`
  }
  const all = git(repo, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin']).split('\n').filter((r) => r && !r.endsWith('/HEAD'))
  const named = all.filter((r) => new RegExp(`${key}(?!\\d)`).test(r) || /\/(master|main)$/.test(r))
  const scan = (refs) => {
    const out = []
    for (const ref of refs) {
      const ls = git(repo, ['ls-tree', '-r', ref, '--', 'specs'], { quiet: true }) ?? ''
      for (const line of ls.split('\n')) {
        const m = /^\S+ blob (\S+)\t(specs\/[^/]+\/spec\.md)$/.exec(line)
        if (!m) continue
        const head = git(repo, ['cat-file', 'blob', m[1]]).split(/^## /m)[0]
        if (head.match(/\*\*Jira\*\*:[^·\n]*?\b([A-Z][A-Z0-9]+-\d+)\b/)?.[1] !== key) continue
        out.push({ ref, path: m[2], blob: m[1], commit: git(repo, ['log', '-1', '--format=%H', ref, '--', m[2]]), date: git(repo, ['log', '-1', '--format=%cI', ref, '--', m[2]]) })
      }
    }
    return out
  }
  const short = (r) => r.replace('refs/remotes/origin/', '')
  let found = scan(opt.ref ? all.filter((r) => short(r) === String(opt.ref).replace(/^origin\//, '')) : named)
  if (!found.length && !opt.ref) found = scan(all.filter((r) => !named.includes(r)))
  if (!found.length) throw new Fail(`Спека ${key} не найдена ни в одной ветке AISpecs${stale ? ` (${stale})` : ''}. Проверьте ключ или укажите путь к spec.md.`, 3)
  // Из нескольких редакций берём ту, в историю которой вошли остальные.
  const uniq = found.filter((f, i) => found.findIndex((g) => g.blob === f.blob) === i)
  const top = uniq.filter((f) => !uniq.some((g) => g !== f && git(repo, ['merge-base', '--is-ancestor', f.commit, g.commit], { quiet: true }) !== null && f.commit !== g.commit))
  if (top.length > 1) throw new Fail(`Нашёл несколько разных редакций спеки ${key}:\n${top.map((f) => `  ${short(f.ref)} · ${f.date.slice(0, 10)} · ${f.commit.slice(0, 7)}`).join('\n')}\nВыберите ветку: find ${key} --ref <ветка>`, 4)
  const f = top[0]
  return { md: git(repo, ['cat-file', 'blob', f.blob]), source: { kind: 'git', ref: short(f.ref), path: f.path, commit: f.commit, date: f.date, blob: f.blob, stale } }
}

const POSITIONAL = (i) => i.kind === 'screen' || i.kind === 'edge' || i.id.includes('#')

function diffSpecs(old, cur) {
  const map = {}
  const usedNew = new Set()
  for (const o of old.items.filter(POSITIONAL)) {
    const t = cur.items.find((x) => x.kind === o.kind && x.story === o.story && x.hash === o.hash && !usedNew.has(x.id))
    if (t) { map[o.id] = t.id; usedNew.add(t.id) }
  }
  const changed = []; const removed = []; const matched = new Set(Object.values(map))
  for (const o of old.items) {
    if (map[o.id]) continue
    const t = cur.items.find((x) => x.id === o.id && !usedNew.has(x.id))
    if (!t) { removed.push({ id: o.id, was: o.text }); continue }
    matched.add(t.id)
    if (t.hash !== o.hash) changed.push({ id: t.id, was: o.text, now: t.text })
  }
  const added = cur.items.filter((x) => !matched.has(x.id)).map((x) => ({ id: x.id, now: x.text }))
  const moved = Object.fromEntries(Object.entries(map).filter(([a, b]) => a !== b))
  return { added, removed, changed, moved }
}

function caseFiles(dir) {
  const d = join(dir, 'cases')
  return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.json')).sort().map((f) => join(d, f)) : []
}

// Профиль в репозитории спек меняет команда: подхватываем правку при каждом поиске спеки.
function refreshProfile(p) {
  const own = repoProfile(p.aispecs)
  if (!own || JSON.stringify(own) === JSON.stringify(p.profile)) return
  if (own.keys?.[0] !== p.id) throw new Fail(`В ${REPO_PROFILE} сменился ключ проекта: выполните скилл qa-setup`)
  write(profilePath(p.id), accept(own, `${REPO_PROFILE} из репозитория`))
  say('Профиль проекта обновлён из репозитория спек')
}

function find() {
  const arg = pos[1]
  if (!arg) throw new Fail('Укажите ключ задачи (PROJ-123) или путь к spec.md')
  let md; let source
  if (keyOk(arg.toUpperCase())) ({ md, source } = locate(project(arg.toUpperCase()), arg.toUpperCase()))
  else {
    const p = resolve(arg)
    const file = existsSync(p) && statSync(p).isDirectory() ? join(p, 'spec.md') : p
    if (!existsSync(file)) throw new Fail(`Нет файла ${file}`)
    md = readFileSync(file, 'utf8')
    source = { kind: 'file', path: file, date: statSync(file).mtime.toISOString() }
  }
  const spec = parseSpec(md)
  if (!keyOk(spec.key)) throw new Fail('В шапке спеки нет ключа Jira')
  refreshProfile(project(spec.key))
  const dir = taskDir(spec.key)
  take(dir)
  const old = readJson(join(dir, 'spec.json'), null)
  let diff = null
  if (old && hash(old.items.map((i) => i.id + i.hash).join()) !== hash(spec.items.map((i) => i.id + i.hash).join())) {
    diff = diffSpecs(old, spec)
    if (Object.keys(diff.moved).length) {
      const ren = (id) => diff.moved[id] ?? id
      for (const f of caseFiles(dir)) {
        const d = readJson(f)
        for (const k of d.cases ?? []) k.covers = (k.covers ?? []).map(ren)
        for (const e of d.excluded ?? []) e.id = ren(e.id)
        write(f, d)
      }
      const lock = readJson(join(dir, 'lock.json'), {})
      for (const l of Object.values(lock)) l.covers = Object.fromEntries(Object.entries(l.covers).map(([id, h]) => [ren(id), h]))
      write(join(dir, 'lock.json'), lock)
    }
    write(join(dir, 'spec-diff.json'), { from: old.source, to: source, at: now(), ...diff })
  }
  write(join(dir, 'spec.md'), md)
  write(join(dir, 'spec.json'), { ...spec, source, foundAt: now() })

  const n = (k) => spec.items.filter((i) => i.kind === k && !i.skip).length
  say(`${spec.key} · ${spec.title}`)
  say(source.kind === 'git' ? `Ветка ${source.ref}, коммит ${source.commit.slice(0, 7)} от ${source.date.slice(0, 10)}` : `Локальный файл ${source.path}`)
  if (source.stale) say(`⚠️ ${source.stale}`)
  say(`Статус спеки: ${spec.status || 'не указан'} · аналитик: ${spec.analyst || 'не указан'}`)
  say(`Сценарии: ${spec.stories.length} · критерии приёмки: ${n('ac')} · требования FR: ${n('fr')} · правила BR: ${n('br')} · NFR: ${n('nfr')} · изменения экранов: ${n('screen')} · граничные случаи: ${n('edge')}`)
  for (const s of spec.stories) say(`  ${s.id} ${s.title} — критериев ${spec.items.filter((i) => i.kind === 'ac' && i.story === s.id).length}, актёры ${s.actors.join(', ') || 'не указаны'}`)
  const ch = {}
  for (const i of spec.items.filter((x) => x.kind === 'screen' && !x.skip)) ch[i.channel] = (ch[i.channel] ?? 0) + 1
  say(`Каналы: ${Object.entries(ch).map(([k, v]) => `${k} (${v})`).join(', ') || 'нет'}`)
  const blocking = spec.openQuestions.filter((q) => /Блокирует/i.test(q.cls))
  if (blocking.length) say(`⚠️ Открытые вопросы, которые блокируют план: ${blocking.map((q) => q.id).join(', ')}`)
  for (const w of spec.warnings) say(`⚠️ ${w}`)
  if (diff) {
    say(`\nСпека изменилась с прошлого раза: новых строк ${diff.added.length}, изменено ${diff.changed.length}, удалено ${diff.removed.length}`)
    for (const x of diff.added) say(`  + ${x.id}: ${x.now.slice(0, 140)}`)
    for (const x of diff.changed) say(`  ~ ${x.id}`)
    for (const x of diff.removed) say(`  − ${x.id}`)
  }
  const cases = caseFiles(dir).length
  say(`\nПапка: ${dir}`)
  say(cases ? 'Кейсы уже есть: выполните build, чтобы увидеть, что устарело.' : 'Кейсов ещё нет.')
}

// ---------- кейсы ----------

const ID = /^(US\d+|SCR|RUL)-\d{2,3}$/
const VAGUE = /(корректно|правильно|как надо|должным образом|без ошибок|соответству(ет|ют) (спек|требован|макет))/i
// covers не входит: ссылки на спеку меняются при перенумерации строк, а сам кейс остаётся тем же.
const cut = ({ id, app, role, mode, pre, data, steps }) => hash(JSON.stringify({ id, app, role, mode, pre, data, steps }))

// Устройство файла кейсов: объект, cases и excluded — списки записей. Ошибка — строкой, без имени файла.
const isRec = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
// Типы полей проверяются здесь, до сортировки и подсчёта покрытия: дальше код на них полагается.
const isStr = (x) => typeof x === 'string'
const strList = (x) => Array.isArray(x) && x.every(isStr)
const FIELDS = {
  cases: { id: isStr, title: isStr, app: isStr, role: isStr, mode: isStr, why: isStr, data: isStr, writes: (x) => typeof x === 'boolean', covers: strList, pre: strList, kb: strList,
    steps: (x) => Array.isArray(x) && x.every((s) => isRec(s) && (s.do === undefined || isStr(s.do)) && (s.expect === undefined || isStr(s.expect))) },
  excluded: { id: isStr, reason: isStr },
}
const NEED = { id: 'строкой', title: 'строкой', app: 'строкой', role: 'строкой', mode: 'строкой', why: 'строкой', data: 'строкой', reason: 'строкой', writes: 'true или false', covers: 'списком строк', pre: 'списком строк', kb: 'списком строк', steps: 'списком {"do": "…", "expect": "…"}' }
export function shapeError(d) {
  if (!isRec(d)) return 'файл должен быть объектом { "cases": [...], "excluded": [...] }'
  for (const k of ['cases', 'excluded']) {
    if (d[k] === undefined) continue
    if (!Array.isArray(d[k])) return `«${k}» должен быть списком [...]`
    for (const [i, x] of d[k].entries()) {
      if (!isRec(x)) return `«${k}», запись ${i + 1}: должна быть объектом {...}`
      for (const [f, ok] of Object.entries(FIELDS[k])) {
        if (x[f] !== undefined && !ok(x[f])) return `«${k}», запись ${i + 1}${isStr(x.id) ? ` (${x.id})` : ''}: поле «${f}» должно быть ${NEED[f]}`
      }
    }
  }
  return null
}

function readCases(f) {
  let d
  try { d = readJson(f) } catch (e) { return { why: e.message.replace(/^Файл .+? — /, '') } }
  const why = shapeError(d)
  return why ? { why } : { d }
}

function loadCases(dir, { skipBroken = false } = {}) {
  const cases = []; const excluded = []; const broken = []
  for (const f of caseFiles(dir)) {
    const { d, why } = readCases(f)
    if (why) { if (!skipBroken) throw new Fail(`cases/${basename(f)}: ${why}`); broken.push(`${basename(f)} (${why})`); continue }
    for (const k of d.cases ?? []) cases.push({ ...k, file: basename(f) })
    for (const e of d.excluded ?? []) excluded.push({ ...e, file: basename(f) })
  }
  const order = (id) => { const [a, b] = id.split('-'); return [a.startsWith('US') ? +a.slice(2) : a === 'SCR' ? 900 : 901, +b] }
  cases.sort((x, y) => { const [a, b] = order(x.id ?? ''); const [c, d] = order(y.id ?? ''); return a - c || b - d })
  return { cases, excluded, broken }
}

function validate(spec, md, cases, excluded, profile) {
  const APPS = appNames(profile)
  const err = []; const warn = []
  const ids = new Map(spec.items.map((i) => [i.id, i]))
  const text = norm(md)
  const seen = new Set()
  for (const k of cases) {
    const e = (m) => err.push(`${k.file} ${k.id ?? '(без id)'}: ${m}`)
    if (!ID.test(k.id ?? '')) e('id должен быть вида US1-01, SCR-01 или RUL-01')
    if (seen.has(k.id)) e('такой id уже есть')
    seen.add(k.id)
    if (!k.title) e('нет названия')
    if (!APPS[k.app]) e(`app «${k.app}» не из списка: ${Object.keys(APPS).join(', ')}`)
    if (!['browser', 'manual'].includes(k.mode)) e('mode — browser или manual')
    if (k.mode === 'browser' && APPS[k.app] && !isBrowser(profile, k.app)) e(`«${APPS[k.app] ?? k.app}» в браузере не проверить: mode должен быть manual`)
    if (k.mode === 'manual' && !k.why) e('для manual нужно why: почему это проверяет человек')
    for (const a of String(k.role ?? '').match(/A-\d+(?:\.\d+)?/g) ?? []) if (!spec.actors.some((x) => x.id === a)) e(`актёра ${a} нет в спеке`)
    if (!k.role) e('не указан role (актёр из спеки)')
    if (!Array.isArray(k.pre) || !k.pre.length) e('нет подготовки (pre)')
    if (!k.covers?.length) e('covers пуст: кейс ничего не доказывает')
    for (const c of k.covers ?? []) if (!ids.has(c)) e(`covers: в спеке нет «${c}»`)
    if (typeof k.writes !== 'boolean') e('writes — true или false: меняет ли кейс данные на стенде')
    if (!k.steps?.length) { e('нет шагов'); continue }
    const own = norm([k.title, ...(k.pre ?? []), k.data ?? '', ...k.steps.map((s) => s.do), ...(k.kb ?? [])].join(' '))
    let expects = 0
    k.steps.forEach((s, i) => {
      if (!s.do) e(`шаг ${i + 1}: нет действия`)
      if (!s.expect) return
      expects++
      if (VAGUE.test(s.expect)) warn.push(`${k.id} шаг ${i + 1}: расплывчатый результат «${s.expect.slice(0, 70)}»`)
      for (const q of quotes(s.expect)) {
        const t = norm(q).replace(/[….]+$/, '').trim()
        if (t && !text.includes(t) && !own.includes(t)) e(`шаг ${i + 1}: текста «${q}» нет в спеке. Возьмите точный текст, уберите кавычки или добавьте в kb со ссылкой на Базу Знаний`)
      }
    })
    if (!expects) e('ни у одного шага нет ожидаемого результата')
  }
  for (const x of excluded) {
    if (!ids.has(x.id)) err.push(`${x.file}: excluded «${x.id}» нет в спеке`)
    if (!x.reason) err.push(`${x.file}: excluded «${x.id}» без причины`)
    if (ids.has(x.id) && !REQUIRED.includes(ids.get(x.id).kind)) warn.push(`${x.file}: excluded «${x.id}» лишний: такие строки (${ids.get(x.id).kind === 'sc' ? 'критерии успеха' : ids.get(x.id).kind}) плагин не требует закрывать, исключать их не нужно`)
    if (ids.get(x.id)?.kind === 'ac' && /дубл|уже провер|покрыт/i.test(x.reason ?? '')) warn.push(`критерий ${x.id} исключён как повтор — лучше добавить его в covers того кейса`)
  }
  return { err, warn }
}

function coverage(spec, cases, excluded) {
  const direct = {}
  for (const k of cases) for (const c of k.covers ?? []) (direct[c] ??= []).push(k.id)
  const out = {}
  for (const i of spec.items) {
    if (!REQUIRED.includes(i.kind)) continue
    if (direct[i.id]) out[i.id] = { how: 'case', cases: direct[i.id] }
    else if (excluded.some((x) => x.id === i.id)) out[i.id] = { how: 'excluded', reason: excluded.find((x) => x.id === i.id).reason }
    else if (i.skip) out[i.id] = { how: 'skip', reason: 'в спеке «Не затрагивается»' }
    else if (i.kind === 'fr' || i.kind === 'br') {
      const via = spec.items.filter((a) => a.kind === 'ac' && a.refs.includes(i.id) && direct[a.id]).flatMap((a) => direct[a.id])
      out[i.id] = via.length ? { how: 'via', cases: [...new Set(via)] } : { how: 'none' }
    } else out[i.id] = { how: 'none' }
  }
  return out
}

function lockCheck(dir, spec, cases, confirm = []) {
  const lock = readJson(join(dir, 'lock.json'), {})
  const ids = new Map(spec.items.map((i) => [i.id, i.hash]))
  const stale = {}
  const next = {}
  for (const k of cases) {
    const cur = { hash: cut(k), covers: Object.fromEntries((k.covers ?? []).map((c) => [c, ids.get(c) ?? ''])) }
    const was = lock[k.id]
    const changed = was ? Object.keys(cur.covers).filter((c) => was.covers[c] !== undefined && was.covers[c] !== cur.covers[c]) : []
    if (was && was.hash === cur.hash && changed.length && !confirm.includes(k.id)) { stale[k.id] = changed; next[k.id] = was } else next[k.id] = cur
  }
  write(join(dir, 'lock.json'), next)
  return stale
}

// ---------- прогоны ----------

const STATUSES = { pass: 'прошёл', fail: 'дефект', question: 'вопрос к спеке', blocked: 'заблокирован', todo: 'не проверен' }
const loadRuns = (dir) => readJson(join(dir, 'runs.json'), [])

function latest(dir, cases) {
  const res = {}
  for (const k of cases) res[k.id] = { status: 'todo' }
  for (const r of loadRuns(dir)) {
    for (const [id, x] of Object.entries(r.results)) if (res[id] && x.status !== 'todo') res[id] = { ...x, run: r.n, stand: r.stand }
  }
  for (const k of cases) {
    const x = res[k.id]
    if (x.status !== 'todo' && x.caseHash !== cut(k)) res[k.id] = { status: 'todo', note: `кейс изменён после проверки (был «${STATUSES[x.status]}» в прогоне ${x.run})` }
  }
  return res
}

function verdict(cases, res, stale) {
  const c = Object.fromEntries(Object.keys(STATUSES).map((s) => [s, 0]))
  for (const k of cases) c[res[k.id].status]++
  let v = 'ПРИНЯТО'
  if (Object.keys(stale).length) v = 'КЕЙСЫ УСТАРЕЛИ'
  else if (!cases.length || c.todo) v = 'ПРОВЕРКА НЕ ЗАКОНЧЕНА'
  else if (c.fail) v = 'ЕСТЬ ДЕФЕКТЫ'
  else if (c.question) v = 'НУЖНО РЕШЕНИЕ АНАЛИТИКА'
  else if (c.blocked) v = 'ЕСТЬ НЕПРОВЕРЕННОЕ'
  return { v, c }
}

function defects(dir, cases, res) {
  const done = readJson(join(dir, 'jira.json'), {})
  const map = new Map()
  for (const k of cases) {
    const x = res[k.id]
    if (x.status !== 'fail') continue
    const id = x.defect || k.id
    if (!map.has(id)) map.set(id, { id, title: x.title || k.title, cases: [], jira: done[id] ?? '' })
    map.get(id).cases.push({ k, x })
  }
  return [...map.values()]
}

function assemble(key, confirm = []) {
  const { dir, spec } = need(key)
  const md = readFileSync(join(dir, 'spec.md'), 'utf8')
  const { cases, excluded } = loadCases(dir)
  const { profile } = project(key)
  const v = validate(spec, md, cases, excluded, profile)
  const cov = coverage(spec, cases, excluded)
  const stale = v.err.length ? {} : lockCheck(dir, spec, cases, confirm)
  const res = latest(dir, cases)
  const data = { key, spec, cases, excluded, cov, stale, res, runs: loadRuns(dir), verdict: verdict(cases, res, stale), defects: defects(dir, cases, res), jira: readJson(join(dir, 'jira.json'), {}), at: now(), STATUSES, APPS: appNames(profile) }
  return { dir, data, ...v }
}

function render({ dir, data }) {
  write(join(dir, 'report.html'), renderHtml(data))
  write(join(dir, 'report.md'), renderMd(data))
}

function build(confirm = []) {
  const a = assemble(pos[1], confirm)
  const { data, err, warn } = a
  if (!data.cases.length) throw new Fail(`В ${join(a.dir, 'cases')} нет кейсов`, 2)
  const gaps = Object.entries(data.cov).filter(([, v]) => v.how === 'none').map(([id]) => id)
  for (const e of err) say(`❌ ${e}`)
  if (gaps.length) say(`❌ Без кейса и без причины: ${gaps.join(', ')}`)
  for (const w of warn) say(`⚠️ ${w}`)
  for (const [id, ch] of Object.entries(data.stale)) say(`⚠️ ${id} устарел: в спеке изменилось ${ch.join(', ')}`)
  const by = (f) => data.cases.filter(f).length
  const how = (h) => Object.values(data.cov).filter((v) => v.how === h).length
  say(`Кейсов: ${data.cases.length} · в браузере ${by((k) => k.mode === 'browser')} · вручную ${by((k) => k.mode === 'manual')} · меняют данные ${by((k) => k.writes)}`)
  say(`Строк спеки: ${Object.keys(data.cov).length} · с кейсом ${how('case')} · через критерий приёмки ${how('via')} · исключены с причиной ${how('excluded')} · «Не затрагивается» ${how('skip')} · без проверки ${gaps.length}`)
  if (!err.length) { render(a); say(`Отчёт: ${join(a.dir, 'report.html')}`) }
  if (err.length || gaps.length) process.exitCode = 1
}

function run() {
  const key = pos[1]
  const a = assemble(key)
  if (a.err.length || Object.values(a.data.cov).some((v) => v.how === 'none')) throw new Fail('Кейсы не прошли проверку: сначала build без ошибок')
  if (Object.keys(a.data.stale).length) throw new Fail(`Устаревшие кейсы: ${Object.keys(a.data.stale).join(', ')}. Обновите их или подтвердите командой confirm`)
  const c = project(key)
  const st = opt.stand ?? c.stand
  if (!c.stands[st]) throw new Fail(`Стенда «${st}» нет в настройках. Есть: ${Object.keys(c.stands).join(', ')}`)
  const only = opt.only === 'failed' ? (id) => ['fail', 'question', 'blocked'].includes(a.data.res[id].status)
    : opt.only === 'todo' ? (id) => a.data.res[id].status === 'todo'
      : opt.only ? (id) => String(opt.only).split(',').includes(id) : () => true
  const list = a.data.cases.filter((k) => only(k.id))
  if (opt.only && !['failed', 'todo'].includes(opt.only)) for (const id of String(opt.only).split(',')) if (!list.some((k) => k.id === id)) throw new Fail(`Кейса ${id} нет`)
  if (!list.length) throw new Fail('Под отбор не попал ни один кейс')
  const noUrl = [...new Set(list.filter((k) => k.mode === 'browser' && !c.stands[st][k.app]).map((k) => k.app))]
  if (noUrl.length) throw new Fail(`На стенде «${st}» нет адреса: ${noUrl.join(', ')}. Добавьте: stand ${st} <приложение> <адрес>`)
  const runs = loadRuns(a.dir)
  const r = { n: runs.length + 1, at: now(), stand: st, urls: c.stands[st], build: opt.build ?? '', spec: a.data.spec.source, results: Object.fromEntries(list.map((k) => [k.id, { status: 'todo' }])) }
  runs.push(r)
  write(join(a.dir, 'runs.json'), runs)
  mkdirSync(join(a.dir, 'runs', String(r.n)), { recursive: true })
  render(assemble(key))
  say(`Прогон ${r.n} на стенде «${st}»: ${list.length} кейсов, из них вручную ${list.filter((k) => k.mode === 'manual').length}`)
  say(`Скриншоты: ${join(a.dir, 'runs', String(r.n))}`)
  say(`Отчёт: ${join(a.dir, 'report.html')}`)
}

function set() {
  const key = pos[1]
  const { dir } = need(key)
  if (!opt.from) throw new Fail('Формат: set <КЛЮЧ> --from файл.json')
  const { cases } = loadCases(dir)
  const runs = loadRuns(dir)
  const r = runs[runs.length - 1]
  if (!r) throw new Fail('Прогон не начат: выполните run')
  const src = resolve(opt.from)
  const list = [].concat(readJson(src, null) ?? (() => { throw new Fail(`Нет файла ${src}`) })())
  const bad = []
  const ok = []
  for (const x of list) {
    const k = cases.find((c) => c.id === x.id)
    const b = (m) => bad.push(`${x.id}: ${m}`)
    if (!k) { b('такого кейса нет'); continue }
    if (!r.results[x.id]) { b(`кейс не входит в прогон ${r.n}`); continue }
    if (!STATUSES[x.status] || x.status === 'todo') { b('status — pass, fail, question или blocked'); continue }
    const by = x.by ?? 'agent'
    if (by === 'agent' && k.mode === 'manual' && x.status !== 'blocked') { b('ручной кейс закрывает тестировщик: by = "tester"'); continue }
    if (['fail', 'question', 'blocked'].includes(x.status) && !x.seen) { b('нужно seen: что увидели на самом деле'); continue }
    // Скриншот — только картинка и не из папок с входами и ключами: отчёт и Jira видят другие люди.
    const files = (Array.isArray(x.shots) ? x.shots : []).map((s) => (isAbsolute(String(s)) ? String(s) : resolve(dirname(src), String(s))))
    const why = files.map((p) => (!existsSync(p) ? `нет скриншота ${p}` : secretPlace(p) ? `${p} лежит в папке с входами или ключами` : !isPicture(p) ? `${p} — не картинка PNG, JPEG или WebP` : null)).find(Boolean)
    if (why) { b(why); continue }
    const shots = []
    for (const p of files) {
      const rel = `runs/${r.n}/${basename(p)}`
      if (resolve(join(dir, rel)) !== resolve(p)) { mkdirSync(join(dir, 'runs', String(r.n)), { recursive: true }); copyFileSync(p, join(dir, rel)) }
      shots.push(rel)
    }
    if (by === 'agent' && x.status !== 'blocked' && !shots.length) { b('нет скриншота: результат агента без доказательства не принимается'); continue }
    if (x.step && (x.step < 1 || x.step > k.steps.length)) { b(`шага ${x.step} в кейсе нет`); continue }
    ok.push([x.id, { status: x.status, by, seen: x.seen ?? '', step: x.step ?? null, data: x.data ?? '', defect: x.defect ?? '', title: x.title ?? '', shots, at: now(), caseHash: cut(k) }])
  }
  for (const [id, x] of ok) r.results[id] = x
  write(join(dir, 'runs.json'), runs)
  const a = assemble(key)
  render(a)
  for (const m of bad) say(`❌ ${m}`)
  say(`Записано: ${ok.length}. ${progress(a.data)}`)
  if (bad.length) process.exitCode = 1
}

const progress = (d) => `Проверено ${d.cases.length - d.verdict.c.todo} из ${d.cases.length}: прошли ${d.verdict.c.pass}, дефекты ${d.verdict.c.fail}, вопросы к спеке ${d.verdict.c.question}, заблокированы ${d.verdict.c.blocked}. ${d.verdict.v}`

function status() {
  const a = assemble(pos[1])
  const d = a.data
  render(a)
  say(`${d.key} · ${d.spec.title}`)
  say(progress(d))
  const list = (s) => d.cases.filter((k) => d.res[k.id].status === s)
  const todo = list('todo')
  if (todo.length) say(`Осталось в браузере: ${todo.filter((k) => k.mode === 'browser').map((k) => k.id).join(', ') || 'нет'}\nОсталось вручную: ${todo.filter((k) => k.mode === 'manual').map((k) => k.id).join(', ') || 'нет'}`)
  for (const s of ['fail', 'question', 'blocked']) for (const k of list(s)) say(`${STATUSES[s]}: ${k.id} ${k.title} — ${d.res[k.id].seen}`)
  if (Object.keys(d.stale).length) say(`Устарели: ${Object.keys(d.stale).join(', ')}`)
  const last = d.runs[d.runs.length - 1]
  if (last) say(`Последний прогон: ${last.n}, стенд «${last.stand}», ${last.at.slice(0, 16).replace('T', ' ')}`)
  say(`Отчёт: ${join(a.dir, 'report.html')}`)
}

// ---------- Jira ----------

// Черновик пишется один раз в Markdown (для Jira-инструмента), копия для ручной вставки — в разметке Jira Server.
const wiki = (md) => md
  .replace(/^### (.+)$/gm, 'h3. $1')
  .replace(/^(\d+)\. /gm, '# ')
  .replace(/^- /gm, '* ')
  .replace(/\*\*([^*]+)\*\*/g, '*$1*')
  .replace(/^\|(?:\s*-+\s*\|)+\n/gm, '')

function jira() {
  const a = assemble(pos[1])
  const d = a.data
  const out = join(a.dir, 'jira')
  const last = d.runs[d.runs.length - 1]
  if (!last) throw new Fail('Прогонов ещё не было')
  const src = d.spec.source.kind === 'git' ? `${d.spec.source.ref}, ${d.spec.source.commit.slice(0, 7)}` : 'локальный файл'
  const save = (name, title, body) => {
    const text = mask(body)
    write(join(out, `${name}.md`), text + '\n')
    write(join(out, `${name}.wiki.txt`), `${title ? mask(title) + '\n\n' : ''}${wiki(text)}\n`)
  }
  for (const f of d.defects) {
    const lines = []
    const { k, x } = f.cases[0]
    const url = last.urls?.[k.app] ?? ''
    lines.push(`Найдено при проверке ${d.key} по спецификации (${src}).`, '', '### Где', `- ${d.APPS[k.app]}${url ? `, стенд «${x.stand}»: ${url}` : `, стенд «${x.stand}»`}`, `- Роль: ${k.role}`)
    if (last.build) lines.push(`- Сборка: ${last.build}`)
    lines.push('', '### Подготовка', ...k.pre.map((p) => `- ${p}`))
    if (x.data) lines.push(`- Данные: ${x.data}`)
    lines.push('', '### Шаги', ...k.steps.slice(0, x.step ?? k.steps.length).map((s, i) => `${i + 1}. ${s.do}`))
    lines.push('', '### Ожидалось', k.steps[(x.step ?? k.steps.length) - 1].expect || k.steps.map((s) => s.expect).filter(Boolean).pop())
    lines.push('', '### Что на самом деле', x.seen, '', '### Требования')
    for (const c of k.covers) { const it = d.spec.items.find((i) => i.id === c); if (it) lines.push(`- **${c}**: ${it.kind === 'ac' ? `${it.given} → ${it.when} → ${it.then}` : it.text}`) }
    if (f.cases.length > 1) lines.push('', '### Видно также в кейсах', ...f.cases.slice(1).map((y) => `- ${y.k.id} ${y.k.title}: ${y.x.seen}`))
    lines.push('', `Кейс ${k.id}, прогон ${x.run}. Скриншоты: ${f.cases.flatMap((y) => y.x.shots).map((s) => basename(s)).join(', ') || 'нет'}.`)
    f.summary = `[${d.key}] ${f.title}`
    save(f.id, f.summary, lines.join('\n'))
  }
  const c = d.verdict.c
  const L = [`### Проверка по спецификации: ${d.verdict.v.toLowerCase()}`, '', `Спека: ${src}. Стенд: «${last.stand}»${last.build ? `, сборка ${last.build}` : ''}. Прогонов: ${d.runs.length}.`, '', `- Кейсов: ${d.cases.length}`, `- Прошли: ${c.pass}`, `- Дефекты: ${c.fail}`, `- Вопросы к спеке: ${c.question}`, `- Заблокированы: ${c.blocked}`, `- Не проверены: ${c.todo}`]
  if (d.defects.length) L.push('', '### Дефекты', ...d.defects.map((f) => `- ${f.jira ? `${f.jira}: ` : ''}${f.title} (${f.cases.map((y) => y.k.id).join(', ')})`))
  const sec = (s, t) => { const l = d.cases.filter((k) => d.res[k.id].status === s); if (l.length) L.push('', `### ${t}`, ...l.map((k) => `- ${k.id} ${k.title}${d.res[k.id].seen ? `: ${d.res[k.id].seen}` : ''}`)) }
  sec('question', 'Вопросы аналитику'); sec('blocked', 'Не удалось проверить'); sec('todo', 'Ещё не проверено')
  const ex = d.excluded.filter((x) => d.cov[x.id]?.how === 'excluded')
  if (ex.length) L.push('', '### Не проверялось через интерфейс', ...ex.map((x) => `- ${x.id}: ${x.reason}`))
  save('comment', '', L.join('\n'))
  render(a)
  say(`Черновики: ${out}`)
  say(`Комментарий в ${d.key}: comment.md${d.jira.comment ? ` — уже отправлен (${d.jira.comment})` : ''}`)
  for (const f of d.defects) say(`${f.jira ? `✅ ${f.jira}` : 'новый'} · ${f.id}.md · ${mask(f.summary)}`)
}

function jiraDone() {
  const { dir } = need(pos[1])
  if (!pos[2] || !pos[3]) throw new Fail('Формат: jira-done <КЛЮЧ> <дефект|comment> <ключ или ссылка>')
  const j = readJson(join(dir, 'jira.json'), {})
  j[pos[2]] = pos[3]
  write(join(dir, 'jira.json'), j)
  render(assemble(pos[1]))
  say(`Записано: ${pos[2]} → ${pos[3]}`)
}

// Проверка своих файлов кейсов для автора, который работает рядом с другими. Ничего не записывает:
// общий lock.json и отчёт собирает только build, его запускает основной чат после всех авторов.
function check() {
  const key = pos[1]
  const own = String(opt.files ?? '').split(',').map((s) => basename(s.trim())).filter(Boolean)
  if (!own.length) throw new Fail('Формат: check <КЛЮЧ> --files US1.json[,US2.json]')
  const { dir, spec } = need(key, { lock: false })
  const { profile } = project(key)
  const md = readFileSync(join(dir, 'spec.md'), 'utf8')
  for (const f of own) {
    if (!existsSync(join(dir, 'cases', f))) throw new Fail(`Нет файла cases/${f}`)
    const { why } = readCases(join(dir, 'cases', f))
    if (why) throw new Fail(`cases/${f}: ${why}`)
  }
  const all = loadCases(dir, { skipBroken: true })
  const mine = (x) => own.includes(x.file)
  const v = validate(spec, md, all.cases.filter(mine), all.excluded.filter(mine), profile)
  const dup = new Map()
  for (const k of all.cases) dup.set(k.id, [...(dup.get(k.id) ?? []), k.file])
  for (const k of all.cases.filter(mine)) if (dup.get(k.id).length > 1) v.err.push(`${k.file} ${k.id}: такой id есть и в ${dup.get(k.id).filter((f) => f !== k.file).join(', ')}`)
  for (const e of v.err) say(`❌ ${e}`)
  for (const w of v.warn) say(`⚠️ ${w}`)
  const cov = coverage(spec, all.cases, all.excluded)
  const gaps = Object.entries(cov).filter(([, c]) => c.how === 'none').map(([id]) => id)
  say(`Ваши файлы: ${own.join(', ')} · кейсов ${all.cases.filter(mine).length} · ошибок ${v.err.length}`)
  if (gaps.length) say(`Для сведения: во всём наборе пока без проверки ${gaps.join(', ')}. Свои строки закройте, чужие закроют другие авторы.`)
  if (all.broken.length) say(`⚠️ Пропущены чужие файлы: их сейчас пишут или в них ошибка — ${all.broken.join('; ')}`)
  say('Общий отчёт эта команда не обновляет: его соберёт build после всех авторов.')
  if (v.err.length) process.exitCode = 1
}

const COMMANDS = { check, doctor, init, profile: profileShow, 'profile-new': profileNew, stand, find, build: () => build(), confirm: () => build(pos.slice(2)), run, set, status, jira, 'jira-done': jiraDone }
try {
  const f = COMMANDS[pos[0]]
  if (!f) { say(HELP); process.exitCode = pos[0] ? 1 : 0 } else await f()
} catch (e) {
  console.error(e instanceof Fail ? e.message : isDenied(e) ? `${e.message}\n${SANDBOX}` : `Ошибка плагина: ${e.stack}`)
  process.exitCode = Number.isInteger(e.code) ? e.code : isDenied(e) ? 5 : 1
}
