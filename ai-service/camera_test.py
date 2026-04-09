"""
Simulates camera person detection without a real camera or webcam.
Sends fake person data through WebSocket so you can test avatar spawning in the 3D room.

Run:
  1. Start the server: node server/index.js
  2. Run this: python ai-service/camera_test.py
  3. Open browser: http://localhost:3000/sessions -> Enter Room
"""

import asyncio
import json
import math
import os
import time
import random

import websockets

WS_URL = os.getenv("WS_BRIDGE_URL", "ws://localhost:3000/ws-camera")
CAMERA_SECRET = os.getenv("CAMERA_SECRET", "metaroom-camera-2024")


# Simulated persons walking around the room
SIMULATED_PERSONS = [
    {
        "trackId": "sim_peter",
        "username": "peter",
        "isRegistered": True,
        "baseX": 3.0,
        "baseZ": 3.5,
        "radiusX": 2.0,
        "radiusZ": 1.5,
        "speed": 0.3
    },
    {
        "trackId": "sim_unknown1",
        "username": "unknown_1",
        "isRegistered": False,
        "baseX": 7.0,
        "baseZ": 4.0,
        "radiusX": 1.5,
        "radiusZ": 1.0,
        "speed": 0.5
    },
    {
        "trackId": "sim_unknown2",
        "username": "unknown_2",
        "isRegistered": False,
        "baseX": 5.0,
        "baseZ": 2.0,
        "radiusX": 1.0,
        "radiusZ": 2.0,
        "speed": 0.2
    }
]


def get_positions(t):
    """Calculate simulated positions at time t."""
    persons = []
    for p in SIMULATED_PERSONS:
        x = p["baseX"] + math.sin(t * p["speed"]) * p["radiusX"]
        z = p["baseZ"] + math.cos(t * p["speed"] * 0.7) * p["radiusZ"]
        # Clamp to room bounds (0-10, 0-7)
        x = max(0.5, min(9.5, x))
        z = max(0.5, min(6.5, z))
        persons.append({
            "trackId": p["trackId"],
            "username": p["username"],
            "x": round(x, 2),
            "z": round(z, 2),
            "isRegistered": p["isRegistered"]
        })
    return persons


async def main():
    print("=" * 50)
    print("  MetaRoom Camera Simulator")
    print("  (no camera needed)")
    print("=" * 50)
    print()
    print(f"Connecting to {WS_URL}...")

    try:
        ws = await websockets.connect(WS_URL)
    except Exception as e:
        print(f"ERROR: Could not connect to WebSocket: {e}")
        print("Make sure the Node.js server is running: node server/index.js")
        return

    # Authenticate as camera service
    await ws.send(json.dumps({
        "type": "camera-auth",
        "secret": CAMERA_SECRET
    }))

    response = await ws.recv()
    msg = json.loads(response)
    if msg.get("type") != "auth-ok":
        print(f"Authentication failed: {msg}")
        return

    print("Connected and authenticated!")
    print()
    print("Simulating 3 persons walking around the room:")
    print("  - peter (registered, will load GLB model if available)")
    print("  - unknown_1 (orange capsule avatar)")
    print("  - unknown_2 (orange capsule avatar)")
    print()
    print("Open http://localhost:3000/sessions and click 'Enter Room' to see them.")
    print("Press Ctrl+C to stop.")
    print()

    t = 0
    try:
        while True:
            persons = get_positions(t)
            await ws.send(json.dumps({
                "type": "camera-presence",
                "persons": persons,
                "timestamp": time.time()
            }))

            names = ", ".join(f"{p['username']}({p['x']},{p['z']})" for p in persons)
            print(f"\r[t={t:.1f}] {names}  ", end="", flush=True)

            t += 0.5
            await asyncio.sleep(0.5)

    except KeyboardInterrupt:
        print("\n\nStopping simulation...")

    # Send empty presence to clear avatars
    await ws.send(json.dumps({
        "type": "camera-presence",
        "persons": [],
        "timestamp": time.time()
    }))

    await ws.close()
    print("Done.")


if __name__ == "__main__":
    asyncio.run(main())
