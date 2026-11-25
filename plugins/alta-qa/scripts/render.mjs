// Отчёт: report.html для человека, report.md для git и Jira.

const ICON = { pass: '✅', fail: '❌', question: '❓', blocked: '⛔', todo: '⏳' }
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
const when = (iso) => { const d = new Date(iso); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}` }
const source = (s) => (s.kind === 'git' ? `${s.ref}, коммит ${s.commit.slice(0, 7)} от ${s.date.slice(0, 10)}` : s.path)
const groupOf = (d, k) => { const p = k.id.split('-')[0]; if (p === 'SCR') return 'Изменения экранов'; if (p === 'RUL') return 'Правила и нефункциональные требования'; const s = d.spec.stories.find((x) => x.id === p); return s ? `${s.id}. ${s.title}` : p }

function groups(d) {
  const m = new Map()
  for (const k of d.cases) { const g = groupOf(d, k); if (!m.has(g)) m.set(g, []); m.get(g).push(k) }
  return [...m]
}

const itemText = (i) => (i.kind === 'ac' ? `Дано: ${i.given}. Когда: ${i.when}. Тогда: ${i.then}` : i.kind === 'screen' ? `${i.screen} (${i.channel}): ${i.text}` : i.text)

export function renderMd(d) {
  const { c, v } = d.verdict
  const o = [`# Проверка ${d.key}: ${d.spec.title}`, '', `**Итог**: ${v}`, '', `Спека: ${source(d.spec.source)} · обновлено ${when(d.at)}`, '',
    `Кейсов ${d.cases.length} · прошли ${c.pass} · дефекты ${c.fail} · вопросы к спеке ${c.question} · заблокированы ${c.blocked} · не проверены ${c.todo}`, '']
  if (d.defects.length) o.push('## Дефекты', '', '| Дефект | Кейсы | Jira |', '|---|---|---|', ...d.defects.map((f) => `| ${cell(f.title)} | ${f.cases.map((y) => y.k.id).join(', ')} | ${f.jira || 'не заведён'} |`), '')
  for (const [g, list] of groups(d)) {
    o.push(`## ${g}`, '')
    for (const k of list) {
      const x = d.res[k.id]
      o.push(`### ${ICON[x.status]} ${k.id}. ${k.title}`, '', `**Проверяет**: ${k.covers.join(', ')}`, `**Где**: ${d.APPS[k.app]} · **Кто**: ${k.role} · **Как**: ${k.mode === 'browser' ? 'в браузере' : `вручную — ${k.why}`}${k.writes ? ' · меняет данные' : ''}`, '', '**Подготовка**', '', ...k.pre.map((p) => `- ${p}`), '', '| № | Действие | Что должно быть |', '|---|---|---|', ...k.steps.map((s, i) => `| ${i + 1} | ${cell(s.do)} | ${cell(s.expect)} |`), '')
      if (d.stale[k.id]) o.push(`⚠️ Устарел: в спеке изменилось ${d.stale[k.id].join(', ')}`, '')
      o.push(`**Результат**: ${d.STATUSES[x.status]}${x.run ? ` (прогон ${x.run}, ${x.by === 'tester' ? 'тестировщик' : 'агент'})` : ''}${x.step ? `, шаг ${x.step}` : ''}${x.seen ? `. ${x.seen}` : ''}${x.note ? `. ${x.note}` : ''}`, '', ...(x.shots ?? []).map((s) => `![${k.id}](${encodeURI(s)})`), '')
    }
  }
  o.push('## Покрытие спеки', '', '| Строка спеки | Чем проверена |', '|---|---|')
  for (const i of d.spec.items) { const q = d.cov[i.id]; if (q) o.push(`| ${i.id} | ${cell(q.how === 'case' ? q.cases.join(', ') : q.how === 'via' ? `через критерии: ${q.cases.join(', ')}` : q.how === 'none' ? 'НЕ ПРОВЕРЕНА' : q.reason)} |`) }
  return o.join('\n') + '\n'
}

