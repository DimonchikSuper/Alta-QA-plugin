// Настройки тестировщика, профили проектов и правила адресов.
// Всё лежит в домашней папке: ни настроек, ни внутренних адресов в репозитории плагина нет.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const home = () => process.env.ALTA_QA_HOME || join(homedir(), '.alta-qa')
export const configPath = () => join(home(), 'config.json')
export const profilePath = (id) => join(home(), 'profiles', `${id}.json`)

export function readJson(file, fallback) {
  if (!existsSync(file)) return fallback
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''))
  } catch (e) {
    throw new Error(`Файл ${file} — не JSON: ${e.message}`)
  }
}

// Запись целиком или никак: свой временный файл у каждой записи, поэтому одновременные команды не мешают друг другу.
export function write(file, data) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    writeFileSync(tmp, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n')
    renameSync(tmp, file)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}

// Замок на папку задачи: команды, которые пишут в неё, идут по очереди.
// Замок брошен, только если процесса-владельца больше нет: живой процесс замок не теряет, сколько бы ни работал.
// Снимает брошенный замок ровно один процесс — под отдельным коротким замком «.qa-lock.break».
const held = new Set()
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const ageOf = (p) => { try { return Date.now() - statSync(p).mtimeMs } catch { return -1 } }
const ownerOf = (lock) => { try { const n = +readFileSync(join(lock, 'pid'), 'utf8').trim(); return Number.isInteger(n) && n > 0 ? n : null } catch { return null } }
export const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }
// pid пишется сразу после создания папки; если его нет дольше 10 с, создатель умер между этими шагами.
const abandoned = (lock) => { const pid = ownerOf(lock); return pid ? !alive(pid) : ageOf(lock) > 10000 }

function release() {
  for (const lock of held) if (ownerOf(lock) === process.pid) rmSync(lock, { recursive: true, force: true })
  held.clear()
}

function breakAbandoned(lock) {
  const brk = `${lock}.break`
  try { mkdirSync(brk) } catch (e) {
    if (e.code !== 'EEXIST') throw e
    if (ageOf(brk) > 30000) rmSync(brk, { recursive: true, force: true })
    return
  }
  try { if (abandoned(lock)) rmSync(lock, { recursive: true, force: true }) } finally { rmSync(brk, { recursive: true, force: true }) }
}

export function lockDir(dir, { wait = +(process.env.ALTA_QA_LOCK_WAIT || 60000) } = {}) {
  const lock = join(dir, '.qa-lock')
  if (held.has(lock)) return
  mkdirSync(dir, { recursive: true })
  const until = Date.now() + wait
  for (;;) {
    try {
      mkdirSync(lock)
      writeFileSync(join(lock, 'pid'), String(process.pid))
      if (!held.size) {
        process.on('exit', release)
        // Ctrl+C и остановка инструментом тоже освобождают замок сразу.
        for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(sig, () => { release(); process.exit(code) })
      }
      held.add(lock)
      return
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      if (abandoned(lock)) breakAbandoned(lock)
      if (Date.now() > until) {
        const pid = ownerOf(lock)
        if (!existsSync(lock)) continue
        throw Object.assign(new Error(`Папка задачи занята другой командой плагина${pid && alive(pid) ? ` (процесс ${pid})` : ''} больше ${Math.round(wait / 1000)} с: ${dir}. Дождитесь её или остановите этот процесс.`), { busy: true })
      }
      nap(150)
    }
  }
}

// Файл профиля в репозитории спек проекта. Есть — он главный, нет — берётся подключённый файлом.
export const REPO_PROFILE = '.specify/alta-qa.json'

export const PROFILE_TEMPLATE = {
  name: 'Название проекта',
  keys: ['PROJ'],
  specs: { repo: 'адрес репозитория AISpecs для клонирования' },
  knowledgeBase: { dir: 'папка рядом с AISpecs или пусто', prepare: 'команда обновления', howto: 'как агенту найти в ней экран и надписи' },
  apps: {
    web: { name: 'Название приложения', browser: true, alias: ['как его называют в спеках'], private: ['.header .user-name'] },
    mobile: { name: 'Мобильное приложение', browser: false, why: 'нужен телефон' },
  },
  stand: 'dev',
  stands: { dev: { web: 'https://адрес-тестового-стенда' } },
  prod: ['боевой-домен.ru'],
  jira: { bugType: 'Bug', link: 'Relates' },
  notes: [],
}

