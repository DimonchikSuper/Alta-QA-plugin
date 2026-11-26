// node --test test/
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { PROFILE_TEMPLATE, checkProfile, isAllowed, isProd, mask } from '../plugins/alta-qa/scripts/common.mjs'
import { checkUrl, hide, hideCode, pageUrls, prepare, privateMap, resolverRules, waitCode } from '../plugins/alta-qa/scripts/browser.mjs'
import { parseSpec, quotes, refs } from '../plugins/alta-qa/scripts/spec.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')
const ROOT = join(REPO, 'plugins/alta-qa')
const KEY = 'TESTQA-7'
// Настоящая картинка 1×1: скриншотом плагин принимает только PNG, JPEG или WebP.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

const spec = ({ then = 'список раскрыт', screens = ['кнопка «Показать ещё» под списком', 'заголовок «Архив»'], extra = '' } = {}) => `# Спецификация: Проба

**Feature**: \`001-x\` · **Jira**: [${KEY}](https://j/browse/${KEY}) · **Статус**: Черновик · **Аналитик**: А

## Акторы

| Id | Актор | Человек / система | Что нужно |
|---|---|---|---|
| A-1 | Сотрудник | человек | смотреть |

## User Scenarios & Testing

### User Story 1 - Список

| | |
|---|---|
| **Кто** | Сотрудник (A-1) |

| № | Кто | Действие | Требования |
|---|---|---|---|
| 1 | Сотрудник | открывает | FR-001 |

| | Вместо шага | Условие → что происходит | Требования |
|---|---|---|---|
| Alt-1 | 1 | пусто | FR-002, BR-001 |

| | Дано | Когда | Тогда |
|---|---|---|---|
| AC | заявка | сотрудник раскрывает | ${then} |

| AC-Alt-1 | пустая заявка | сотрудник открывает | списка нет |

### Edge Cases

- Не затрагивается: нет

## Requirements

### Functional Requirements

- **FR-001**: Система ДОЛЖНА показать список.
- **FR-002**: Если пусто, то система ДОЛЖНА скрыть список.

### Бизнес-правила

| Id | Правило | Где | Источник |
|---|---|---|---|
| BR-001 | Пусто — нет слотов | US1 | новое |

### Нефункциональные требования

| Id | Категория | Требование | Как |
|---|---|---|---|
| NFR-001 | Аудит | Не затрагивается: просмотр | — |

## Изменения экранов

| Экран | Канал | Что меняется | Требования |
|---|---|---|---|
${screens.map((s) => `| SCR-x | Кабинет | ${s} | FR-001 |`).join('\n')}
${extra}
## Success Criteria

- **SC-001**: быстро
`

const PROFILE = {
  name: 'Проба', keys: ['TESTQA'], prod: ['prod.example'], stand: 'dev',
  apps: { web: { name: 'Сайт', browser: true }, admin: { name: 'Кабинет', browser: true }, mobile: { name: 'Телефон', browser: false, why: 'телефон' } },
  stands: { dev: { web: 'https://web.dev.example', admin: 'https://admin.dev.example' } },
}

const kase = (o = {}) => ({ id: 'US1-01', title: 'Раскрыть', covers: ['US1 AC', 'Экран-1'], app: 'admin', role: 'A-1 сотрудник', mode: 'browser', writes: false, pre: ['Вошёл'], steps: [{ do: 'Нажать', expect: 'видна кнопка «Показать ещё»' }], ...o })
const base = () => [kase(), kase({ id: 'US1-02', title: 'Пусто', covers: ['US1 AC-Alt-1', 'Экран-2'], mode: 'manual', why: 'проба', steps: [{ do: 'Открыть', expect: 'виден заголовок «Архив»' }] })]

function world() {
  const dir = mkdtempSync(join(tmpdir(), 'altaqa-'))
  const origin = join(dir, 'origin.git')
  const repo = join(dir, 'AISpecs')
  const env = { ...process.env, ALTA_QA_HOME: join(dir, 'home'), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] })
  execFileSync('git', ['init', '-q', '--bare', origin])
  execFileSync('git', ['init', '-q', '-b', 'master', repo])
  git('remote', 'add', 'origin', origin)
  mkdirSync(join(repo, '.specify/templates'), { recursive: true })
  writeFileSync(join(repo, '.specify/templates/spec-template.md'), 'x')
  const commit = (text, msg = 'm') => {
    if (text) { mkdirSync(join(repo, 'specs/001-x'), { recursive: true }); writeFileSync(join(repo, 'specs/001-x/spec.md'), text) }
    git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', msg)
  }
  commit(null)
  git('push', '-q', 'origin', 'master')
  const branch = (name, from) => git('checkout', '-q', '-B', name, from)
  const push = (name) => git('push', '-q', 'origin', name)
  const qa = (...a) => { const r = spawnSync('node', [join(ROOT, 'scripts/qa.mjs'), ...a], { encoding: 'utf8', env, cwd: repo }); return { code: r.status, out: r.stdout + r.stderr } }
  const task = join(dir, 'AltaQA', KEY)
  const cases = (list, excluded = []) => { mkdirSync(join(task, 'cases'), { recursive: true }); writeFileSync(join(task, 'cases/US1.json'), JSON.stringify({ cases: list, excluded })) }
  const result = (x) => { const f = join(dir, 'r.json'); writeFileSync(f, JSON.stringify(x)); return qa('set', KEY, '--from', f) }
  const profile = (p) => { const f = join(dir, 'profile.json'); writeFileSync(f, JSON.stringify(p)); return f }
  return { dir, repo, git, commit, branch, push, qa, task, cases, result, env, profile }
}

function ready(opts) {
  const w = world()
  w.branch(`feature/${KEY}-x-spec`, 'master'); w.commit(spec(opts)); w.push(`feature/${KEY}-x-spec`)
  w.git('checkout', '-q', 'master')
  assert.equal(w.qa('init', '--profile', w.profile(PROFILE)).code, 0)
  return w
}

test('разбор: разорванная таблица, «Не затрагивается», диапазоны, вложенные кавычки', () => {
  const s = parseSpec(spec())
  assert.deepEqual(s.items.filter((i) => i.kind === 'ac').map((i) => i.id), ['US1 AC', 'US1 AC-Alt-1'])
  assert.deepEqual(s.stories[0].actors, ['A-1'])
  assert.ok(s.items.find((i) => i.id === 'NFR-001').skip)
  assert.ok(s.items.find((i) => i.id === 'Edge-1').skip)
  assert.deepEqual(s.items.find((i) => i.id === 'US1 AC-Alt-1').refs.sort(), ['BR-001', 'FR-002'])
  assert.deepEqual(refs('BR-002–BR-004').sort(), ['BR-002', 'BR-003', 'BR-004'])
  assert.deepEqual(quotes('окно «Покинуть «Сайт»» и «Да»'), ['Покинуть «Сайт»', 'Да'])
})

