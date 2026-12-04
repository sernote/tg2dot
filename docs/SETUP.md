# Новая установка: от пустых ресурсов до Serverless

## 0. Нужные возможности

Node.js 24 (тесты используют `node:sqlite`), Python 3, Sites с D1/приватными MCP и защищёнными runtime secrets, автоматизации с MCP Events, Telegram Serverless с поддерживаемым management API. Доступность проверяет принимающий dot в своём аккаунте. Если чего-то нет — назвать блокер; не подменять pipeline polling-чатботом или внешним STT.

Sender поддерживается **только за owner-private Sites gateway**, который проверяет аутентификацию и формирует `oai-authenticated-user-id`. Нельзя публиковать этот worker на произвольном публичном origin, доверяющем входящему заголовку. Receiver публичен только для подписанного машинного ingress после sealed bootstrap; его MCP чтение требует pinned owner.

## 1. Свой бот и приватный Sender

1. Создать собственный бот через официальный BotFather и два новых Sites проекта: Sender и Receiver. Сначала оба owner-private. Сохранить точные project IDs и origin Receiver. Не использовать чужие grants, базы, URL или ключи.
2. В защищённых настройках Sender добавить `TELEGRAM_BOT_TOKEN`. Не вставлять его в чат, репозиторий, config JSON или локальные `.env`-файлы. Использовать обязательный protected-input/confirmation механизм платформы.
3. Из корня подготовить только приватный bootstrap:

```sh
python3 tools/prepare-bootstrap.py EXACT_NEW_SENDER_PROJECT_ID
(cd sender && npm ci && npm run build)
```

Публиковать `sender/dist` через текущий поддерживаемый Sites workflow, сохранив private audience. Применяются собственные D1 migrations. Guard допускает только owner bootstrap, статус и Telegram challenge binding; native/bridge операции запрещены.

4. `bootstrap_sender_owner` без аргументов закрепляет authenticated Site owner. `telegram_health` проверяет identity бота.
5. Сгенерировать новую непредсказуемую фразу `dot-probe <24–80 ASCII символов>`. Новый владелец отправляет её **своему** боту. `telegram_inspect_test` читать только после подтверждения, что другой consumer не использует этого бота; webhook должен отсутствовать. Не сбрасывать очередь.
6. `telegram_bind_test_chat` требует явного подтверждения **в исходном dot**, что именно владелец отправил указанную фразу. Использовать только возвращённый candidate_ref, никакого произвольного chat ID. Зафиксировать проверенные bot ID и private chat ID. Названия старых binding tools сохранены для стабильности контракта; синтетические experiments не нужны.

## 2. Локальная конфигурация

Скопировать `config.example.json` в `config.local.json`; заполнить только несекретные точные IDs своих разных Sites, HTTPS origin Receiver и проверенные bot/chat IDs. `fresh_install_ack:true` подтверждает отсутствие активного bridge/native и живого migration journal; приватный bootstrap из шага 1 разрешён.

```sh
python3 tools/configure.py config.local.json
```

Это локальная однократная настройка, без сети/секретов/публикации. Проверяется тот же Sender project ID, снимается временный guard, фиксируется owner binding и пересчитывается digest **новой template lineage**. Прерванный запуск можно продолжить той же командой с тем же config. Завершённую установку конфигуратор защищает от перезаписи. Не применять к работающей установке для смены владельца или rotation.

## 3. Receiver, секреты и сборка

1. Внести новый общий `TELEGRAM_WEBHOOK_SECRET` в protected settings обоих Sites.
2. Конфигуратор записывает `bootstrap_nonce` в локальный файл `.configured.json` с правами 0600 и встраивает SHA-256 в Receiver. Собрать и опубликовать Receiver один раз с D1 и owner-private audience. В authenticated owner-сессии передать nonce непосредственно в `bootstrap_receiver_owner`, не выводя его в чат или логи. Проверить `receiver_status` после вызова или обрыва.
3. После закрепления владельца и запечатывания bootstrap получить подтверждение на публичный машинный ingress и изменить audience этой же версии Receiver.
4. Полная проверка и сборка после конфигурации:

```sh
(cd receiver && npm ci && npm run build && npm test && npm run validate)
(cd sender && npm ci && npm run build && npm test && npm run validate)
```

Сохранить соседнюю структуру компонентов: часть тестов парная. Exact source → saved version → deploy → terminal status; ошибки публикации не считать успехом. Sender всегда owner-private. В репозитории нет установленных зависимостей и build artifacts.

## 4. Постоянный message pipeline

