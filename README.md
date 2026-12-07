# Manual Shift

A low-poly stick-shift driving simulator: three.js + Rapier + TypeScript + Vite.

```
npm install
npm run dev      # play at http://localhost:5173
npm run build    # static build in dist/
npm run sim      # headless drivetrain/physics checks
```

## Maps
The homepage lets you pick a map (or open `?map=circuit`, `?map=treadmill` or `?map=parking` directly):

- **Hillside Circuit**: a 1.6 km track with lap timing.
- **Shift Treadmill**: an endless straight with a shift coach. A green band on the rev counter shows when to upshift, and every shift is graded (upshifts on rpm timing, smoothness and speed; downshifts on rev-matching). It also tracks distance, top speed and 0–100 times. **T** switches between Performance (6200–7400 rpm) and Economy (2400–3200 rpm) mode.
- **Parking Lot**: parallel, perpendicular and 45° angled parking. Get all four corners inside the glowing bay and stay stopped for 1.5 s. Your time and the number of times you hit something are recorded. **T** goes to the next challenge, **Backspace** restarts the current one, and the top-down camera is on by default.

## Controls
To change the keys, edit `keybindings.json` in the project root. Each action maps to one or more
[`KeyboardEvent.code`](https://developer.mozilla.org/docs/Web/API/UI_Events/Keyboard_event_code_values)
values. The dev server reloads when you save, and the help panel and on-screen hints show the new keys.
The defaults are:

| Key | Action |
| --- | --- |
| W / S | Gas / brake |
| A / D | Steer |
| Shift | Clutch (hold; the pedal comes up gradually when released) |
| 1–5, R, N | Select gear (clutch in) · E / Q shift up / down |
| I | Ignition (clutch in or neutral; rolling in gear = bump start) |
| Space | Handbrake |
| C | Camera: chase / cockpit / top-down |
| T | Map action (coach mode / next parking challenge) |
| Backspace / Enter | Reset car / rebuild engine |
| H / M / Esc | Help / mute / pause |

The H-pattern shifter (lower right) can be dragged with the mouse, and the pedals (lower left) can be pressed; slide up while holding to ease a pedal off.

## Mechanics
- Engine RPM is simulated with a torque curve, idle control, a fuel-cut limiter at 7,900 rpm and a friction clutch with a bite zone.
- **Stall**: RPM below ~380 (dump the clutch, wrong gear for the speed, braking to a stop in gear).
- **Grind**: engaging a gear without the clutch; reverse is refused while rolling forward.
- **Blow-up**: sustained time above redline overheats the engine; a money-shift past 8,300 rpm damages it, and anything past 9,800 rpm destroys it.
- **Lugging**: full throttle at very low RPM in gear. **Clutch burn**: slipping the clutch under load heats it and reduces its grip.

## Layout
- `src/Drivetrain.ts`: engine, clutch, gearbox (pure logic)
- `src/VehiclePhysics.ts`: Rapier raycast vehicle + drivetrain coupling
- `src/CarModel.ts`: procedural low-poly 80s hatchback
- `src/Track.ts`: circuit geometry and scenery
- `src/maps/`: the three maps (`CircuitMap`, `TreadmillMap`, `ParkingMap`) behind a shared `GameMap` interface
- `src/ui/`: gauge, pedals, shifter
- `src/main.ts`: game loop, camera, HUD

## Disclaimer
Manual Shift is a game for entertainment. It is not a driving class and does not reflect real driving. Players must tick the box and click **I agree** on the disclaimer before the map select or any map loads. Their agreement is remembered in that browser. To ask everyone again after changing the wording, bump `VERSION` in `src/Disclaimer.ts`. The disclaimer can be read again from the link on the homepage and the start card.
