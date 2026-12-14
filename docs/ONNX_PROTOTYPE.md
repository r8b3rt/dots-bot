# Прототип Dots ResNet и замер на CPU

Модель PyTorch содержит 16 residual-блоков по 192 канала и две головы, policy и value. Основной блок работает с шагом 2, поэтому на поле 100×100 он обрабатывает сетку 50×50. Голова policy выдаёт четыре отдельных оценки на каждый блок 2×2. Лёгкая ветка в исходном разрешении учитывает локальные признаки каждой клетки. Экспорт создаёт ONNX с динамическими высотой и шириной, включая нечётные размеры. Инициализация детерминирована, веса случайные. Прототип проверяет задержку и интеграцию, сила игры оценивается после обучения.

## Установка и замер

Из корня ветки ИИ, с Python 3 и Node.js:

```sh
python3 -m pip install torch onnx
ONNXRUNTIME_NODE_INSTALL=skip npm install --no-save --package-lock=false onnxruntime-node
python3 ai/export_resnet.py models/resnet-prototype.onnx
node scripts/benchmark-onnx-move.mjs models/resnet-prototype.onnx 5 1
node scripts/benchmark-onnx-move.mjs models/resnet-prototype.onnx 5 2
node scripts/benchmark-onnx-move.mjs models/resnet-prototype.onnx 5 4
```

Для CPU-сервера готовый файл ONNX можно экспортировать на другом ПК и скопировать в `models/`, тогда Python и PyTorch на сервере не нужны. Команды установки выше рассчитаны на отдельное окружение для проверки, например отдельную копию ветки и виртуальное окружение Python.

Замер последовательно делает ходы на 100×100 в четырёх детерминированных позициях разной плотности. Таймер включает кодирование поля, прогон ONNX и выбор легального хода движком. Загрузка сессии указана отдельно. Скрипт печатает p95, максимум и признак укладывания всех ходов в 1000 мс. Это время вызова движка без передачи по HTTP. Первый замер включает первый прогон загруженной сессии. Входные позиции сгенерированы случайными легальными ходами.

На Ryzen 5 2600 в серии из 20 ходов на конфигурацию максимум составил 1006 мс на одном потоке ONNX, 732 мс на двух и 648 мс на четырёх. На каждом поле проверялся один запрос за раз. Для игры на другом CPU измерьте задержку отдельно.

Для запуска того же адаптера на арене:

```sh
DOTS_ENGINE=./tests/support/arena-reference.mjs \
DOTS_ONNX_MODEL=models/resnet-prototype.onnx DOTS_ONNX_THREADS=1 \
DOTS_PLAYER=tests/support/onnx-player.mjs DOTS_OPPONENTS=current \
DOTS_SIZES=20 DOTS_PAIRS=1 DOTS_MOVE_TIMEOUT=1000 node tests/selfplay.mjs
```

Policy подаёт оценки в существующий поиск, а правила и выбор легального хода остаются у движка. Голова value экспортируется для будущего обучения и поиска. В этом замере нет MCTS и квантования.

## Активные окна

По умолчанию адаптер берёт у движка клетки немедленного захвата и блокировки, добавляет спокойный ход и область последнего хода. ONNX обрабатывает до трёх окон с запасом контекста по краям. Оценки из запаса контекста отбрасываются. Если обязательные клетки не помещаются или суммарная площадь окон превышает 75% поля, адаптер делает полный прогон. За пределами вычисленных окон оценка сети равна нулю, а игровой алгоритм по-прежнему может выбрать любую легальную клетку.

```sh
node scripts/benchmark-onnx-move.mjs models/resnet-prototype.onnx 5 4 full
node scripts/benchmark-onnx-move.mjs models/resnet-prototype.onnx 5 4 windows
node scripts/check-onnx-defense-windows.mjs models/neural-wide/holdout-champion-5161-losses.jsonl
```

Для проверки защиты скрипт восстанавливает позицию перед самым крупным захватом и позицию на два хода ученика раньше. Он перебирает все легальные ходы и ответы по исходным правилам и считает, сколько лучших по максимальной немедленной потере точек попало в оцениваемую часть окон. Для ранней позиции он также проверяет, попала ли в окно предложенная учителем альтернатива, если она улучшает разницу очков после шести полуходов. Это проверка покрытия, а сила модели оценивается по партиям после обучения.

На Ryzen 5 2600 с четырьмя потоками ONNX и 20 замерами в каждой серии полный ход занял до 676 мс на полном поле и до 586 мс с окнами. На позициях с 40 и 1000 выставленных точек модель получила 3200 и 4800 клеток соответственно. На позициях с 5000 и 8500 точками сработал переход на полное поле.

## Короткое обучение против алгоритма на 15×15

```sh
node scripts/generate-teacher-replay.mjs models/resnet-prototype.onnx models/teacher-smoke/replay.jsonl 2 610001 60
python3 ai/train_resnet_teacher.py models/teacher-smoke/replay.jsonl models/teacher-smoke/candidate.pt --steps 8 --batch 8
python3 ai/export_resnet.py models/teacher-smoke/candidate.onnx --checkpoint models/teacher-smoke/candidate.pt
python3 -c "import onnx; onnx.checker.check_model('models/teacher-smoke/candidate.onnx')"
```

Генератор записывает одну строку JSONL на завершённую партию. Чтобы сохранить исходный набор, для следующего запуска укажите новый путь. Для каждого старта ученик играет за оба цвета, соперником выступает обычный алгоритм. Тренер загружает последние позиции в ограниченный по размеру буфер, случайно отражает и поворачивает поля, обучает policy на ходах алгоритма и value на исходах всех позиций. Выходной файл содержит веса PyTorch. Хэши до и после относятся к обучаемым параметрам.

Проверка на новых стартах для Linux:

```sh
DOTS_ENGINE=./tests/support/arena-reference.mjs \
DOTS_ONNX_MODEL=models/teacher-smoke/candidate.onnx DOTS_ONNX_THREADS=1 \
DOTS_PLAYER=tests/support/onnx-player.mjs DOTS_OPPONENTS=current \
DOTS_SIZES=15 DOTS_SEED=710001 DOTS_PAIRS=2 DOTS_MOVE_TIMEOUT=200 node tests/selfplay.mjs
```

Для контрольного прогона подставьте исходный ONNX в `DOTS_ONNX_MODEL` с теми же стартами. Короткий CPU-прогон проверяет цепочку от генерации до арены. Срок обучения и сила модели требуют более длинного эксперимента.
