// Разбор spec.md по шаблону AISpecs. Без зависимостей: на Windows, macOS и Linux хватает Node.
import { createHash } from 'node:crypto'

// Сравнение текста без учёта разметки: жирный шрифт, ссылки, код, ё, пробелы.
export function norm(s) {
  return String(s ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*`_]/g, '')
    .replace(/ё/g, 'е').replace(/Ё/g, 'Е')
    .replace(/[ \s]+/g, ' ')
    .trim()
}

export const hash = (s) => createHash('sha1').update(norm(s)).digest('hex').slice(0, 10)

const clean = (s) => String(s ?? '').replace(/<br\s*\/?>/gi, ' ').replace(/\*\*/g, '').trim()

// Делит строку таблицы по «|», не трогая \| и текст в обратных кавычках.
export function cells(line) {
  const out = []
  let cur = ''
  let code = false
  const t = line.trim().replace(/^\|/, '').replace(/\|\s*$/, '')
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (c === '\\' && t[i + 1] === '|') { cur += '|'; i++; continue }
    if (c === '`') code = !code
    if (c === '|' && !code) { out.push(cur.trim()); cur = ''; continue }
    cur += c
  }
  out.push(cur.trim())
  return out
}

function tables(text) {
  const res = []
  let cur = null
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\|/.test(line)) (cur ??= []).push(cells(line))
    else if (cur) { res.push(cur); cur = null }
  }
  if (cur) res.push(cur)
  // Кусок без строки-разделителя — продолжение предыдущей таблицы, разорванной пустой строкой.
  const isSep = (r) => r && r.every((c) => /^:?-+:?$/.test(c))
  for (let i = 1; i < res.length; i++) {
    if (!isSep(res[i][1]) && res[i - 1][0].length === res[i][0].length) {
      res[i - 1].push(...res[i])
      res.splice(i--, 1)
    }
  }
  return res.map((t) => ({ head: t[0].map(clean), rows: t.slice(1).filter((r) => !r.every((c) => /^:?-*:?$/.test(c))) }))
}

function sections(text, level) {
  const start = new RegExp(`^#{${level}} (.+)$`)
  const stop = new RegExp(`^#{1,${level}} `)
  const res = []
  let cur = null
  let fence = false
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) fence = !fence
    const m = fence ? null : start.exec(line)
    if (m) { cur = { title: clean(m[1]), body: '' }; res.push(cur); continue }
    if (!fence && stop.test(line)) cur = null
    if (cur) cur.body += line + '\n'
  }
  return res
}

// Пункты списка верхнего уровня: вложенные и перенесённые строки относятся к своему пункту.
function bullets(text) {
  const res = []
  for (const line of text.split(/\r?\n/)) {
    if (/^[-*]\s+/.test(line)) res.push(line.replace(/^[-*]\s+/, ''))
    else if (/^\s+[-*]\s+\*\*(FR|SC)-/.test(line)) res.push(line.trim().replace(/^[-*]\s+/, ''))
    else if (/^\s+\S/.test(line) && res.length) res[res.length - 1] += ' ' + line.trim()
  }
  return res
}

const REQ = /\b(?:FR|BR|NFR|SC)-\d+(?:\.\d+)*\b/g

export function refs(s) {
  const out = new Set(String(s ?? '').match(REQ) ?? [])
  for (const m of String(s ?? '').matchAll(/\b(FR|BR|NFR)-(\d+)\s*[–—]\s*(?:\1-)?(\d+)\b(?!\.)/g)) {
    const [, p, a, b] = m
    if (+b > +a && +b - +a < 60) for (let i = +a; i <= +b; i++) out.add(`${p}-${String(i).padStart(a.length, '0')}`)
  }
  return [...out]
}

const notAffected = (s) => /^(не затрагивается|нет$|нет\.|—$|-$)/i.test(norm(s))