test('find берёт новейшую редакцию из веток и не трогает рабочее дерево', () => {
  const w = ready()
  w.branch(`feature/${KEY}-x`, `feature/${KEY}-x-spec`); w.commit(spec({ then: 'новая редакция' })); w.push(`feature/${KEY}-x`)
  w.git('checkout', '-q', 'master')
  const r = w.qa('find', KEY)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, new RegExp(`Ветка feature/${KEY}-x,`))
  assert.match(readFileSync(join(w.task, 'spec.md'), 'utf8'), /новая редакция/)
  assert.equal(w.git('status', '--porcelain').trim(), '')
  assert.equal(w.git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'master')
})

test('find: разошедшиеся редакции — выбор за человеком', () => {
  const w = ready()
  w.branch(`feature/${KEY}-y`, 'master'); w.commit(spec({ then: 'другое' })); w.push(`feature/${KEY}-y`)
  const r = w.qa('find', KEY)
  assert.equal(r.code, 4, r.out)
  assert.equal(w.qa('find', KEY, '--ref', `feature/${KEY}-y`).code, 0)
  assert.equal(w.qa('find', 'TESTQA-70').code, 3)
})

test('build: дыры, выдуманный текст, чужие id, браузер для телефона', () => {
  const w = ready(); w.qa('find', KEY)
  w.cases([kase()])
  let r = w.qa('build', KEY)
  assert.equal(r.code, 1)
  assert.match(r.out, /Без кейса и без причины: .*US1 AC-Alt-1/)
  w.cases([...base(), kase({ id: 'US1-03', covers: ['FR-999'], app: 'mobile', role: 'A-9', steps: [{ do: 'x', expect: 'видно «Придумано»' }] })])
  r = w.qa('build', KEY)
  for (const re of [/нет «FR-999»/, /в браузере не проверить/, /A-9 нет в спеке/, /«Придумано» нет в спеке/]) assert.match(r.out, re)
  w.cases(base())
  r = w.qa('build', KEY)
  assert.equal(r.code, 0, r.out)
  assert.ok(existsSync(join(w.task, 'report.html')))
})

test('результат агента без скриншота и ручной кейс от агента не принимаются', () => {
  const w = ready(); w.qa('find', KEY); w.cases(base())
  assert.equal(w.qa('run', KEY).code, 0)
  assert.match(w.result({ id: 'US1-01', status: 'pass' }).out, /нет скриншота/)
  assert.match(w.result({ id: 'US1-02', status: 'pass' }).out, /закрывает тестировщик/)
  assert.match(w.result({ id: 'US1-01', status: 'fail', shots: [] }).out, /нужно seen/)
  writeFileSync(join(w.dir, 's.png'), PNG)
  assert.equal(w.result({ id: 'US1-01', status: 'pass', shots: ['s.png'] }).code, 0)
  const r = w.result({ id: 'US1-02', status: 'pass', by: 'tester' })
  assert.match(r.out, /ПРИНЯТО/)
  assert.ok(existsSync(join(w.task, 'runs/1/s.png')))
})

test('спека изменилась: устаревает только затронутое, строки экранов переезжают', () => {
  const w = ready(); w.qa('find', KEY); w.cases(base()); w.qa('run', KEY)
  w.git('checkout', '-q', `feature/${KEY}-x-spec`)
  w.commit(spec({ then: 'список раскрыт сразу', screens: ['новая строка', 'кнопка «Показать ещё» под списком', 'заголовок «Архив»'] })); w.push(`feature/${KEY}-x-spec`)
  const f = w.qa('find', KEY)
  assert.match(f.out, /новых строк 1, изменено 1, удалено 0/)
  const moved = JSON.parse(readFileSync(join(w.task, 'cases/US1.json'), 'utf8')).cases
  assert.deepEqual(moved.map((k) => k.covers[1]), ['Экран-2', 'Экран-3'])
  let b = w.qa('build', KEY)
  assert.match(b.out, /US1-01 устарел: в спеке изменилось US1 AC/)
  assert.doesNotMatch(b.out, /US1-02 устарел/)
  assert.match(b.out, /Без кейса и без причины: Экран-1/)
  assert.equal(w.qa('run', KEY).code, 1)
  moved[1].covers.push('Экран-1'); w.cases(moved)
  b = w.qa('confirm', KEY, 'US1-01')
  assert.equal(b.code, 0, b.out)
  assert.doesNotMatch(b.out, /устарел/)
})

test('правка кейса после проверки снимает результат', () => {
  const w = ready(); w.qa('find', KEY); w.cases(base()); w.qa('run', KEY)
  w.result({ id: 'US1-02', status: 'pass', by: 'tester' })
  const l = base(); l[1].steps[0].do = 'Открыть иначе'; w.cases(l)
  assert.match(w.qa('status', KEY).out, /Осталось вручную: US1-02/)
})

test('Jira: один дефект на причину, без личных данных, повторно не заводится', () => {
  const w = ready(); w.qa('find', KEY); w.cases(base()); w.qa('run', KEY)
  writeFileSync(join(w.dir, 's.png'), PNG)
  w.result([{ id: 'US1-01', status: 'fail', step: 1, seen: 'кнопки нет, тел. +7 900 000-00-00, a@example.com', defect: 'D1', title: 'Нет кнопки', shots: ['s.png'] }, { id: 'US1-02', status: 'fail', by: 'tester', seen: 'нет', defect: 'D1', title: 'Нет кнопки' }])
  let r = w.qa('jira', KEY)
  assert.match(r.out, /новый · D1\.md · \[TESTQA-7\] Нет кнопки/)
  const md = readFileSync(join(w.task, 'jira/D1.md'), 'utf8')
  assert.match(md, /\[телефон\].*\[email\]/)
  assert.doesNotMatch(md, /900/)
  assert.match(md, /Видно также в кейсах/)
  assert.match(readFileSync(join(w.task, 'jira/D1.wiki.txt'), 'utf8'), /^h3\. Шаги$/m)
  w.qa('jira-done', KEY, 'D1', 'TESTQA-8')
  r = w.qa('jira', KEY)
  assert.match(r.out, /✅ TESTQA-8 · D1\.md/)
})

