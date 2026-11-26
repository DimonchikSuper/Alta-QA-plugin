// qa browser <роль> <команда> …: единственный путь плагина к браузеру, одинаковый в Claude Code, Cursor и Codex.
// Боевые домены браузер не может открыть вовсе: их имена не разрешаются на уровне самого Chromium,
// поэтому не помогают ни ссылка, ни перенаправление, ни скрипт страницы.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { SANDBOX, hostOf, home, isAllowed, isLocal, isProd, loadConfig, loadProfiles, write } from './common.mjs'

const ALLOWED = new Set(['open', 'goto', 'reload', 'go-back', 'go-forward', 'snapshot', 'find', 'screenshot', 'pdf', 'resize',
  'click', 'dblclick', 'hover', 'check', 'uncheck', 'fill', 'type', 'press', 'keydown', 'keyup', 'select', 'upload', 'drag', 'drop',
  'mousemove', 'mousedown', 'mouseup', 'mousewheel', 'dialog-accept', 'dialog-dismiss',
  'tab-list', 'tab-new', 'tab-select', 'tab-close', 'console', 'requests', 'request', 'response-body', 'request-body',
  'eval', 'generate-locator', 'highlight', 'tracing-start', 'tracing-stop', 'video-start', 'video-stop',
  'route', 'route-list', 'unroute', 'network-state-set', 'set-color-scheme', 'set-reduced-motion', 'set-forced-colors', 'set-contrast',
  'state-load', 'state-save', 'list', 'close', 'wait'])

// После этих команд страница меняется: плагин ждёт, пока она загрузится, и только потом отдаёт снимок.
const SETTLE = new Set(['open', 'goto', 'reload', 'go-back', 'go-forward', 'click', 'dblclick', 'fill', 'type', 'press', 'select', 'check', 'uncheck', 'upload', 'drag', 'drop', 'dialog-accept', 'dialog-dismiss', 'tab-new', 'tab-select', 'state-load'])
const PICTURE = new Set(['screenshot', 'pdf'])

// Всё, чем можно подменить браузер, его настройки или проверку сертификатов.
const BAD_FLAG = /^--(config|profile|persistent|cdp|extension|endpoint|session|s)(=|$)|^-s(=|$)/
const NAV = new Set(['open', 'goto', 'tab-new'])

export class Refuse extends Error {}

export const BROWSER_HELP = `qa browser <роль> <команда> [аргументы]
  <роль> — имя латиницей, у каждой роли свой браузер: manager, guest, sub-employee

Страница   open [адрес] [--headed] · goto <адрес> · reload · go-back · go-forward
           snapshot [--depth=4] [e34] · find "текст" · screenshot [e5] --filename=имя.png · pdf · resize 375 812
Действия   click e3 · dblclick · hover · check · uncheck · fill e5 "текст" [--submit] · type "текст" · press Enter
           select e9 "значение" · upload файл · drag e2 e8 · dialog-accept · dialog-dismiss
Ожидание   wait · wait "текст" · wait "текст" --gone · --timeout=60
Вкладки    tab-list · tab-new <адрес> · tab-select 0 · tab-close
Отладка    console [warning] · requests · request 5 · response-body 5 · eval "…" e5 · tracing-start · tracing-stop
Сбои       network-state-set offline|online · route "<шаблон>" --status=500 · unroute
Вход       state-load <файл> · state-save <файл> — только из папки входов
Прочее     list · close

Открываются только адреса стендов из профиля; боевые домены браузер не находит вовсе.`


// Папки и файлы, которые нельзя ни загрузить на стенд, ни приложить к отчёту: входы плагина, ключи, учётные данные.
// Настоящий путь, даже если файла ещё нет: ссылки (/var → /private/var на macOS) раскрываются у ближайшей существующей папки.
function realish(p) {
  let head = resolve(p)
  const tail = []
  for (;;) {
    try { return join(realpathSync.native(head), ...tail.reverse()) } catch { /* поднимаемся выше */ }
    const up = dirname(head)
    if (up === head) return resolve(p)
    tail.push(head.slice(up.length).replace(/^[\\/]/, ''))
    head = up
  }
}

