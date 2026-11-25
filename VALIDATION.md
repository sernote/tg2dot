# Проверка исходников 2026-11-01

Среда: Node.js 24.19.0, npm 11.9.0, Python 3.12.14. Проверки локальные,
с синтетическими владельцем/ботом/адресами; production не является тестовым стендом.

## Набор проверок

| Проверка | Зафиксированный результат |
| --- | --- |
| Полный Sender npm test после переноса исправлений | 696/696 |
| Полный Receiver npm test после настройки и build | 144/144 |
| Status / acquisition / native ambiguity regression | 28/28; до переноса status/fence исправлений 12 отказов |
| Receiver origin: mixed-case, :443, нестандартный :8443 | PASS; до исправления mixed-case regression падал |
| Package/verification regression | 11/11; включены SQLite sidecars, symlinks, path aliases, tampering, nested manifest и byte-identical ZIP |
| Sender/Receiver build + validate | PASS после новой синтетической настройки |
| Bootstrap/config/rehash/rebind rejection | tools/test-setup.py |
| Независимый review | Исправлены выявленные пропуски; нет открытых Critical/Important по runtime и упаковке |

Верификатор запускает **полные** наборы из свежей распаковки. Основная синтетическая
установка не настраивает recovery; отдельный smoke-тест проверяет optional конфигуратор
в своей временной копии, без включения и без credentials. Нет обращения к живым
Sender/Receiver/Telegram.
`npm ci` может обращаться к реестру зависимостей. Успех команды не доказывает
развёртывание или наличие нужных прав/платформенных возможностей у получателя.

## Воспроизведение проверки исходников

Из ненастроенного исходного дерева (ZIP здесь — временный вход проверки, не отдельный поставляемый продукт):

```sh
python3 tools/package.py /tmp/tg2dot-portable.zip
python3 tools/verify-release.py /tmp/tg2dot-portable.zip
```

ZIP должен быть вне source tree и не существовать до упаковки. Верификатор
проверяет CRC, допустимые пути и полный SHA256SUMS, сканирует содержимое,
запускает Python regression и настройку/rehash, создаёт новую синтетическую
конфигурацию, затем npm ci/build/validate/test сначала Receiver, потом Sender.
Результат каждого шага и итоговые количества выводятся в stdout; exit 0 означает
успех всей последовательности. Не заменяйте эту проверку тестом только working tree.

Повторная упаковка неизменённых исходников тем же Python/zlib должна дать те же
bytes: порядок, timestamp, permissions и compression заданы явно. SHA256SUMS
проверяет целостность, но не является подписью автора.

## Source profile

Новая установка: native revision 0 → lineage `telegram-dot-lite-recovery-v1`, revision 1.
Native installation map: 22 модуля; полный reviewed pool: 27.
Unconfigured pool SHA-256:
`ef315553161c6c430b366e5ae288187b9e11cf315f92351836079e81bc00db49`.
Generated bundle: 235825 bytes. Конфигуратор меняет digest для нового Receiver origin;
это собственный portable pin, не журнал или migration другой установки.

## Сквозные сценарии и пределы доказательств

Локальные интеграционные тесты запускают настоящий native код в новом VM на каждый
вызов, сохранённую SQLite и настоящий Receiver. Отдельные тесты выключенного
внешнего recovery вызывают его exported scheduled handler и HMAC endpoint с
поддельным транспортом. Проверены FIFO и независимые темы, process-death границы,
lost ACK, terminal commit gap, expired lease/stale holder, bootstrap backlog,
duplicate wakes, source/owner mismatch, disabled path, signature identity и attempt24.

Fake-time результаты, **не production SLA**:

- 100 ms/photo: девятое фото accepted за 0.9 s без нового ingress или scheduler.
- 5 s/photo: шесть за 30 s немедленным путём; без независимого wake остаток pending.
- Только в отдельном тесте внешнего recovery wake на 60 s завершает медленный burst
  на 75 s; сохранённую быструю очередь — на 60.9 s. Такой wake не включён в установку.

