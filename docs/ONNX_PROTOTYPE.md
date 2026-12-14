# Прототип Dots ResNet и замер на CPU

Модель PyTorch содержит 16 residual-блоков по 192 канала и две головы, policy и value. Экспорт создаёт ONNX с динамическими высотой и шириной. Инициализация детерминирована, веса случайные. Этот прототип измеряет задержку и проверяет интеграцию. Он не предназначен для оценки силы игры.

## Установка и замер

Из корня ветки ИИ, с Python 3 и Node.js:

```sh
python3 -m pip install torch onnx
ONNXRUNTIME_NODE_INSTALL=skip npm install --no-save --package-lock=false onnxruntime-node
python3 ai/export_resnet.py models/resnet-prototype.onnx
node scripts/benchmark-onnx-move.mjs models/resnet-prototype.onnx 5 1
node scripts/benchmark-onnx-move.mjs models/resnet-prototype.onnx 5 2
```

Для CPU-сервера готовый файл ONNX можно экспортировать на другом ПК и скопировать в `models/`, тогда Python и PyTorch на сервере не нужны. Команды установки выше рассчитаны на отдельное окружение для проверки, например отдельную копию ветки и виртуальное окружение Python.

Замер последовательно делает ходы на 100×100 в четырёх детерминированных позициях разной плотности. Таймер включает кодирование поля, прогон ONNX и выбор легального хода движком. Загрузка сессии указана отдельно. Скрипт печатает p95, максимум и признак укладывания всех ходов в 1000 мс. Это время вызова движка без передачи по HTTP. Первый замер включает первый прогон загруженной сессии. Входные позиции сгенерированы случайными легальными ходами.

Для запуска того же адаптера на арене:

```sh
DOTS_ENGINE=./tests/support/arena-reference.mjs \
DOTS_ONNX_MODEL=models/resnet-prototype.onnx DOTS_ONNX_THREADS=1 \
DOTS_PLAYER=tests/support/onnx-player.mjs DOTS_OPPONENTS=current \
DOTS_SIZES=20 DOTS_PAIRS=1 DOTS_MOVE_TIMEOUT=1000 node tests/selfplay.mjs
```

Policy подаёт оценки в существующий поиск, а правила и выбор легального хода остаются у движка. Голова value экспортируется для будущего обучения и поиска. В этом замере нет MCTS и квантования.