export function secretPlace(p) {
  const real = realish(p)
  const h = homedir()
  const dirs = [home(), join(h, '.ssh'), join(h, '.aws'), join(h, '.gnupg'), join(h, '.kube'), join(h, '.docker'), join(h, '.config', 'gh'), join(h, '.codex'), join(h, '.claude'), join(h, '.cursor')].map(realish)
  if (dirs.some((r) => { const rel = relative(r, real); return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)) })) return true
  return /(^|[\\/])(id_[a-z0-9_]+|[^\\/]*\.(pem|key|p12|pfx|kdbx)|\.env(\.[^\\/]*)?|\.netrc|\.npmrc|credentials(\.json)?)$/i.test(real)
}

// Выполняются в браузере. Загружена = нет незавершённых запросов, нет видимых индикаторов загрузки, текст не меняется.
export const waitCode = (o) => `async page => {
  const o = ${JSON.stringify(o)};
  const started = Date.now();
  let last = null, calm = 0, why = '';
  const norm = s => String(s).replace(/[\\u00a0\\s]+/g, ' ').trim();
  while (Date.now() - started < o.timeout) {
    let pending = 0;
    try {
      for (const r of await page.requests()) {
        const t = r.timing();
        if (['xhr', 'fetch', 'document', 'script', 'stylesheet'].includes(r.resourceType()) && t.responseEnd === -1 && !r.failure() && Date.now() - t.startTime < 15000) pending++;
      }
    } catch (e) { pending = 0; }
    let s = null;
    try {
      s = await page.evaluate(sel => {
        const seen = e => { const b = e.getBoundingClientRect(); const c = getComputedStyle(e); return b.width > 0 && b.height > 0 && c.visibility !== 'hidden' && c.opacity !== '0'; };
        return { text: document.body ? document.body.innerText + ' ' + [...document.querySelectorAll('input,textarea')].map(i => i.type === 'password' ? '' : i.value).join(' ') : '', busy: [...document.querySelectorAll(sel)].filter(seen).length, ready: document.readyState };
      }, o.loading);
    } catch (e) { s = null; }
    const still = s && s.text === last;
    last = s ? s.text : null;
    const quiet = s && s.ready === 'complete' && !pending && !s.busy && still;
    calm = quiet ? calm + 1 : 0;
    why = !s ? 'страница переходит' : pending ? 'идут запросы: ' + pending : s.busy ? 'виден индикатор загрузки' : !still ? 'текст на странице меняется' : s.ready !== 'complete' ? 'страница не догрузилась' : '';
    if (calm >= 3) {
      const has = o.text ? norm(last).includes(norm(o.text)) : true;
      if (o.gone ? !has : has) return { ok: true, ms: Date.now() - started };
      why = o.gone ? 'текст всё ещё на странице' : 'страница загрузилась, но текста нет';
      if (!o.text) return { ok: true, ms: Date.now() - started };
    }
    await page.waitForTimeout(350);
  }
  return { ok: false, ms: Date.now() - started, why, loaded: calm >= 3 };
}`

export const hideCode = (map, on) => `async page => {
  const map = ${JSON.stringify(map)};
  const list = map[new URL(page.url()).hostname] || null;
  if (!list) return { known: false, hidden: 0 };
  return { known: true, hidden: await page.evaluate(([list, on]) => {
    let n = 0;
    for (const s of list) for (const e of document.querySelectorAll(s)) {
      n++;
      if (on) { e.dataset.altaQa = e.style.getPropertyValue('opacity'); e.style.setProperty('opacity', '0', 'important'); }
      else { e.style.removeProperty('opacity'); if (e.dataset.altaQa) e.style.setProperty('opacity', e.dataset.altaQa); delete e.dataset.altaQa; }
    }
    return n;
  }, [list, ${on}]) };
}`

// Что скрывать на снимках: у каждого приложения своё, узнаём по адресу стенда.
export function privateMap(profiles, config) {
  const map = {}
  for (const p of profiles) {
    for (const src of [p, config.projects?.[p.keys?.[0]] ?? {}]) for (const list of Object.values(src.stands ?? {})) for (const [app, url] of Object.entries(list)) {
      const sel = p.apps?.[app]?.private
      if (sel?.length) map[hostOf(url)] = sel
    }
  }
  return map
}

const LOADING = ['[aria-busy="true"]', '.ant-spin-spinning', '.ant-skeleton', '.v-progress-circular', '.v-skeleton-loader', '.MuiCircularProgress-root', '.MuiSkeleton-root']

