# Srijith — Pico / Electrical Brief (Guardian)

**Owner:** Srijith  
**Lane:** Pico firmware + motor/driver electrical + transport to Pi  
**Not your lane:** CAD aesthetics, QNX supervisor policy, browser UI  
**Freeze:** Thu Dec 10 night · **Submit:** Tue Dec 15 2:00 p.m. ET  

## Mission

Own the **physical actuator path under the supervisor**: sense paddle angle, drive the TT brushed motor via **DRV8833**, speak a simple serial protocol to QNX, and provide an **independent latched timeout** that kills PWM even if the Pi hangs.

You are the third fault boundary in the architecture:

> network loss → QNX rundown · controller crash → supervisor disarm · **supervisor/transport stall → Pico watchdog**

## Hardware you have / assume

- Raspberry Pi (QNX 8.0 target — Madhav)  
- Raspberry Pi Pico  
- **DRV8833** motor driver (confirmed)  
- Brushed DC motor from **TT motor**  
- B10K potentiometer (prior ADC sweep done: 176→65535 on scaled MicroPython)  
- Separate motor supply + common signal ground + **reachable hard cutoff**

## Build order (do not skip)

### 1) Electrical go/no-go (Tue night)

- [ ] Confirm DRV8833 breakout pinout (nSLEEP, IN1/IN2 or PWM+DIR, VM, GND)  
- [ ] Motor on **VM**, not Pico 5V; Pico GND tied to driver GND  
- [ ] Measure / estimate stall current vs supply + DRV8833 continuous rating  
- [ ] Unloaded spin at low duty: direction reverse, immediate stop = 0 duty  
- [ ] 30–60 s heat check at moderate duty — abort if too hot to touch  
- [ ] Document supply voltage used  

**Fail closed:** if motor/driver cannot be reliably disabled, freeze physical PWM demos; keep ADC+serial path alive for passive paddle.

### 2) Firmware MVP (MicroPython first)

Stay on MicroPython unless measured cadence/watchdog needs C.

**Must implement:**

| Feature | Behavior |
| --- | --- |
| ADC angle | GP26 / ADC0, AGND; report normalized angle + raw |
| Command parser | Line-based serial; reject malformed / nonfinite / OOR |
| Sequence check | Accept only increasing `seq` for current `session` |
| PWM output | Signed duty → DRV8833; slew or clamp to safe max |
| **Latched timeout** | If no *fresh accepted* command within `T_wd` → duty=0, latched DISARMED |
| Status TX | Echo `session,seq,angle,applied_duty,armed,fault` |
| Re-arm gate | Clear latch only on explicit `ARM` after neutral/low duty + fresh host command |

**Do not:** feed the watchdog by retransmitting the same old command. Each accepted motor command must be a new upstream decision (`seq` advances).

### 3) Transport with Madhav

1. USB CDC serial echo, **motor disconnected**  
2. If USB on QNX stalls **>60–90 min**, fall back to **UART** (3.3 V, TX/RX crossed, common GND)  
3. Lock packet fields to repo `qnx/PROTOCOL.md` — do not invent a parallel schema  

### 4) Independent watchdog demo (Wed)

With motor secured (or unloaded, clamped):

1. Stream valid commands → motor tracks  
2. Stop Pi TX (or yank serial) → Pico expires → PWM latched off  
3. Reconnect alone does **not** spin motor; needs explicit re-arm  
4. Capture timestamped log / phone video of cutoff  

## Suggested serial contract (draft — confirm with Madhav)

Host → Pico:

```text
CMD session seq duty\n
ARM session\n
DISARM\n
```

Pico → Host (periodic or on CMD):

```text
STAT session seq angle_raw angle_norm duty armed fault\n
```

`duty` ∈ [-1, 1]; Pico clamps to `DUTY_MAX` (start ≤ 0.4 for TT).  
`fault`: `NONE|TIMEOUT|BAD_SEQ|BAD_SESSION|OOR|LATCHED`

## Acceptance

| Gate | When | Pass |
| --- | --- | --- |
| Echo | Tue night | ADC + STAT over serial, motor off |
| Drive | Wed morning | Unloaded direction/stop + timeout latch |
| Integrate | Wed afternoon | Talks to Madhav’s QNX process; dropout → Pico zero |
| Demo-safe | Thu | Cutoff reachable; no unprotected fault while hand on paddle |

## Work with Ahan

- Give him **shaft OD / D-flat**, mounting hole pattern, wire egress needs **tonight**  
- You do **not** CAD; you verify his pot mount does not load the pot shaft  
- Joint Wed: assemble, unpowered sweep, then low-duty local wall with cutoff ready  

## Explicit non-goals

Jetson, neural nets, current-mode torque control claims, polished PCB, Quest, second axis.

## Success bar

A judge-visible clip: **commands stop → motor stops on Pico timeout → stays stopped until re-arm.**  
TT torque can be weak; reliability of disable beats strong haptics.