export function parseSpec(md) {
  const text = md.replace(/<!--[\s\S]*?-->/g, '')
  const top = sections(text, 2)
  const sec = (re) => top.find((s) => re.test(s.title))?.body ?? ''
  const header = text.split(/^## /m)[0]
  const field = (name) => header.match(new RegExp(`\\*\\*${name}\\*\\*:\\s*([^·\\n]+)`))?.[1].trim() ?? ''
  const jira = header.match(/\*\*Jira\*\*:[^·\n]*?\b([A-Z][A-Z0-9]+-\d+)\b/)
  const spec = {
    title: (text.match(/^# (.+)$/m)?.[1] ?? '').replace(/^Спецификация:\s*/, '').trim(),
    key: jira?.[1] ?? '',
    feature: field('Feature').replace(/`/g, ''),
    status: field('Статус'),
    analyst: field('Аналитик'),
    warnings: [], items: [], actors: [], stories: [], openQuestions: [], outOfScope: '',
  }
  const seen = new Set()
  const add = (it) => {
    let id = it.id
    let n = 2
    while (seen.has(id)) id = `${it.id}#${n++}`
    if (id !== it.id) spec.warnings.push(`в спеке повторяется «${it.id}», следующая такая строка названа «${id}»`)
    seen.add(id)
    spec.items.push({ ...it, id, hash: hash(it.text) })
  }

  for (const t of tables(sec(/^Акторы/))) {
    for (const r of t.rows) if (/^A-/.test(clean(r[0]))) spec.actors.push({ id: clean(r[0]), name: clean(r[1]), kind: clean(r[2]) })
  }

  const us = sec(/User Scenarios/)
  for (const s of sections(us, 3)) {
    const m = /^User Story (\d+)\s*[-–—:]\s*(.+)$/.exec(s.title)
    if (!m) continue
    const story = `US${m[1]}`
    const st = { id: story, title: m[2].trim(), actors: [], branches: {}, flow: [] }
    for (const t of tables(s.body)) {
      const col = (re) => t.head.findIndex((x) => re.test(x))
      const who = [t.head, ...t.rows].find((r) => /^Кто$/.test(clean(r[0])) && r.length === 2)
      if (who) st.actors = clean(who[1]).match(/A-\d+(?:\.\d+)?/g) ?? []
      if (col(/^Дано/) >= 0 && col(/^Тогда/) >= 0) {
        const [g, w, th] = [col(/^Дано/), col(/^Когда/), col(/^Тогда/)]
        for (const r of t.rows) {
          const ac = clean(r[0])
          if (!/^AC/.test(ac)) {
            spec.warnings.push(`${story}: строка приёмки без номера AC: «${clean(r.join(' | ')).slice(0, 80)}»`)
            continue
          }
          add({ id: `${story} ${ac}`, kind: 'ac', story, given: clean(r[g]), when: clean(r[w]), then: clean(r[th]), text: [r[g], r[w], r[th]].join(' | '), refs: refs(r.join(' ')) })
        }
      } else if (col(/^Действие/) >= 0) {
        for (const r of t.rows) st.flow.push({ text: clean(r.join(' | ')), refs: refs(r.join(' ')) })
      } else {
        for (const r of t.rows) {
          const id = clean(r[0])
          if (/^(Alt|Exc)-/.test(id)) st.branches[id] = { text: clean(r.slice(1).join(' | ')), refs: refs(r.join(' ')) }
        }
      }
    }
    const acs = spec.items.filter((i) => i.kind === 'ac' && i.story === story)
    if (!acs.length) spec.warnings.push(`${story}: нет таблицы критериев приёмки`)
    for (const b of Object.keys(st.branches)) {
      if (!acs.some((a) => a.id === `${story} AC-${b}`)) spec.warnings.push(`${story}: у ветки ${b} нет критерия приёмки`)
    }
    // Требования, которые доказываются через критерий приёмки своей ветки.
    for (const a of acs) {
      const b = a.id.match(/AC-((?:Alt|Exc)-[\d.]+)/)?.[1]
      const more = b ? st.branches[b]?.refs ?? [] : st.flow.flatMap((f) => f.refs)
      a.refs = [...new Set([...a.refs, ...more])]
    }
    spec.stories.push(st)
  }
  if (!spec.stories.length) spec.warnings.push('в спеке нет разделов «User Story N» — это не формат AISpecs')

  const req = sec(/^Requirements/)
  for (const b of bullets(req)) {
    const m = /^\*\*(FR-\d+(?:\.\d+)*)\*\*\s*:?\s*([\s\S]*)$/.exec(b)
    if (m) add({ id: m[1], kind: 'fr', text: clean(m[2]), refs: refs(m[2]), skip: notAffected(m[2]) })
  }
  for (const t of tables(req)) {
    for (const r of t.rows) {
      const id = clean(r[0])
      if (/^BR-\d/.test(id)) add({ id, kind: 'br', text: clean(r[1]), refs: refs(r.slice(1).join(' ')), skip: notAffected(r[1]) })
      if (/^NFR-\d/.test(id)) add({ id, kind: 'nfr', category: clean(r[1]), text: clean(r[2]), check: clean(r[3]), refs: refs(r.slice(1).join(' ')), skip: notAffected(r[2]) })
    }
  }
  let n = 0
  for (const t of tables(sec(/^Изменения экранов/))) {
    if (!/Экран/.test(t.head[0] ?? '')) continue
    for (const r of t.rows) add({ id: `Экран-${++n}`, kind: 'screen', screen: clean(r[0]), channel: clean(r[1]), text: clean(r[2]), refs: refs(r[3]), skip: notAffected(r[0]) || notAffected(r[2]) })
  }
  n = 0
  for (const b of bullets(sections(us, 3).find((s) => /^Edge Cases/.test(s.title))?.body ?? '')) {
    add({ id: `Edge-${++n}`, kind: 'edge', text: clean(b), refs: refs(b), skip: notAffected(b) })
  }
  for (const b of bullets(sec(/^Success Criteria/))) {
    const m = /^\*\*(SC-\d+(?:\.\d+)*)\*\*\s*:?\s*([\s\S]*)$/.exec(b)
    if (m) add({ id: m[1], kind: 'sc', text: clean(m[2]), refs: refs(m[2]) })
  }
  for (const t of tables(sec(/^Открытые вопросы/))) {
    for (const r of t.rows) if (r.length > 2) spec.openQuestions.push({ id: clean(r[0]), text: clean(r[1]), to: clean(r[2]), cls: clean(r[3]) })
  }
  spec.outOfScope = clean(sec(/^Вне объ[её]ма/))
  return spec
}

// Тексты в «ёлочках» с учётом вложенности: «Покинуть сайт «Магазин»».
export function quotes(s) {
  const out = []
  let depth = 0
  let start = 0
  const t = String(s ?? '')
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '«') { if (!depth) start = i + 1; depth++ } else if (t[i] === '»' && depth) { depth--; if (!depth) out.push(t.slice(start, i)) }
  }
  return out
}

// Виды строк спеки, которые обязаны получить кейс или причину, почему его нет.
export const REQUIRED = ['ac', 'fr', 'br', 'nfr', 'screen', 'edge']
