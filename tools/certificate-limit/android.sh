#!/usr/bin/env bash
set -Eeuo pipefail
# For certificate-limit.yml, on GitHub's Linux machines: a new Android phone in Google's emulator.
readonly MADE="$1" TOOLS="${ANDROID_HOME}/cmdline-tools/latest/bin" IMAGE="system-images;android-${2};google_apis;x86_64"
# The tool that makes the phone and the one that starts it otherwise look in different folders on these machines.
export ANDROID_AVD_HOME="${HOME}/.android/avd"; mkdir -p "${ANDROID_AVD_HOME}"
export PATH="${PATH}:${ANDROID_HOME}/platform-tools:${ANDROID_HOME}/emulator"
yes | "${TOOLS}/sdkmanager" --licenses > /dev/null || true
"${TOOLS}/sdkmanager" --install "${IMAGE}" emulator platform-tools > /dev/null
echo no | "${TOOLS}/avdmanager" create avd --name limit --package "${IMAGE}" --device pixel_7 --force
emulator -avd limit -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -memory 4096 > /tmp/emulator.log 2>&1 &
trap '[[ $? -eq 0 ]] || tail -30 /tmp/emulator.log' EXIT
timeout 600 adb wait-for-device shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 2; done'
adb root; sleep 3; adb wait-for-device
# Where Android keeps the certificates a person adds in Settings.
for which in limited control; do
  hash="$(openssl x509 -subject_hash_old -noout -in "${MADE}/${which}.pem")"
  adb push "${MADE}/${which}.pem" "/data/local/tmp/${hash}.0"
  adb shell "mkdir -p /data/misc/user/0/cacerts-added && cp /data/local/tmp/${hash}.0 /data/misc/user/0/cacerts-added/ && chown -R system:system /data/misc/user/0/cacerts-added && chmod 755 /data/misc/user/0/cacerts-added && chmod 644 /data/misc/user/0/cacerts-added/${hash}.0 && restorecon -R /data/misc/user/0/cacerts-added"
done
adb shell am set-debug-app --persistent com.android.chrome
adb shell "echo '_ --disable-fre --no-first-run --no-default-browser-check --host-resolver-rules=\"MAP public-site.example 10.0.2.2, MAP 203.0.113.10 10.0.2.2\"' > /data/local/tmp/chrome-command-line && chmod 644 /data/local/tmp/chrome-command-line"
adb shell dumpsys package com.android.chrome | grep -m1 versionName
adb shell am start -a android.intent.action.VIEW -d about:blank com.android.chrome; sleep 25
result=0
node "$(dirname "$0")/check.mjs" "${MADE}" adb shell am start -a android.intent.action.VIEW -d "{url}" com.android.chrome || result=1
adb exec-out screencap -p > "${MADE}/android.png"
adb emu kill || true
exit "${result}"
