E=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
S=${LOOM_EVIDENCE_DIR:-$(mktemp -d /tmp/loom-evidence-XXXXXX)}
mkdir -p "$S/run"; chmod 700 "$S/run"
unset DISPLAY WAYLAND_DISPLAY HYPRLAND_INSTANCE_SIGNATURE SWAYSOCK DBUS_SESSION_BUS_ADDRESS
export XDG_RUNTIME_DIR=$S/run
printf 'output HEADLESS-1 resolution 1600x1000 position 0 0\ndefault_border none\nfocus_follows_mouse no\n' > "$S/sway.conf"
WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 nohup sway -c "$S/sway.conf" > "$S/sway.log" 2>&1 &
sleep 2
export WAYLAND_DISPLAY=wayland-1 SWAYSOCK=$(ls "$S"/run/sway-ipc.*)
mkfifo "$S/pointer"; nohup python3 "$E/pointer.py" "$S/pointer" > "$S/pointer.log" 2>&1 &
p() { printf '%s\n' "$@" > "$S/pointer"; }
g() { grim "$S/$1.png"; echo "$S/$1.png"; }
run() { curl -s -m 170 --data-binary @- http://127.0.0.1:7799/; }
start() {
  (LOOM_BROWSER_PROTOTYPE_DRIVE_PORT=7799 LOOM_BROWSER_PROTOTYPE_FLAGS='--ozone-platform=wayland' nohup node "$E/../launch.ts" > "$S/app.log" 2>&1 &)
  for _ in $(seq 60); do grep -q 'drive ready' "$S/app.log" && break; sleep .5; done
  (nohup wtype -s 100000000 > /dev/null 2>&1 &)
}
embed() { run <<<"await loom(\`const s=document.querySelector('[aria-label=Embedding]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,'$1'); s.dispatchEvent(new Event('change',{bubbles:true}))\`); await wait(2500); return proto.pages.get(2).embedding"; }
tab() { run <<<"await loom(\`await window.loom.invoke('sessions.setPanels',{id:2,panels:{side:{panels:['browser','changes'],shown:'$1',open:$2},dock:{panels:[],shown:null,open:false}}})\`); await wait(900)"; }
hidden() { run < "$E/hidden.js"; }
flood() { sed "s/BREAKER/$1/;s/SECS/$2/;s/PAGE/'flood(200)'/" "$E/flood.js" | run; }
