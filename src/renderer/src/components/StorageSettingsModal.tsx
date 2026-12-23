/**
 * 存储路径配置与缓存空间管理弹窗（G6 / G7）。
 */
import { useCallback, useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Checkbox,
  Descriptions,
  Divider,
  Input,
  List,
  Modal,
  Space,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd'
import {
  ClearOutlined,
  FolderOpenOutlined,
  ReloadOutlined,
  SafetyOutlined,
  SaveOutlined,
} from '@ant-design/icons'
import type {
  CacheCleanupPreview,
  StorageConfigResponse,
  StoragePathKey,
  StorageSpaceOverview,
} from '../../../project-types'
import { formatFileSize } from '../core/MediaAsset'

interface StorageSettingsModalProps {
  open: boolean
  onClose: () => void
}

const PATH_ITEMS: { key: StoragePathKey; label: string }[] = [
  { key: 'recordingsDir', label: '录像目录' },
  { key: 'projectsDir', label: '工程目录' },
  { key: 'assetsDir', label: '素材目录' },
  { key: 'exportsDir', label: '导出目录' },
  { key: 'cacheDir', label: '可控缓存目录' },
]

export default function StorageSettingsModal({ open, onClose }: StorageSettingsModalProps) {
  const [cfgRes, setCfgRes] = useState<StorageConfigResponse | null>(null)
  const [draft, setDraft] = useState<Record<StoragePathKey, string>>({
    recordingsDir: '',
    projectsDir: '',
    assetsDir: '',
    exportsDir: '',
    cacheDir: '',
  })
  const [overview, setOverview] = useState<StorageSpaceOverview | null>(null)
  const [preview, setPreview] = useState<CacheCleanupPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [cleaning, setCleaning] = useState(false)
  const [selectedResiduals, setSelectedResiduals] = useState<string[]>([])
  const [cleaningResiduals, setCleaningResiduals] = useState(false)

  const refreshAll = useCallback(async () => {
    setLoading(true)
    try {
      const [c, ov, pv] = await Promise.all([
        window.dogsc.getStorageConfig(),
        window.dogsc.getStorageSpaceOverview(),
        window.dogsc.previewCacheCleanup(),
      ])
      setCfgRes(c)
      setDraft({
        recordingsDir: c.config.recordingsDir,
        projectsDir: c.config.projectsDir,
        assetsDir: c.config.assetsDir,
        exportsDir: c.config.exportsDir,
        cacheDir: c.config.cacheDir,
      })
      setOverview(ov)
      setPreview(pv)
      setSelectedResiduals(prev =>
        prev.filter(id => (pv.completedRecoveryResiduals ?? []).some(r => r.sessionId === id))
      )
    } catch (err) {
      message.error(`读取存储状态失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (open) void refreshAll()
  }, [open, refreshAll])

  const handlePickDir = async (key: StoragePathKey) => {
    const picked = await window.dogsc.pickStorageDirectory(draft[key])
    if (picked.ok && picked.path) {
      setDraft(prev => ({ ...prev, [key]: picked.path! }))
    }
  }

  const handleSavePaths = async () => {
    setSaving(true)
    try {
      const res = await window.dogsc.updateStorageConfig(draft)
      if (!res.ok) {
        message.error(`保存路径失败：${res.error ?? '目录不可写或盘符不可用'}`)
      } else {
        message.success('存储路径已更新并校验可写')
        await refreshAll()
      }
    } finally {
      setSaving(false)
    }
  }

  const handleExecuteCleanup = async () => {
    if (!preview || preview.candidates.length === 0) {
      message.info('当前没有可安全清理的缓存文件')
      return
    }
    setCleaning(true)
    try {
      const res = await window.dogsc.executeCacheCleanup()
      if (res.ok) {
        message.success(
          `已安全清理 ${res.deletedCount} 个缓存文件，释放 ${formatFileSize(res.freedBytes)}`
        )
      } else {
        message.warning(
          `部分缓存清理失败（已清理 ${res.deletedCount} 个）：${res.errors[0] ?? '未知错误'}`
        )
      }
      await refreshAll()
    } finally {
      setCleaning(false)
    }
  }

  const handleCleanupResiduals = async () => {
    if (selectedResiduals.length === 0) {
      message.info('请先在清单中勾选要清理的历史已完成录制临时副本')
      return
    }
    setCleaningResiduals(true)
    try {
      const res = await window.dogsc.cleanupRecoveryResiduals(selectedResiduals)
      if (res.ok) {
        message.success(
          `已按勾选清理 ${res.deletedFiles} 个历史临时分块，释放 ${formatFileSize(res.freedBytes)}`
        )
      } else {
        message.warning(`部分历史残留清理失败：${res.errors[0] ?? '未知错误'}`)
      }
      setSelectedResiduals([])
      await refreshAll()
    } finally {
      setCleaningResiduals(false)
    }
  }

  return (
    <Modal
      title="存储路径与空间管理"
      open={open}
      onCancel={onClose}
      width={720}
      footer={
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => void refreshAll()} loading={loading}>
            重新扫描
          </Button>
          <Button onClick={onClose}>关闭</Button>
        </Space>
      }
    >
      <Tabs
        items={[
          {
            key: 'paths',
            label: '自定义存储路径',
            children: (
              <Space direction="vertical" size={12} style={{ width: '100%' }}>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  默认数据目录：{cfgRes?.defaultRoot ?? '正在读取…'}
                  {cfgRes?.envOverride ? `（当前由环境变量 DOGSC_DATA_DIR 覆盖）` : ''}
                  。支持中文及含空格路径；修改前会自动校验盘符与写权限，拒绝只读或断盘路径。
                </Typography.Text>
                {PATH_ITEMS.map(({ key, label }) => {
                  const st = cfgRes?.statuses.find(s => s.key === key)
                  return (
                    <div key={key}>
                      <Space style={{ marginBottom: 4 }}>
                        <Typography.Text strong>{label}</Typography.Text>
                        {st && (
                          <Tag color={st.writable ? 'success' : 'error'}>
                            {st.writable ? '可写' : st.errorMessage ?? '不可写'}
                          </Tag>
                        )}
                      </Space>
                      <Space.Compact style={{ width: '100%' }}>
                        <Input
                          value={draft[key]}
                          onChange={e => setDraft(prev => ({ ...prev, [key]: e.target.value }))}
                          placeholder={`请输入${label}绝对路径`}
                        />
                        <Button
                          icon={<FolderOpenOutlined />}
                          onClick={() => void handlePickDir(key)}
                        >
                          选择
                        </Button>
                      </Space.Compact>
                    </div>
                  )
                })}
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  loading={saving}
                  onClick={() => void handleSavePaths()}
                >
                  校验并保存路径设置
                </Button>

                <Divider style={{ margin: '8px 0' }} />
                <Typography.Text strong>不可控系统写入说明（透明清单）</Typography.Text>
                <List
                  size="small"
                  dataSource={cfgRes?.uncontrolledWrites ?? []}
                  renderItem={item => (
                    <List.Item>
                      <Space direction="vertical" size={0}>
                        <Typography.Text style={{ fontSize: 12 }}>
                          {item.name}：{item.path}
                        </Typography.Text>
                        <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                          {item.reason}
                        </Typography.Text>
                      </Space>
                    </List.Item>
                  )}
                />
              </Space>
            ),
          },
          {
            key: 'space',
            label: '空间统计与缓存清理',
            children: (
              <Space direction="vertical" size={12} style={{ width: '100%' }}>
                {overview && (
                  <>
                    <Descriptions size="small" bordered column={2}>
                      {overview.categories.map(c => (
                        <Descriptions.Item
                          key={c.key}
                          label={
                            <Space size={4}>
                              <span>{c.label}</span>
                              {c.protected && <Tag color="blue">受保护</Tag>}
                            </Space>
                          }
                        >
                          {formatFileSize(c.bytes)}（{c.fileCount} 个文件）
                        </Descriptions.Item>
                      ))}
                      <Descriptions.Item label="应用总占用" span={2}>
                        <Typography.Text strong>
                          {formatFileSize(overview.totalAppBytes)}
                        </Typography.Text>
                      </Descriptions.Item>
                      {overview.disks.map(d => (
                        <Descriptions.Item key={d.root} label={`磁盘 ${d.root} 剩余`} span={2}>
                          {d.error
                            ? `无法读取（${d.error}）`
                            : `可用 ${formatFileSize(d.availableBytes)} / 总计 ${formatFileSize(d.totalBytes)}`}
                        </Descriptions.Item>
                      ))}
                    </Descriptions>
                  </>
                )}

                <Alert
                  type="info"
                  showIcon
                  icon={<SafetyOutlined />}
                  message="安全清理边界保护"
                  description="清理任务只删除确认属于 DogSC 可控缓存目录且未被工程、恢复快照或收藏夹引用的临时文件；原片、成片、工程、收藏和恢复文件永不删除。"
                />

                {preview && (
                  <div>
                    <Space style={{ marginBottom: 8 }}>
                      <Typography.Text strong>
                        可清理缓存预览：{preview.candidates.length} 个文件，预计释放{' '}
                        {formatFileSize(preview.totalReclaimableBytes)}
                      </Typography.Text>
                      <Button
                        type="primary"
                        danger
                        size="small"
                        icon={<ClearOutlined />}
                        disabled={preview.candidates.length === 0}
                        loading={cleaning}
                        onClick={() => void handleExecuteCleanup()}
                      >
                        确认安全清理
                      </Button>
                    </Space>
                    {preview.warnings.map((w, idx) => (
                      <Typography.Paragraph key={idx} type="warning" style={{ fontSize: 12, marginBottom: 4 }}>
                        {w}
                      </Typography.Paragraph>
                    ))}
                    <List
                      size="small"
                      bordered
                      style={{ maxHeight: 180, overflowY: 'auto' }}
                      locale={{ emptyText: '当前没有可清理的临时缓存文件' }}
                      dataSource={preview.candidates}
                      renderItem={c => (
                        <List.Item>
                          <Typography.Text ellipsis style={{ maxWidth: 460 }} title={c.path}>
                            [{c.category}] {c.relativePath}
                          </Typography.Text>
                          <Typography.Text type="secondary">
                            {formatFileSize(c.size)}
                          </Typography.Text>
                        </List.Item>
                      )}
                    />
                  </div>
                )}

                {preview && (preview.completedRecoveryResiduals?.length ?? 0) > 0 && (
                  <div>
                    <Divider style={{ margin: '8px 0' }} />
                    <Space style={{ marginBottom: 8 }}>
                      <Typography.Text strong>
                        历史已完成录制临时分块残留（需勾选确认，未完成/被引用会话已自动排除）：
                      </Typography.Text>
                      <Button
                        danger
                        size="small"
                        disabled={selectedResiduals.length === 0}
                        loading={cleaningResiduals}
                        onClick={() => void handleCleanupResiduals()}
                      >
                        清理已勾选 ({selectedResiduals.length})
                      </Button>
                    </Space>
                    <List
                      size="small"
                      bordered
                      style={{ maxHeight: 150, overflowY: 'auto' }}
                      dataSource={preview.completedRecoveryResiduals}
                      renderItem={item => {
                        const checked = selectedResiduals.includes(item.sessionId)
                        return (
                          <List.Item>
                            <Checkbox
                              checked={checked}
                              onChange={e => {
                                setSelectedResiduals(prev =>
                                  e.target.checked
                                    ? [...prev, item.sessionId]
                                    : prev.filter(id => id !== item.sessionId)
                                )
                              }}
                            >
                              <Typography.Text style={{ fontSize: 12 }}>
                                {item.sessionId}（{item.mode} · {item.fileCount} 个临时文件）
                              </Typography.Text>
                            </Checkbox>
                            <Typography.Text type="secondary">
                              {formatFileSize(item.totalBytes)}
                            </Typography.Text>
                          </List.Item>
                        )
                      }}
                    />
                  </div>
                )}
              </Space>
            ),
          },
        ]}
      />
    </Modal>
  )
}
