# Ограничения

- Это fresh-install template для поддерживаемого dot/Sites/Telegram Serverless окружения. Доступность функций у другого владельца не гарантируется.
- В lite только `telegram.message`. Questions/buttons и `telegram.choice` не открыты в tool/event catalog; прямые choice-вызовы и подписки отвергаются. Часть внутренних contract/schema модулей сохранена как зависимости текущего native кода; это не включённые функции.
- Нет synthetic event experiments, voice-send tests, command-menu cleanup, публичных reservation/transport diagnostics, групп, Guest, moderation, Mini Apps, Stop или произвольного media upload.
- Получение голосовых поддерживается как attachment. Для понимания нужен проверенный **локальный offline** STT; модель не входит. Лимиты 10 МиБ и 1200 с. Без такой среды честно сообщить ограничение, не передавать аудио внешнему сервису.
- Названия тем — отображение, не авторизация. Старые titles могут оставаться до нового Telegram rename-события. Не создавать маршрут из цитат, имен или reply metadata.
- Rich payload может ограничиваться MCP-клиентом/schema. Если допустимая rich-форма отклонена до отправки, допустим обычный текст; после неопределённой отправки fallback запрещён.
- Lost ACK может быть согласован только по подписанному статусу с тем же payload identity/hash. Не обещается универсальное exactly-once или доказательство, что dot уже проснулся; legacy без доказанного hash остаётся unverifiable.
- Автономное восстановление по времени не включено и в текущем контракте native Telegram Serverless не предоставлено. Большой/медленный burst, backoff или остановка процесса могут оставить pending до нового события или отдельно разрешённого ручного drain. Для основной установки scheduler не требуется. Отдельные внешние recovery-исходники выключены и не входят в установку; см. RECOVERY.md. Не обещать Telegram retry или мгновенный ответ.
- Build/test checks не доказывают публикацию в новом аккаунте. Нужны подтверждённый terminal deploy status и один реальный end-to-end обмен.

Rejection notice — at-most-once попытка через существующий journal, не гарантированная доставка. При закрытом/неизвестном маршруте не посылается в General; ambiguous outcome не повторяется.

## Неопределённые результаты

Читать durable outcome и точный deployment status; не менять request/notification key ради повтора, не сбрасывать попытки/leases и не обходить через другой API. При отсутствии безопасного reconcile остановить зависимый шаг и сообщить blocker. Не удалять DB/очередь ради восстановления. Постоянная message-подписка остаётся включённой.

## Доступы

Секреты — только protected runtime settings. Shared webhook secret/derived relay key способны подделывать ingress при утечке; management token обладает широкими upstream полномочиями. Его выдача и хранение требуют подтверждения. Sender всегда owner-private за Sites gateway; публичный generic Worker небезопасен. Не расширять audience/network access ради устранения ошибки.

## Новая lineage

Один native deploy: empty revision0 → reviewed-current revision1. Никаких production rev1→2→3→4 upgrades в lite. Существующий проект с любым state требует отдельного reviewed migration, не запуска этого конфигуратора. D1 additive migrations сохранены автоматически применяемыми: их names не являются пользовательскими этапами установки.
