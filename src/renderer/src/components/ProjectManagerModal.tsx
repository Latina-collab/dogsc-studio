/**
 * 工程管理、最近工程列表与缺失素材重定位弹窗（G1 / G2 / G5）。
 */
import { useCallback, useEffect, useState } from 'react'
import { Alert, Button, Empty, List, Modal, Space, Tag, Typography, message } from 'antd'
import {
  DeleteOutlined,
  ExclamationCircleOutlined,
  FolderOpenOutlined,
  ReloadOutlined,
  WarningOutlined,
} from '@ant-design/icons'
import type { MissingMediaNotice, ProjectCatalogEntry } from '../../../project-types'
import { formatTimecode } from '../core/MediaAsset'

interface ProjectManagerModalProps {
  open: boolean
  onClose: () => void
  onOpenProject: (packageDir: string, preferAutosave?: boolean) => Promise<void>
  currentPackageDir: string | null
  missingMedia: MissingMediaNotice[]
  onRelocateMedia: (mediaId: string, kind: MissingMediaNotice['kind']) => Promise<void>
}

export default function ProjectManagerModal({
  open,
  onClose,
  onOpenProject,
  currentPackageDir,
  missingMedia,
  onRelocateMedia,
}: ProjectManagerModalProps) {
  const [items, setItems] = useState<ProjectCatalogEntry[]>([])
  const [loading, setLoading] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const list = await window.dogsc.listRecentProjects()
      setItems(list)
    } catch (err) {
      message.error(`加载工程列表失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (open) void refresh()
  }, [open, refresh])

  const handleBrowseProject = async () => {
    const picked = await window.dogsc.pickProjectDirectory()
    if (!picked.ok || !picked.path) return
    await onOpenProject(picked.path, false)
    onClose()
  }

  const handleRemove = async (entry: ProjectCatalogEntry) => {
    const ok = await window.dogsc.removeRecentProject(entry.id)
    if (ok) {
      message.success('已从最近工程列表移除（未删除磁盘工程目录）')
      void refresh()
    }
  }

  const handleRelocateProject = async (entry: ProjectCatalogEntry) => {
    const picked = await window.dogsc.pickProjectDirectory()
    if (!picked.ok || !picked.path) return
    const updated = await window.dogsc.relocateRecentProject(entry.id, picked.path)
    if (updated) {
      message.success(`已重新定位工程：${updated.title}`)
      void refresh()
    } else {
      message.error('所选目录不含有效 DogSC 工程（缺少合法 project.json）')
    }
  }

  const recoverableItems = items.filter(x => x.recoverable && !x.missing)

  return (
    <Modal
      title="工程管理与最近工程"
      open={open}
      onCancel={onClose}
      width={680}
      footer={
        <Space>
          <Button icon={<FolderOpenOutlined />} onClick={() => void handleBrowseProject()}>
            从磁盘打开工程目录…
          </Button>
          <Button icon={<ReloadOutlined />} onClick={() => void refresh()} loading={loading}>
            刷新列表
          </Button>
          <Button type="primary" onClick={onClose}>
            关闭
          </Button>
        </Space>
      }
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        {recoverableItems.length > 0 && (
          <Alert
            type="warning"
            showIcon
            icon={<WarningOutlined />}
            message={`检测到 ${recoverableItems.length} 个未正常关闭的工程有可恢复自动保存快照`}
            description="点击对应工程右侧「恢复快照」可载入上次崩溃前自动保存的版本，或点击「打开原版」载入最后手动保存的版本。"
          />
        )}

        {missingMedia.length > 0 && currentPackageDir && (
          <Alert
            type="error"
            showIcon
            icon={<ExclamationCircleOutlined />}
            message={`当前工程缺失 ${missingMedia.length} 个媒体文件`}
            description={
              <List
                size="small"
                dataSource={missingMedia}
                renderItem={m => (
                  <List.Item
                    actions={[
                      <Button
                        key="reloc"
                        size="small"
                        type="link"
                        onClick={() => void onRelocateMedia(m.mediaId, m.kind)}
                      >
                        重新定位
                      </Button>,
                    ]}
                  >
                    <Typography.Text ellipsis style={{ maxWidth: 420 }} title={m.expectedPath}>
                      {m.name}（原路径：{m.expectedPath}）
                    </Typography.Text>
                  </List.Item>
                )}
              />
            }
          />
        )}

        {items.length === 0 && !loading ? (
          <Empty description="暂无已保存工程，可在顶栏点击「保存工程 (Ctrl+S)」保存当前编辑" />
        ) : (
          <List
            loading={loading}
            dataSource={items}
            style={{ maxHeight: 380, overflowY: 'auto' }}
            renderItem={item => (
              <List.Item
                actions={[
                  ...(item.missing
                    ? [
                        <Button
                          key="relocate"
                          size="small"
                          onClick={() => void handleRelocateProject(item)}
                        >
                          重新定位
                        </Button>,
                      ]
                    : [
                        ...(item.recoverable
                          ? [
                              <Button
                                key="recover"
                                size="small"
                                type="primary"
                                onClick={async () => {
                                  await onOpenProject(item.packageDir, true)
                                  onClose()
                                }}
                              >
                                恢复快照
                              </Button>,
                            ]
                          : []),
                        <Button
                          key="open"
                          size="small"
                          type={item.recoverable ? 'default' : 'primary'}
                          onClick={async () => {
                            await onOpenProject(item.packageDir, false)
                            onClose()
                          }}
                        >
                          {item.recoverable ? '打开原版' : '打开'}
                        </Button>,
                      ]),
                  <Button
                    key="remove"
                    size="small"
                    type="text"
                    danger
                    icon={<DeleteOutlined />}
                    title="从最近列表移除记录（不删文件）"
                    onClick={() => void handleRemove(item)}
                  />,
                ]}
              >
                <List.Item.Meta
                  title={
                    <Space size={6}>
                      <span>{item.title}</span>
                      {item.missing && <Tag color="error">已移动或丢失</Tag>}
                      {!item.missing && item.recoverable && <Tag color="warning">可恢复自动保存</Tag>}
                      {currentPackageDir &&
                        currentPackageDir.toLowerCase() === item.packageDir.toLowerCase() && (
                          <Tag color="blue">当前打开</Tag>
                        )}
                    </Space>
                  }
                  description={
                    <Space direction="vertical" size={2} style={{ width: '100%' }}>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        最近编辑：{new Date(item.updatedAt).toLocaleString()}
                        {item.duration > 0 ? ` · ${formatTimecode(item.duration)}` : ''}
                        {item.segmentCount > 0 ? ` · ${item.segmentCount} 段` : ''}
                      </Typography.Text>
                      <Typography.Text
                        type="secondary"
                        style={{ fontSize: 11 }}
                        ellipsis
                        title={item.packageDir}
                      >
                        {item.packageDir}
                      </Typography.Text>
                    </Space>
                  }
                />
              </List.Item>
            )}
          />
        )}
      </Space>
    </Modal>
  )
}
