## Fetch and print

Use `await` to wait for a result without blocking other tasks. `fetch_data` simulates I/O. Its argument is the delay in seconds.

```python
result = await fetch_data(2)
print(f"Got {result}")
```

Calling `fetch_data(2)` alone creates a coroutine but doesn't run it.

## Run tasks together

`asyncio.create_task` schedules work. Await a single task with `await first`, or use `asyncio.gather` to collect results in argument order.

```python
first = asyncio.create_task(fetch_data(2))
second = asyncio.create_task(fetch_data(1))
results = await asyncio.gather(first, second)
print(results)
```

## Sleep and blocking

`asyncio.sleep` pauses only the current task. **Blocking** with `time.sleep` stops the entire event loop.

```python
await asyncio.sleep(1)
time.sleep(1)
```

## Thread pool

`asyncio.to_thread` models work outside the event loop. The simulator supports `fetch_data` as its worker.

```python
result = await asyncio.to_thread(fetch_data, 2)
print(result)
```

## HTTP requests and retries

`http_get` simulates a request without contacting a server. `latency` and `timeout` are in seconds. Use `fail_times` to fail the first attempts, `retries` to allow more attempts, and `backoff` for the initial retry delay.

```python
r = await http_get("/items", latency=1, timeout=3, fail_times=1, retries=2, backoff=0.5)
print(r)
```

## Semaphore and reusable coroutines

Define a worker with `async def`. A semaphore limits how many tasks can enter an `async with` block at once.

```python
sem = asyncio.Semaphore(2)

async def worker(url):
    async with sem:
        return await http_get(url)

task = asyncio.create_task(worker("/items"))
result = await task
print(result)
```

## Lock

Use `asyncio.Lock` when only one task should enter a section at a time. Leaving the block releases the lock.

```python
lock = asyncio.Lock()
async with lock:
    print("Inside the lock")
```

## Event

`set()` signals an event. Tasks awaiting `wait()` can then continue.

```python
ready = asyncio.Event()
ready.set()
await ready.wait()
```

## Condition

A condition combines a lock with a notification. `wait()` releases the lock while waiting. Another task calls `notify()` while holding the same lock.

```python
cond = asyncio.Condition()

async def wake():
    async with cond:
        cond.notify()

async with cond:
    task = asyncio.create_task(wake())
    await cond.wait()
await task
```

## Simulator limits

Use four spaces for indentation. Imports and the `asyncio.run(main())` wrapper are optional. Unlike real `asyncio.run`, this simulator lets pending tasks finish after `main()` returns.