test('повторный прогон только упавших', () => {
  const w = ready(); w.qa('find', KEY); w.cases(base()); w.qa('run', KEY)
  w.result([{ id: 'US1-01', status: 'blocked', seen: 'нет данных' }, { id: 'US1-02', status: 'pass', by: 'tester' }])
  assert.match(w.qa('run', KEY, '--only', 'failed').out, /Прогон 2 .*: 1 кейсов/)
  assert.match(w.result({ id: 'US1-02', status: 'pass', by: 'tester' }).out, /не входит в прогон 2/)
})

test('адреса: боевые закрыты, тестовые открыты по списку', () => {
  for (const h of ['prod.example', 'a.prod.example', 'gosuslugi.ru', 'esia.gosuslugi.ru']) assert.ok(isProd(h, [PROFILE]), h)
  for (const h of ['web.dev.example', 'card-test.prod.example', 'a.test.prod.example', 'x.test.gosuslugi.ru', 'contest.prod.example2', 'myprod.example']) assert.ok(!isProd(h, [PROFILE]), h)
  const c = { projects: { TESTQA: { stands: { test: { web: 'https://own.example' } } } } }
  assert.ok(isAllowed('web.dev.example', c, [PROFILE])); assert.ok(isAllowed('own.example', c, [PROFILE]))
  assert.ok(!isAllowed('example.com', c, [PROFILE])); assert.ok(isAllowed('localhost', { projects: {} }, []))
})

const CTX = { config: { projects: {} }, profiles: [PROFILE], cwd: '/w' }
const refuse = (argv, re) => assert.throws(() => prepare(argv, CTX), re, argv.join(' '))

test('qa browser: какие адреса и команды проходят', () => {
  assert.equal(prepare(['a', 'goto', 'https://web.dev.example/x?a=1&b=2'], CTX).args[0], 'https://web.dev.example/x?a=1&b=2')
  assert.equal(prepare(['a', 'open', '--headed', 'admin.dev.example'], CTX).args[1], 'https://admin.dev.example')
  for (const u of ['https://prod.example', 'PROD.example', 'https://a.prod.example/x', 'http://user@prod.example']) refuse(['a', 'goto', u], /боевой адрес/)
  refuse(['a', 'goto', 'https://example.com'], /нет в списке стендов/)
  refuse(['a', 'goto', 'https://web.dev.example@prod.example/'], /боевой адрес/)
  for (const u of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'chrome://version']) refuse(['a', 'goto', u], /не адрес/)
  for (const c of ['run-code', 'attach', 'kill-all', 'cookie-list', 'cookie-get', 'localstorage-list', 'request-headers', 'show']) refuse(['a', c], /закрыта/)
  for (const f of ['--config=x.json', '--profile=/p', '--persistent', '--cdp=chrome', '-s=other', '--extension=chrome']) refuse(['a', 'open', f], /закрыт/)
  refuse(['a', 'open', '--browser=firefox', 'https://web.dev.example'], /Chromium/)
  refuse(['A b', 'open'], /Формат/)
  assert.deepEqual(prepare(['a', 'fill', 'e5', 'https://zoom.example/j/1'], CTX).args, ['e5', 'https://zoom.example/j/1'])
  assert.deepEqual(prepare(['a', 'screenshot', '--filename=s/1.png'], CTX).args, ['--filename=/w/s/1.png'].map((x) => x.replace('/w/s/1.png', join('/w', 's/1.png'))))
})

test('qa browser: входы только из своей папки', () => {
  process.env.ALTA_QA_HOME = mkdtempSync(join(tmpdir(), 'altahome-'))
  try {
    const own = join(process.env.ALTA_QA_HOME, 'auth', 'P-dev-a.json')
    assert.equal(prepare(['a', 'state-load', 'P-dev-a.json'], CTX).args[0], own)
    assert.equal(prepare(['a', 'state-save', own], CTX).args[0], own)
    for (const f of ['../x.json', '/tmp/x.json', 'a.txt']) refuse(['a', 'state-save', f], /только в/)
    refuse(['a', 'state-save'], /один файл/)
  } finally { delete process.env.ALTA_QA_HOME }
})

test('запрет боевых доменов в самом браузере, тестовые поддомены открыты', () => {
  const p = { ...PROFILE, stands: { dev: { web: 'https://card-test.prod.example' } } }
  const r = resolverRules([p], { projects: {} })
  assert.match(r, /MAP prod\.example ~NOTFOUND, MAP \*\.prod\.example ~NOTFOUND/)
  assert.match(r, /EXCLUDE card-test\.prod\.example/)
  assert.match(r, /MAP \*\.gosuslugi\.ru ~NOTFOUND/)
})

test('секреты не попадают в вывод, адреса вкладок читаются', () => {
  const h = hide('Cookie: a=1\n- authorization: Bearer xyz\nhttps://s/cb?code=abc&x=1\neyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.sig')
  for (const s of ['a=1', 'xyz', 'abc', 'eyJ']) assert.ok(!h.includes(s), s)
  assert.ok(h.includes('x=1'))
  assert.deepEqual(pageUrls('### Page\n- Page URL: https://web.dev.example/\n### Open tabs\n- 0: (current) [Т](https://web.dev.example/)\n- 1: [Х](https://prod.example/a)\n- 2: [p](about:blank)\n'), ['https://web.dev.example/', 'https://web.dev.example/', 'https://prod.example/a'])
})

test('qa browser: если страница всё же на боевом адресе, браузер закрывается', () => {
  const w = ready()
  const fake = join(w.dir, 'fake.mjs'); const log = join(w.dir, 'log')
  writeFileSync(fake, `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(' ') + ' @' + process.cwd() + '\\n'); if (process.argv.includes('click')) console.log('### Page\\n- Page URL: https://prod.example/x'); else console.log('### Page\\n- Page URL: https://web.dev.example/')`)
  const run = (...a) => { const r = spawnSync('node', [join(ROOT, 'scripts/qa.mjs'), 'browser', ...a], { encoding: 'utf8', env: { ...w.env, ALTA_QA_PLAYWRIGHT: fake, PLAYWRIGHT_MCP_IGNORE_HTTPS_ERRORS: '1' }, cwd: w.repo }); return { code: r.status, out: r.stdout + r.stderr } }
  assert.equal(run('a', 'open', 'https://web.dev.example').code, 0)
  const r = run('a', 'click', 'e1')
  assert.equal(r.code, 2); assert.match(r.out, /боевом адресе prod\.example/)
  const l = readFileSync(log, 'utf8')
  assert.match(l, /-s=alta-a open --config=.*browser\.json https:\/\/web\.dev\.example/)
  assert.match(l, /-s=alta-a close/)
  assert.match(l, /home.work$/m)
  assert.equal(run('a', 'goto', 'https://prod.example').code, 2)
})

