# Ahan — CAD / Print Brief (Guardian)

**Owner:** Ahan  
**Lane:** Mechanical (CAD + 3D print)  
**Not your lane:** Pico firmware, QNX, network policy  
**Freeze:** Thu Dec 10 night · **Submit:** Tue Dec 15 2:00 p.m. ET  

## Mission

Design and print a **single-axis haptic paddle** that makes contact obvious. Hapkit-inspired, not Hapkit-perfect. TT brushed DC motor + B10K pot + bench mount. Pretty enclosure is out of scope.

## What you are building

Print **in this order** (start tonight):

1. **Fit coupon** — TT motor shaft bore + pot shaft bore (5–10 min print). Validate fit before full parts.
2. **Base / motor bracket** — clamps to a stable bench; holds motor; leaves power cutoff reachable.
3. **Pivot + paddle arm** — one DOF lever; hand travel feels natural; **hard mechanical stops before pot end-stops**.
4. **Capstan / pulley** — small pulley on motor shaft; cable groove on arc if using cable drive. Assume **TT shaft** (measure before final bore).
5. **Pot mount** — pot senses angle only; **no structural load on pot shaft** (bearing or supported pivot; flexible coupling or friction collar OK).

## Design constraints

| Constraint | Rule |
| --- | --- |
| Motor | Brushed DC from **TT motor** (confirm with Madhav: gearbox shell on/off + shaft OD) |
| Driver | DRV8833 already on hand — leave clearance for wires + heatsinking air |
| Sensing | B10K potentiometer (existing wiring plan on Pico ADC0) |
| Travel | One axis only; stops before pot limits |
| Fasteners | Prefer M3 / common screws; document sizes on the drawing |
| Print | PLA OK; avoid long cosmetic prints, multi-axis, gearboxes, decorative housings |
| Fallback | If print fails, ship a **laser-cut / scrap rigid bracket** — do not reprint a polished assembly |

## Acceptance (Wed noon target)

- [ ] Fit coupon verified on **actual** motor + pot shafts  
- [ ] Base mounts securely; motor does not walk under light load  
- [ ] Hand-move unpowered: smooth arc, no binding, stops work  
- [ ] Pot tracks angle across travel without binding or slipping  
- [ ] Cable/pulley (if used) stays seated; easy to re-tension  
- [ ] Photos of parts + dimensions noted for README  

## Do not build

Quest mount, second paddle, enclosed product shell, complex planetary/gear reduction, multi-axis gimbal.

## Interfaces you must lock with the team tonight

Ask Madhav/Srijith before final bores:

1. Exact motor in hand (TT gearbox body vs bare can) + **shaft diameter / D-flat**  
2. Pot shaft diameter + bushing plan  
3. Capstan cable vs direct link (recommend **cable/capstan** if torque is weak)  
4. Where the Pico + DRV8833 sit relative to the base (service loops, no cable snag on paddle)

## Schedule

| When (ET) | Done means |
| --- | --- |
| Tue night | Fit coupons printing / printed; base+arm CAD frozen enough to print overnight |
| Wed morning | First full print on printer; hand-fit check |
| Wed afternoon | Assemble with Srijith; unpowered sweep OK |
| Thu morning | Only revise if binding/cutoff access is wrong — no redesign for aesthetics |

## Success bar

Judges see a **real paddle hit a wall**. Feel can be soft with a TT motor — that is OK if stops, sensing, and cutoff are clean. Weak motor → still ship passive paddle + simulated duty (Madhav’s call).
