#!/bin/bash
# Android multi-wallet key e2e (December 2026 "the first wallet does not hold its key").
# Runs on the build box (142) only: a headless Android 15 emulator (userdebug image, so the WebView
# of a RELEASE build is reachable over CDP), a local mock wallet service that answers /watch with
# the real address of each viewing key (real signer), and a proxy that lets the emulator reach only
# the host's loopback. Throwaway secrets only; secrets are never printed.
#
#   KA_DIR=/root/zkas/keyaudit FIXAPK=<apk under test> ci/android-keys/run.sh
#
# Scenarios (each prints PASS/FAIL lines; exit 1 on any FAIL):
#   fresh install, no app lock:  create -> Add account -> back to Wallet 1: Receive must not say
#                                "cannot spend", Wallet 1's slot must derive Wallet 1, Wallet 2's
#                                slot must derive Wallet 2
#   fresh install, PIN lock on:  Add account must succeed (it always failed before)
#   separate wallet:             create -> Add separate wallet -> Add account: Wallet 2's own phrase
#                                must still be there (it was overwritten before)
#   upgrade from the broken state of the rc34 test build 2 (B2): the next start puts every key back
set -u
HERE=$(cd "$(dirname "$0")" && pwd); KA_DIR=${KA_DIR:-/root/zkas/keyaudit}; export KA_DIR
T=$KA_DIR/tools; mkdir -p $T $KA_DIR/logs $KA_DIR/out $KA_DIR/avd
cp $HERE/ka.js $HERE/mockd.js $HERE/emuproxy.js $HERE/emu.sh $T/
cp $HERE/../../src/signer/firecash_signer.js $T/firecash_signer.mjs; cp $HERE/../../src/signer/firecash_signer_bg.wasm $T/
tmux has-session -t kaproxy 2>/dev/null || tmux new-session -d -s kaproxy "node $T/emuproxy.js 7897 > $KA_DIR/logs/proxy.log 2>&1"
tmux has-session -t kamock 2>/dev/null || tmux new-session -d -s kamock "node $T/mockd.js 8810 > $KA_DIR/logs/mock.log 2>&1"
tmux has-session -t kaemu 2>/dev/null || tmux new-session -d -s kaemu "bash $T/emu.sh"
ADB="/root/zkas/android-sdk/platform-tools/adb -s emulator-5596"
for i in $(seq 1 90); do [ "$($ADB shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break; sleep 5; done
$ADB root >/dev/null 2>&1; sleep 2
cd $T; fails=0
run() { TAG=$1 STEPS=$2 PIN=${3:-} timeout 900 nice -n 19 node --experimental-websocket ka.js 2>&1 | grep -E "^(PASS|FAIL|STATE|DONE|STEP)" | tee $KA_DIR/logs/e2e-$1.log; grep -q "^FAIL" $KA_DIR/logs/e2e-$1.log && fails=$((fails+1)); }
run fix-nolock "fresh:fix,create,addAccount,state:after-add,check:w2,switch:1,check:w1-back,expect:slots"
run fix-lock "fresh:fix,create,lockon:135790,unlock:135790,addAccount,unlock:135790,state:after-add,expect:noerror,switch:1,unlock:135790,check:w1-back,expect:slots" 135790
run fix-separate "fresh:fix,create,addSeparate,create,addAccount,switch:2,check:w2-back,expect:slots"
[ -f "${B2:-/root/zkas/rc34core/old-b2.apk}" ] && run upgrade-b2 "fresh:b2,create,addAccount,switch:1,state:broken,install:fix,wait:20,reload,wait:10,check:w1-healed,expect:slots"
echo "E2E_FAILS $fails"; [ $fails = 0 ]
