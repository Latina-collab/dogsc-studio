/**
 * DogSC Windows — 批量导出队列（R02 / H5）
 *
 * 每个队列项在入队时绑定不可变的完整工程快照（ExportProjectSnapshot：工程 ID、版本、素材、剪辑、
 * 隐私遮罩/视觉特效、字幕、画中画、多轨与混音参数），切换工程后旧任务仍严格导出其原始工程，
 * 与单次导出共用同一套统一渲染计划；合成失败时停止并报错，严禁静默降级为无遮罩原画。
 */
import { useEffect, useState } from 'react'
import { Button, Card, Input, InputNumber, Modal, Progress, Select, Space, Tag, Typography, message } from 'antd'
import type { ExportRangeSpec, OutputOptions } from '../../../export-options'
import {
  summarizeSnapshotEffects,
  type ExportProjectSnapshot,
} from '../core/UnifiedExportRunner'

const { Text } = Typography

export interface BatchExportJob {
  id: string
  label: string
  projectId: string
  projectTitle: string
  projectVersion: number
  effectTags: string[]
  snapshot: ExportProjectSnapshot
  format: 'mp4' | 'm4a' | 'gif'
  resolution: OutputOptions['resolution']
  quality: OutputOptions['quality']
  bitrateMode: 'quality' | 'custom'
  customBitrateKbps?: number
  range?: ExportRangeSpec
  fileName: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'canceled'
  progress: number
  outputPath?: string
  error?: string
  /** 测试或故障隔离用 */
  forceFailInvalidPath?: boolean
  /** 测试禁止合成失败静默降级原画 */
  simulateRenderFailure?: boolean
}

interface Props {
  open: boolean
  onClose: () => void
  defaultTitle: string
  outputDuration: number
  jobs: BatchExportJob[]
  setJobs: React.Dispatch<React.SetStateAction<BatchExportJob[]>>
  onCaptureSnapshot: () => ExportProjectSnapshot | null
  onExecuteSingleJob: (
    job: BatchExportJob,
    onProgress: (pct: number) => void
  ) => Promise<{ ok: boolean; output?: string; error?: string }>
}

