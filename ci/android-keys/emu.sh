#!/bin/bash
# keyaudit: headless Android 15 emulator, own AVD, port 5596; only way out is emuproxy on 7897 (host loopback)
source /root/zkas/android-env.sh
export ANDROID_AVD_HOME=${KA_DIR:-/root/zkas/keyaudit}/avd
A=/root/zkas/android-sdk
[ -d $ANDROID_AVD_HOME/ka35.avd ] || echo no | $A/cmdline-tools/latest/bin/avdmanager create avd -n ka35 -k "system-images;android-35;google_apis;x86_64" -d pixel_7 --force
QEMU_AUDIO_DRV=none nice -n 10 $A/emulator/emulator -avd ka35 -port 5596 -no-window -no-boot-anim -no-audio -gpu swiftshader_indirect -no-snapshot -memory 3072 -cores 4 -http-proxy http://127.0.0.1:7897 > ${KA_DIR:-/root/zkas/keyaudit}/logs/emu.log 2>&1