test('хук: обход закрыт, непонятное не пропускается', () => {
  const w = ready()
  const raw = (input, tool) => spawnSync('node', [join(ROOT, 'hooks/guard.mjs'), tool], { input, encoding: 'utf8', env: w.env })
  const hook = (command) => raw(JSON.stringify({ tool_input: { command } }), 'claude').status
  assert.equal(hook('playwright-cli -s=alta-a open https://web.dev.example'), 2)
  assert.equal(hook('playwright-cli open https://prod.example'), 2)
  assert.equal(hook('ls && npx playwright cli goto a.prod.example'), 2)
  assert.equal(hook('playwright-cli -s=other goto https://example.com'), 0)
  assert.equal(hook('curl https://prod.example'), 0)
  assert.equal(raw('{"tool_input": playwright-cli', 'claude').status, 2)
  assert.equal(raw('мусор', 'claude').status, 0)
  const c = raw('\uFEFF' + JSON.stringify({ command: 'playwright-cli open https://prod.example' }), 'cursor')
  assert.equal(JSON.parse(c.stdout).permission, 'deny')
  assert.equal(JSON.parse(raw(JSON.stringify({ command: 'ls' }), 'cursor').stdout).permission, 'allow')
})

test('боевой адрес не добавить как стенд, результаты не положить в AISpecs', () => {
  const w = ready()
  assert.equal(w.qa('stand', 'prod', 'web', 'https://prod.example').code, 1)
  assert.equal(w.qa('stand', 'test', 'mobile', 'https://m.example').code, 1)
  assert.equal(w.qa('stand', 'test', 'web', 'https://card-test.prod.example').code, 0)
  assert.match(w.qa('profile').out, /card-test\.prod\.example/)
  assert.equal(w.qa('init', '--results', join(w.repo, 'qa')).code, 1)
})

test('профиль: что не годится', () => {
  assert.deepEqual(checkProfile(PROFILE), [])
  const bad = (o) => checkProfile({ ...PROFILE, ...o }).join('; ')
  assert.match(bad({ prod: [] }), /нечем защитить/)
  assert.match(bad({ prod: ['https://prod.example/'] }), /домен без https/)
  assert.match(bad({ stands: { dev: { web: 'https://www.prod.example' } } }), /боевой адрес/)
  assert.match(bad({ stands: { dev: { mobile: 'https://m.dev.example' } } }), /не браузерное/)
  assert.match(bad({ stands: { dev: { nope: 'https://m.dev.example' } } }), /нет в apps/)
  assert.match(bad({ keys: ['a b'] }), /keys/)
  assert.ok(checkProfile(PROFILE_TEMPLATE).length, 'незаполненная заготовка не проходит')
})

test('без профиля проект не подключить, чужой ключ не открыть', () => {
  const w = world()
  assert.match(w.qa('init').out, /Укажите файл профиля/)
  assert.match(w.qa('status', KEY).out, /ещё не подключён/)
  assert.equal(w.qa('init', '--profile', w.profile(PROFILE)).code, 0)
  assert.match(w.qa('status', 'OTHER-1').out, /Проекта с ключом OTHER нет/)
})

test('профиль из репозитория спек главнее файла и обновляется сам', () => {
  const w = world()
  const put = (p) => { w.git('checkout', '-q', 'master'); writeFileSync(join(w.repo, '.specify/alta-qa.json'), JSON.stringify(p)); w.commit(null); w.push('master') }
  put(PROFILE)
  w.branch(`feature/${KEY}-x-spec`, 'master'); w.commit(spec()); w.push(`feature/${KEY}-x-spec`)
  assert.match(w.qa('init').out, /профиль из репозитория спек/)
  put({ ...PROFILE, name: 'Новое имя' })
  assert.match(w.qa('find', KEY).out, /Профиль проекта обновлён/)
  assert.match(w.qa('profile').out, /Новое имя/)
  put({ ...PROFILE, prod: [] })
  assert.match(w.qa('find', KEY).out, /нечем защитить/)
})

test('два проекта: ключ выбирает свой, общий ключ не занять', () => {
  const w = ready()
  const two = world()
  const second = join(w.dir, 'two'); mkdirSync(second)
  execFileSync('cp', ['-R', two.repo, join(second, 'AISpecs')])
  const other = { ...PROFILE, name: 'Второй', keys: ['SHOP'], prod: ['shop-prod.example'], stands: { dev: { web: 'https://shop.dev.example' } } }
  assert.equal(w.qa('init', '--aispecs', join(second, 'AISpecs'), '--profile', w.profile(other)).code, 0)
  assert.match(w.qa('profile').out, /несколько проектов: TESTQA, SHOP/)
  assert.match(w.qa('profile', 'SHOP-5').out, /"Второй"/)
  assert.match(w.qa('profile', `${KEY}`).out, /"Проба"/)
  assert.equal(w.qa('find', KEY).code, 0)
  const both = [PROFILE, other]
  assert.equal(checkUrl('https://shop.dev.example', { projects: {} }, both), 'https://shop.dev.example')
  assert.throws(() => checkUrl('https://shop-prod.example', { projects: {} }, both), /боевой/)
  assert.match(w.qa('init', '--aispecs', join(second, 'AISpecs'), '--profile', w.profile({ ...other, keys: ['NEW', 'TESTQA'] })).out, /уже занят/)
})

test('личные данные скрываются, номера заявок и id остаются', () => {
  assert.equal(mask('СНИЛС 112-233-445 95, заявка 10245'), 'СНИЛС [СНИЛС], заявка 10245')
  assert.equal(mask('01234567890'), '[номер]')
  assert.equal(mask('0a1b2c3d-1111-7222-9333-444455556666'), '0a1b2c3d-1111-7222-9333-444455556666')
  assert.equal(mask('12.11.2026 10:00'), '12.11.2026 10:00')
})

