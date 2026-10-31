# Delivery fixes в лёгком starter

Этот выпуск переносит исправления доставки в **новые установки других dot**, не превращая lite обратно в полный исторический репозиторий.

| Раньше | Теперь |
|---|---|
| Ordinary input ограничивался 4096 UTF-16 единицами | До 16 384 целиком, при соблюдении общего raw JSON/UTF-8 лимита |
| Потеря ACK оставляла неясность доставки | Подписанный read-only status для того же update/version/hash с новым nonce |
| Возможна рассогласованность очереди и служебной записи | Terminal queue/sidecar repair сохраняет исходный payload и доказательства |
| Головы ожидающих сообщений не имели полного delivery-профиля | FIFO в одной owner/chat/topic-области, bounded leases/backoff/attempts; чужие темы не блокируются одной головой |
| Причина известного отказа могла быть незаметна владельцу | Одно фиксированное русское уведомление в доказанную исходную тему через durable journal |
| Fresh install не создавал delivery sidecars | Точные sidecars создаются при свежей подготовке с UX/questions OFF до единственного deploy |

## Маршрут остался прежним

```text
Владелец в Telegram, в своей теме
  → native inbox + FIFO delivery state
  → подписанный relay → Receiver → telegram.message → тот же dot
  → фактическое чтение → подписанная квитанция → Sender/native
  → ответ в исходную тему

Потерян ACK? → подписанный status: тот же payload hash + новый nonce
Известный отказ? → reason-specific русское уведомление, без fallback в General
```

Сохранены owner-only, exact topic routing, rich/plain ответы, progress/end, proactive owner notifications, 1 МиБ attachment / 120 секунд voice и offline STT, no-blind-retry fences и обязательные подтверждения. Подписку не отключают после ошибки.

## Что не добавлено

Нет новых credentials, внешнего аудио API, произвольных URL/code/SQL селекторов, buttons/choice/guest/старых probes, frontend framework или native upgrade-chain. По-прежнему одна свежая установка текущего source map: empty revision0 → новая lineage revision1. Старую уже установленную копию нельзя обновлять конфигуратором этого архива.

**Ограничение этого выпуска:** автономный scheduler не включён; текущий native контракт не предоставляет durable time-trigger. Дальше перечислены включённые исправления и отдельно сохранённые выключенные внешние исходники. Внешняя задержка callback → запуск dot по-прежнему не устранена. Tick ограничен: bootstrap не более 10 записей, не более 3 голов, lease 60 секунд, backoff до 300 секунд и максимум 24 попытки. Дальнейший прогресс требует допустимого incoming event либо отдельно разрешённого ручного drain. Pause не отменяет уже in-flight запрос; resume не стирает неопределённость.

Фактические результаты проверок нового архива — в `VALIDATION.md`. Это локальный перенос и проверка, не автоматическая установка в другом аккаунте.

## 2026-10-31 — немедленное продолжение и выключенные внешние recovery-исходники

Подготовлены немедленные bounded продолжения, status-only reconcile после attempt24, приватный HMAC wake endpoint, additive migration0018 и default-disabled scheduled Worker. Новая fresh lineage `telegram-dot-lite-recovery-v1`, revision1. Исправлены общий deadline, abandoned drain journal и stale-holder CAS. Установка origin recovery локальная, URL канонизируется; никаких production identifiers или credentials. Ограничения и проверка: docs/RECOVERY.md и VALIDATION.md. Возможная отдельная внешняя активация: docs/OPTIONAL-EXTERNAL-RECOVERY.md.

## Включённые исправления статуса и переноса

- Если INSERT захвата операции записался, но ACK потерялся, освобождается только
  собственный holder этой попытки по точному event_key + holder. Ошибка возвращается
  вызывающему коду; истёкший timestamp не разрешает захватывать чужую операцию.
- `telegram_bridge_request_status` читает состояние по неизменённой квитанции без
  setup, lock acquisition, reconcile или отправки. Paused остаётся inspectable;
  статус не выдаёт holders, хеши, текст или разрешение повторить неопределённый send.
- Receiver origin приводится к канонической форме до фиксации исходников и digest:
  регистр hostname и :443 согласованы с Fetch, нестандартный HTTPS-порт сохраняется.
  Exact response.url проверка relay сохранена.
- Добавлены START-HERE, документация репозитория и воспроизводимые package/verify
  команды. Обычная установка явно исключает независимый scheduler.
