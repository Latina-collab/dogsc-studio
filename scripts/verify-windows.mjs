// Node 24. Synthetic fixtures only. No Electron, screen, network or permission prompts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, writeFile, readFile, link, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { planExport } from '../src/main/exportPlan.ts'
import { publishExport } from '../src/main/exportFile.ts'
import { attachMicrophone } from '../src/renderer/src/core/MicrophoneRecorder.ts'

const bin = process.env.DOGSC_FFMPEG || 'ffmpeg'
const segments = [
  { sourceStart: 0.25, sourceDuration: 0.5, playbackRate: 1 },
  { sourceStart: 1, sourceDuration: 1, playbackRate: 2 },
]
function ff(...args) {
  const r = spawnSync(bin, ['-hide_banner', '-nostdin', ...args], { windowsHide: true, encoding: 'utf8', timeout: 30000 })
  if (r.error) throw r.error
  assert.equal(r.status, 0, r.stderr)
  return r.stderr
}

test('strict output settings and timeline validation', () => {
  const plan = (options, hasAudio = true, seg = segments) => planExport({ input: 'x', segments: seg, options }, hasAudio)
  assert.throws(() => plan({ format: 'm4a' }, false), /没有音轨/)
  assert.throws(() => plan({ format: 'm4a', volume: 0 }), /静音/)
  for (const opts of [{ volume: NaN }, { frameRate: '60' }, { format: 'wav' }, { videoCodec: 'raw' },
    { resolution: '8K' }, { quality: 'unknown' }]) assert.throws(() => plan(opts))
  for (const playbackRate of [0, -1, NaN, Infinity, 101])
    assert.throws(() => plan({}, true, [{ ...segments[0], playbackRate }]))
  assert.throws(() => plan({}, true, []))
  assert.equal(plan({}).seconds, 1)
  assert.doesNotMatch(plan({}, false).args.join(' '), /atrim|aout/)
})

test('microphone opt-in, release on failure and empty device', async () => {
  let calls = 0, stopped = 0
  const audio = { readyState: 'live', stop: () => stopped++ }
  const devices = { getUserMedia: async constraints => {
    calls++
    assert.deepEqual(constraints, { audio: true, video: false })
    return { getAudioTracks: () => [audio], getTracks: () => [audio] }
  }}
  const tracks = []
  const desktop = { getVideoTracks: () => [{ readyState: 'live' }], addTrack: t => tracks.push(t) }
  await attachMicrophone(desktop, false, devices)
  assert.equal(calls, 0)
  await attachMicrophone(desktop, true, devices)
  assert.deepEqual(tracks, [audio])
  assert.equal(stopped, 0)
  await assert.rejects(attachMicrophone({ getVideoTracks: () => [] }, true, devices), /录制源/)
  audio.readyState = 'ended'
  await assert.rejects(attachMicrophone(desktop, true, devices), /麦克风/)
  assert.equal(stopped, 2)
  await assert.rejects(attachMicrophone(desktop, true, { getUserMedia: async () => { throw Error('denied') } }), /denied/)
})

test('transaction protects original, aliases and existing output on encoder failure', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dogsc-file-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const input = join(dir, '原始.mp4'), second = join(dir, '第二段.mp4'), output = join(dir, '成片.mp4'), alias = join(dir, 'alias.mp4'), secondAlias = join(dir, 'second-alias.mp4')
  await writeFile(input, 'source')
  await writeFile(second, 'second-source')
  await writeFile(output, 'old')
  await link(input, alias)
  await link(second, secondAlias)
  const fail = async p => { await writeFile(p, 'partial'); return { code: 1, stderr: 'fail' } }
  for (const target of [input, alias, second, secondAlias]) {
    await assert.rejects(publishExport(input, target, 'mp4', fail, [second]), /覆盖/)
  }
  // R01 发布前二次复查：编码期间目标路径变为受保护素材硬链接，发布前必须拦截且清理临时文件
  const raceTarget = join(dir, 'race-link.mp4')
  await assert.rejects(publishExport(input, raceTarget, 'mp4', async p => {
    await writeFile(p, 'encoded-bytes')
    await link(second, raceTarget)
    return { code: 0, stderr: '' }
  }, [second]), /覆盖/)
  assert.equal(await readFile(second, 'utf8'), 'second-source')
  await rm(raceTarget, { force: true })
  await assert.rejects(publishExport(input, output, 'm4a', fail), /格式/)
  await publishExport(input, output, 'mp4', fail)
  await assert.rejects(publishExport(input, output, 'mp4', async p => {
    await writeFile(p, ''); return { code: 0, stderr: '' }
  }), /为空/)
  const lateCancel = await publishExport(input, output, 'mp4', async p => {
    await writeFile(p, 'finished')
    return { code: 0, stderr: '' }
  }, [], () => false)
  assert.equal(lateCancel.code, -2)
  assert.equal(await readFile(output, 'utf8'), 'old')
  assert.equal(await readFile(input, 'utf8'), 'source')
  assert.equal(await readFile(second, 'utf8'), 'second-source')
  assert.equal((await readdir(dir)).length, 5)
})

test('real FFmpeg cuts, codecs, duration, frame rate, gain, silence, resolution', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dogsc-media-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const input = join(dir, '测试 素材.mp4')
  ff('-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=2.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2.5',
    '-c:v', 'libx264', '-c:a', 'aac', input)
  async function render(options, src = input, audio = true) {
    const plan = planExport({ input: src, segments, options }, audio)
    const output = join(dir, '成片.' + plan.format)
    await publishExport(src, output, plan.format, async p => ({ code: 0, stderr: ff(...plan.args, p) }))
    const info = ff('-i', output, '-f', 'null', '-').split('Stream mapping:')[0]
    const duration = Number(info.match(/Duration: 00:00:([\d.]+)/)?.[1])
    assert.ok(Math.abs(duration - plan.seconds) <= 0.06, info)
    console.log(options, duration, info.match(/Video: \w+|Audio: \w+|\d+ fps|\d{3,}x\d{2,}/g))
    return { info, output }
  }
  const first = await render({ frameRate: 30, quality: 'high' })
  assert.match(first.info, /Video: h264.*320x180.*30 fps/)
  assert.match(first.info, /Audio: aac/)
  const muted = await render({ frameRate: 60, videoCodec: 'hevc', quality: 'compact', volume: 0 })
  assert.match(muted.info, /Video: hevc.*60 fps/)
  assert.doesNotMatch(muted.info, /Audio:/)
  async function mean(volume) {
    const { info, output } = await render({ format: 'm4a', volume })
    assert.match(info, /Audio: aac/)
    assert.doesNotMatch(info, /Video:/)
    return Number(ff('-i', output, '-af', 'volumedetect', '-f', 'null', '-').match(/mean_volume: ([-\d.]+)/)?.[1])
  }
  const diff = await mean(1) - await mean(0.5)
  console.log('gain difference in dB', diff)
  assert.ok(Math.abs(diff - 6.02) < 0.4)
  const silent = join(dir, 'silent.mp4')
  ff('-f', 'lavfi', '-i', 'color=size=2048x1152:rate=30:duration=2.5', '-c:v', 'libx264', '-preset', 'ultrafast', silent)
  const resized = await render({ quality: 'maximum', resolution: '1080p', frameRate: 30 }, silent, false)
  assert.match(resized.info, /1920x1080/)
  assert.doesNotMatch(resized.info, /Audio:/)
})