const CSS = `
:root{--bg:#f6f7f9;--card:#fff;--ink:#1c2430;--dim:#5b6675;--line:#dde2e9;--acc:#1f5fbf;--pass:#1b7f4b;--fail:#c22f35;--question:#8a5a00;--blocked:#6b4fa0;--todo:#697586}
@media(prefers-color-scheme:dark){:root{--bg:#14181e;--card:#1c222b;--ink:#e7ebf0;--dim:#9aa6b5;--line:#303946;--acc:#7fb0ff;--pass:#5fcf97;--fail:#ff8489;--question:#f0bd5c;--blocked:#bda2f2;--todo:#97a3b2}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1080px;margin:0 auto;padding:28px 16px 80px}h1{font-size:25px;line-height:1.25;margin:0 0 6px;text-wrap:balance}h2{font-size:18px;margin:34px 0 10px}
.dim{color:var(--dim)}.verdict{font-weight:700;font-size:17px;margin:18px 0 10px}
.bar{display:flex;height:12px;border-radius:6px;overflow:hidden;background:var(--line)}.bar i{display:block}
.filters{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0;position:sticky;top:0;background:var(--bg);padding:8px 0;z-index:1}
.filters button,.filters input{font:inherit;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:6px 11px}
.filters button{cursor:pointer}.filters button[aria-pressed=true]{border-color:var(--acc);box-shadow:inset 0 0 0 1px var(--acc)}.filters input{flex:1;min-width:160px}
details.case{background:var(--card);border:1px solid var(--line);border-radius:10px;margin:8px 0}details.case>summary{cursor:pointer;padding:11px 14px;display:flex;gap:10px;align-items:baseline;list-style:none}
details.case>summary::-webkit-details-marker{display:none}summary .id{font-variant-numeric:tabular-nums;color:var(--dim);white-space:nowrap}summary .t{flex:1}
.st{white-space:nowrap;font-weight:600}.st.pass{color:var(--pass)}.st.fail{color:var(--fail)}.st.question{color:var(--question)}.st.blocked{color:var(--blocked)}.st.todo{color:var(--todo)}
.body{padding:2px 14px 14px;border-top:1px solid var(--line)}.body h3{font-size:14px;margin:14px 0 4px}.body ul{margin:4px 0;padding-left:20px}
.wrap{overflow-x:auto}table{border-collapse:collapse;width:100%}td,th{text-align:left;vertical-align:top;padding:7px 9px;border-bottom:1px solid var(--line)}th{font-weight:600;color:var(--dim);font-size:13px}td.n{width:34px;color:var(--dim)}
tr.bad td{background:color-mix(in srgb,var(--fail) 12%,transparent)}.seen{white-space:pre-wrap}
.shots{display:flex;flex-wrap:wrap;gap:10px;margin-top:8px}.shots img{height:150px;max-width:100%;border:1px solid var(--line);border-radius:6px}
a{color:var(--acc)}.warn{color:var(--question)}:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
@media print{.filters{display:none}}`

const JS = `
const A=[...document.querySelectorAll('details.case')],B=[...document.querySelectorAll('[data-f]')],Q=document.getElementById('q');let f='all';
const go=()=>{const s=Q.value.trim().toLowerCase();for(const e of A)e.hidden=!((f==='all'||e.dataset.s===f||e.dataset.m===f)&&(!s||e.textContent.toLowerCase().includes(s)));
for(const g of document.querySelectorAll('section.g'))g.hidden=![...g.querySelectorAll('details.case')].some(e=>!e.hidden);for(const b of B)b.setAttribute('aria-pressed',b.dataset.f===f)};
for(const b of B)b.onclick=()=>{f=f===b.dataset.f?'all':b.dataset.f;go()};Q.oninput=go;
if(document.body.dataset.live)setInterval(()=>{if(!document.querySelector('details[open]')&&!Q.value&&f==='all'&&!scrollY)location.reload()},8000);go();`

