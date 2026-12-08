#!/bin/bash
# Independent review of 80298db: the scenarios the first run did not cover, on the review build (RVAPK)
# and on the upgrade paths rc33 -> review and b2 -> review. Same harness and rules as run.sh (throwaway
# secrets only, never printed). Usage on 142: KA_DIR=/root/zkas/keyaudit RVAPK=<apk> ci/android-keys/review.sh [names...]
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
cd $T; fails=0; P=135790
run() { [ -n "$ONLY" ] && ! tr ' ' '\n' <<<"$ONLY" | grep -qx -- "$1" && return; TAG=rv-$1 OUT=$KA_DIR/out/rv-$1 STEPS=$2 PIN=${3:-} BACKUP_ACCOUNTS=${BACKUP_ACCOUNTS:-2} timeout 1500 nice -n 19 node --experimental-websocket ka.js 2>&1 | grep -E "^(PASS|FAIL|STATE|DONE|STEP|RECEIVE|REVEAL)" > $KA_DIR/logs/rv-$1.log; grep -q "^FAIL\|^STEP ERROR" $KA_DIR/logs/rv-$1.log && fails=$((fails+1)); echo "$1 $(grep -c ^PASS $KA_DIR/logs/rv-$1.log) pass $(grep -c '^FAIL\|^STEP ERROR' $KA_DIR/logs/rv-$1.log) fail"; }
ONLY="${*:-}"
H="wait:20,reload,wait:15"
CHK="expect:slots,expect:distinct"
# fresh installs of the review build
run 3acct-nolock "fresh:rv,create,addAccount,addAccount,switch:1,check:w1,reveal:w1,$CHK"
run 3acct-pin "fresh:rv,create,lockon:$P,unlock:$P,addAccount,unlock:$P,addAccount,unlock:$P,switch:1,unlock:$P,check:w1,$CHK" $P
run restore2 "gen:A,fresh:rv,create,restorePhrase:A,addAccount,switch:2,check:w2,reveal:w2,switch:1,check:w1,$CHK"
run watch2 "gen:B,fresh:rv,create,watchonly:B,addAccount,switch:1,check:w1,$CHK"
run backup3 "gen:C,fresh:rv,backupRestore:C,$H,switch:1,check:w1,$CHK"
run remove-readd "fresh:rv,create,addAccount,removeActive,addAccount,switch:1,check:w1,$CHK"
run pinpay "fresh:rv,create,lockon:$P,unlock:$P,pinpay:$P,addAccount,unlock:$P,switch:1,unlock:$P,$CHK" $P
# upgrades from the broken state
run up-rc33 "fresh:rc33,create,addAccount,switch:1,state:broken,install:rv,$H,check:w1,reveal:w1,$CHK"
run up-rc33-3acct "fresh:rc33,create,addAccount,addAccount,switch:1,state:broken,install:rv,$H,check:w1,$CHK"
run up-b2 "fresh:b2,create,addAccount,switch:1,state:broken,install:rv,$H,check:w1,$CHK"
run up-rc33-pinafter "fresh:rc33,create,addAccount,switch:1,lockon:$P,unlock:$P,state:broken,install:rv,unlock:$P,wait:20,$CHK,lockoff:$P,reload,wait:10,$CHK" $P
run up-b2-pinafter "fresh:b2,create,addAccount,switch:1,lockon:$P,unlock:$P,state:broken,install:rv,unlock:$P,wait:20,$CHK" $P
run up-rc33-kill "fresh:rc33,create,addAccount,switch:1,state:broken,install:rv,kill:600,kill:1200,kill:2000,kill:3500,launch,wait:20,$CHK"
run up-rc33-backup "gen:D,fresh:rc33,backupRestore:D,state:broken,install:rv,$H,$CHK"
run up-rc33-restore2 "gen:E,fresh:rc33,create,restorePhrase:E,addAccount,switch:2,state:broken,install:rv,$H,switch:1,$CHK"
run up-rc33-watch2 "gen:F,fresh:rc33,create,watchonly:F,addAccount,state:broken,install:rv,$H,switch:1,$CHK"
run up-rc33-dupreg "fresh:rc33,create,addAccount,switch:1,svcforget:1,wait:40,state:dup,install:rv,$H,wait:20,state:after,$CHK"
run up-rc33-remove "fresh:rc33,create,addAccount,switch:1,install:rv,$H,switch:2,removeActive,addAccount,switch:1,check:w1,$CHK"
run up-rc33-pinpay "fresh:rc33,create,addAccount,switch:1,lockon:$P,unlock:$P,pinpay:$P,install:rv,unlock:$P,wait:15,state:viewonly,reveal:w1,wait:12,$CHK" $P
echo "RV_FAILS $fails"
