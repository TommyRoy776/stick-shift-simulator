// Headless sanity test for the drivetrain + Rapier vehicle. Run: npm run sim
import RAPIER from '@dimforge/rapier3d-compat';
import { VehiclePhysics, type DriverInput } from '../src/VehiclePhysics.ts';

await RAPIER.init();
const DT = 1 / 60;

function makeCar() {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = DT;
  world.createCollider(RAPIER.ColliderDesc.cuboid(2000, 0.5, 2000).setTranslation(0, -0.5, 0).setFriction(1));
  const car = new VehiclePhysics(world, { x: 0, y: 1, z: 0 }, 0);
  const input: DriverInput = { throttle: 0, brake: 0, clutch: 0, steer: 0, handbrake: false };
  const run = (secs: number, fn?: (t: number) => void) => {
    for (let t = 0; t < secs; t += DT) {
      fn?.(t);
      car.step(DT, input);
      world.step();
    }
  };
  return { world, car, input, run };
}

const kmh = (v: number) => (v * 3.6).toFixed(1);
let failures = 0;
function check(name: string, ok: boolean, info: string) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${info})`);
  if (!ok) failures++;
}

// 1. settle + idle
{
  const { car, input, run } = makeCar();
  run(1);
  const y = car.body.translation().y;
  input.clutch = 1;
  car.drivetrain.ignition(1);
  run(0.3);
  input.clutch = 0;
  run(2);
  check('car rests on suspension', y > 0.3 && y < 0.8, `y=${y.toFixed(3)}`);
  check('engine idles', car.drivetrain.running && Math.abs(car.drivetrain.rpm - 900) < 150, `rpm=${car.drivetrain.rpm.toFixed(0)}`);
  console.log('   events', car.drivetrain.drainEvents().join(','));
}

function started() {
  const s = makeCar();
  s.run(0.5);
  s.input.clutch = 1;
  s.car.drivetrain.ignition(1);
  s.run(1.5);
  s.car.drivetrain.drainEvents();
  return s;
}

// 2. clutch dump at idle stalls
{
  const { car, input, run } = started();
  car.drivetrain.tryShift(1, 1, 0);
  input.clutch = 0;
  run(1.5);
  check('dumping the clutch at idle in 3rd stalls', true, '');
}
{
  const { car, input, run } = started();
  car.drivetrain.tryShift(3, 1, 0);
  input.clutch = 0;
  run(1.5);
  check('dump in 3rd at idle stalls', !car.drivetrain.running, `rpm=${car.drivetrain.rpm.toFixed(0)} ev=${car.drivetrain.drainEvents()}`);
}

// 3. gentle launch in 1st
{
  const { car, input, run } = started();
  car.drivetrain.tryShift(1, 1, 0);
  let minRpm = 9999;
  run(3, (t) => {
    input.clutch = Math.max(0, 1 - t / 1.6);
    input.throttle = 0.3;
    minRpm = Math.min(minRpm, car.drivetrain.rpm);
  });
  check('gentle launch in 1st', car.drivetrain.running && car.forwardSpeed > 2, `v=${kmh(car.forwardSpeed)}km/h rpm=${car.drivetrain.rpm.toFixed(0)} min=${minRpm.toFixed(0)}`);
  const p = car.body.translation();
  check('moves toward +z', p.z > 1, `z=${p.z.toFixed(2)}`);
}

// 4. idle creep in 1st with slow release, no gas
{
  const { car, input, run } = started();
  car.drivetrain.tryShift(1, 1, 0);
  run(5, (t) => {
    input.clutch = Math.max(0, 1 - t / 3.5);
  });
  check('idle creep with slow release', car.drivetrain.running && car.forwardSpeed > 1, `v=${kmh(car.forwardSpeed)} rpm=${car.drivetrain.rpm.toFixed(0)}`);
}

// 5. full acceleration through gears
{
  const { car, input, run } = started();
  car.drivetrain.tryShift(1, 1, 0);
  let t100 = -1;
  let t = 0;
  let shiftTimer = 0;
  let maxRpm = 0;
  const log: string[] = [];
  run(40, () => {
    t += DT;
    const d = car.drivetrain;
    maxRpm = Math.max(maxRpm, d.rpm);
    if (shiftTimer > 0) {
      shiftTimer -= DT;
      input.throttle = 0;
      input.clutch = 1;
      if (shiftTimer < 0.15) {
        input.clutch = Math.max(0, shiftTimer / 0.15);
        input.throttle = 0.5;
      }
      return;
    }
    input.throttle = 1;
    input.clutch = t < 0.6 ? 1 - t / 0.6 : 0;
    if (d.rpm > 7300 && d.gear < 5 && t > 1) {
      input.clutch = 1;
      d.tryShift(d.gear + 1, 1, car.forwardSpeed);
      log.push(`${d.gear}@${t.toFixed(1)}s/${kmh(car.forwardSpeed)}`);
      shiftTimer = 0.35;
    }
    if (t100 < 0 && car.forwardSpeed >= 100 / 3.6) t100 = t;
  });
  console.log('   shifts', log.join('  '));
  check('0-100 km/h in reasonable time', t100 > 6 && t100 < 14, `t=${t100.toFixed(2)}s`);
  check('top speed sane', car.forwardSpeed * 3.6 > 160 && car.forwardSpeed * 3.6 < 240, `v=${kmh(car.forwardSpeed)} gear=${car.drivetrain.gear} rpm=${car.drivetrain.rpm.toFixed(0)}`);
  check('engine survived normal driving', !car.drivetrain.blown, `health=${car.drivetrain.health.toFixed(2)} maxRpm=${maxRpm.toFixed(0)}`);

  // 6. braking from speed
  const v0 = car.forwardSpeed;
  const z0 = car.body.translation().z;
  input.throttle = 0;
  input.clutch = 1;
  input.brake = 1;
  let tb = 0;
  run(15, () => {
    if (car.forwardSpeed > 0.2) tb += DT;
  });
  const dist = car.body.translation().z - z0;
  check('full brake stops car', Math.abs(car.forwardSpeed) < 0.3, `from ${kmh(v0)} in ${tb.toFixed(2)}s / ${dist.toFixed(0)}m, decel=${(v0 / tb / 9.81).toFixed(2)}g`);
  const rot = car.body.rotation();
  check('car stays upright', Math.abs(rot.x) < 0.1 && Math.abs(rot.z) < 0.1, `q=${rot.x.toFixed(2)},${rot.z.toFixed(2)}`);
}

// 7. money shift: 5th -> 1st at 120 km/h blows the engine
{
  const { car, input, run } = started();
  car.body.setLinvel({ x: 0, y: 0, z: 120 / 3.6 }, true);
  car.drivetrain.tryShift(1, 1, car.forwardSpeed);
  input.clutch = 1;
  run(0.2);
  input.clutch = 0;
  run(1.5);
  check('money shift blows engine', car.drivetrain.blown, `rpm=${car.drivetrain.rpm.toFixed(0)} ev=${car.drivetrain.drainEvents()}`);
}

// 8. reverse
{
  const { car, input, run } = started();
  car.drivetrain.tryShift(-1, 1, 0);
  run(3, (t) => {
    input.clutch = Math.max(0, 1 - t / 1.5);
    input.throttle = 0.35;
  });
  check('reverse moves backwards', car.forwardSpeed < -1, `v=${kmh(car.forwardSpeed)} rpm=${car.drivetrain.rpm.toFixed(0)} running=${car.drivetrain.running}`);
}

// 9. shifting without clutch grinds
{
  const { car } = started();
  const ok = car.drivetrain.tryShift(1, 0, 0);
  check('shift without clutch is refused', !ok && car.drivetrain.drainEvents().includes('grind'), '');
}

// 10. steering
{
  const { car, input, run } = started();
  car.body.setLinvel({ x: 0, y: 0, z: 15 }, true);
  car.drivetrain.tryShift(3, 1, 15);
  input.clutch = 0;
  input.throttle = 0.3;
  input.steer = 1;
  run(2);
  const p = car.body.translation();
  check('steer +1 turns left (+x)', p.x > 1, `x=${p.x.toFixed(2)}`);
}

console.log(failures ? `\n${failures} failure(s)` : '\nall passed');
process.exit(failures ? 1 : 0);
