import os, socket, struct, sys, time

sock = socket.socket(socket.AF_UNIX)
sock.connect(os.path.join(os.environ["XDG_RUNTIME_DIR"], os.environ["WAYLAND_DISPLAY"]))


def send(target, opcode, body=b""):
    sock.sendall(struct.pack("<IHH", target, opcode, 8 + len(body)) + body)


def text(value):
    raw = value.encode() + b"\0"
    return struct.pack("<I", len(raw)) + raw + b"\0" * (-len(raw) % 4)


send(1, 1, struct.pack("<I", 2))
send(1, 0, struct.pack("<I", 3))
found, data = {}, b""
while True:
    data += sock.recv(65536)
    done = False
    while len(data) >= 8:
        target, opcode, size = struct.unpack("<IHH", data[:8])
        if len(data) < size:
            break
        body, data = data[8:size], data[size:]
        if target == 2 and opcode == 0:
            name, length = struct.unpack("<II", body[:8])
            found[body[8 : 7 + length].decode()] = name
        done = done or target == 3
    if done:
        break
send(2, 0, struct.pack("<I", found["zwlr_virtual_pointer_manager_v1"]) + text("zwlr_virtual_pointer_manager_v1") + struct.pack("<II", 1, 4))
send(4, 0, struct.pack("<II", 0, 5))
now = lambda: int(time.monotonic() * 1000) & 0xFFFFFFFF
WIDTH, HEIGHT = 1600, 1000


def move(x, y):
    send(5, 1, struct.pack("<IIIII", now(), int(x), int(y), WIDTH, HEIGHT))
    send(5, 4)


def button(code, down):
    send(5, 2, struct.pack("<III", now(), code, down))
    send(5, 4)


at = (0, 0)
while True:
    for line in open(sys.argv[1]):
        what, *args = line.split()
        if what == "move":
            to, steps = (float(args[0]), float(args[1])), int(args[2]) if len(args) > 2 else 1
            for i in range(1, steps + 1):
                move(at[0] + (to[0] - at[0]) * i / steps, at[1] + (to[1] - at[1]) * i / steps)
                time.sleep(0.012)
            at = to
        elif what in ("down", "up"):
            button({"left": 272, "right": 273}[args[0] if args else "left"], what == "down")
        elif what == "wheel":
            send(5, 5, struct.pack("<I", 0))
            send(5, 3, struct.pack("<IIi", now(), 0, int(float(args[0]) * 256)))
            send(5, 4)
        elif what == "sleep":
            time.sleep(float(args[0]))