1. Через доступные `list_event_sources`/`discover_webhook_schema` выбрать **свой** Receiver connector и создать одну постоянную `telegram.message` автоматизацию **в этом же dot**. Укажи агенту загрузить ресурс `AGENT-HANDOFF` из каталога `resources/list` Receiver и сверить его SHA-256. Сохранять весь действующий trigger set. Не создавать choice подписку.
2. Проверить active verified subscription. Вызвать `arm_receiver`: acceptance cutoff исключает старую историю.
3. **Обязательно** вызвать Sender `telegram_activate_bridge` с требуемым подтверждением и shared secret. Он проверяет подписанную readiness, фиксирует local bridge binding и устанавливает исходный webhook без удаления pending updates. Это не необязательный тест: без local bridge config ответы будут отклоняться. Чужой существующий webhook не перезаписывать.

## 5. Сразу текущий native Serverless

Создать собственный **пустой** native project. Защищённо внести `TGCLOUD_MANAGEMENT_TOKEN` только в Sender с требуемым подтверждением: это широкий management credential, не узкий runtime key. Не переносить чужой native project.

После активации bridge установочные операции Sender доступны на owner-private `/mcp-admin`. Порядок вызовов:

1. `telegram_serverless_maintenance`, `operation:"inspect_runtime"`: фиксированный read-only probe проверяет реальный bot identity и SDK, сохраняет проверенную привязку credential/bot. Пока проверка не успешна, native prepare обязан отказать.
2. `telegram_serverless_native_migration`, `operation:"prepare"` с платформенной карточкой подтверждения: проверяет пустой revision0 проект, создаёт точные base/UX и delivery/rejection sidecar schemas в выключенном состоянии. Не принимает произвольные SQL/sources.
3. `operation:"deploy"`: **один** expected-revision0 deploy текущего reviewed source map. Результат — новая lineage `telegram-dot-workflow-v3`, revision1. Это текущая логика, не старый production revision1.
4. `operation:"activate"`: проверяет exact source/revision и подписанную v2 readiness, фиксирует активацию в Sender и проверяет native webhook для `message` и `callback_query`. Обработчик нажатий принимает только решения по подписанным запросам одобрения. Не выполнять исторические upgrades: их здесь нет.
5. После каждого шага читать результат. При uncertain не повторять; использовать status/readback и разбирать точный blocker. Pause/resume/drain — отдельные разрешённые операции, не автоматический retry-loop. Они требуют того же свежего reviewed profile, точных owner/bot/chat/sender и rich-only flags; неопределённый intent не сбрасывается.

## 6. Темы и один реальный обмен

Private-topics режим включать через поддерживаемый интерфейс бота, предварительно объяснив владельцу условия/возможные Stars terms и получив необходимое согласие. Тему определяют проверенные Telegram metadata, не её имя.

Один новый owner message в теме → exact event_id read → один receipt-scoped ответ в ту же тему. Убедиться, что ответ подтверждён sent; HTTP200 callback сам по себе не доказывает запуск dot. После успешного обмена оставить подписку включённой. Для proactive сообщений отдельно согласовать категорию/назначение, использовать topic_key из проверенного реестра и стабильный notification_key, не произвольный chat/topic.

## Проверка delivery-профиля

Использовать согласованную пару Sender + Receiver из одного commit этого репозитория: новый native relay нуждается в подписанном read-only status Receiver. Никаких новых credentials/config selectors для этого не требуется: используется существующий derived relay key и фиксированный origin из `config.local.json`. Конфигуратор пересчитывает digest нового source pool, не копирует production pin.

Достаточно одного одобренного настоящего обмена после green local tests; не устраивать искусственный отказ/спам без разрешения. При реальном отказе фиксированное русское уведомление может быть отправлено от имени бота только подтверждённому владельцу и в доказанную тему. Согласие на включение bridge/native должно учитывать это поведение. Не обещать мгновенный dispatcher: этот пакет чинит принятие/очередь/восстановление, не внешнее планирование dot.

## Независимое восстановление

**Этот этап не входит в установку.** Не запускайте configure-recovery.py, не создавайте recovery keys/service access, Worker или cron. Событийный путь работает без них; постоянная telegram.message подписка остаётся обязательной. Текущий контракт Telegram Serverless не предоставляет автономного time-trigger. Медленный burst, backoff или остановка процесса могут оставить pending до нового события или отдельно разрешённого ручного drain. Ограничения — [RECOVERY.md](RECOVERY.md). Для local test/build используйте отдельную configured копию, не изменяя исходный ненастроенный checkout.
