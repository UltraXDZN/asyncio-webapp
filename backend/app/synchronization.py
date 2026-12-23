"""Per-run synchronization demonstrations. The caller owns transport and deadlines."""

import asyncio
from collections.abc import Awaitable, Callable

Emit = Callable[[str, str, str], Awaitable[None]]


async def _lock(tasks: list[str], delay: float, emit: Emit) -> None:
    lock = asyncio.Lock()
    counter = 0

    async def increment(task: str) -> None:
        nonlocal counter
        await emit('queued', task, 'Increment the shared counter')
        if lock.locked():
            await emit('waiting', task, 'Another task holds the lock')
        async with lock:
            before = counter
            await emit('acquired', task, f'Lock acquired; read counter = {before}')
            await asyncio.sleep(delay)
            counter = before + 1
            await emit('running', task, f'Write counter = {counter}')
        await emit('released', task, 'Lock released')
        await emit('completed', task, 'Increment finished')

    async with asyncio.TaskGroup() as group:
        for task in tasks:
            group.create_task(increment(task))


async def _event(tasks: list[str], delay: float, emit: Emit) -> None:
    gate = asyncio.Event()
    ready = asyncio.Queue()

    async def wait(task: str) -> None:
        await emit('queued', task, 'Join the event waiters')
        await emit('waiting', task, 'Event.wait(): flag is clear')
        # No scheduling point between reporting readiness and blocking on the gate.
        ready.put_nowait(task)
        await gate.wait()
        await emit('running', task, 'Event.wait() returned')
        await emit('completed', task, 'Passed the gate')

    async def wave(waiters: list[str]) -> None:
        async with asyncio.TaskGroup() as group:
            for task in waiters:
                group.create_task(wait(task))
            for _ in waiters:
                await ready.get()
            await asyncio.sleep(delay)
            # Publish before waking anyone, even if the transport yields.
            await emit('signal', 'setter', 'Event.set(): wake all current waiters')
            gate.set()

    await wave(tasks)
    gate.clear()
    await emit('signal', 'setter', 'Event.clear(): the next waiter must block')
    await wave([f't{len(tasks) + 1}'])
    await emit('completed', 'setter', 'Both groups signalled')


async def _condition(tasks: list[str], delay: float, emit: Emit) -> None:
    condition = asyncio.Condition()
    all_waiting = asyncio.Event()
    waiting = set()
    ready = False

    async def consume(task: str) -> None:
        await emit('queued', task, 'Check whether the data is ready')
        async with condition:
            await emit('acquired', task, 'Condition lock acquired')
            while not ready:
                await emit('waiting', task, 'ready = False; wait() releases the lock')
                waiting.add(task)
                if len(waiting) == len(tasks):
                    all_waiting.set()
                await condition.wait()
                await emit('acquired', task, 'Lock reacquired; recheck ready')
            await emit('running', task, 'ready = True under lock; read the data')
        await emit('released', task, 'Condition lock released')
        await emit('completed', task, 'Data read')

    async with asyncio.TaskGroup() as group:
        for task in tasks:
            group.create_task(consume(task))
        await all_waiting.wait()
        await asyncio.sleep(delay)
        async with condition:
            await emit('acquired', 'producer', 'Condition lock acquired')
            ready = True
            condition.notify_all()
            await emit('signal', 'producer', 'ready = True; notify_all() still holds the lock')
        await emit('released', 'producer', 'Waiters can now reacquire the lock')
        await emit('completed', 'producer', 'Data published')


async def run_sync(config: dict, emit: Emit) -> None:
    """Use requests as the initial worker count; Event adds one late waiter."""
    scenario = {'lock': _lock, 'event': _event, 'condition': _condition}[config['scenario']]
    tasks = [f't{i + 1}' for i in range(config['requests'])]
    await scenario(tasks, config['latency_ms'] / 1000, emit)
