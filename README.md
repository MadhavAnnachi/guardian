# Guardian

Real-time **actuator supervision** lab for the QNX Global Hackathon (Robotics & Medical).

This repository currently ships the **host-side** slice from the team brief:

- spring-damper remote contact simulator
- shared message contract (`session`, `sequence`, info-age echo)
- host mock of `guardian_rt` + `guardian_supervisor`
- fault presets: healthy, fixed delay, dropout, stale session, controller death
- live dashboard, timing stats, CSV evidence export

Raspberry Pi / native QNX IPC / Pico watchdog come next. The protocol they will speak is documented in [`qnx/PROTOCOL.md`](qnx/PROTOCOL.md).

## Quick start (host lab)

```bash
npm install
npm run dev
```

Open [http://127.0.0.1:4747](http://127.0.0.1:4747).

## QNX / Pi skeleton

```bash
cd qnx
make test
make demo
```

See [`qnx/README.md`](qnx/README.md) and teammate briefs under [`docs/team/`](docs/team/).

## How to demo

1. Click **Explicit re-arm** (paddle starts near neutral).
2. Drag the paddle into the wall — contact force drives supervised duty.
3. Inject **300 ms delay** and watch *information age* grow even while packets still arrive.
4. Inject **Dropout** — authority fades, then latches **DISARMED**.
5. Back off the wall, wait for fresh data, **Explicit re-arm**.
6. Try **Controller death** — supervisor must not keep authorizing the old duty.
7. **Export CSV** for the fault-response plot / timing table.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Dev server on `127.0.0.1:4747` |
| `npm run build` | Production build |
| `npm start` | Serve production build |
| `npm test` | Supervisor / authority unit tests |
| `npm run lint` | ESLint |

## Architecture (host mock)

```
UI (SSE + POST)
   │
   ▼
GuardianRuntime ──► RemoteSimulator (spring-damper + network faults)
   │                        ▲
   │   position request     │ contact response (echo timestamp)
   ▼                        │
controller tick  ──duty──►  supervisor (sole actuator authority)
```

## Hackathon notes

- Category: Robotics & Medical
- Target later: QNX 8.0 on Raspberry Pi, Pico + DRV8833 paddle
- Claim carefully: prototype fault policy, not certified safety
