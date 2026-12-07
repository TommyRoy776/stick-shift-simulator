# Manual shift driving simulator

## introduction
A driving game that let the player to drive a car use clutch and shift stick to control a vehicle. 
The player can switch between third person and first person view 
A default track map would be the only map for now

## UI
- On the lower right would be a stick shift pattern controller would be handling gear shifting, player has to release the clutch when shifting and apply other manual shift logic if you can.    
- On the lower left would be a the clutch, brake, gas pedals. It controls the car movement and interaction with the clutch. 
- on the top of the 3 pedals, it would be a odometer to show the rpm of the engine(low rpm can cause engine stall and high rpm can blow up the engine and other conditions you can add up) and the speed of the car(reflect it by the gear)

## control 
WASD, AD for steering left and right, WS for accelerate forward and backward. 

## vehicle
For now create a regular low poly sedan reference to AE86.  


## Stack
- three.js for rendering. It's the most widely used option, with the most examples, and it's what I know best.
- Rapier (@dimforge/rapier3d-compat) for physics. It's written in Rust and compiled to WebAssembly, so it's fast enough for thousands of -     pieces. It beats cannon-es once you have serious amounts of destruction.
- TypeScript + Vite for the project: instant reload while you play, and a static build you can host anywhere (Vercel, Netlify, GitHub Pages).
- No framework. You know React, but react-three-fiber gets in the way of a tight game loop. Plain three.js with a few classes is simpler here.

## references
./references include image references for what I want in game