const work = () => join(home(), 'work')
const authDir = () => join(home(), 'auth')

// playwright-cli запускается как программа Node, без оболочки: кавычки и & в адресах не ломаются и на Windows.
export function findCli() {
  if (process.env.ALTA_QA_PLAYWRIGHT) return process.env.ALTA_QA_PLAYWRIGHT
  const tail = join('@playwright', 'cli', 'playwright-cli.js')
  for (const d of (process.env.PATH ?? process.env.Path ?? '').split(delimiter).filter(Boolean)) {
    for (const p of [join(d, 'node_modules', tail), join(d, '..', 'lib', 'node_modules', tail)]) if (existsSync(p)) return p
    const link = join(d, 'playwright-cli')
    if (existsSync(link)) { const r = realpathSync(link); if (r.endsWith('.js')) return r }
  }
  return null
}

export function resolverRules(profiles, config) {
  const prod = [...new Set(['gosuslugi.ru', ...profiles.flatMap((p) => p.prod ?? [])])]
  const local = Object.values(config.projects ?? {})
  const open = [...profiles, ...local].flatMap((x) => [...Object.values(x.stands ?? {}).flatMap((s) => Object.values(s)).map(hostOf), ...(x.allowHosts ?? [])])
  const keep = [...new Set(open)].filter((h) => h && !isProd(h, profiles) && prod.some((d) => h.endsWith(`.${d}`)))
  return [...prod.flatMap((d) => [`MAP ${d} ~NOTFOUND`, `MAP *.${d} ~NOTFOUND`]), ...['*.test.gosuslugi.ru', ...keep].map((h) => `EXCLUDE ${h}`)].join(', ')
}

const inside = (dir, p) => { const r = relative(dir, p); return r && !r.startsWith('..') && !isAbsolute(r) }

// Проверяет и переписывает аргументы. Возвращает то, что уйдёт в playwright-cli.
export function prepare(argv, { config, profiles, cwd }) {
  const [role, cmd, ...rest] = argv
  if (!/^[a-z][a-z0-9-]*$/.test(role ?? '')) throw new Refuse('Формат: browser <роль латиницей> <команда> …  Список команд: browser --help')
  if (!ALLOWED.has(cmd)) throw new Refuse(cmd ? `Команда «${cmd}» закрыта. Список команд: browser --help` : 'Не указана команда. Список команд: browser --help')
  const bad = rest.find((a) => BAD_FLAG.test(a))
  if (bad) throw new Refuse(`Флаг «${bad}» закрыт: настройки браузера задаёт плагин`)
  const abs = (p) => resolve(cwd, p)
  const args = rest.map((a) => {
    const m = /^--(filename|path)=(.+)$/.exec(a)
    return m ? `--${m[1]}=${abs(m[2])}` : a
  })
  const words = args.map((a, i) => [a, i]).filter(([a]) => !a.startsWith('--'))
  if (cmd === 'upload') {
    for (const [a, i] of words) {
      args[i] = abs(a)
      if (secretPlace(args[i])) throw new Refuse(`upload: ${a} — вход, ключ или учётные данные, на стенд такое не загружается`)
    }
  }
  if (cmd === 'state-load' || cmd === 'state-save') {
    if (words.length !== 1) throw new Refuse(`${cmd}: нужен один файл из папки входов`)
    const p = isAbsolute(words[0][0]) ? resolve(words[0][0]) : resolve(authDir(), words[0][0])
    if (!inside(authDir(), p) || !p.endsWith('.json')) throw new Refuse(`Входы хранятся только в ${authDir()}`)
    args[words[0][1]] = p
  }
  if (NAV.has(cmd)) {
    const browser = args.find((a) => a.startsWith('--browser'))
    if (browser && !/^--browser=(chrome|msedge|chromium)$/.test(browser)) throw new Refuse('Нужен браузер на Chromium: --browser=chrome или --browser=msedge. Только в нём работает запрет боевых адресов')
    if (words.length > 1) throw new Refuse(`${cmd}: ожидается один адрес`)
    if (words.length) args[words[0][1]] = checkUrl(words[0][0], config, profiles)
    else if (cmd === 'goto') throw new Refuse('goto: нужен адрес')
  }
  if (cmd === 'wait') {
    if (words.length > 1) throw new Refuse('wait: текст берите в кавычки целиком')
    const extra = args.find((a) => a.startsWith('--') && !/^--(gone|timeout=\d{1,3})$/.test(a))
    if (extra) throw new Refuse(`wait: непонятно «${extra}». Формат: wait ["текст"] [--gone] [--timeout=секунды]`)
    if (args.includes('--gone') && !words.length) throw new Refuse('wait --gone: какой текст должен исчезнуть?')
  }
  if (cmd === 'eval' && /cookie|localStorage|sessionStorage|indexedDB/i.test(rest.join(' '))) throw new Refuse('eval: хранилище входа не читается')
  if (cmd === 'route' && words.length && !args.some((a) => a.startsWith('--'))) throw new Refuse('route: укажите --status или --body')
  return { role, cmd, args }
}

