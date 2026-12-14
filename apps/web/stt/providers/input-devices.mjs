export async function enumerateAudioInputs(mediaDevices = navigator.mediaDevices) {
  if (typeof mediaDevices?.enumerateDevices !== "function") return [];
  const devices = await mediaDevices.enumerateDevices();
  return devices
    .filter(device => device.kind === "audioinput")
    .map((device, index) => ({
      deviceId: String(device.deviceId || ""),
      label: String(device.label || `麥克風 ${index + 1}`),
      groupId: String(device.groupId || ""),
    }));
}
