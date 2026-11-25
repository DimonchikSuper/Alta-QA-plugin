# Источники

- `skills/qa-check`, `agents/` — по мотивам скилла `ui-test-cases` плагина dev-pipeline 1.2.266
  (https://github.com/Idontlikedrinkpivo/web-dev-pipeline-claude-plugin), лицензия MIT: `dev-pipeline-MIT.txt`.
  Переписано: источник кейсов — спека AISpecs вместо SRS и ТЗ на экраны; прогон вживую на общем стенде вместо локальной
  копии; отчёт HTML и черновики Jira; проверка покрытия и отчёт — скриптами на Node.
- `skills/qa-browser`, `scripts/browser.mjs` — рабочий цикл и команды по скиллу playwright-cli
  (https://github.com/microsoft/playwright-cli, `skills/playwright-cli/`, коммит `8eebb9a`) в редакции dev-pipeline
  1.2.266, Apache License 2.0: `playwright-cli-APACHE-2.0.txt`. Текст переписан: команды идут через `qa browser`, часть
  команд закрыта, справочники не включены.
