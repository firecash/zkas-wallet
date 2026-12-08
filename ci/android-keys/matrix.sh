#!/bin/bash
# Key-origin matrix (December 2026, "Wallet 1 holds no key after build 4"): Wallet 1 made each way on
# rc33, Add account with and without a lock and with switches around it, then the upgrade to the build
# under test (B4). Also counts where the lost secret still sits in the WebView's leveldb (counts only).
# Usage on 142: KA_DIR=/root/zkas/keyaudit B4=<apk> ci/android-keys/matrix.sh [names...]
set -u
HERE=$(cd "$(dirname "$0")" && pwd); KA_DIR=${KA_DIR:-/root/zkas/keyaudit}; export KA_DIR
T=$KA_DIR/tools; mkdir -p $T $KA_DIR/logs $KA_DIR/out
cp $HERE/ka.js $HERE/mockd.js $HERE/emuproxy.js $HERE/emu.sh $T/
tmux has-session -t kaproxy 2>/dev/null || tmux new-session -d -s kaproxy "node $T/emuproxy.js 7897 > $KA_DIR/logs/proxy.log 2>&1"
tmux has-session -t kamock 2>/dev/null || tmux new-session -d -s kamock "node $T/mockd.js 8810 > $KA_DIR/logs/mock.log 2>&1"
tmux has-session -t kaemu 2>/dev/null || tmux new-session -d -s kaemu "bash $T/emu.sh"
ADB="/root/zkas/android-sdk/platform-tools/adb -s emulator-5596"
for i in $(seq 1 90); do [ "$($ADB shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break; sleep 5; done
$ADB root >/dev/null 2>&1; sleep 2
cd $T; P=135790; TO=${TO:-b4}
run() { [ -n "$ONLY" ] && ! tr ' ' '\n' <<<"$ONLY" | grep -qx -- "$1" && return; TAG=mx-$1${SUF:-} OUT=$KA_DIR/out/mx-$1${SUF:-} STEPS=$2 PIN=${3:-} BACKUP_ACCOUNTS=${BACKUP_ACCOUNTS:-0} timeout 2400 nice -n 19 node --experimental-websocket ka.js 2>&1 | grep -E "^(PASS|FAIL|STATE|DONE|STEP|RECEIVE|REVEAL)" > $KA_DIR/logs/mx-$1${SUF:-}.log; echo "$1${SUF:-} $(grep -c ^PASS $KA_DIR/logs/mx-$1${SUF:-}.log) pass $(grep -c '^FAIL\|^STEP ERROR' $KA_DIR/logs/mx-$1${SUF:-}.log) fail"; }
ONLY="${*:-}"
U="install:$TO,wait:20,reload,wait:15"
# (a) Wallet 1 = a 64-hex key (legacy / imported). Add account needs a phrase: a separate wallet supplies it.
run hex-nolock "genhex:H,fresh:rc33,importFirst:H,state:w1,addAccount,state:refused,addSeparate,create,switch:1,addAccount,state:after-add,ldb:H/after-add,switch:2,switch:1,ldb:H/after-switch,$U,state:b4,check:w1,reveal:w1,ldb:H/after-b4,wait:30,state:final,expect:slots"
run hex-lock "genhex:H,fresh:rc33,importFirst:H,addSeparate,create,switch:1,lockon:$P,unlock:$P,addAccount,unlock:$P,state:after-add,ldb:H/after-add,$U,unlock:$P,wait:20,state:b4,check:w1,reveal:w1,wait:30,state:final,expect:slots" $P
run hex-timeout "genhex:H,fresh:rc33,importFirst:H,addSeparate,create,switch:1,svcfail:1,addAccount,svcfail:0,state:after-fail,ldb:H/after-fail,reload,wait:15,state:after-reload,$U,state:b4,check:w1,reveal:w1,wait:30,state:final,expect:slots"
# (b) a separately imported phrase (not this phone's phrase), active while Add account runs
run sep-nolock "gen:B,fresh:rc33,create,restorePhrase:B,state:w2,switch:1,switch:2,addAccount,state:after-add,ldb:B/after-add,$U,state:b4,switch:2,check:w2,reveal:w2,ldb:B/after-b4,wait:30,state:final,expect:slots"
run sep-lock "gen:B,fresh:rc33,create,restorePhrase:B,lockon:$P,unlock:$P,addAccount,unlock:$P,state:after-add,$U,unlock:$P,wait:20,state:b4,switch:2,unlock:$P,check:w2,wait:30,state:final,expect:slots" $P
# (b0) the FIRST wallet imported from a phrase: it becomes the phone's phrase
run imp1-nolock "gen:A,fresh:rc33,importFirst:A,addAccount,switch:1,state:after-add,$U,state:b4,check:w1,reveal:w1,wait:30,state:final,expect:slots"
# (c) created in the app (the phone's phrase), with switches before and after
run made-nolock "fresh:rc33,create,addAccount,switch:1,switch:2,switch:1,state:after-add,$U,state:b4,check:w1,reveal:w1,wait:30,state:final,expect:slots"
run made-timeout "fresh:rc33,create,svcfail:1,addAccount,svcfail:0,state:after-fail,$U,state:b4,check:w1,reveal:w1,wait:30,state:final,expect:slots"
run made-lock "fresh:rc33,create,lockon:$P,unlock:$P,addAccount,unlock:$P,state:after-add,$U,unlock:$P,wait:20,state:b4,check:w1,wait:30,state:final,expect:slots" $P
# (d) restored from a backup file: a phrase backup, and a backup of a 64-hex wallet
run bk-phrase "gen:D,fresh:rc33,backupRestore:D,addAccount,switch:1,state:after-add,$U,state:b4,check:w1,reveal:w1,wait:30,state:final,expect:slots"
run bk-hex "genhex:H,fresh:rc33,backupRestore:H,addSeparate,create,switch:1,addAccount,state:after-add,ldb:H/after-add,$U,state:b4,check:w1,reveal:w1,ldb:H/after-b4,wait:30,state:final,expect:slots"