export function checkProfile(p) {
  const e = []
  if (!p || typeof p !== 'object' || Array.isArray(p)) return ['профиль пустой']
  if (!p.name) e.push('нет name')
  if (!Array.isArray(p.keys) || !p.keys.length || p.keys.some((k) => !/^[A-Z][A-Z0-9]+$/.test(k))) e.push('keys — список префиксов Jira, например ["PROJ"]')
  const apps = p.apps ?? {}
  if (!Object.keys(apps).length) e.push('нет ни одного приложения в apps')
  for (const [id, a] of Object.entries(apps)) {
    if (!/^[a-z][a-z0-9-]*$/.test(id) || id === 'other') e.push(`приложение «${id}»: имя латиницей строчными, «other» занято`)
    if (!a?.name) e.push(`приложение ${id}: нет name`)
    if (a?.private !== undefined && (!Array.isArray(a.private) || a.private.some((s) => typeof s !== 'string' || !s.trim()))) e.push(`приложение ${id}: private — список CSS-селекторов`)
    if (typeof a?.browser !== 'boolean') e.push(`приложение ${id}: browser — true или false`)
  }
  if (!Array.isArray(p.prod) || !p.prod.length) e.push('prod — список боевых доменов; без него нечем защитить боевой сайт')
  else for (const d of p.prod) if (!hostOf(d) || hostOf(d) !== d) e.push(`prod: «${d}» — нужен домен без https и пути`)
  for (const [s, list] of Object.entries(p.stands ?? {})) {
    for (const [id, url] of Object.entries(list)) {
      if (!apps[id]) e.push(`стенд ${s}: приложения «${id}» нет в apps`)
      else if (!apps[id].browser) e.push(`стенд ${s}: приложение «${id}» не браузерное`)
      if (!/^https?:\/\//.test(url) || !hostOf(url)) e.push(`стенд ${s}, ${id}: «${url}» — не адрес`)
      else if (isProd(hostOf(url), [p])) e.push(`стенд ${s}, ${id}: ${hostOf(url)} — боевой адрес`)
    }
  }
  if (p.stand && !p.stands?.[p.stand]) e.push(`stand: стенда «${p.stand}» нет в stands`)
  return e
}

// Cursor и Codex выполняют команды в песочнице без сети и записи в домашнюю папку.
export const SANDBOX = 'Похоже, команду не пускает песочница инструмента: нет сети или записи вне рабочей папки. Попросите человека разрешить именно эту команду в окне инструмента и повторите. Песочницу целиком не отключать.'
export const isDenied = (e) => ['EPERM', 'EACCES', 'EROFS'].includes(e?.code)

export const loadConfig = () => readJson(configPath(), { projects: {} })

export function loadProfiles() {
  const d = join(home(), 'profiles')
  return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => readJson(join(d, f))) : []
}

export function hostOf(url) {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase()
  } catch {
    return ''
  }
}

const under = (h, d) => h === d || h.endsWith(`.${d}`)

// Боевой адрес: домен из профиля любого проекта. Поддомены с пометкой test, dev, stage, qa боевыми не считаются.
// Боевой адрес: домен из профиля любого проекта и его поддомены. Тестовым считается только поддомен, у которого слева от
// боевого домена есть метка test, dev, stage или qa: card-test.shop.ru. Сам домен из профиля боевой, даже если в его имени
// есть такое слово: qa-bank.ru.
const TEST_LABEL = /(^|-)(test|dev|stage|staging|qa)\d*($|-)/
export function isProd(host, profiles) {
  return ['gosuslugi.ru', ...profiles.flatMap((p) => p.prod ?? [])].some((d) => {
    if (!under(host, d)) return false
    const left = host === d ? [] : host.slice(0, -(d.length + 1)).split('.')
    return !left.some((l) => TEST_LABEL.test(l))
  })
}

export const isLocal = (h) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h.endsWith('.localhost')

export function isAllowed(host, config, profiles) {
  if (isLocal(host)) return true
  if (isProd(host, profiles)) return false
  const local = Object.values(config.projects ?? {})
  const stands = [...profiles, ...local].flatMap((x) => Object.values(x.stands ?? {})).flatMap((s) => Object.values(s)).map(hostOf)
  return [...stands, ...[...profiles, ...local].flatMap((x) => x.allowHosts ?? [])].includes(host)
}

// Личные данные не уходят в Jira.
export function mask(s) {
  return String(s ?? '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .replace(/(?<![\w-])(?:\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?![\w-])/g, '[телефон]')
    .replace(/(?<![\w-])\d{3}-\d{3}-\d{3}[ -]\d{2}(?!\w)/g, '[СНИЛС]')
    .replace(/(?<![\w-])\d{4} \d{6}(?!\w)/g, '[паспорт]')
    .replace(/(?<![\w-])(?:\d{10,12}|\d{16})(?![\w-])/g, '[номер]')
}