test('три инструмента: версии одинаковые, файлы из манифестов на месте, в инструкциях нет привязки к одному', () => {
  const j = (p) => JSON.parse(readFileSync(join(REPO, p), 'utf8'))
  const m = ['.claude-plugin', '.cursor-plugin', '.codex-plugin'].map((d) => j(`plugins/alta-qa/${d}/plugin.json`))
  assert.equal(new Set(m.map((x) => `${x.name}@${x.version}`)).size, 1)
  for (const x of m) for (const k of ['skills', 'agents', 'hooks']) if (x[k]) assert.ok(existsSync(join(ROOT, x[k])), x[k])
  for (const p of ['.claude-plugin/marketplace.json', '.cursor-plugin/marketplace.json', '.agents/plugins/marketplace.json']) {
    const s = j(p).plugins[0].source
    assert.ok(existsSync(join(REPO, s.path ?? s, 'skills')), p)
  }
  for (const s of readdirSync(join(ROOT, 'skills'))) {
    const t = readFileSync(join(ROOT, 'skills', s, 'SKILL.md'), 'utf8')
    assert.match(t, new RegExp(`^---\\nname: ${s}\\n`))
    assert.doesNotMatch(t, /PLUGIN_ROOT|playwright-cli -s/)
    for (const r of t.matchAll(/`(references\/[\w-]+\.md)`/g)) assert.ok(existsSync(join(ROOT, 'skills', s, r[1])), r[1])
  }
})

test('установщик: Cursor ставится и обновляется, чужую папку не трогает', () => {
  const dir = mkdtempSync(join(tmpdir(), 'altainst-'))
  mkdirSync(join(dir, '.cursor'))
  const env = { ...process.env, HOME: dir, USERPROFILE: dir }
  const go = (...a) => { const r = spawnSync('node', [join(REPO, 'install.mjs'), ...a], { encoding: 'utf8', env }); return { code: r.status, out: r.stdout + r.stderr } }
  const at = join(dir, '.cursor/plugins/local/alta-qa')
  assert.equal(go('--check', '--only', 'cursor').code, 0); assert.ok(!existsSync(at))
  assert.equal(go('--only', 'cursor').code, 0)
  assert.equal(spawnSync('node', [join(at, 'scripts/qa.mjs')], { encoding: 'utf8' }).status, 0)
  writeFileSync(join(at, 'old.txt'), 'x')
  assert.equal(go('--only', 'cursor').code, 0); assert.ok(!existsSync(join(at, 'old.txt')))
  writeFileSync(join(at, '.cursor-plugin/plugin.json'), '{"name":"other"}')
  assert.match(go('--only', 'cursor').out, /не трогаю/)
  assert.equal(go('--only', 'vim').code, 1)
})

// Поддельная страница: состояние задаётся временем от старта.
function fakePage(state) {
  const t0 = Date.now()
  const at = () => state(Date.now() - t0)
  return {
    requests: async () => Array.from({ length: at().pending ?? 0 }, () => ({ resourceType: () => 'fetch', timing: () => ({ responseEnd: -1, startTime: Date.now() }), failure: () => null })),
    evaluate: async () => { const s = at(); return { text: s.text, busy: s.busy ?? 0, ready: 'complete' } },
    waitForTimeout: (ms) => new Promise((r) => setTimeout(r, ms / 10)),
  }
}
const runWait = (o, state) => new Function(`return ${waitCode({ timeout: 1500, loading: '.x', ...o })}`)()(fakePage(state))

test('wait: медленная загрузка не выдаётся за готовую страницу', async () => {
  let r = await runWait({ text: 'Архив' }, (ms) => ({ text: ms > 500 ? 'Список Архив' : 'Список', pending: ms > 500 ? 0 : 1 }))
  assert.ok(r.ok); assert.ok(r.ms >= 500)
  r = await runWait({ text: 'Архив', gone: true }, (ms) => ({ text: ms > 500 ? 'Список Архив' : 'Список', pending: ms > 500 ? 0 : 1 }))
  assert.equal(r.ok, false); assert.equal(r.loaded, true)
  r = await runWait({ text: 'Архив', gone: true }, () => ({ text: 'Список', busy: 1 }))
  assert.equal(r.ok, false); assert.equal(r.loaded, false); assert.match(r.why, /индикатор/)
  r = await runWait({ text: 'Архив', gone: true }, () => ({ text: 'Список', pending: 2 }))
  assert.equal(r.ok, false); assert.match(r.why, /идут запросы: 2/)
  r = await runWait({}, (ms) => ({ text: String(ms) }))
  assert.equal(r.ok, false); assert.match(r.why, /меняется/)
  r = await runWait({ text: 'два слова' }, () => ({ text: 'вот два\u00a0 слова' }))
  assert.ok(r.ok)
})

test('wait: формат команды', () => {
  assert.deepEqual(prepare(['a', 'wait', 'Два слова', '--gone', '--timeout=5'], CTX).args, ['Два слова', '--gone', '--timeout=5'])
  refuse(['a', 'wait', 'два', 'слова'], /кавычки/)
  refuse(['a', 'wait', '--gone'], /какой текст/)
  refuse(['a', 'wait', '--forever'], /непонятно/)
})

test('скриншоты: что скрывать, берётся из профиля по адресу стенда', () => {
  const p = { ...PROFILE, apps: { ...PROFILE.apps, admin: { ...PROFILE.apps.admin, private: ['.fio'] } } }
  assert.deepEqual(privateMap([p], { projects: { TESTQA: { stands: { t: { admin: 'https://adm.test.example' } } } } }), { 'admin.dev.example': ['.fio'], 'adm.test.example': ['.fio'] })
  assert.match(hideCode({ a: ['.fio'] }, true), /opacity/)
  assert.match(checkProfile({ ...PROFILE, apps: { admin: { name: 'К', browser: true, private: '.fio' } } }).join(), /private/)
})

