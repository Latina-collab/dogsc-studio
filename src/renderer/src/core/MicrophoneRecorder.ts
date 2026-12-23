// Swift source: Sources/DogSCApp/Capture/MicrophoneRecorder.swift（1065 行）@ 5322419
// L273 start → attachMicrophone. Windows records the default mic into the desktop WebM.
// Monitoring, device switching and independent source clocks are not implemented here.
export async function attachMicrophone(desktop: MediaStream, enabled: boolean, devices: MediaDevices) {
  if (!enabled) return
  const mic = await devices.getUserMedia({ audio: true, video: false })
  try {
    const audio = mic.getAudioTracks().find(t => t.readyState === 'live')
    if (!audio) throw new Error('没有可用的麦克风音轨')
    if (!desktop.getVideoTracks().some(t => t.readyState === 'live')) throw new Error('录制源已关闭')
    desktop.addTrack(audio)
    mic.getTracks().forEach(t => { if (t !== audio) t.stop() })
  } catch (error) {
    mic.getTracks().forEach(t => t.stop())
    throw error
  }
}