export default function BatchExportModal({
  open,
  onClose,
  defaultTitle,
  outputDuration,
  jobs,
  setJobs,
  onCaptureSnapshot,
  onExecuteSingleJob,
}: Props) {
  const [running, setRunning] = useState(false)
  const [newFormat, setNewFormat] = useState<'mp4' | 'm4a' | 'gif'>('mp4')
  const [newResolution, setNewResolution] = useState<OutputOptions['resolution']>('1080p')
  const [newFileName, setNewFileName] = useState(`${defaultTitle || 'DogSC_批量导出'}`)
  const [newStart, setNewStart] = useState(0)
  const [newEnd, setNewEnd] = useState(0)

  // 切换工程或重新打开弹窗时，更新新任务的默认文件名，但不改动队列中已绑定快照的旧任务
  useEffect(() => {
    if (open) {
      setNewFileName(defaultTitle || 'DogSC_批量导出')
    }
  }, [open, defaultTitle])

  const addJob = () => {
    const snap = onCaptureSnapshot()
    if (!snap) {
      message.warning('当前未打开有效视频素材，无法加入批量队列')
      return
    }
    const ext = newFormat
    const cleanBase = (newFileName.trim() || snap.projectTitle || 'DogSC_导出').replace(/\.(mp4|m4a|gif)$/i, '')
    const maxDur = Math.max(snap.outputDuration, outputDuration, 0)
    const range =
      newEnd > newStart + 0.05
        ? { start: Math.max(0, newStart), end: Math.min(Math.max(maxDur, newEnd), newEnd) }
        : undefined
    const job: BatchExportJob = {
      id: `job_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      label: `${cleanBase}.${ext} (${newFormat.toUpperCase()}${newFormat === 'mp4' ? ` · ${newResolution}` : ''})`,
      projectId: snap.projectId,
      projectTitle: snap.projectTitle,
      projectVersion: snap.projectVersion,
      effectTags: summarizeSnapshotEffects(snap),
      snapshot: snap,
      format: newFormat,
      resolution: newResolution,
      quality: snap.defaultOutput.quality || 'high',
      bitrateMode: snap.defaultOutput.bitrateMode || 'quality',
      customBitrateKbps: snap.defaultOutput.customBitrateKbps,
      range,
      fileName: `${cleanBase}.${ext}`,
      status: 'queued',
      progress: 0,
    }
    setJobs(prev => [...prev, job])
  }

  const runQueue = async () => {
    if (jobs.length === 0) return message.warning('请先添加至少一个导出任务')
    setRunning(true)
    try {
      const snapshot = [...jobs]
      let failedCount = 0
      for (const job of snapshot) {
        if (job.status === 'done') continue
        setJobs(prev => prev.map(j => (j.id === job.id ? { ...j, status: 'running', progress: 0, error: undefined } : j)))
        try {
          const res = await onExecuteSingleJob(job, pct => {
            setJobs(prev => prev.map(j => (j.id === job.id ? { ...j, progress: pct } : j)))
          })
          if (res.ok) {
            setJobs(prev =>
              prev.map(j => (j.id === job.id ? { ...j, status: 'done', progress: 100, outputPath: res.output } : j))
            )
          } else {
            failedCount += 1
            setJobs(prev =>
              prev.map(j => (j.id === job.id ? { ...j, status: 'failed', error: res.error || '导出失败' } : j))
            )
          }
        } catch (err) {
          failedCount += 1
          setJobs(prev =>
            prev.map(j =>
              j.id === job.id
                ? { ...j, status: 'failed', error: err instanceof Error ? err.message : String(err) }
                : j
            )
          )
        }
      }
      if (failedCount > 0) {
        message.warning(`批量导出完成，但有 ${failedCount} 个任务失败（已隔离并保留错误原因）`)
      } else {
        message.success('批量导出队列全部完成')
      }
    } finally {
      setRunning(false)
    }
  }

  return (
    <Modal
      title="批量导出队列（H5）"
      open={open}
      onCancel={() => { if (!running) onClose() }}
      width={720}
      footer={
        <Space>
          <Button onClick={() => setJobs([])} disabled={running || jobs.length === 0}>清空列表</Button>
          <Button onClick={onClose} disabled={running}>关闭</Button>
          <Button type="primary" loading={running} onClick={() => void runQueue()} disabled={jobs.length === 0}>
            开始批量导出 ({jobs.length})
          </Button>
        </Space>
      }
    >
      <Space direction="vertical" style={{ width: '100%' }} size={12}>
        <Card size="small" title="添加导出任务（入队冻结工程快照 · 同名自动重命名防覆盖）">
          <Space wrap>
            <Input
              size="small"
              style={{ width: 170 }}
              value={newFileName}
              onChange={e => setNewFileName(e.target.value)}
              placeholder="输出文件名"
            />
            <Select<'mp4' | 'm4a' | 'gif'>
              size="small"
              style={{ width: 110 }}
              value={newFormat}
              onChange={setNewFormat}
              options={[
                { value: 'mp4', label: 'MP4 视频' },
                { value: 'gif', label: 'GIF 动图' },
                { value: 'm4a', label: 'M4A 音频' },
              ]}
            />
            {newFormat === 'mp4' && (
              <Select<OutputOptions['resolution']>
                size="small"
                style={{ width: 100 }}
                value={newResolution}
                onChange={setNewResolution}
                options={['原始素材', '1080p', '1440p', '4K'].map(v => ({ value: v, label: v }))}
              />
            )}
            <InputNumber
              size="small"
              min={0}
              step={0.5}
              value={newStart}
              onChange={v => setNewStart(Number(v) || 0)}
              addonBefore="起"
              style={{ width: 92 }}
            />
            <InputNumber
              size="small"
              min={0}
              step={0.5}
              value={newEnd}
              onChange={v => setNewEnd(Number(v) || 0)}
              addonBefore="止"
              style={{ width: 92 }}
            />
            <Button size="small" type="primary" onClick={addJob} disabled={running}>+ 加入队列</Button>
          </Space>
        </Card>

        {jobs.length === 0 ? (
          <Text type="secondary">
            队列为空。每个任务入队时会绑定当前工程完整快照（含隐私遮罩、特效、字幕、多轨与混音）；切换工程后旧任务不会串改。
          </Text>
        ) : (
          <div style={{ maxHeight: 300, overflowY: 'auto' }}>
            {jobs.map(job => (
              <Card key={job.id} size="small" style={{ marginBottom: 8 }}>
                <Space direction="vertical" style={{ width: '100%' }} size={4}>
                  <Space style={{ justifyContent: 'space-between', width: '100%' }}>
                    <Space wrap size={4}>
                      <Tag
                        color={
                          job.status === 'done'
                            ? 'green'
                            : job.status === 'failed'
                              ? 'red'
                              : job.status === 'running'
                                ? 'processing'
                                : 'default'
                        }
                      >
                        {job.status === 'done'
                          ? '已完成'
                          : job.status === 'failed'
                            ? '失败'
                            : job.status === 'running'
                              ? '导出中'
                              : '排队中'}
                      </Tag>
                      <Text strong>{job.label}</Text>
                      <Tag color="blue">{job.projectTitle} v{job.projectVersion}</Tag>
                      {job.effectTags.map(tag => (
                        <Tag key={tag} color="purple">{tag}</Tag>
                      ))}
                    </Space>
                    <Button
                      size="small"
                      type="text"
                      danger
                      disabled={running}
                      onClick={() => setJobs(prev => prev.filter(j => j.id !== job.id))}
                    >
                      移除
                    </Button>
                  </Space>
                  <Progress percent={job.progress} size="small" status={job.status === 'failed' ? 'exception' : undefined} />
                  {job.outputPath && <Text type="secondary" style={{ fontSize: 12 }}>输出：{job.outputPath}</Text>}
                  {job.error && <Text type="danger" style={{ fontSize: 12 }}>原因：{job.error}</Text>}
                </Space>
              </Card>
            ))}
          </div>
        )}
      </Space>
    </Modal>
  )
}
