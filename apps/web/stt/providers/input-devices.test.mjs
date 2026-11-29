import assert from "node:assert/strict";
import test from "node:test";

import { enumerateAudioInputs } from "./input-devices.mjs";

test("enumerates only audio input metadata without opening a microphone", async () => {
  let microphoneRequests = 0;
  const devices = await enumerateAudioInputs({
    async enumerateDevices() {
      return [
        { kind: "audioinput", deviceId: "mic-1", label: "USB Microphone", groupId: "group-1" },
        { kind: "audiooutput", deviceId: "speaker-1", label: "Speaker" },
        { kind: "videoinput", deviceId: "camera-1", label: "Camera" },
        { kind: "audioinput", deviceId: "mic-2", label: "" },
      ];
    },
    getUserMedia() { microphoneRequests += 1; },
  });
  assert.deepEqual(devices, [
    { deviceId: "mic-1", label: "USB Microphone", groupId: "group-1" },
    { deviceId: "mic-2", label: "麥克風 2", groupId: "" },
  ]);
  assert.equal(microphoneRequests, 0);
});