test('qa browser: действие ждёт загрузку и отдаёт один свежий снимок, снимок без скрытия не делается', () => {
  const w = ready()
  const p = { ...PROFILE, apps: { ...PROFILE.apps, admin: { ...PROFILE.apps.admin, private: ['.fio'] } } }
  assert.equal(w.qa('init', '--profile', w.profile(p)).code, 0)
  const fake = join(w.dir, 'fake.mjs'); const log = join(w.dir, 'log'); const mode = join(w.dir, 'mode')
  writeFileSync(mode, 'ok')
  writeFileSync(fake, `import { appendFileSync, readFileSync } from 'node:fs'
const a = process.argv.slice(2); const m = readFileSync(${JSON.stringify(mode)}, 'utf8')
appendFileSync(${JSON.stringify(log)}, a.filter((x) => x !== '--raw')[1] + '\\n')
if (a.includes('run-code')) { const c = a.at(-1); if (m === 'dead') process.exit(1); console.log(JSON.stringify(c.includes('altaQa') ? { known: true, hidden: 1 } : m === 'slow' ? { ok: false, ms: 20000, why: 'идут запросы: 1' } : { ok: true, ms: 900 })) }
else if (a.includes('snapshot')) console.log('### Page\\n- Page URL: https://admin.dev.example/new\\n### Snapshot\\n- [Snapshot](./snapshot-a.yml)')
else console.log('### Page\\n- Page URL: https://admin.dev.example/old\\n### Snapshot\\nСТАРЫЙ СНИМОК\\n### Ran Playwright code\\nx')`)
  const run = (...x) => { writeFileSync(log, ''); const r = spawnSync('node', [join(ROOT, 'scripts/qa.mjs'), 'browser', 'a', ...x], { encoding: 'utf8', env: { ...w.env, ALTA_QA_PLAYWRIGHT: fake }, cwd: w.repo }); return { code: r.status, out: r.stdout + r.stderr, log: readFileSync(log, 'utf8').trim().split('\n') } }
  let r = run('click', 'e1')
  assert.equal(r.code, 0); assert.doesNotMatch(r.out, /СТАРЫЙ|\/old/); assert.match(r.out, /\/new/); assert.match(r.out, /загрузилась за 0\.9/); assert.match(r.out, /\]\(.*home.work.snapshot-a\.yml\)/)
  assert.deepEqual(r.log, ['click', 'run-code', 'snapshot'])
  r = run('screenshot', '--filename=x.png')
  assert.match(r.out, /Скрыто личное: 1/); assert.deepEqual(r.log, ['run-code', 'run-code', 'screenshot', 'run-code'])
  writeFileSync(mode, 'slow')
  assert.match(run('click', 'e1').out, /не успокоилась.*делать нельзя/)
  r = run('wait', 'Архив', '--gone'); assert.equal(r.code, 3); assert.match(r.out, /делать нельзя/)
  writeFileSync(mode, 'dead')
  r = run('screenshot'); assert.equal(r.code, 2); assert.match(r.out, /Снимок не сделан/); assert.ok(!r.log.includes('screenshot'))
})

// Запуск нескольких команд одновременно, как это делают параллельные субагенты.
const together = (w, list) => Promise.all(list.map((a) => new Promise((ok) => {
  const p = spawn('node', [join(ROOT, 'scripts/qa.mjs'), ...a], { env: w.env, cwd: w.repo })
  let out = ''
  p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { out += d })
  p.on('close', (code) => ok({ code, out }))
})))

test('параллельные build не падают и не оставляют временных файлов', async () => {
  const w = ready(); w.qa('find', KEY); w.cases(base())
  for (let round = 0; round < 4; round++) {
    const r = await together(w, Array.from({ length: 6 }, () => ['build', KEY]))
    for (const x of r) assert.equal(x.code, 0, x.out)
  }
  assert.deepEqual(readdirSync(w.task).filter((f) => f.endsWith('.tmp') || f === '.qa-lock'), [])
  JSON.parse(readFileSync(join(w.task, 'lock.json'), 'utf8'))
})

test('check: проверяет только свои файлы, ничего не пишет, недописанный чужой файл пропускает', () => {
  const w = ready(); w.qa('find', KEY)
  mkdirSync(join(w.task, 'cases'), { recursive: true })
  writeFileSync(join(w.task, 'cases/US1.json'), JSON.stringify({ cases: [kase({ covers: ['FR-999'] })] }))
  writeFileSync(join(w.task, 'cases/SCR.json'), '{"cases": [ {"id": "SCR-01", "ti')
  let r = w.qa('check', KEY, '--files', 'US1.json')
  assert.equal(r.code, 1); assert.match(r.out, /нет «FR-999»/); assert.match(r.out, /Пропущены чужие файлы.*SCR\.json/)
  assert.ok(!existsSync(join(w.task, 'lock.json'))); assert.ok(!existsSync(join(w.task, 'report.html')))
  writeFileSync(join(w.task, 'cases/US1.json'), JSON.stringify({ cases: [kase()] }))
  r = w.qa('check', KEY, '--files', 'US1.json')
  assert.equal(r.code, 0, r.out); assert.match(r.out, /без проверки .*US1 AC-Alt-1/)
  assert.match(w.qa('check', KEY, '--files', 'SCR.json').out, /cases\/SCR\.json: не JSON/)
  writeFileSync(join(w.task, 'cases/SCR.json'), JSON.stringify({ cases: [kase({ id: 'US1-01' })] }))
  assert.match(w.qa('check', KEY, '--files', 'SCR.json').out, /такой id есть и в US1\.json/)
  assert.equal(w.qa('check', KEY).code, 1)
})

test('одновременная запись результатов: ни один не теряется, брошенный замок снимается', async () => {
  const w = ready(); w.qa('find', KEY); w.cases(base()); w.qa('run', KEY)
  const f1 = join(w.dir, 'r1.json'); const f2 = join(w.dir, 'r2.json')
  writeFileSync(f1, JSON.stringify({ id: 'US1-01', status: 'blocked', seen: 'нет данных' }))
  writeFileSync(f2, JSON.stringify({ id: 'US1-02', status: 'pass', by: 'tester' }))
  const r = await together(w, [['set', KEY, '--from', f1], ['set', KEY, '--from', f2], ['status', KEY], ['build', KEY]])
  for (const x of r) assert.equal(x.code, 0, x.out)
  const res = JSON.parse(readFileSync(join(w.task, 'runs.json'), 'utf8'))[0].results
  assert.equal(res['US1-01'].status, 'blocked'); assert.equal(res['US1-02'].status, 'pass')
  mkdirSync(join(w.task, '.qa-lock'))
  const old = new Date(Date.now() - 5 * 60000)
  utimesSync(join(w.task, '.qa-lock'), old, old)
  assert.equal(w.qa('build', KEY).code, 0)
})

// Отдельный процесс, который берёт замок папки и делает что скажут.
const COMMON = join(ROOT, 'scripts/common.mjs')
const holder = (dir, code, env = {}) => spawn('node', ['--input-type=module', '-e', `import { lockDir } from ${JSON.stringify(COMMON)}; const dir = ${JSON.stringify(dir)}; lockDir(dir); ${code}`], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
const done = (p) => new Promise((ok) => { let out = ''; p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { out += d }); p.on('close', (code, sig) => ok({ code, sig, out })) })
const deadPid = () => { const p = spawnSync('node', ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }); return +p.stdout.trim() }
const until = async (f, ms = 5000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) return false; await new Promise((r) => setTimeout(r, 50)) } return true }