export function checkUrl(raw, config, profiles) {
  const url = /^https?:\/\//i.test(raw) ? raw : /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(raw) ? null : `https://${raw}`
  const host = url ? hostOf(url) : ''
  if (!host) throw new Refuse(`«${raw}» — не адрес страницы http или https`)
  if (isProd(host, profiles)) throw new Refuse(`${host} — боевой адрес, на нём проверки не запускаются. Возьмите адрес стенда из профиля проекта.`)
  if (!isAllowed(host, config, profiles)) throw new Refuse(`${host} нет в списке стендов. Если это тестовый стенд, спросите тестировщика и добавьте командой stand.`)
  return url
}

// Секреты в заголовках и адресах в чат не попадают.
export const hide = (s) => s
  .replace(/^(\s*-?\s*"?(?:set-cookie|cookie|authorization|proxy-authorization|x-[a-z-]*token)"?\s*:\s*).+$/gim, '$1[скрыто]')
  .replace(/([?&#](?:code|token|access_token|id_token|refresh_token|state|session[a-z_]*)=)[^&#\s")]+/gi, '$1[скрыто]')
  .replace(/\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*/g, '[скрыто]')

// Адреса страницы и открытых вкладок из ответа playwright-cli.
export function pageUrls(out) {
  return [...out.matchAll(/^- Page URL: (\S+)/gm), ...out.matchAll(/^- \d+: (?:\(current\) )?\[.*\]\((\S+)\)\s*$/gm)].map((m) => m[1]).filter((u) => /^https?:/i.test(u))
}

export function browser(argv) {
  if (!argv.length || ['help', '--help', '-h'].includes(argv[0]) || ['help', '--help', '-h'].includes(argv[1])) { console.log(BROWSER_HELP); return 0 }
  const config = loadConfig()
  const profiles = loadProfiles()
  const { role, cmd, args } = prepare(argv, { config, profiles, cwd: process.cwd() })
  const cli = findCli()
  if (!cli) throw new Refuse('playwright-cli не установлен: npm install -g @playwright/cli@latest')
  mkdirSync(work(), { recursive: true })
  mkdirSync(authDir(), { recursive: true, mode: 0o700 })
  const cfg = join(work(), 'browser.json')
  write(cfg, { browser: { launchOptions: { args: [`--host-resolver-rules=${resolverRules(profiles, config)}`] } } })
  // Настройки из чужой рабочей папки (.playwright/cli.config.json) не подхватываются: рабочая папка своя.
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^PLAYWRIGHT_(CLI|MCP)_/.test(k)) delete env[k]
  const call = (a) => spawnSync(process.execPath, [cli, ...(a[0] === 'list' ? [] : [`-s=alta-${role}`]), ...a], { cwd: work(), env, encoding: 'utf8', timeout: 180000, maxBuffer: 32 * 1024 * 1024, windowsHide: true })
  // Служебный код плагина. Произвольный run-code агенту закрыт.
  const inPage = (code) => {
    const x = call(['--raw', 'run-code', code])
    try { let v = JSON.parse((x.stdout ?? '').trim()); if (typeof v === 'string') v = JSON.parse(v); return v } catch { return null }
  }
  const settle = (o = {}) => inPage(waitCode({ timeout: 20000, loading: LOADING.join(','), ...o }))
  // Второй рубеж: если страница всё же на боевом адресе, браузер закрывается до следующего действия.
  const guardProd = (text) => {
    const hosts = [...new Set(pageUrls(text).map(hostOf))]
    const prod = hosts.filter((h) => isProd(h, profiles))
    if (!prod.length) return hosts
    call(['close'])
    throw new Refuse(`Страница оказалась на боевом адресе ${prod.join(', ')}. Браузер роли «${role}» закрыт, на том сайте ничего не делайте.`)
  }
  const print = (text) => process.stdout.write(hide(text).replace(/\]\(((?:\.[\\/])?(?:\.playwright-cli[\\/]|snapshot-)[^)]+)\)/g, (_, p) => `](${join(work(), p)})`))

  if (cmd === 'wait') {
    const text = args.find((a) => !a.startsWith('--'))
    const sec = +(args.find((a) => a.startsWith('--timeout='))?.slice(10) ?? 30)
    const w = settle({ timeout: Math.min(Math.max(sec, 1), 150) * 1000, text, gone: args.includes('--gone') })
    if (!w) throw new Refuse('wait: браузер роли не открыт или страница не отвечает')
    if (w.ok) { console.log(`Готово за ${(w.ms / 1000).toFixed(1)} с: страница загрузилась${text ? (args.includes('--gone') ? `, текста «${text}» нет` : `, текст «${text}» есть`) : ''}.`); return 0 }
    console.log(`Не дождались за ${(w.ms / 1000).toFixed(1)} с: ${w.why}.${w.loaded ? '' : ' Страница не загрузилась: вывод «на экране этого нет» делать нельзя.'}`)
    return 3
  }

  let cover = null
  const map = privateMap(profiles, config)
  if (PICTURE.has(cmd)) {
    const w = settle()
    if (w && !w.ok) console.log(`⚠️ Снимок незагрузившейся страницы: ${w.why}.`)
    cover = inPage(hideCode(map, true))
    if (!cover && Object.keys(map).length) throw new Refuse('Снимок не сделан: не удалось скрыть личные данные. Проверьте, что страница открыта, и повторите.')
  }
  const r = call([cmd, ...(cmd === 'open' ? [`--config=${cfg}`] : []), ...args])
  if (cover?.hidden) inPage(hideCode(map, false))
  if (r.error) throw new Refuse(`playwright-cli не запустился: ${r.error.message}`)
  let out = `${r.stdout ?? ''}${r.stderr ? `\n${r.stderr}` : ''}`
  let hosts = guardProd(out)
  const failed = /^### Error/m.test(out)
  if (SETTLE.has(cmd) && !failed && r.status === 0) {
    const w = settle()
    const snap = call(['snapshot', `--filename=${join(work(), `snapshot-${role}.yml`)}`])
    const fresh = snap.stdout ?? ''
    if (w && snap.status === 0 && /^### Page/m.test(fresh)) {
      hosts = guardProd(fresh)
      // Снимок до загрузки выбрасываем: остаётся один, свежий.
      out = out.replace(/^### (?:Page|Snapshot)\n[\s\S]*?(?=^### |$(?![\s\S]))/gm, '') + fresh + (w.ok ? `\nСтраница загрузилась за ${(w.ms / 1000).toFixed(1)} с.\n` : `\n⚠️ Страница не успокоилась за ${(w.ms / 1000).toFixed(0)} с: ${w.why}. Вывод «на экране этого нет» делать нельзя, сначала wait.\n`)
    }
  }
  print(out)
  if (PICTURE.has(cmd) && !failed) console.log(cover?.hidden ? `Скрыто личное: ${cover.hidden}. Остальное на снимке проверьте глазами.` : cover?.known ? 'Блоков с личными данными из профиля на странице нет.' : '⚠️ Для этого приложения в профиле не указано, что скрывать (private). Проверьте снимок на личные данные.')
  if (cmd === 'close' && !failed) console.log(/not open|no browser|не открыт/i.test(out) ? `Браузер роли «${role}» и так не был открыт.` : `Браузер роли «${role}» закрыт.`)
  if (/\b(EPERM|EACCES|EROFS)\b/.test(out)) console.log(`\n${SANDBOX}`)
  if (/ERR_NAME_NOT_RESOLVED|chrome-error:/.test(out)) console.log('\nАдрес не найден. Возможные причины: боевой домен (закрыт плагином), нет VPN, адрес устарел.')
  for (const h of hosts) if (!isLocal(h) && !isAllowed(h, config, profiles)) console.log(`\n⚠️ Страница на адресе вне списка стендов: ${h}. Если это не вход в систему, вернитесь на стенд.`)
  if (failed) return r.status || 1
  return r.status ?? 1
}