export function renderHtml(d) {
  const { c, v } = d.verdict
  const total = d.cases.length || 1
  const items = new Map(d.spec.items.map((i) => [i.id, i]))
  const last = d.runs[d.runs.length - 1]
  const live = last && c.todo && Object.values(last.results).some((x) => x.status === 'todo')
  const bar = ['pass', 'fail', 'question', 'blocked'].map((s) => `<i style="width:${(c[s] * 100) / total}%;background:var(--${s})"></i>`).join('')
  const btn = (f, t, n) => `<button type="button" data-f="${f}" aria-pressed="false">${t} ${n}</button>`
  const card = (k) => {
    const x = d.res[k.id]
    return `<details class="case" data-s="${x.status}" data-m="${k.mode}"><summary><span class="id">${esc(k.id)}</span><span class="t">${esc(k.title)}${d.stale[k.id] ? ' <span class="warn">устарел</span>' : ''}</span><span class="st ${x.status}">${ICON[x.status]} ${d.STATUSES[x.status]}</span></summary><div class="body">
<p class="dim">${esc(d.APPS[k.app])} · ${esc(k.role)} · ${k.mode === 'browser' ? 'в браузере' : `вручную: ${esc(k.why)}`}${k.writes ? ' · меняет данные на стенде' : ''}</p>
<h3>Подготовка</h3><ul>${k.pre.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
<div class="wrap"><table><thead><tr><th>№</th><th>Действие</th><th>Что должно быть</th></tr></thead><tbody>${k.steps.map((s, i) => `<tr${x.step === i + 1 && x.status !== 'pass' ? ' class="bad"' : ''}><td class="n">${i + 1}</td><td>${esc(s.do)}</td><td>${esc(s.expect)}</td></tr>`).join('')}</tbody></table></div>
${x.seen || x.note ? `<h3>Что увидели</h3><div class="seen">${esc([x.seen, x.note].filter(Boolean).join('\n'))}</div>` : ''}${x.run ? `<p class="dim">Прогон ${x.run}, ${x.by === 'tester' ? 'проверил тестировщик' : 'проверил агент'}, ${when(x.at)}${x.data ? `. Данные: ${esc(x.data)}` : ''}</p>` : ''}
${x.shots?.length ? `<div class="shots">${x.shots.map((s) => `<a href="${esc(encodeURI(s))}" target="_blank"><img loading="lazy" src="${esc(encodeURI(s))}" alt="Скриншот ${esc(k.id)}"></a>`).join('')}</div>` : ''}
<h3>Из спеки</h3><ul>${k.covers.map((id) => `<li><b>${esc(id)}</b>: ${esc(items.has(id) ? itemText(items.get(id)) : 'нет в спеке')}</li>`).join('')}</ul></div></details>`
  }
  const covRow = (i) => { const q = d.cov[i.id]; return `<tr${q.how === 'none' ? ' class="bad"' : ''}><td>${esc(i.id)}</td><td>${esc(itemText(i))}</td><td>${q.how === 'case' ? esc(q.cases.join(', ')) : q.how === 'via' ? `через критерии: ${esc(q.cases.join(', '))}` : q.how === 'none' ? 'не проверена' : esc(q.reason)}</td></tr>` }
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(d.key)} проверка</title><style>${CSS}</style></head><body${live ? ' data-live="1"' : ''}><main>
<h1>${esc(d.key)}. ${esc(d.spec.title)}</h1><div class="dim">Спека: ${esc(source(d.spec.source))}${d.spec.source.stale ? ` · ${esc(d.spec.source.stale)}` : ''}<br>${last ? `Прогон ${last.n}, стенд «${esc(last.stand)}»${last.build ? `, сборка ${esc(last.build)}` : ''} · ` : ''}обновлено ${when(d.at)}</div>
<div class="verdict">${esc(v)}</div><div class="bar" role="img" aria-label="Проверено ${d.cases.length - c.todo} из ${d.cases.length}">${bar}</div><p>Проверено ${d.cases.length - c.todo} из ${d.cases.length}</p>
${d.spec.warnings.length ? `<details><summary class="warn">Замечания к оформлению спеки: ${d.spec.warnings.length}</summary><ul>${d.spec.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}
${d.defects.length ? `<h2>Дефекты</h2><div class="wrap"><table><thead><tr><th>Дефект</th><th>Кейсы</th><th>Jira</th></tr></thead><tbody>${d.defects.map((f) => `<tr><td>${esc(f.title)}</td><td>${f.cases.map((y) => esc(y.k.id)).join(', ')}</td><td>${esc(f.jira || 'не заведён')}</td></tr>`).join('')}</tbody></table></div>` : ''}
<div class="filters">${btn('all', 'Все', d.cases.length)}${Object.keys(ICON).map((s) => btn(s, `${ICON[s]} ${d.STATUSES[s]}`, c[s])).join('')}${btn('manual', 'Вручную', d.cases.filter((k) => k.mode === 'manual').length)}<input id="q" type="search" placeholder="Поиск по кейсам" aria-label="Поиск по кейсам"></div>
${groups(d).map(([g, l]) => `<section class="g"><h2>${esc(g)}</h2>${l.map(card).join('')}</section>`).join('')}
<h2>Покрытие спеки</h2><details><summary>Каждая строка спеки и чем она проверена</summary><div class="wrap"><table><thead><tr><th>Строка</th><th>Текст</th><th>Проверка</th></tr></thead><tbody>${d.spec.items.filter((i) => d.cov[i.id]).map(covRow).join('')}</tbody></table></div></details>
</main><script>${JS}</script></body></html>
`
}