test('замок: владельца нет — команда идёт сразу, живой владелец замок не теряет', async () => {
  const w = ready(); w.qa('find', KEY); w.cases(base())
  const lock = join(w.task, '.qa-lock')
  mkdirSync(lock); writeFileSync(join(lock, 'pid'), String(deadPid()))
  let t = Date.now(); let r = w.qa('build', KEY)
  assert.equal(r.code, 0, r.out); assert.ok(Date.now() - t < 5000)
  assert.ok(!existsSync(lock))
  const owner = holder(w.task, 'setTimeout(() => {}, 4000)'); const end = done(owner)
  assert.ok(await until(() => existsSync(join(lock, 'pid'))))
  const old = new Date(Date.now() - 60 * 60000); utimesSync(lock, old, old)
  const env = { ...w.env, ALTA_QA_LOCK_WAIT: '1500' }
  r = spawnSync('node', [join(ROOT, 'scripts/qa.mjs'), 'build', KEY], { encoding: 'utf8', env, cwd: w.repo })
  assert.equal(r.status, 6); assert.match(r.stderr, new RegExp(`процесс ${owner.pid}`))
  assert.equal(readFileSync(join(lock, 'pid'), 'utf8'), String(owner.pid))
  await end
  assert.ok(!existsSync(lock))
})

test('замок: при выходе процесс убирает только свой; Ctrl+C освобождает сразу', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'altalock-'))
  const lock = join(dir, '.qa-lock')
  const a = holder(dir, `setTimeout(() => {}, 1500)`); const endA = done(a)
  assert.ok(await until(() => existsSync(join(lock, 'pid'))))
  writeFileSync(join(lock, 'pid'), String(process.pid))
  await endA
  assert.equal(readFileSync(join(lock, 'pid'), 'utf8'), String(process.pid), 'чужой замок не тронут')
  rmSync(lock, { recursive: true })
  for (const sig of ['SIGINT', 'SIGTERM']) {
    const b = holder(dir, `setTimeout(() => {}, 30000)`); const endB = done(b)
    assert.ok(await until(() => existsSync(join(lock, 'pid'))))
    b.kill(sig)
    const r = await endB
    assert.ok(!existsSync(lock), `${sig}: замок снят`); assert.notEqual(r.code, 0)
  }
})

test('замок: брошенный снимают несколько процессов разом, но владеет всегда один', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'altalock-'))
  const lock = join(dir, '.qa-lock'); const log = join(dir, 'log')
  mkdirSync(lock); writeFileSync(join(lock, 'pid'), String(deadPid()))
  const code = `const fs = await import('node:fs'); fs.appendFileSync(${JSON.stringify(log)}, 'in ' + process.pid + '\\n'); const t = Date.now(); while (Date.now() - t < 120) {} fs.appendFileSync(${JSON.stringify(log)}, 'out ' + process.pid + '\\n')`
  const r = await Promise.all(Array.from({ length: 8 }, () => done(holder(dir, code))))
  for (const x of r) assert.equal(x.code, 0, x.out)
  const lines = readFileSync(log, 'utf8').trim().split('\n')
  assert.equal(lines.length, 16)
  for (let i = 0; i < lines.length; i += 2) {
    assert.match(lines[i], /^in /); assert.equal(lines[i + 1], lines[i].replace('in', 'out'), 'два владельца одновременно')
  }
  assert.ok(!existsSync(lock)); assert.ok(!existsSync(`${lock}.break`))
})

test('файлы кейсов: чужой неверный пропускается, свой неверный — ошибка с именем, build без трассировки', () => {
  const w = ready(); w.qa('find', KEY); w.cases(base())
  const other = join(w.task, 'cases/SCR.json')
  for (const bad of ['{"cases":{}}', '{"cases":[null]}', '[1,2]', '{"excluded":"x"}']) {
    writeFileSync(other, bad)
    let r = w.qa('check', KEY, '--files', 'US1.json')
    assert.equal(r.code, 0, `${bad}: ${r.out}`); assert.match(r.out, /Пропущены чужие файлы.*SCR\.json/)
    r = w.qa('check', KEY, '--files', 'SCR.json')
    assert.equal(r.code, 1); assert.match(r.out, /cases\/SCR\.json: /); assert.doesNotMatch(r.out, /Ошибка плагина|at loadCases/)
    r = w.qa('build', KEY)
    assert.equal(r.code, 1); assert.match(r.out, /cases\/SCR\.json: /); assert.doesNotMatch(r.out, /Ошибка плагина|at loadCases/)
  }
  writeFileSync(other, '{"cases":[]}')
  assert.equal(w.qa('build', KEY).code, 0)
})

test('0.4.4: неверные типы полей — понятная ошибка с файлом и полем, а не трассировка', () => {
  const w = ready(); w.qa('find', KEY); w.cases(base())
  const other = join(w.task, 'cases/SCR.json')
  for (const [bad, field] of [['{"cases":[{"id":7}]}', 'id'], ['{"cases":[{"id":"SCR-01","covers":{"a":1}}]}', 'covers'], ['{"cases":[{"id":"SCR-01","steps":"x"}]}', 'steps'], ['{"cases":[{"id":"SCR-01","steps":[{"do":5}]}]}', 'steps'], ['{"cases":[{"id":"SCR-01","pre":"вошёл"}]}', 'pre'], ['{"excluded":[{"id":"FR-001","reason":3}]}', 'reason']]) {
    writeFileSync(other, bad)
    let r = w.qa('check', KEY, '--files', 'US1.json')
    assert.equal(r.code, 0, `${bad}: ${r.out}`); assert.match(r.out, new RegExp(`Пропущены чужие файлы.*поле «${field}»`))
    for (const cmd of [['check', KEY, '--files', 'SCR.json'], ['build', KEY]]) {
      r = w.qa(...cmd)
      assert.equal(r.code, 1); assert.match(r.out, new RegExp(`cases/SCR\\.json: .*поле «${field}»`)); assert.doesNotMatch(r.out, /Ошибка плагина|TypeError/)
    }
  }
})

test('0.4.4: боевой домен со словом qa или dev в имени защищён, тестовые поддомены — нет', () => {
  const p = [{ prod: ['qa-bank.example', 'dev.example', 'kray.example'] }]
  for (const h of ['qa-bank.example', 'www.qa-bank.example', 'dev.example', 'api.dev.example', 'kray.example']) assert.ok(isProd(h, p), h)
  for (const h of ['test.qa-bank.example', 'card-test.kray.example', 'a.stage.dev.example', 'x.test.gosuslugi.ru']) assert.ok(!isProd(h, p), h)
  const w = ready()
  writeFileSync(join(w.dir, 'p2.json'), JSON.stringify({ ...PROFILE, prod: ['qa-bank.example'] }))
  assert.equal(w.qa('init', '--profile', join(w.dir, 'p2.json')).code, 0)
  assert.match(w.qa('stand', 'x', 'web', 'https://qa-bank.example').out, /боевой адрес/)
  const rules = resolverRules([{ ...PROFILE, prod: ['qa-bank.example'], stands: { d: { web: 'https://qa-bank.example' } } }], { projects: {} })
  assert.match(rules, /MAP qa-bank\.example ~NOTFOUND/); assert.doesNotMatch(rules, /EXCLUDE qa-bank\.example/)
})

