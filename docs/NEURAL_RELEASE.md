# Пробный запуск нейросети на сервере

Снимок `ai/checkpoints/game-20.json` содержит параметры №4217 для пробной игры на поле 20×20. Используйте тот же снимок для замера задержки и пробного экземпляра. Боевой режим задаётся в `.env` на сервере. Перед включением нейросети на рабочем адресе проверьте силу на новых стартах и задержку на целевом сервере.

## Локальная игра

Из корня проекта запустите:

```bash
node scripts/play-neural-local.mjs
```

Откройте `http://127.0.0.1:4004/`, выберите режим «Бот проекта» и доску 20×20. Команда запускает только игровой сервер. Если порт занят, задайте другой через `DOTS_LOCAL_PORT`. Для остановки сервера нажмите `Ctrl+C`.

## Проверка на Xeon

Из каталога проекта на сервере, после сборки образа с нужным коммитом:

```bash
docker compose build dots-bot
docker compose run --rm --no-deps \
  -e DOTS_AI_MODE=neural \
  -e DOTS_NEURAL_MODEL=/app/ai/checkpoints/game-20.json \
  -e MAX_RESPONSE_TIME_MS=800 -e DOTS_BENCH_SIZES=20 \
  dots-bot node scripts/benchmark-http.mjs
```

Замер проверяет чтение весов, допустимость ходов и задержку HTTP, в том числе при параллельных запросах. Для цели менее секунды проверьте `max`, `late`, `invalid` и `fallbacks`. Затем проверьте задержку со стороны арены после переключения рабочего адреса.

## Отдельный игровой экземпляр

```bash
docker compose run -d --no-deps --name dots-bot-neural-preview \
  -p 127.0.0.1:4004:4003 \
  -e DOTS_AI_MODE=neural \
  -e DOTS_NEURAL_MODEL=/app/ai/checkpoints/game-20.json \
  -e MAX_RESPONSE_TIME_MS=800 -e GAME_LOG_DIR= -e SERVE_DASHBOARD=0 \
  dots-bot
curl -fsS http://127.0.0.1:4004/v1/health
```

Рабочий бот остаётся доступен на `4003`. Для проверки пробного экземпляра с другой машины можно использовать SSH-туннель к удалённому порту `4004`. После испытаний команда `docker stop dots-bot-neural-preview` остановит только пробный экземпляр.

## Переключение и откат

Для включения установите в серверном `.env` следующие значения, сохранив действующие параметры доступа:

```dotenv
DOTS_AI_MODE=neural
DOTS_NEURAL_MODEL=/app/ai/checkpoints/game-20.json
MAX_RESPONSE_TIME_MS=800
```

Примените настройки командой `docker compose up -d --force-recreate dots-bot`. Для быстрого возврата к обычному алгоритму задайте `DOTS_AI_MODE=autonomous` и повторите команду. Если нужно убрать сами изменения из `main`, создайте коммит отмены через Revert в GitHub или `git revert -m 1 <merge-commit>` для обычного merge-коммита. Такой откат сохраняет общую историю `main`.