Падение процесса моделируется на границах durable операций; это не OS-kill тест.
Реальные private Dispatch/service access, D1, Telegram runtime execution limit,
cloud scheduler и задержка пробуждения dot этими тестами не измерены.

## Проверка в GitHub Actions

Workflow `.github/workflows/verify.yml` повторяет упаковку и полную проверку ZIP
на Ubuntu 24.04 с Node.js 24.19.0 и проверяет побайтную воспроизводимость.
Состояние удалённого запуска относится к точному коммиту и доступно во вкладке
Actions репозитория. В этой таблице выше приведены локальные результаты; наличие
workflow само по себе не означает успешный запуск. CI не публикует приложения.

## Вложения 10 МиБ

Новые тесты проверяют ровно 10 485 760 байт и превышение на один байт в metadata,
getFile, HTTP headers и фактически прочитанном потоке, неизвестную/chunked длину,
зависший transport, отказ отмены, совместимость старой v1-квитанции голосового
и ограниченный JSON/base64-конверт локального materializer. Нативный код не менялся.

Локальный собранный MCP Worker вернул два одновременных ответа с вложениями
по 10 МиБ: каждый JSON-конверт составил 13 981 715 байт. Это проверка локального
протокола; она **не доказывает** лимит ответа hosted Sites/коннектора или достаточность
памяти production isolate при параллельной обработке. Для действующей установки
нужна отдельная проверка через штатный подписанный путь.

Локальный ASR не входит в этот репозиторий. Инструкция задаёт предел 1200 секунд,
но наличие модели, её целостность, фактическое распознавание и ресурсные пределы
проверяются в среде владельца. Здесь голосовые пользователя не расшифровывались.

## Status-budget verification (2026-11-24)

Fresh portable ZIP verification passed: 146 Receiver tests, 704 Sender tests,
18 Python tests, 9 offline timing CLI tests, both builds and artifact validation. New tests cover remaining
status budgets after slow calls and replays, expiry, legacy MCP parity, bounded
transport sanitization, and the real MCP → native entry point with synthetic APIs.
No production mutation was performed. See [latency baseline](docs/LATENCY-BASELINE.md)
for before/after fixture measurements, supplied live read-only samples, and what
remains unmeasured. No live speedup or immediate client-side removal is claimed.

Follow-up: direct begin without a caller status preflight is covered through MCP
for signed topic admission, owner/signature/source rejection, terminal and uncertain
outcomes, local/native locks and an in-flight final. Existing guards required no
relaxation. The descriptor/handoff now distinguish routine first begin from diagnosis
of known uncertainty. The coordinated pre-deploy canary and the counterfactual
3946 ms eliminated call are recorded separately from uninstrumented wake/orchestration.

Pre-read diagnosis: the actual Receiver MCP entry point reads while callback
settlement remains pending, without read-side writes/network. A delayed outer
owner lookup demonstrates time excluded from handler timing. The offline analyzer
consumes current timing projections, distinguishes original/repeated reads, and
refuses payload fields; it never labels marker gaps as queue/model-start time.
No runtime latency fix is claimed without ingress/dispatch evidence. See
[pre-read diagnostics](docs/PRE-READ-DIAGNOSTICS.md) for the remaining measurement
boundary and a prepared, unsent escalation brief.

MCP invocation instrumentation (2026-11-25): red/green through handleMcp verifies
120 ms body-read, 5775 ms outer-owner and 228 ms read-call intervals independently
of a backwards wall clock. Actual Miniflare Worker/D1 verifies the numeric scope.
Auth/input/storage/unavailable-read/disabled-choice failures expose no new metrics;
failed clock samples do not break authorized success. The old timing contract and
all state/authorization checks remain. The offline parser accepts old input and
strictly validates the optional sibling. No live measurements or installed-version
compatibility check was performed; UPGRADE.md distinguishes supported Sites
publication mechanics from the still-required installation-specific review.
