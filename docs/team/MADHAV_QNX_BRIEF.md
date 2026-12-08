# Madhav — QNX / Pi Brief (Guardian)

**Owner:** Madhav (integration owner)  
**Lane:** QNX 8.0 on Pi · `guardian_rt` + `guardian_supervisor` · serial to Pico  
**Parallel:** Ahan CAD · Srijith Pico/DRV8833  
**Freeze:** Thu Dec 10 night  

## Your next 24 hours

### Tue night

1. On Pi: confirm QNX shell, toolchain path, and that you can build a hello `q++` binary.
2. On laptop: `cd qnx && make test && make demo` — learn the message contract.
3. Port/build `make qnx` (or on-target compile) and run supervisor + RT wall demo on Pi.
4. Kill supervisor while RT runs — confirm RT `MsgSend` times out (bounded wait).
5. Agree serial field names with Srijith (`qnx/PROTOCOL.md` + his brief). Prefer USB CDC echo with motor **off**.

### Wed

1. Connect Pico STAT/CMD (or UART fallback).
2. Fault matrix on target: delay / dropout / re-arm / controller kill.
3. If Ahan’s paddle is ready: passive angle in; simulated or low-duty out with cutoff.

## Success bar

Native QNX IPC between two processes, monotonic timed loop, supervisor-only actuation authority, measured dropout→zero. Physical haptics are bonus; simulated actuator is an allowed submission path.
