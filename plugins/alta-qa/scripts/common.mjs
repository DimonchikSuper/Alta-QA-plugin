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
// Брошенный замок (команда упала) снимается через две минуты.
const held = new Set()
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
export function lockDir(dir, { wait = 60000 } = {}) {
  const lock = join(dir, '.qa-lock')
  if (held.has(lock)) return
  mkdirSync(dir, { recursive: true })
  const until = Date.now() + wait
  for (;;) {
    try {
      mkdirSync(lock)
      writeFileSync(join(lock, 'pid'), String(process.pid))
      held.add(lock)
      if (held.size === 1) process.on('exit', () => { for (const l of held) rmSync(l, { recursive: true, force: true }) })
      return
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      try { if (Date.now() - statSync(lock).mtimeMs > 120000) { rmSync(lock, { recursive: true, force: true }); continue } } catch { continue }
      if (Date.now() > until) throw Object.assign(new Error(`Папка задачи занята другой командой плагина больше ${wait / 1000} с: ${dir}. Если ни одна команда не идёт, удалите ${lock}`), { busy: true })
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
export function isProd(host, profiles) {
  if (host.split('.').some((l) => /(^|-)(test|dev|stage|staging|qa)\d*($|-)/.test(l))) return false
  return ['gosuslugi.ru', ...profiles.flatMap((p) => p.prod ?? [])].some((d) => under(host, d))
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