test('0.4.4: хук ловит npx @playwright/cli и запуск через .js', () => {
  const w = ready()
  const hook = (command) => spawnSync('node', [join(ROOT, 'hooks/guard.mjs'), 'claude'], { input: JSON.stringify({ tool_input: { command } }), encoding: 'utf8', env: w.env }).status
  const pkg = ['@', 'playwright/cli'].join('')
  for (const c of [`npx ${pkg} open https://prod.example`, `pnpm dlx ${pkg} goto prod.example`, `node /x/node_modules/${pkg}/playwright-cli.js open https://prod.example`, `npx ${pkg} -s=${'alta'}-a snapshot`]) assert.equal(hook(c), 2, c)
  assert.equal(hook(`npx ${pkg} -s=mine goto https://example.com`), 0)
})

test('0.4.4: скриншотом может быть только картинка не из папки входов; при пропавшем снимке результат не пишется', () => {
  const w = ready(); w.qa('find', KEY); w.cases(base()); w.qa('run', KEY)
  writeFileSync(join(w.dir, 's.png'), PNG); writeFileSync(join(w.dir, 'fake.png'), 'не картинка'); writeFileSync(join(w.dir, 'state.json'), '{}')
  mkdirSync(join(w.env.ALTA_QA_HOME, 'auth'), { recursive: true }); writeFileSync(join(w.env.ALTA_QA_HOME, 'auth', 'TESTQA-dev-a.png'), PNG)
  const res = (shots) => w.result({ id: 'US1-01', status: 'pass', shots })
  assert.match(res(['state.json']).out, /не картинка/)
  assert.match(res(['fake.png']).out, /не картинка/)
  assert.match(res([join(w.env.ALTA_QA_HOME, 'auth', 'TESTQA-dev-a.png')]).out, /папке с входами/)
  assert.match(res(['s.png', 'missing.png']).out, /нет скриншота/)
  assert.equal(JSON.parse(readFileSync(join(w.task, 'runs.json'), 'utf8'))[0].results['US1-01'].status, 'todo', 'результат с пропавшим снимком не записан')
  assert.equal(res(['s.png']).code, 0)
})

test('0.4.4: upload не загружает входы и ключи', () => {
  process.env.ALTA_QA_HOME = mkdtempSync(join(tmpdir(), 'altahome-'))
  try {
    for (const f of [join(process.env.ALTA_QA_HOME, 'auth', 'x.json'), join(homedir(), '.ssh', 'id_ed25519'), '/w/deploy.pem', '/w/.env', '/w/.env.local']) refuse(['a', 'upload', f], /учётные данные/)
    assert.deepEqual(prepare(['a', 'upload', 'docs/заявка.pdf'], CTX).args, [join('/w', 'docs/заявка.pdf')])
  } finally { delete process.env.ALTA_QA_HOME }
})

test('0.4.4: без spec.md — подсказка, не трассировка; срок ожидания соблюдается и при снятии брошенной блокировки', () => {
  const w = ready(); w.qa('find', KEY); w.cases(base())
  rmSync(join(w.task, 'spec.md'))
  for (const cmd of [['check', KEY, '--files', 'US1.json'], ['build', KEY]]) { const r = w.qa(...cmd); assert.equal(r.code, 2); assert.match(r.out, /выполните find/) }
  w.qa('find', KEY)
  const lock = join(w.task, '.qa-lock')
  mkdirSync(lock); writeFileSync(join(lock, 'pid'), String(deadPid())); mkdirSync(`${lock}.break`)
  const t = Date.now()
  const r = spawnSync('node', [join(ROOT, 'scripts/qa.mjs'), 'build', KEY], { encoding: 'utf8', env: { ...w.env, ALTA_QA_LOCK_WAIT: '300' }, cwd: w.repo })
  assert.equal(r.status, 6, r.stderr); assert.ok(Date.now() - t < 4000)
  rmSync(`${lock}.break`, { recursive: true })
  assert.equal(w.qa('build', KEY).code, 0)
})

test('0.4.5: справка браузера, сообщение о закрытии, тише про личные данные', () => {
  const w = ready()
  const run = (...a) => { const r = spawnSync('node', [join(ROOT, 'scripts/qa.mjs'), 'browser', ...a], { encoding: 'utf8', env: { ...w.env, ALTA_QA_PLAYWRIGHT: fake }, cwd: w.repo }); return { code: r.status, out: r.stdout + r.stderr } }
  const fake = join(w.dir, 'fake.mjs')
  writeFileSync(fake, `const a = process.argv.slice(2); if (a.includes('run-code')) console.log(JSON.stringify(a.at(-1).includes('altaQa') ? { known: true, hidden: 0 } : { ok: true, ms: 500 })); else console.log('### Page\\n- Page URL: https://web.dev.example/')`)
  for (const h of [[], ['--help'], ['guest', '--help']]) { const r = run(...h); assert.equal(r.code, 0); assert.match(r.out, /Ожидание +wait/); assert.match(r.out, /state-load/) }
  assert.match(run('guest').out, /browser --help/)
  assert.match(run('guest', 'run-code', 'x').out, /закрыта\. Список команд: browser --help/)
  assert.match(run('guest', 'close').out, /Браузер роли «guest» закрыт/)
  const p = { ...PROFILE, apps: { ...PROFILE.apps, web: { ...PROFILE.apps.web, private: ['.fio'] } } }
  w.qa('init', '--profile', w.profile(p))
  const r = run('guest', 'screenshot', '--filename=x.png')
  assert.match(r.out, /Блоков с личными данными из профиля на странице нет/); assert.doesNotMatch(r.out, /⚠️/)
})

test('0.4.5: исключать критерии успеха не нужно — предупреждение', () => {
  const w = ready(); w.qa('find', KEY); w.cases(base(), [{ id: 'SC-001', reason: 'измеряется метриками' }])
  const r = w.qa('build', KEY)
  assert.equal(r.code, 0, r.out); assert.match(r.out, /excluded «SC-001» лишний: .*критерии успеха/)
})
